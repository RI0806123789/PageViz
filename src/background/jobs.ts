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
  if (!response.ok || !response.page) {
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
  return { closed: response.closed === true };
}

async function renderInTab(tabId: number, html: string): Promise<void> {
  await sendRender(tabId, { type: "RENDER", html });
}

/**
 * 逐次の表示（RENDER_START → RENDER_CHUNK → RENDER_END）。
 * 完結した単位が届くたびに、コンテンツスクリプトへ送る。送信は、前の送信が終わってから次を送る（順序を守る）。
 * 生成の通信を止めないよう、送信の完了は待たず、失敗は、次の単位・終わりのときに伝える。
 */
function createRenderStream(tabId: number, job: RunningJob) {
  // 1 回の処理ごとの識別子。古い処理の遅れた送信が、新しい処理の表示を壊さないように使う。
  const streamId = `${tabId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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
}
const runningJobs = new Map<number, RunningJob>();

export async function startJob(tabId: number): Promise<JobState> {
  // 処理中なら二重に始めない（中止済みのものは数えない）。
  const running = runningJobs.get(tabId);
  if (running && !running.cancelled) return getJobState(tabId);

  // 非同期の処理に入る前に登録する（準備の途中で「中止」されても、効くように）。
  const job: RunningJob = { cancelled: false, controller: new AbortController() };
  runningJobs.set(tabId, job);
  try {
    return await runJob(tabId, job);
  } finally {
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
  job.controller.abort();
}

/**
 * 「中止」: Gemini への通信を打ち切り、状態を「待機」に戻す。元のページには何もしない。
 * 通信中でない段階（本文の抽出など）は打ち切れないので、実行中の処理が次の段階に進む前に止まる。
 * 「待機」を書くのは、ここだけ（止まった処理が書くと、その後に始まった新しい処理の状態を壊すため）。
 */
export async function cancelJob(tabId: number): Promise<JobState> {
  abortRunningJob(tabId);
  const idle: JobState = { status: "idle" };
  await setJobState(tabId, idle);
  return idle;
}

async function runJob(tabId: number, job: RunningJob): Promise<JobState> {
  const current = await getJobState(tabId);
  // 処理中なら二重に始めない。ただし、サービスワーカーが途中で止まって「処理中」のまま
  // 残った古い状態（タイムアウトを十分に過ぎたもの）は、やり直しを妨げないよう無視する。
  if (current.status === "loading" && Date.now() - current.startedAt < STALE_JOB_MS) return current;

  // 前提条件。満たさない場合は状態としては保存せず（前回のエラーも消して）、
  // ポップアップに直接返す。ポップアップが同意画面・設定画面へ誘導する。
  if (!(await hasConsent())) {
    await setJobState(tabId, { status: "idle" });
    return errorState("NO_CONSENT", "ページ内容を Gemini API へ送信することへの同意が必要です。");
  }
  const apiKey = await getApiKey();
  if (!apiKey) {
    await setJobState(tabId, { status: "idle" });
    return errorState("NO_API_KEY", "Gemini API キーが設定されていません。");
  }

  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!isSupportedUrl(tab?.url)) {
    const state = errorState("UNSUPPORTED_PAGE", "このページでは PageViz を実行できません。");
    await setJobState(tabId, state);
    return state;
  }

  // 段階ごとに状態を更新する（ポップアップの円形プログレスバーが、これを購読して進み具合を示す）。
  const startedAt = Date.now();
  // 中止されていたら、次の段階に進まない。
  const ensureActive = (): void => {
    if (job.cancelled) throw new JobCancelledError();
  };
  const enter = async (stage: LoadingStage): Promise<void> => {
    ensureActive();
    await setJobState(tabId, loadingState(stage, startedAt));
    ensureActive(); // 書き込み中に中止された場合も、ここで止まる
  };
  // 重ねた表示が出ている（かもしれない）段階まで進んだか。一括の表示は、送る直前に立てる。
  // 逐次の表示は、最初の単位を送り始めた時点（生成の途中）から、出ているものとして扱う。
  let renderStarted = false;
  const stream = createRenderStream(tabId, job);

  try {
    await enter("prepare");
    await injectContentScript(tabId);
    await enter("extract");
    const page = await extractFromTab(tabId);
    ensureActive();
    const { model } = await getSettings();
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
      renderStarted = true;
      await renderInTab(tabId, result.html);
    }
    ensureActive();

    const done: JobState = { status: "done" };
    await setJobState(tabId, done);
    ensureActive(); // 書き込み中に中止された場合は、重ねた表示を取り除く
    return done;
  } catch (error) {
    // 逐次の表示が出ていれば、自分の表示だけを取り除く（遅れて届く RESTORE が、後から始まった新しい処理の表示を
    // 取り除かないよう、streamId で限定する）。一括の表示は、従来どおり、無条件で取り除く。
    const restore = async (): Promise<void> => {
      if (stream.started) {
        await sendToTab(tabId, { type: "RESTORE", streamId: stream.streamId }).catch(() => undefined);
      } else if (renderStarted) {
        await sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
      }
    };
    if (error instanceof JobCancelledError || job.cancelled) {
      // 状態は cancelJob が「待機」にしているので、ここでは書かない。
      // 表示の段階まで進んでいたときだけ、重ねた表示を取り除く（元のページに戻す）。
      await restore();
      return { status: "idle" };
    }
    // 失敗しても、元のページを壊さない。生成の途中から重ねていた表示は、取り除く。
    await restore();
    const state = toErrorState(error);
    await setJobState(tabId, state);
    return state;
  }
}

export async function restoreJob(tabId: number): Promise<JobState> {
  // コンテンツスクリプトがいない（ページが移動した等）場合も、状態は元に戻す。
  await sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
  const idle: JobState = { status: "idle" };
  await setJobState(tabId, idle);
  return idle;
}
