// 「ページを図解する」1回分の処理の制御（本体）。
// 同意・API キーの確認 → 本文抽出 → Gemini → 上書き表示、の順に進める。
// どの段階で失敗しても、元のページ表示は残す（失敗したら、重ねた表示を取り除いて元に戻す）。
//
// 状態の書き込みは、タブごとの世代番号（revisions）と直列キュー（stateChains）で守る。
// 「待機」に戻す経路（cancelJob・restoreJob・handleOverlayClosed・タブの遷移/クローズ）は interruptJob と
// resetIfCurrent を使い、処理自身の書き込みは writeStateIfCurrent を使う（後から始まった新しい処理の状態を上書きしない）。
//
// このファイルは chrome.* にも、モジュールの外の状態にも触れない（#51）。保存・タブ・通信・生成は deps で受け取り、
// 実行中の処理などの状態は、createJobCoordinator の中（クロージャ）に持つ。そのため、テストでは、独立した
// インスタンスを、偽の deps で作って、境界条件（競合・中止・タブの閉鎖・サービスワーカーの再起動後）を確かめられる
// （jobCoordinator.test.ts）。実際の chrome.* との結線は jobs.ts。
import { MIN_PAGE_CHARS } from "../shared/constants";
import {
  type ContentRequest,
  type ContentResponse,
  type ExtractedPage,
  type JobState,
  type LoadingStage,
  idleState,
  isExtractResponse,
  loadingState,
} from "../shared/messages";
import { isSupportedUrl, sanitizePage } from "../shared/pageMeta";
import { JobCancelledError } from "./cancel";
import type { ArtifactResult, GenerateOptions } from "./gemini";
import { JobError, UNSUPPORTED_PAGE_MESSAGE, errorState, toErrorState } from "./jobError";
import { createRenderSession } from "./renderSession";

/** 閉じたタブとして覚えておく数の上限（古いものから忘れる）。 */
export const MAX_REMOVED_TABS = 1000;

/** 処理が外の世界に頼るもの。実際の実装は jobs.ts（chrome.* を使う）、テストでは偽物。 */
export interface JobDeps {
  /** local・session のアクセス制限の成功を待つ。失敗・API 非対応なら投げる。 */
  readonly ensureStorageAccess: () => Promise<void>;
  /** 処理状態（storage.session）の読み書き。破損していれば、待機を返す。 */
  readonly getJobState: (tabId: number) => Promise<JobState>;
  readonly setJobState: (tabId: number, state: JobState) => Promise<void>;
  /** 遷移判定用の URL（クエリを保ち、# 以降だけ除く）。送信用の URL と分け、サービスワーカー再起動後も使う。 */
  readonly loadPageUrl: (tabId: number) => Promise<string | undefined>;
  readonly savePageUrl: (tabId: number, url: string) => Promise<void>;
  readonly removePageUrl: (tabId: number) => Promise<void>;
  readonly hasConsent: () => Promise<boolean>;
  readonly getApiKey: () => Promise<string | null>;
  readonly getModel: () => Promise<string>;
  /** タブの URL。タブがなければ（閉じた・取れない）undefined。 */
  readonly getTabUrl: (tabId: number) => Promise<string | undefined>;
  /** コンテンツスクリプトを注入する。注入できないページ（chrome:// など）では投げる。 */
  readonly injectContentScript: (tabId: number) => Promise<void>;
  /** コンテンツスクリプトへ依頼を送り、応答の形を確かめて返す。送れないときは投げる。 */
  readonly sendToTab: (tabId: number, request: ContentRequest) => Promise<ContentResponse>;
  readonly generateArtifact: (options: GenerateOptions) => Promise<ArtifactResult>;
  /** 1 回の処理の識別子（予測できない値）。 */
  readonly createStreamId: (tabId: number) => string;
  readonly now: () => number;
}

export interface JobCoordinator {
  readonly startJob: (tabId: number) => Promise<JobState>;
  /** 実行中の処理があれば、通信を打ち切り、次の段階に進まないようにする（状態は書かない）。 */
  readonly abortRunningJob: (tabId: number) => void;
  readonly cancelJob: (tabId: number) => Promise<JobState>;
  /** ポップアップの GET_STATE。止まった旧サービスワーカーが残した「処理中」は、待機に戻して返す（#90）。 */
  readonly getState: (tabId: number) => Promise<JobState>;
  readonly restoreJob: (tabId: number) => Promise<JobState>;
  readonly handleOverlayClosed: (tabId: number, streamId?: string) => Promise<void>;
  readonly handleTabRemoved: (tabId: number) => Promise<void>;
  readonly handleTabUpdated: (tabId: number, changeInfo: { status?: string; url?: string }) => Promise<void>;
}

// 重ねた表示をどう出したか。失敗・中止のとき、取り除く必要があるかの判断に使う。
//  - none: まだ出していない
//  - stream: 逐次の表示（RENDER_START を送り始めた）
//  - bulk: 一括の表示（RENDER を送り始めた）
type RenderMode = "none" | "stream" | "bulk";

// 実行中の処理（タブごと）。「中止」で、Gemini への通信の打ち切りと、各段階の境目での停止に使う。
// サービスワーカーが再起動すると失われるが、そのときは処理自体も止まっているので問題ない。
interface RunningJob {
  cancelled: boolean;
  controller: AbortController;
  revision: number;
  streamId: string;
  render: RenderMode;
  enteredStage: boolean;
  // content.js を注入し終えた（読み込み完了時の生存確認を、注入の前には行わない）
  injected: boolean;
  initPromise?: Promise<JobState>;
}

type Prerequisites =
  | { ok: true; apiKey: string }
  // persist: state を状態として保存するか。false なら、前回の状態を消して（待機に戻して）、応答でだけ返す。
  | { ok: false; state: JobState; persist: boolean };

// 遷移判定専用。クエリの違いも別ページとして扱うため、sanitizeUrlForPrompt は使わない。
function stripHash(url: string): string {
  const index = url.indexOf("#");
  return index >= 0 ? url.slice(0, index) : url;
}

/** 重ねた表示がページに出ているかもしれない状態か（生成・表示の段階の「処理中」）。 */
function mayHaveOverlay(state: JobState): boolean {
  return state.status === "loading" && (state.stage === "generate" || state.stage === "render");
}

export function createJobCoordinator(deps: JobDeps): JobCoordinator {
  const runningJobs = new Map<number, RunningJob>();
  // タブごとに最後に開始された処理（古い処理が catch で後続処理のオーバーレイを誤って RESTORE しないため）
  const latestJobs = new Map<number, RunningJob>();
  // タブごとの状態世代番号（古い処理・遅れた通知が、後から始まった処理の状態を上書きしないため）
  const revisions = new Map<number, number>();
  // 閉じられたタブの ID（閉じた後に遅れて完了した処理が storage.session に孤立キーを再生成しないため）
  const removedTabs = new Set<number>();
  // このサービスワーカー内で直前に打ち切られたタブ（cancelJob の削除完了前に再実行されたとき、残り状態への RESTORE を重ねないため）
  const abortedTabs = new Set<number>();
  // SPA 遷移で同一ページ内ハッシュ変化・リロード・別 URL 遷移を見分けるための直近の生 URL
  const tabUrls = new Map<number, string>();
  // タブごとの storage.session 読み書きを直列化するキュー
  const stateChains = new Map<number, Promise<void>>();

  // ---------- コンテンツスクリプトとのやりとり ----------

  async function injectContentScript(tabId: number): Promise<void> {
    try {
      await deps.injectContentScript(tabId);
    } catch {
      throw new JobError("UNSUPPORTED_PAGE", UNSUPPORTED_PAGE_MESSAGE);
    }
  }

  async function extractFromTab(tabId: number): Promise<ExtractedPage> {
    let response: ContentResponse;
    try {
      response = await deps.sendToTab(tabId, { type: "EXTRACT" });
    } catch {
      throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
    }
    if (!isExtractResponse(response)) {
      throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
    }
    // コンテンツスクリプトの応答も、信用しきらない。送る前に、タイトル・URL・本文の大きさを整えて、URL が対象のページかを確かめる
    // （ユーザー情報・クエリ・フラグメントの除去、長さの上限、http・https 以外や、Chrome ウェブストアの URL の拒否）。
    const page = sanitizePage(response.page);
    if (!isSupportedUrl(page.url)) {
      throw new JobError("UNSUPPORTED_PAGE", UNSUPPORTED_PAGE_MESSAGE);
    }
    if (page.text.length < MIN_PAGE_CHARS) {
      throw new JobError("EMPTY_PAGE", "図解できるだけの本文が見つかりませんでした。");
    }
    return page;
  }

  // 表示の依頼を送る。送れない・表示に失敗した場合は RENDER_FAILED。
  async function sendRender(tabId: number, request: ContentRequest): Promise<{ closed: boolean }> {
    let response: ContentResponse;
    try {
      response = await deps.sendToTab(tabId, request);
    } catch {
      throw new JobError("RENDER_FAILED", "ページへの表示に失敗しました。ページが移動した可能性があります。");
    }
    if (!response.ok) {
      throw new JobError("RENDER_FAILED", `ページへの表示に失敗しました（${response.message}）。`);
    }
    return { closed: "closed" in response && response.closed === true };
  }

  // ---------- 世代番号・直列キュー ----------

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

  // ---------- 状態の書き込み（世代で守る） ----------

  /** この処理が、まだ現行か（中止・タブ閉鎖・新しい処理への置き換えが起きていない）。 */
  function isCurrentJob(tabId: number, job: RunningJob): boolean {
    return (
      !job.cancelled &&
      !removedTabs.has(tabId) &&
      runningJobs.get(tabId) === job &&
      revisions.get(tabId) === job.revision
    );
  }

  /** 処理自身の状態の書き込み。書く直前に、まだ現行のときだけ書く（古い処理が、新しい処理の状態を上書きしない）。 */
  function writeStateIfCurrent(tabId: number, job: RunningJob, state: JobState): Promise<void> {
    return enqueueStateOp(tabId, async () => {
      if (!isCurrentJob(tabId, job)) return;
      await deps.setJobState(tabId, state);
    });
  }

  /**
   * 実行中の処理を打ち切り、世代番号を進める（状態は書かない）。戻り値の世代番号を resetIfCurrent に渡す。
   * 同期的に行うので、呼んだ直後に、cancelled = true と abort() が効いている。
   */
  function interruptJob(tabId: number): number {
    const revision = nextRevision(tabId);
    abortRunningJob(tabId);
    return revision;
  }

  /** 世代番号が、interruptJob で得たまま（後から別の処理が始まっていない）のときだけ、状態を「待機」に戻す。 */
  function resetIfCurrent(tabId: number, revision: number): Promise<void> {
    return enqueueStateOp(tabId, async () => {
      if (removedTabs.has(tabId) || revisions.get(tabId) !== revision) return;
      await deps.setJobState(tabId, idleState());
    });
  }

  // ---------- 開始・中止・解除 ----------

  async function startJob(tabId: number): Promise<JobState> {
    // 処理中なら二重に始めない（中止済みのものは数えない）。
    // 1 つ目がまだ序盤の前提確認中（loading を書く前）なら、最初の状態が確定するのを待って返す。
    const running = runningJobs.get(tabId);
    if (running && !running.cancelled) {
      if (running.initPromise) return running.initPromise;
      return enqueueStateOp(tabId, () => deps.getJobState(tabId));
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
      streamId: deps.createStreamId(tabId),
      render: "none",
      enteredStage: false,
      injected: false,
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
        resolveInit(idleState());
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
  function abortRunningJob(tabId: number): void {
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
  async function cancelJob(tabId: number): Promise<JobState> {
    // このサービスワーカーが実行中の処理を持たないのに、状態が「処理中」なら、止まった旧サービスワーカーの孤立状態。
    // 逐次の表示の途中で止まっていると、書きかけの表示がページに残っているので、取り除く。
    const hadRunning = runningJobs.has(tabId);
    const rev = interruptJob(tabId);
    let orphanOverlay = false;
    let result: JobState = idleState();
    await enqueueStateOp(tabId, async () => {
      if (removedTabs.has(tabId)) return;
      // 直後に新しい startJob が始まり、すでに段階を進めて状態を書いていたら上書きしない
      // （まだ段階に入っていない新しい処理の「待機」への巻き戻しは、前の処理の残り状態を消すために行う）。
      const active = runningJobs.get(tabId);
      if (revisions.get(tabId) !== rev && (!active || active.enteredStage)) return;
      if (!hadRunning) {
        const stored = await deps.getJobState(tabId);
        // 処理が done まで終わった後に「中止」が届いた（ポップアップの表示が、まだ「生成中」だった）。
        // 中止するものはないので、状態も表示もそのまま残し、done を返す（ポップアップは「元の表示に戻す」を出す）。
        // 以前は、待機だけを書き、図解がページに残ったまま「元のページは変更されていません」と出ていた（#91）。
        // 実行中の処理が done を書いた直後（runningJobs から消える前）なら、その処理が中止に気づいて表示を取り除くので、ここには来ない。
        if (stored.status === "done") {
          result = stored;
          return;
        }
        orphanOverlay = mayHaveOverlay(stored);
      }
      await deps.setJobState(tabId, idleState());
    });
    if (orphanOverlay && revisions.get(tabId) === rev && !removedTabs.has(tabId)) {
      await deps.sendToTab(tabId, { type: "RESTORE", immediate: true }).catch(() => undefined);
    }
    return result;
  }

  /**
   * 処理状態の読み出し（ポップアップの GET_STATE）。
   * 保存された状態が「処理中」なのに、このサービスワーカーが実行中の処理を持たないなら、止まった旧サービスワーカーの
   * 孤立状態（処理は、もう進まない）。そのまま返すと、ポップアップが「生成中」と増え続ける秒数を出し続けるので、
   * 待機に戻して返し、書きかけの表示がページに残っていれば取り除く（cancelJob の孤立状態の片付けと同じ。#90）。
   * 実行中の処理は、startJob が非同期の処理の前に runningJobs へ登録するので、メモリ上の情報で正確に分かる（時間の目安は使わない）。
   */
  async function getState(tabId: number): Promise<JobState> {
    const rev = revisions.get(tabId);
    let orphanOverlay = false;
    const state = await enqueueStateOp(tabId, async (): Promise<JobState> => {
      const stored = await deps.getJobState(tabId);
      if (stored.status !== "loading" || runningJobs.has(tabId)) return stored;
      // 読んでいる間に、別の解除・新しい処理が起きていたら、それに任せる（状態を書かない）。
      if (removedTabs.has(tabId) || revisions.get(tabId) !== rev) return stored;
      orphanOverlay = mayHaveOverlay(stored);
      await deps.setJobState(tabId, idleState());
      return idleState();
    });
    if (orphanOverlay && revisions.get(tabId) === rev && !removedTabs.has(tabId)) {
      await deps.sendToTab(tabId, { type: "RESTORE", immediate: true }).catch(() => undefined);
    }
    return state;
  }

  // ---------- 処理の本体 ----------

  /**
   * 前提条件（同意・API キー・対応するページ）の確認。満たさないときは、その状態を返す。
   * 同意・API キーが足りないときは、状態として保存せず（ポップアップが、同意画面・設定画面へ誘導する）、
   * 対応しないページのときは、エラーとして保存する。
   */
  async function checkPrerequisites(tabId: number, ensureActive: () => void): Promise<Prerequisites> {
    await deps.ensureStorageAccess();
    ensureActive();
    const consented = await deps.hasConsent();
    ensureActive();
    if (!consented) {
      return {
        ok: false,
        persist: false,
        state: errorState("NO_CONSENT", "ページ内容を Gemini API へ送信することへの同意が必要です。"),
      };
    }

    const apiKey = await deps.getApiKey();
    ensureActive();
    if (!apiKey) {
      return { ok: false, persist: false, state: errorState("NO_API_KEY", "Gemini API キーが設定されていません。") };
    }

    const tabUrl = await deps.getTabUrl(tabId);
    ensureActive();
    if (tabUrl) tabUrls.set(tabId, tabUrl);
    if (!isSupportedUrl(tabUrl)) {
      return {
        ok: false,
        persist: true,
        state: errorState("UNSUPPORTED_PAGE", UNSUPPORTED_PAGE_MESSAGE),
      };
    }
    return { ok: true, apiKey };
  }

  async function runJob(
    tabId: number,
    job: RunningJob,
    wasAborted: boolean,
    onInitialized: (state: JobState) => void,
  ): Promise<JobState> {
    // 中止・タブ閉鎖・新しい処理への置き換えが起きていたら、次の段階に進まない。
    const ensureActive = (): void => {
      if (!isCurrentJob(tabId, job)) throw new JobCancelledError();
    };
    const writeState = async (state: JobState): Promise<void> => {
      ensureActive();
      await writeStateIfCurrent(tabId, job, state);
      ensureActive();
    };

    const stream = createRenderSession({
      streamId: job.streamId,
      send: (request) => sendRender(tabId, request),
      isCancelled: () => job.cancelled,
      onStarted: () => {
        job.render = "stream";
      },
    });

    // 前提条件で確かめた API キー（エラーのメッセージから伏せるために、catch でも使う）
    let apiKey: string | null = null;

    try {
      const current = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
      ensureActive();
      // startJob が、このサービスワーカーで実行中の処理を弾いているので、ここで状態が「処理中」なら、
      // サービスワーカーが途中で止まって残った孤立状態（生きている処理の状態ではない）。待たずに、新しく始める。
      // 書きかけの表示がページに残っているかもしれないので、取り除く。直前に中止した処理の残り状態（wasAborted）は、
      // 中止した処理自身が片付けるので、何もしない。
      if (!wasAborted && mayHaveOverlay(current)) {
        await deps.sendToTab(tabId, { type: "RESTORE", immediate: true }).catch(() => undefined);
        ensureActive();
      }

      const prerequisites = await checkPrerequisites(tabId, ensureActive);
      if (!prerequisites.ok) {
        await writeState(prerequisites.persist ? prerequisites.state : idleState());
        onInitialized(prerequisites.state);
        return prerequisites.state;
      }
      apiKey = prerequisites.apiKey;

      // 段階ごとに状態を更新する（ポップアップの円形プログレスバーが、これを購読して進み具合を示す）。
      const startedAt = deps.now();
      const enter = async (stage: LoadingStage): Promise<JobState> => {
        const next = loadingState(stage, startedAt);
        job.enteredStage = true;
        await writeState(next);
        return next;
      };

      const prepareState = await enter("prepare");
      onInitialized(prepareState);
      await injectContentScript(tabId);
      job.injected = true;
      await enter("extract");
      const page = await extractFromTab(tabId);
      ensureActive();
      const model = await deps.getModel();
      ensureActive();
      await enter("generate");
      const result = await deps.generateArtifact({
        apiKey: prerequisites.apiKey,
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
        job.render = "bulk";
        await sendRender(tabId, { type: "RENDER", html: result.html, streamId: job.streamId });
      }
      ensureActive();

      const done: JobState = { status: "done", streamId: job.streamId };
      const pageUrl = tabUrls.get(tabId);
      if (pageUrl !== undefined) {
        // 表示したページの URL を、done より先に保存する（done が見えたとき、必ず URL もある）。
        await enqueueStateOp(tabId, async () => {
          if (!isCurrentJob(tabId, job)) return;
          await deps.savePageUrl(tabId, stripHash(pageUrl));
        });
      }
      await writeState(done);
      return done;
    } catch (error) {
      // 重ねた表示が出ていれば、自分の表示だけを取り除く。
      // 後続の新しい処理がすでに始まっている場合は、逐次の表示だったときだけ送る（streamId で自分の表示に限定する）。
      const restore = async (): Promise<void> => {
        stream.abort();
        const shouldSend = (): boolean =>
          !removedTabs.has(tabId) &&
          job.render !== "none" &&
          (latestJobs.get(tabId) === job || job.render === "stream");
        // すでに RENDER_START が送信中（viewer の準備待ち）なら、先に RESTORE を送って待機を即座に中断させる。
        if (shouldSend()) {
          await deps.sendToTab(tabId, { type: "RESTORE", streamId: job.streamId }).catch(() => undefined);
        }
        await stream.flush();
        // 進行中の送信が終わった後に表示が残っている場合も、確実に取り除く（RESTORE は冪等）。
        if (shouldSend()) {
          await deps.sendToTab(tabId, { type: "RESTORE", streamId: job.streamId }).catch(() => undefined);
        }
      };
      if (error instanceof JobCancelledError || !isCurrentJob(tabId, job)) {
        // 状態は解除・リセット側が更新しているので、古い処理自身は書かない。
        await restore();
        return idleState();
      }
      // 失敗しても、元のページを壊さない。生成の途中から重ねていた表示は、取り除く。
      await restore();
      const state = toErrorState(error, apiKey ? [apiKey] : []);
      await writeStateIfCurrent(tabId, job, state);
      if (!isCurrentJob(tabId, job)) return idleState();
      onInitialized(state);
      return state;
    }
  }

  async function restoreJob(tabId: number): Promise<JobState> {
    const rev = interruptJob(tabId);
    // コンテンツスクリプトがいない（ページが移動した等）場合も、状態は元に戻す。
    await deps.sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
    await resetIfCurrent(tabId, rev);
    return idleState();
  }

  /** ページ上の「元の表示に戻す」ボタンから通知されたとき。新しい処理の状態は壊さない。 */
  async function handleOverlayClosed(tabId: number, streamId?: string): Promise<void> {
    const running = runningJobs.get(tabId);
    if (running && !running.cancelled) {
      const matchesRunning = streamId !== undefined ? running.streamId === streamId : running.render !== "none";
      if (!matchesRunning) return;
    } else {
      // 完了後も識別子を照合する。保存した done を使うので、サービスワーカーの再起動後も有効。
      const revision = revisions.get(tabId);
      const state = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
      // 読み込み中に別の処理・解除が始まったなら、その状態には触れない。
      if (revisions.get(tabId) !== revision) return;
      if (state.status === "done" && state.streamId !== undefined && state.streamId !== streamId) return;
    }
    await resetIfCurrent(tabId, interruptJob(tabId));
  }

  /** タブが閉じられたとき。実行中の処理を打ち切り、storage.session に孤立データが残らないようにする。 */
  async function handleTabRemoved(tabId: number): Promise<void> {
    rememberRemovedTab(tabId);
    abortRunningJob(tabId);
    await enqueueStateOp(tabId, async () => {
      await deps.setJobState(tabId, idleState());
      await deps.removePageUrl(tabId);
    });
  }

  // ---------- タブの遷移・読み込み ----------

  /**
   * 表示中のページの URL（# 以前）。メモリの tabUrls を優先し、サービスワーカーの再起動で失われていれば、
   * 状態が done のときに限り、保存しておいた URL を使う。
   */
  async function knownPageUrl(tabId: number): Promise<string | undefined> {
    const inMemory = tabUrls.get(tabId);
    if (inMemory !== undefined) return inMemory;
    if (runningJobs.has(tabId)) return undefined;
    const state = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
    if (state.status !== "done") return undefined;
    return enqueueStateOp(tabId, () => deps.loadPageUrl(tabId));
  }

  /**
   * タブの URL 変化・読み込みの通知（tabs.onUpdated）。
   *
   * Chromium は、同一文書内の移動（#hash・pushState・replaceState）でも status: "loading" を付けて通知する。
   * さらに、同じ URL への pushState / replaceState は url を含まず、リロードと同じ {status: "loading"} になる
   * （実際の Chromium で確認）。そのため status では、読み込み直しかどうかを判断できない。
   *  - url を含み、# 以前が変わった: 別のページへの移動。処理を打ち切り、重ねた表示を取り除いて、待機に戻す。
   *  - url を含み、# 以前が同じ: 同一ページ内の移動とみなし、維持する。
   *  - url を含まない loading: 重ねた表示がありうる状態（done・注入後の処理中）は、この時点では判断せず、
   *    complete のときに、文書が生きているか確かめる。エラーの状態は、従来どおり、ここで待機に戻す。
   */
  async function handleTabUpdated(tabId: number, changeInfo: { status?: string; url?: string }): Promise<void> {
    if (changeInfo.url !== undefined) {
      const prevRaw = await knownPageUrl(tabId);
      tabUrls.set(tabId, changeInfo.url);

      // # 以前が同じなら、同一ページ内の移動なので、状態もオーバーレイも維持する。
      // （# を外す移動などで、実際には読み込み直していた場合は、complete のときの生存確認で拾う。）
      if (prevRaw !== undefined && stripHash(prevRaw) === stripHash(changeInfo.url)) return;

      // 前回の URL が分からず（サービスワーカーの再起動後など）、状態もないなら、取り除くものはない。
      if (prevRaw === undefined && !runningJobs.has(tabId)) {
        const state = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
        if (state.status === "idle") return;
      }

      const prevStreamId = latestJobs.get(tabId)?.streamId;
      const rev = interruptJob(tabId);
      // SPA 遷移ではドキュメントが破棄されないため、残っている旧ページのオーバーレイも即座に取り除く。
      await deps
        .sendToTab(tabId, {
          type: "RESTORE",
          ...(prevStreamId !== undefined ? { streamId: prevStreamId } : {}),
          immediate: true,
        })
        .catch(() => undefined);
      await resetIfCurrent(tabId, rev);
      return;
    }

    if (changeInfo.status === "loading") {
      // エラーの状態には、守る表示がない。読み込み直しかもしれないので、従来どおり待機に戻す。
      if (runningJobs.has(tabId)) return;
      const state = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
      if (state.status === "error") await resetIfCurrent(tabId, interruptJob(tabId));
      return;
    }
    if (changeInfo.status === "complete") await verifyDocumentAlive(tabId);
  }

  /**
   * 読み込みの完了（complete）で、注入した content.js が、まだ同じ文書で生きているかを確かめる。
   * 応答がなければ、文書が読み込み直された（リロード・同じ URL への移動など）ので、処理を打ち切り、待機に戻す
   * （重ねた表示は、文書と一緒に消えている）。応答があれば、同一文書内の移動なので、何もしない。
   */
  async function verifyDocumentAlive(tabId: number): Promise<void> {
    const running = runningJobs.get(tabId);
    if (running && !running.cancelled) {
      // 注入の前なら、確かめるものがない（これから、読み込み後の文書に注入される）。
      if (!running.injected) return;
    } else {
      // content.js を注入したはずの状態だけを確かめる（注入していない状態では、応答がないのが当然で、判断に使えない。
      // 例: 対象外のページのエラーの後に、そのページの読み込みが終わる）。
      const state = await enqueueStateOp(tabId, () => deps.getJobState(tabId));
      const injected = state.status === "done" || (state.status === "loading" && state.stage !== "prepare");
      if (!injected) return;
    }
    const before = revisions.get(tabId);
    const alive = await deps.sendToTab(tabId, { type: "PING" }).then(
      () => true,
      () => false,
    );
    // 確かめている間に、新しい処理が始まった・別の解除が行われたなら、それに任せる。
    if (alive || revisions.get(tabId) !== before) return;
    await resetIfCurrent(tabId, interruptJob(tabId));
  }

  return {
    startJob,
    abortRunningJob,
    cancelJob,
    getState,
    restoreJob,
    handleOverlayClosed,
    handleTabRemoved,
    handleTabUpdated,
  };
}
