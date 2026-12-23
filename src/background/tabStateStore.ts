// タブごとの処理の記録・世代番号・直列キュー（#120。jobCoordinator.ts から分けた）。
// chrome.* にも、モジュールの外の状態にも触れない。状態の保存は、渡された setJobState だけで行う。
//
// 状態の書き込みは、タブごとの世代番号（revisions）と直列キュー（stateChains）で守る。
// 「待機」に戻す経路（cancelJob・restoreJob・handleOverlayClosed・タブの遷移/クローズ）は interruptJob と
// resetIfCurrent を使い、処理自身の書き込みは writeStateIfCurrent を使う（後から始まった新しい処理の状態を上書きしない）。
import { type JobState, idleState } from "../shared/messages";

/** 閉じたタブとして覚えておく数の上限（古いものから忘れる）。 */
const MAX_REMOVED_TABS = 1000;

// 重ねた表示をどう出したか。失敗・中止のとき、取り除く必要があるかの判断に使う。
//  - none: まだ出していない
//  - stream: 逐次の表示（RENDER_START を送り始めた）
//  - bulk: 一括の表示（RENDER を送り始めた）
export type RenderMode = "none" | "stream" | "bulk";

// 実行中の処理（タブごと）。「中止」で、Gemini への通信の打ち切りと、各段階の境目での停止に使う。
// サービスワーカーが再起動すると失われるが、そのときは処理自体も止まっているので問題ない。
export interface RunningJob {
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

export interface TabStateStore {
  /** このサービスワーカーで実行中の処理（中止済みのものを含む）。 */
  readonly running: (tabId: number) => RunningJob | undefined;
  /** タブで最後に開始された処理。 */
  readonly latest: (tabId: number) => RunningJob | undefined;
  /** 処理を、実行中・最後に開始されたものとして登録する。 */
  readonly register: (tabId: number, job: RunningJob) => void;
  /** 処理が終わった。中止の後に始まった別の処理を消さないよう、自分のときだけ消す。 */
  readonly unregister: (tabId: number, job: RunningJob) => void;
  readonly revision: (tabId: number) => number | undefined;
  readonly nextRevision: (tabId: number) => number;
  readonly isRemoved: (tabId: number) => boolean;
  /** 閉じたタブで、新しい処理を始める（閉じたタブの印を外す）。 */
  readonly reopen: (tabId: number) => void;
  /** 直前に打ち切られたタブだったか（印は外す）。 */
  readonly takeAborted: (tabId: number) => boolean;
  /** 閉じたタブとして覚え、そのタブの記録（最後の処理・打ち切りの印・世代番号）を忘れる。 */
  readonly rememberRemovedTab: (tabId: number) => void;
  /** 世代番号が revision のまま（後から別の解除・処理が起きていない）で、タブも閉じていないか。 */
  readonly isUnchanged: (tabId: number, revision: number | undefined) => boolean;
  /** タブごとの storage.session の読み書きを、直列にする。 */
  readonly enqueue: <T>(tabId: number, fn: () => Promise<T>) => Promise<T>;
  /** この処理が、まだ現行か（中止・タブ閉鎖・新しい処理への置き換えが起きていない）。 */
  readonly isCurrentJob: (tabId: number, job: RunningJob) => boolean;
  /** 処理自身の状態の書き込み。書く直前に、まだ現行のときだけ書く。 */
  readonly writeStateIfCurrent: (tabId: number, job: RunningJob, state: JobState) => Promise<void>;
  /** 実行中の処理があれば、通信を打ち切り、次の段階に進まないようにする（状態は書かない）。 */
  readonly abortRunningJob: (tabId: number) => void;
  /** 実行中の処理を打ち切り、世代番号を進める（状態は書かない）。戻り値を resetIfCurrent に渡す。 */
  readonly interruptJob: (tabId: number) => number;
  /** 世代番号が interruptJob で得たまま（後から別の処理が始まっていない）のときだけ、状態を「待機」に戻す。 */
  readonly resetIfCurrent: (tabId: number, revision: number) => Promise<void>;
}

export function createTabStateStore(setJobState: (tabId: number, state: JobState) => Promise<void>): TabStateStore {
  const runningJobs = new Map<number, RunningJob>();
  // タブごとに最後に開始された処理（古い処理が catch で後続処理のオーバーレイを誤って RESTORE しないため）
  const latestJobs = new Map<number, RunningJob>();
  // タブごとの状態世代番号（古い処理・遅れた通知が、後から始まった処理の状態を上書きしないため）
  const revisions = new Map<number, number>();
  // 閉じられたタブの ID（閉じた後に遅れて完了した処理が storage.session に孤立キーを再生成しないため）
  const removedTabs = new Set<number>();
  // このサービスワーカー内で直前に打ち切られたタブ（cancelJob の削除完了前に再実行されたとき、残り状態への RESTORE を重ねないため）
  const abortedTabs = new Set<number>();
  // タブごとの storage.session 読み書きを直列化するキュー
  const stateChains = new Map<number, Promise<void>>();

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
    revisions.delete(tabId);
  }

  function enqueue<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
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

  function isCurrentJob(tabId: number, job: RunningJob): boolean {
    return (
      !job.cancelled &&
      !removedTabs.has(tabId) &&
      runningJobs.get(tabId) === job &&
      revisions.get(tabId) === job.revision
    );
  }

  function abortRunningJob(tabId: number): void {
    const job = runningJobs.get(tabId);
    if (!job) return;
    job.cancelled = true;
    abortedTabs.add(tabId);
    job.controller.abort();
  }

  return {
    running: (tabId) => runningJobs.get(tabId),
    latest: (tabId) => latestJobs.get(tabId),
    register(tabId, job) {
      runningJobs.set(tabId, job);
      latestJobs.set(tabId, job);
    },
    unregister(tabId, job) {
      if (runningJobs.get(tabId) === job) runningJobs.delete(tabId);
    },
    revision: (tabId) => revisions.get(tabId),
    nextRevision,
    isRemoved: (tabId) => removedTabs.has(tabId),
    reopen(tabId) {
      removedTabs.delete(tabId);
    },
    takeAborted: (tabId) => abortedTabs.delete(tabId),
    rememberRemovedTab,
    isUnchanged: (tabId, revision) => revisions.get(tabId) === revision && !removedTabs.has(tabId),
    enqueue,
    isCurrentJob,
    writeStateIfCurrent(tabId, job, state) {
      return enqueue(tabId, async () => {
        if (!isCurrentJob(tabId, job)) return;
        await setJobState(tabId, state);
      });
    },
    abortRunningJob,
    interruptJob(tabId) {
      // 同期的に行うので、呼んだ直後に、cancelled = true と abort() が効いている。
      const revision = nextRevision(tabId);
      abortRunningJob(tabId);
      return revision;
    },
    resetIfCurrent(tabId, revision) {
      return enqueue(tabId, async () => {
        if (removedTabs.has(tabId) || revisions.get(tabId) !== revision) return;
        await setJobState(tabId, idleState());
      });
    },
  };
}
