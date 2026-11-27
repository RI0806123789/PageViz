// 「ページを図解する」1回分の処理の制御。
// 同意・API キーの確認 → 本文抽出 → Gemini → 上書き表示、の順に進める。
// どの段階で失敗しても、元のページ表示は残す（失敗したら、重ねた表示を取り除いて元に戻す）。
import {
  BLOCKED_URL_PATTERNS,
  MIN_PAGE_CHARS,
  STALE_JOB_MS,
  SUPPORTED_URL_PATTERN,
} from "../shared/constants";
import {
  type ContentRequest,
  type ContentResponse,
  type ErrorCode,
  type ExtractedPage,
  type JobState,
  type LoadingStage,
  isExtractResponse,
  loadingState,
} from "../shared/messages";
import { getApiKey, getJobState, getSettings, hasConsent, setJobState } from "../shared/storage";
import { JobCancelledError } from "./cancel";
import { GeminiError, generateArtifact } from "./gemini";

class JobError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "JobError";
    this.code = code;
  }
}

export function isSupportedUrl(url: string | undefined): boolean {
  if (!url || !SUPPORTED_URL_PATTERN.test(url)) return false;
  return !BLOCKED_URL_PATTERNS.some((pattern) => pattern.test(url));
}

function errorState(code: ErrorCode, message: string): JobState {
  return { status: "error", code, message };
}

function toErrorState(error: unknown): JobState {
  if (error instanceof JobError || error instanceof GeminiError) {
    return errorState(error.code, error.message);
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorState("UNKNOWN", `予期しないエラーが発生しました: ${message}`);
}

async function sendToTab(tabId: number, request: ContentRequest): Promise<ContentResponse> {
  const response = (await chrome.tabs.sendMessage(tabId, request)) as ContentResponse | undefined;
  return response ?? { ok: false, message: "ページから応答がありませんでした。" };
}

async function injectContentScript(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  } catch {
    throw new JobError("UNSUPPORTED_PAGE", "このページでは PageViz を実行できません。");
  }
}

async function extractFromTab(tabId: number): Promise<ExtractedPage> {
  let response: ContentResponse;
  try {
    response = await sendToTab(tabId, { type: "EXTRACT" });
  } catch {
    throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
  }
  if (!isExtractResponse(response)) {
    throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
  }
  if (response.page.text.length < MIN_PAGE_CHARS) {
    throw new JobError("EMPTY_PAGE", "図解できるだけの本文が見つかりませんでした。");
  }
  return response.page;
}

// 表示の依頼を送る。送れない・表示に失敗した場合は RENDER_FAILED。
async function sendRender(tabId: number, request: ContentRequest): Promise<{ closed: boolean }> {
  let response: ContentResponse;
  try {
    response = await sendToTab(tabId, request);
  } catch {
    throw new JobError("RENDER_FAILED", "ページへの表示に失敗しました。ページが移動した可能性があります。");
  }
  if (!response.ok) {
    throw new JobError("RENDER_FAILED", `ページへの表示に失敗しました（${response.message}）。`);
  }
  return { closed: "closed" in response && response.closed === true };
}

async function renderInTab(tabId: number, html: string, streamId: string): Promise<void> {
  await sendRender(tabId, { type: "RENDER", html, streamId });
}

function createStreamId(tabId: number): string {
  return `${tabId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 逐次の表示（RENDER_START → RENDER_CHUNK → RENDER_END）。
 * 完結した単位が届くたびに、コンテンツスクリプトへ送る。送信は、前の送信が終わってから次を送る（順序を守る）。
 * 生成の通信を止めないよう、送信の完了は待たず、失敗は、次の単位・終わりのときに伝える。
 */
function createRenderStream(tabId: number, job: RunningJob) {
  const { streamId } = job;
  let started = false; // RENDER_START を送り始めた（重ねた表示が出ているかもしれない）
  let failure: { error: unknown } | undefined;
  let chain: Promise<void> = Promise.resolve();
  // 送信の連鎖の中で更新されるため、読むときは関数を介す（TypeScript が、更新を見落として絞り込まないように）。
  const currentFailure = (): { error: unknown } | undefined => failure;

  const enqueue = (request: ContentRequest): void => {
    chain = chain.then(async () => {
      if (failure || job.cancelled) return; // 失敗・中止の後は、送らない
      try {
        const { closed } = await sendRender(tabId, request);
        // 表示がすでに取り除かれている（利用者が閉じた・別の処理に置き換わった）。続きは送らず、中断する。
        if (closed) failure = { error: new JobCancelledError() };
      } catch (error) {
        failure = { error };
      }
    });
  };

  return {
    streamId,
    get started(): boolean {
      return started;
    },
    /** gemini.ts の onUnit に渡す。前の送信が失敗していたら、ここで投げて、生成を打ち切る。 */
    onUnit(html: string, index: number): void {
      const previous = currentFailure();
      if (previous) throw previous.error;
      if (job.cancelled) throw new JobCancelledError();
      started = true;
      job.renderStarted = true;
      enqueue(
        index === 0 ? { type: "RENDER_START", streamId, html } : { type: "RENDER_CHUNK", streamId, html },
      );
    },
    /** 残りを送って、文書を閉じさせ、すべての送信が終わるのを待つ。失敗していたら投げる。 */
    async end(html: string, truncated: boolean): Promise<void> {
      const previous = currentFailure();
      if (previous) throw previous.error;
      enqueue({ type: "RENDER_END", streamId, html, truncated });
      await chain;
      const last = currentFailure();
      if (last) throw last.error;
    },
  };
}

// 実行中の処理（タブごと）。「中止」で、Gemini への通信の打ち切りと、各段階の境目での停止に使う。
// サービスワーカーが再起動すると失われるが、そのときは処理自体も止まっているので問題ない。
interface RunningJob {
  cancelled: boolean;
  controller: AbortController;
  revision: number;
  streamId: string;
  renderStarted: boolean;
  enteredStage: boolean;
  initPromise?: Promise<JobState>;
}
const runningJobs = new Map<number, RunningJob>();
// タブごとに最後に開始された処理（古い処理が catch で後続処理のオーバーレイを誤って RESTORE しないため）
const latestJobs = new Map<number, RunningJob>();
// タブごとの状態世代番号（古い処理・遅れた通知が、後から始まった処理の状態を上書きしないため）
const revisions = new Map<number, number>();
// 閉じられたタブの ID（閉じた後に遅れて完了した処理が storage.session に孤立キーを再生成しないため）
const removedTabs = new Set<number>();
// このサービスワーカー内で直前に打ち切られたタブ（cancelJob の削除完了前に再実行されたとき STALE_JOB_MS で空振りさせないため）
const abortedTabs = new Set<number>();
// SPA 遷移で同一ページ内ハッシュ変化・リロード・別 URL 遷移を見分けるための直近の生 URL
const tabUrls = new Map<number, string>();
// タブごとの storage.session 読み書きを直列化するキュー
const stateChains = new Map<number, Promise<void>>();

const MAX_REMOVED_TABS = 1000;

function nextRevision(tabId: number): number {
  const next = (revisions.get(tabId) ?? 0) + 1;
  revisions.set(tabId, next);
  return next;
}

function rememberRemovedTab(tabId: number): void {
  if (removedTabs.size >= MAX_REMOVED_TABS) {
    const oldest = removedTabs.values().next().value;
    if (oldest !== undefined) removedTabs.delete(oldest);
  }
  removedTabs.add(tabId);
  latestJobs.delete(tabId);
  abortedTabs.delete(tabId);
  tabUrls.delete(tabId);
  revisions.delete(tabId);
}

function stripHash(url: string): string {
  const index = url.indexOf("#");
  return index >= 0 ? url.slice(0, index) : url;
}

function enqueueStateOp<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const prev = stateChains.get(tabId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.then(
    () => undefined,
    () => undefined,
  );
  stateChains.set(tabId, tracked);
  void tracked.finally(() => {
    if (stateChains.get(tabId) === tracked) stateChains.delete(tabId);
  });
  return next;
}

export async function startJob(tabId: number): Promise<JobState> {
  // 処理中なら二重に始めない（中止済みのものは数えない）。
  // 1 つ目がまだ序盤の前提確認中（loading を書く前）なら、最初の状態が確定するのを待って返す。
  const running = runningJobs.get(tabId);
  if (running && !running.cancelled) {
    if (running.initPromise) return running.initPromise;
    return enqueueStateOp(tabId, () => getJobState(tabId));
  }

  removedTabs.delete(tabId);
  const wasAborted = abortedTabs.delete(tabId);
  const revision = nextRevision(tabId);

  let resolveInit!: (state: JobState) => void;
  const initPromise = new Promise<JobState>((resolve) => {
    resolveInit = resolve;
  });

  // 非同期の処理に入る前に登録する（準備の途中で「中止」されても、効くように）。
  const job: RunningJob = {
    cancelled: false,
    controller: new AbortController(),
    revision,
    streamId: createStreamId(tabId),
    renderStarted: false,
    enteredStage: false,
    initPromise,
  };
  runningJobs.set(tabId, job);
  latestJobs.set(tabId, job);
  try {
    return await runJob(tabId, job, wasAborted, (initialState) => {
      if (job.initPromise) {
        job.initPromise = undefined;
        resolveInit(initialState);
      }
    });
  } finally {
    if (job.initPromise) {
      job.initPromise = undefined;
      resolveInit({ status: "idle" });
    }
    // 中止の後に始まった別の処理を消さないよう、自分のときだけ消す。
    if (runningJobs.get(tabId) === job) runningJobs.delete(tabId);
  }
}

/**
 * 実行中の処理があれば、通信を打ち切り、次の段階に進まないようにする（状態は書かない）。
 * 「中止」のほか、タブが閉じられた・ページが移動したときにも使う
 * （古い処理が、新しいページでの処理の開始を妨げたり、結果を書き込んだりしないように）。
 */
export function abortRunningJob(tabId: number): void {
  const job = runningJobs.get(tabId);
  if (!job) return;
  job.cancelled = true;
  abortedTabs.add(tabId);
  job.controller.abort();
}

/**
 * 「中止」: Gemini への通信を打ち切り、状態を「待機」に戻す。元のページには何もしない。
 * 通信中でない段階（本文の抽出など）は打ち切れないので、実行中の処理が次の段階に進む前に止まる。
 */
export async function cancelJob(tabId: number): Promise<JobState> {
  // 呼び出しの同期パス内で即座に cancelled = true と abort() を実行する。
  const rev = nextRevision(tabId);
  abortRunningJob(tabId);
  const idle: JobState = { status: "idle" };
  await enqueueStateOp(tabId, async () => {
    if (removedTabs.has(tabId)) return;
    // 直後に新しい startJob が始まり、すでに段階を進めて状態を書いていたら上書きしない。
    const active = runningJobs.get(tabId);
    if (revisions.get(tabId) !== rev && (!active || active.enteredStage)) return;
    await setJobState(tabId, idle);
  });
  return idle;
}

async function runJob(
  tabId: number,
  job: RunningJob,
  wasAborted: boolean,
  onInitialized: (state: JobState) => void,
): Promise<JobState> {
  // 中止・タブ閉鎖・新しい処理への置き換えが起きていたら、次の段階に進まない。
  const isCurrent = (): boolean =>
    !job.cancelled && !removedTabs.has(tabId) && runningJobs.get(tabId) === job && revisions.get(tabId) === job.revision;
  const ensureActive = (): void => {
    if (!isCurrent()) throw new JobCancelledError();
  };
  const writeState = async (state: JobState): Promise<void> => {
    ensureActive();
    await enqueueStateOp(tabId, async () => {
      if (!isCurrent()) return;
      await setJobState(tabId, state);
    });
    ensureActive();
  };

  const stream = createRenderStream(tabId, job);

  try {
    const current = await enqueueStateOp(tabId, () => getJobState(tabId));
    ensureActive();
    // 処理中なら二重に始めない。ただし、サービスワーカーが途中で止まって「処理中」のまま
    // 残った古い状態（タイムアウトを十分に過ぎたもの）や、直前に中止した処理の残り状態は、やり直しを妨げないよう無視する。
    if (!wasAborted && current.status === "loading" && Date.now() - current.startedAt < STALE_JOB_MS) {
      onInitialized(current);
      return current;
    }

    // 前提条件。満たさない場合は状態としては保存せず（前回のエラーも消して）、
    // ポップアップに直接返す。ポップアップが同意画面・設定画面へ誘導する。
    const consented = await hasConsent();
    ensureActive();
    if (!consented) {
      await writeState({ status: "idle" });
      const state = errorState("NO_CONSENT", "ページ内容を Gemini API へ送信することへの同意が必要です。");
      onInitialized(state);
      return state;
    }

    const apiKey = await getApiKey();
    ensureActive();
    if (!apiKey) {
      await writeState({ status: "idle" });
      const state = errorState("NO_API_KEY", "Gemini API キーが設定されていません。");
      onInitialized(state);
      return state;
    }

    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    ensureActive();
    if (tab?.url) tabUrls.set(tabId, tab.url);
    if (!isSupportedUrl(tab?.url)) {
      const state = errorState("UNSUPPORTED_PAGE", "このページでは PageViz を実行できません。");
      await writeState(state);
      onInitialized(state);
      return state;
    }

    // 段階ごとに状態を更新する（ポップアップの円形プログレスバーが、これを購読して進み具合を示す）。
    const startedAt = Date.now();
    const enter = async (stage: LoadingStage): Promise<JobState> => {
      const next = loadingState(stage, startedAt);
      job.enteredStage = true;
      await writeState(next);
      return next;
    };

    const prepareState = await enter("prepare");
    onInitialized(prepareState);
    await injectContentScript(tabId);
    await enter("extract");
    const page = await extractFromTab(tabId);
    ensureActive();
    const { model } = await getSettings();
    ensureActive();
    await enter("generate");
    const result = await generateArtifact({
      apiKey,
      model,
      page,
      signal: job.controller.signal,
      onUnit: stream.onUnit,
    });

    // 生成と表示は重なる（逐次の表示では、生成の途中から表示が始まる）。段階は、生成が終わってから「表示」にする。
    await enter("render");
    if (result.streamed) {
      await stream.end(result.tail, result.truncated);
    } else {
      // 単位を切り出せなかった（<section> がない・閉じない）。一括で表示する。
      job.renderStarted = true;
      await renderInTab(tabId, result.html, job.streamId);
    }
    ensureActive();

    const done: JobState = { status: "done" };
    await writeState(done);
    return done;
  } catch (error) {
    // 重ねた表示が出ていれば、自分の表示だけを取り除く。
    // 後続の新しい処理がすでに始まっている場合は無条件 RESTORE を抑止し、streamId で自分の表示に限定する。
    const restore = async (): Promise<void> => {
      if (removedTabs.has(tabId) || !job.renderStarted) return;
      if (latestJobs.get(tabId) !== job && !stream.started) return;
      await sendToTab(tabId, { type: "RESTORE", streamId: job.streamId }).catch(() => undefined);
    };
    if (error instanceof JobCancelledError || !isCurrent()) {
      // 状態は解除・リセット側が更新しているので、古い処理自身は書かない。
      await restore();
      return { status: "idle" };
    }
    // 失敗しても、元のページを壊さない。生成の途中から重ねていた表示は、取り除く。
    await restore();
    const state = toErrorState(error);
    await enqueueStateOp(tabId, async () => {
      if (!isCurrent()) return;
      await setJobState(tabId, state);
    });
    if (!isCurrent()) return { status: "idle" };
    onInitialized(state);
    return state;
  }
}

export async function restoreJob(tabId: number): Promise<JobState> {
  const rev = nextRevision(tabId);
  abortRunningJob(tabId);
  // コンテンツスクリプトがいない（ページが移動した等）場合も、状態は元に戻す。
  await sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
  const idle: JobState = { status: "idle" };
  await enqueueStateOp(tabId, async () => {
    if (removedTabs.has(tabId) || revisions.get(tabId) !== rev) return;
    await setJobState(tabId, idle);
  });
  return idle;
}

/** ページ上の「元の表示に戻す」ボタンから通知されたとき。新しい処理の状態は壊さない。 */
export async function handleOverlayClosed(tabId: number, streamId?: string): Promise<void> {
  const running = runningJobs.get(tabId);
  if (running && !running.cancelled) {
    const matchesRunning = streamId !== undefined ? running.streamId === streamId : running.renderStarted;
    if (!matchesRunning) return;
    abortRunningJob(tabId);
  }
  const rev = nextRevision(tabId);
  await enqueueStateOp(tabId, async () => {
    if (removedTabs.has(tabId) || revisions.get(tabId) !== rev) return;
    await setJobState(tabId, { status: "idle" });
  });
}

/** タブが閉じられたとき。実行中の処理を打ち切り、storage.session に孤立データが残らないようにする。 */
export async function handleTabRemoved(tabId: number): Promise<void> {
  rememberRemovedTab(tabId);
  abortRunningJob(tabId);
  await enqueueStateOp(tabId, () => setJobState(tabId, { status: "idle" }));
}

/** タブの読み込み開始または SPA 遷移（URL 変化）のとき。同一ページ内のハッシュ移動は除く。 */
export async function handleTabUpdated(
  tabId: number,
  changeInfo: { status?: string; url?: string },
): Promise<void> {
  if (changeInfo.url !== undefined) {
    const prevRaw = tabUrls.get(tabId);
    tabUrls.set(tabId, changeInfo.url);

    // 前回の URL が分かっており、生の URL は変わった（リロードではない）が # 以前が同じなら、
    // 同一ページ内のハッシュ移動なので状態もオーバーレイも維持する（Chromium はこのとき status: "loading" も付ける）。
    if (prevRaw !== undefined && prevRaw !== changeInfo.url && stripHash(prevRaw) === stripHash(changeInfo.url)) {
      return;
    }

    // サービスワーカー再起動後で prevRaw が未知かつ # を含む URL の場合は、実際に状態があるときだけリセットする。
    if (prevRaw === undefined && changeInfo.url.includes("#") && !runningJobs.has(tabId)) {
      const state = await enqueueStateOp(tabId, () => getJobState(tabId));
      if (state.status === "idle") return;
    }

    const prevStreamId = latestJobs.get(tabId)?.streamId;
    const rev = nextRevision(tabId);
    abortRunningJob(tabId);
    // SPA 遷移ではドキュメントが破棄されないため、残っている旧ページのオーバーレイも即座に取り除く。
    await sendToTab(tabId, {
      type: "RESTORE",
      ...(prevStreamId !== undefined ? { streamId: prevStreamId } : {}),
      immediate: true,
    }).catch(() => undefined);
    await enqueueStateOp(tabId, async () => {
      if (removedTabs.has(tabId) || revisions.get(tabId) !== rev) return;
      await setJobState(tabId, { status: "idle" });
    });
    return;
  }

  if (changeInfo.status !== "loading") return;
  tabUrls.delete(tabId);
  const rev = nextRevision(tabId);
  abortRunningJob(tabId);
  await enqueueStateOp(tabId, async () => {
    if (removedTabs.has(tabId) || revisions.get(tabId) !== rev) return;
    await setJobState(tabId, { status: "idle" });
  });
}
