// 「ページを図解する」1回分の処理の制御（本体）。
// 同意・API キーの確認 → 本文抽出 → Gemini → 上書き表示、の順に進める。
// どの段階で失敗しても、元のページ表示は残す（失敗したら、重ねた表示を取り除いて元に戻す）。
//
// 責務は 3 つのモジュールに分けてある（#120）:
//   - tabStateStore.ts: タブごとの実行中の処理・世代番号・直列キュー（状態の書き込みを、世代で守る）
//   - tabLifecycle.ts: タブの遷移・読み込み・閉鎖と、表示中のページの URL
//   - このファイル: 処理の流れ（開始・前提の確認・段階・中止・解除）の組み立て
// 「待機」に戻す経路（cancelJob・restoreJob・handleOverlayClosed・タブの遷移/クローズ）は interruptJob と
// resetIfCurrent を使い、処理自身の書き込みは writeStateIfCurrent を使う（後から始まった新しい処理の状態を上書きしない）。
//
// どのモジュールも chrome.* にも、モジュールの外の状態にも触れない（#51）。保存・タブ・通信・生成は deps で受け取り、
// 実行中の処理などの状態は、createJobCoordinator の中（クロージャ）に持つ。そのため、テストでは、独立した
// インスタンスを、偽の deps で作って、境界条件（競合・中止・タブの閉鎖・サービスワーカーの再起動後）を確かめられる
// （jobCoordinator.test.ts）。実際の chrome.* との結線は jobs.ts。時刻も deps.now だけから読む（#120）。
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
import { createTabLifecycle, stripHash } from "./tabLifecycle";
import { type RunningJob, createTabStateStore } from "./tabStateStore";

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
  readonly cancelJob: (tabId: number) => Promise<JobState>;
  /** ポップアップの GET_STATE。止まった旧サービスワーカーが残した「処理中」は、待機に戻して返す（#90）。 */
  readonly getState: (tabId: number) => Promise<JobState>;
  readonly restoreJob: (tabId: number) => Promise<JobState>;
  readonly handleOverlayClosed: (tabId: number, streamId?: string) => Promise<void>;
  readonly handleTabRemoved: (tabId: number) => Promise<void>;
  readonly handleTabUpdated: (tabId: number, changeInfo: { status?: string; url?: string }) => Promise<void>;
}

type Prerequisites =
  | { ok: true; apiKey: string }
  // persist: state を状態として保存するか。false なら、前回の状態を消して（待機に戻して）、応答でだけ返す。
  | { ok: false; state: JobState; persist: boolean };

/** 重ねた表示がページに出ているかもしれない状態か（生成・表示の段階の「処理中」）。 */
function mayHaveOverlay(state: JobState): boolean {
  return state.status === "loading" && (state.stage === "generate" || state.stage === "render");
}

export function createJobCoordinator(deps: JobDeps): JobCoordinator {
  // 世代を確認した後、同じタブのキュー内で URL の削除まで待つ（#225）。
  // 処理中は最初の prepare で前回の URL を消し、done の直前に保存した URL は残す。
  async function writeStateAndClearOldUrl(tabId: number, state: JobState): Promise<void> {
    await deps.setJobState(tabId, state);
    if (state.status === "idle" || state.status === "error" || (state.status === "loading" && state.stage === "prepare")) {
      await deps.removePageUrl(tabId);
    }
  }

  const store = createTabStateStore(writeStateAndClearOldUrl);
  const lifecycle = createTabLifecycle(store, deps);
  const { enqueue, interruptJob, resetIfCurrent } = store;

  /**
   * 止まった旧サービスワーカーが残した、書きかけの表示を取り除く（RESTORE の immediate）。
   * cancelJob・getState では、同じタブのキュー内で待機状態を書く前に送る。
   * 再実行が割り込んでも、runJob が待機状態を読む前に片付けが終わる（#228）。
   */
  async function clearOrphanOverlay(tabId: number): Promise<void> {
    await deps.sendToTab(tabId, { type: "RESTORE", immediate: true }).catch(() => undefined);
  }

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

  // ---------- 開始・中止・解除 ----------

  async function startJob(tabId: number): Promise<JobState> {
    // 処理中なら二重に始めない（中止済みのものは数えない）。
    // 1 つ目がまだ序盤の前提確認中（loading を書く前）なら、最初の状態が確定するのを待って返す。
    const running = store.running(tabId);
    if (running && !running.cancelled) {
      if (running.initPromise) return running.initPromise;
      return enqueue(tabId, () => deps.getJobState(tabId));
    }

    store.reopen(tabId);
    const wasAborted = store.takeAborted(tabId);
    const revision = store.nextRevision(tabId);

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
    store.register(tabId, job);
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
      store.unregister(tabId, job);
    }
  }

  /**
   * 「中止」: Gemini への通信を打ち切り、状態を「待機」に戻す。元のページには何もしない。
   * 通信中でない段階（本文の抽出など）は打ち切れないので、実行中の処理が次の段階に進む前に止まる。
   */
  async function cancelJob(tabId: number): Promise<JobState> {
    if (store.isRemoved(tabId)) return idleState();
    // このサービスワーカーが実行中の処理を持たないのに、状態が「処理中」なら、止まった旧サービスワーカーの孤立状態。
    // 逐次の表示の途中で止まっていると、書きかけの表示がページに残っているので、取り除く。
    const hadRunning = store.running(tabId) !== undefined;
    const rev = interruptJob(tabId);
    let result: JobState = idleState();
    await enqueue(tabId, async () => {
      if (store.isRemoved(tabId)) return;
      // 直後に新しい startJob が始まり、すでに段階を進めて状態を書いていたら上書きしない
      // （まだ段階に入っていない新しい処理の「待機」への巻き戻しは、前の処理の残り状態を消すために行う）。
      const active = store.running(tabId);
      if (store.revision(tabId) !== rev && (!active || active.enteredStage)) return;
      if (!hadRunning) {
        const stored = await deps.getJobState(tabId);
        if (store.isRemoved(tabId)) return;
        // 処理が done まで終わった後に「中止」が届いた（ポップアップの表示が、まだ「生成中」だった）。
        // 中止するものはないので、状態も表示もそのまま残し、done を返す（ポップアップは「元の表示に戻す」を出す）。
        // 以前は、待機だけを書き、図解がページに残ったまま「元のページは変更されていません」と出ていた（#91）。
        // 実行中の処理が done を書いた直後（実行中の処理の記録から消える前）なら、その処理が中止に気づいて表示を取り除くので、ここには来ない。
        if (stored.status === "done") {
          result = stored;
          return;
        }
        if (mayHaveOverlay(stored)) await clearOrphanOverlay(tabId);
      }
      await writeStateAndClearOldUrl(tabId, idleState());
    });
    return result;
  }

  /**
   * 処理状態の読み出し（ポップアップの GET_STATE）。
   * 保存された状態が「処理中」なのに、このサービスワーカーが実行中の処理を持たないなら、止まった旧サービスワーカーの
   * 孤立状態（処理は、もう進まない）。そのまま返すと、ポップアップが「生成中」と増え続ける秒数を出し続けるので、
   * 待機に戻して返し、書きかけの表示がページに残っていれば取り除く（cancelJob の孤立状態の片付けと同じ。#90）。
   * 実行中の処理は、startJob が非同期の処理の前に、実行中の処理として登録するので、メモリ上の情報で正確に分かる（時間の目安は使わない）。
   */
  async function getState(tabId: number): Promise<JobState> {
    const rev = store.revision(tabId);
    return enqueue(tabId, async (): Promise<JobState> => {
      const stored = await deps.getJobState(tabId);
      if (stored.status !== "loading" || store.running(tabId)) return stored;
      // 読んでいる間に、別の解除・新しい処理が起きていたら、それに任せる（状態を書かない）。
      if (!store.isUnchanged(tabId, rev)) return stored;
      if (mayHaveOverlay(stored)) await clearOrphanOverlay(tabId);
      await writeStateAndClearOldUrl(tabId, idleState());
      return idleState();
    });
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
    if (tabUrl) lifecycle.rememberUrl(tabId, tabUrl);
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
      if (!store.isCurrentJob(tabId, job)) throw new JobCancelledError();
    };
    const writeState = async (state: JobState): Promise<void> => {
      ensureActive();
      await store.writeStateIfCurrent(tabId, job, state);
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
      // 初回は、設定の読み込み中に届く遷移通知と比較できるよう開始時点で URL を問い合わせる。
      const needsUrl = lifecycle.urlOf(tabId) === undefined;
      const [current, initialUrl] = await Promise.all([
        enqueue(tabId, () => deps.getJobState(tabId)),
        needsUrl ? deps.getTabUrl(tabId) : undefined,
      ]);
      ensureActive();
      // startJob が、このサービスワーカーで実行中の処理を弾いているので、ここで状態が「処理中」なら、
      // サービスワーカーが途中で止まって残った孤立状態（生きている処理の状態ではない）。待たずに、新しく始める。
      // 書きかけの表示がページに残っているかもしれないので、取り除く。直前に中止した処理の残り状態（wasAborted）は、
      // 中止した処理自身が片付けるので、何もしない。
      if (!wasAborted && mayHaveOverlay(current)) {
        await clearOrphanOverlay(tabId);
        ensureActive();
      }

      if (needsUrl) {
        const notified = lifecycle.urlOf(tabId);
        if (notified !== undefined && (!initialUrl || stripHash(initialUrl) !== stripHash(notified))) {
          await writeState(idleState());
          return idleState();
        }
        if (initialUrl && notified === undefined) lifecycle.rememberUrl(tabId, initialUrl);
      }
      const prerequisites = await checkPrerequisites(tabId, ensureActive);
      if (!prerequisites.ok) {
        await writeState(prerequisites.persist ? prerequisites.state : idleState());
        onInitialized(prerequisites.state);
        return prerequisites.state;
      }
      apiKey = prerequisites.apiKey;

      // 段階ごとに状態を更新する（ポップアップの円形プログレスバーが、これを購読して進み具合を示す）。
      // 時刻は deps.now だけから読む（#120。以前は、段階の開始時刻だけが Date.now() だった）。
      const startedAt = deps.now();
      const enter = async (stage: LoadingStage): Promise<JobState> => {
        const next = loadingState(stage, startedAt, deps.now());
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
      const pageUrl = lifecycle.urlOf(tabId);
      if (pageUrl !== undefined) {
        // 表示したページの URL を、done より先に保存する（done が見えたとき、必ず URL もある）。
        await enqueue(tabId, async () => {
          if (!store.isCurrentJob(tabId, job)) return;
          await deps.savePageUrl(tabId, stripHash(pageUrl));
        });
      }
      await writeState(done);
      return done;
    } catch (error) {
      // 重ねた表示が出ていれば、逐次・一括を問わず streamId つきの RESTORE で自分の表示だけを取り除く
      // （後続の新しい処理がすでに始まっていても、streamId が一致する自分の表示だけを対象にするため壊さない。#110）。
      const restore = async (): Promise<void> => {
        stream.abort();
        const shouldSend = (): boolean => !store.isRemoved(tabId) && job.render !== "none";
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
      if (error instanceof JobCancelledError || !store.isCurrentJob(tabId, job)) {
        await restore();
        // 状態は、ふつうは解除・リセット側が更新している。表示の closed の応答だけで終了に気づいた（OVERLAY_CLOSED が
        // 届かなかった）ときは、この処理がまだ現行なので、自分で待機に戻す（#327）。現行でなければ、何も書かない。
        await store.writeStateIfCurrent(tabId, job, idleState());
        return idleState();
      }
      // 失敗しても、元のページを壊さない。生成の途中から重ねていた表示は、取り除く。
      await restore();
      const state = toErrorState(error, apiKey ? [apiKey] : []);
      await store.writeStateIfCurrent(tabId, job, state);
      if (!store.isCurrentJob(tabId, job)) return idleState();
      onInitialized(state);
      return state;
    }
  }

  async function restoreJob(tabId: number): Promise<JobState> {
    if (store.isRemoved(tabId)) return idleState();
    const rev = interruptJob(tabId);
    // コンテンツスクリプトがいない（ページが移動した等）場合も、状態は元に戻す。
    await deps.sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
    await resetIfCurrent(tabId, rev);
    return idleState();
  }

  /** ページ上の「元の表示に戻す」ボタンから通知されたとき。新しい処理の状態は壊さない。 */
  async function handleOverlayClosed(tabId: number, streamId?: string): Promise<void> {
    if (store.isRemoved(tabId)) return;
    const running = store.running(tabId);
    if (running && !running.cancelled) {
      const matchesRunning = streamId !== undefined ? running.streamId === streamId : running.render !== "none";
      if (!matchesRunning) return;
    } else {
      // 完了後も識別子を照合する。保存した done を使うので、サービスワーカーの再起動後も有効。
      const revision = store.revision(tabId);
      const state = await enqueue(tabId, () => deps.getJobState(tabId));
      // 読み込み中に別の処理・解除が始まったなら、その状態には触れない。
      if (!store.isUnchanged(tabId, revision)) return;
      // 待機に戻すのは、閉じた表示に対応しうる状態だけ: 完了（識別子が一致。識別子のない旧版の状態を含む）か、
      // 書きかけの表示がありうる段階の孤立した「処理中」。エラーなどは、遅れて届いた通知で消さない（#112）。
      const closable =
        state.status === "done"
          ? state.streamId === undefined || state.streamId === streamId
          : mayHaveOverlay(state);
      if (!closable) return;
    }
    await resetIfCurrent(tabId, interruptJob(tabId));
  }

  return {
    startJob,
    cancelJob,
    getState,
    restoreJob,
    handleOverlayClosed,
    handleTabRemoved: lifecycle.handleTabRemoved,
    handleTabUpdated: lifecycle.handleTabUpdated,
  };
}
