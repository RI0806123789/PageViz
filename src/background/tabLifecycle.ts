// タブの遷移・読み込み・閉鎖への対応と、表示中のページの URL の記憶（#120。jobCoordinator.ts から分けた）。
// chrome.* にも、モジュールの外の状態にも触れない。保存・タブとのやりとりは deps で受け取る。
import { idleState } from "../shared/messages";
import type { JobDeps } from "./jobCoordinator";
import type { TabStateStore } from "./tabStateStore";

// 遷移判定専用。クエリの違いも別ページとして扱うため、sanitizeUrlForPrompt は使わない。
export function stripHash(url: string): string {
  const index = url.indexOf("#");
  return index >= 0 ? url.slice(0, index) : url;
}

export type TabLifecycleDeps = Pick<JobDeps, "getJobState" | "setJobState" | "loadPageUrl" | "removePageUrl" | "sendToTab">;

export interface TabLifecycle {
  /** タブの、直近の生の URL を覚える（処理の開始時の確認・遷移の通知）。 */
  readonly rememberUrl: (tabId: number, url: string) => void;
  /** 覚えている、直近の生の URL。 */
  readonly urlOf: (tabId: number) => string | undefined;
  readonly handleTabRemoved: (tabId: number) => Promise<void>;
  readonly handleTabUpdated: (tabId: number, changeInfo: { status?: string; url?: string }) => Promise<void>;
}

export function createTabLifecycle(store: TabStateStore, deps: TabLifecycleDeps): TabLifecycle {
  // SPA 遷移で同一ページ内ハッシュ変化・リロード・別 URL 遷移を見分けるための直近の生 URL
  const tabUrls = new Map<number, string>();

  /** タブが閉じられたとき。実行中の処理を打ち切り、storage.session に孤立データが残らないようにする。 */
  async function handleTabRemoved(tabId: number): Promise<void> {
    store.rememberRemovedTab(tabId);
    tabUrls.delete(tabId);
    store.abortRunningJob(tabId);
    await store.enqueue(tabId, async () => {
      await deps.setJobState(tabId, idleState());
      await deps.removePageUrl(tabId);
    });
  }

  /**
   * サービスワーカーの再起動でメモリの tabUrls が失われていたとき、状態が done の場合に限り、
   * 保存しておいたページの URL（# 以前）を読む。読み取り中に世代が変わったら打ち切る。
   */
  async function loadStoredPageUrl(tabId: number, before: number | undefined): Promise<string | undefined> {
    const state = await store.enqueue(tabId, () => deps.getJobState(tabId));
    if (!store.isUnchanged(tabId, before) || state.status !== "done") return undefined;
    return store.enqueue(tabId, () => deps.loadPageUrl(tabId));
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
    if (store.isRemoved(tabId)) return;

    if (changeInfo.url !== undefined) {
      const before = store.revision(tabId);
      const inMemory = tabUrls.get(tabId);
      // 非同期読み取りの前に記録しておき、待機中に先着した別ページ遷移や新しい処理の URL を
      // 復帰後の古い値で巻き戻さないようにする（#111）。
      tabUrls.set(tabId, changeInfo.url);
      const prevRaw =
        inMemory !== undefined
          ? inMemory
          : store.running(tabId)
            ? undefined
            : await loadStoredPageUrl(tabId, before);
      // 読み取り中に新しい処理・解除・タブ閉鎖が起きていたら、中断も解除もしない（#111）。
      if (!store.isUnchanged(tabId, before)) return;

      // # 以前が同じなら、同一ページ内の移動なので、状態もオーバーレイも維持する。
      // （# を外す移動などで、実際には読み込み直していた場合は、complete のときの生存確認で拾う。）
      if (prevRaw !== undefined && stripHash(prevRaw) === stripHash(changeInfo.url)) return;

      // 前回の URL が分からず（サービスワーカーの再起動後など）、状態もないなら、取り除くものはない。
      if (prevRaw === undefined && !store.running(tabId)) {
        const state = await store.enqueue(tabId, () => deps.getJobState(tabId));
        if (!store.isUnchanged(tabId, before) || state.status === "idle") return;
      }

      const prevStreamId = store.latest(tabId)?.streamId;
      const rev = store.interruptJob(tabId);
      // SPA 遷移ではドキュメントが破棄されないため、残っている旧ページのオーバーレイも即座に取り除く。
      await deps
        .sendToTab(tabId, {
          type: "RESTORE",
          ...(prevStreamId !== undefined ? { streamId: prevStreamId } : {}),
          immediate: true,
        })
        .catch(() => undefined);
      await store.resetIfCurrent(tabId, rev);
      return;
    }

    if (changeInfo.status === "loading") {
      // エラーの状態には、守る表示がない。読み込み直しかもしれないので、従来どおり待機に戻す。
      if (store.running(tabId)) return;
      const before = store.revision(tabId);
      const state = await store.enqueue(tabId, () => deps.getJobState(tabId));
      // 読み取り中に新しい処理・解除・タブ閉鎖が起きていたら、その状態には触れない（#111）。
      if (!store.isUnchanged(tabId, before)) return;
      if (state.status === "error") await store.resetIfCurrent(tabId, store.interruptJob(tabId));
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
    const before = store.revision(tabId);
    const running = store.running(tabId);
    if (running && !running.cancelled) {
      // 注入の前なら、確かめるものがない（これから、読み込み後の文書に注入される）。
      if (!running.injected) return;
    } else {
      // content.js を注入したはずの状態だけを確かめる（注入していない状態では、応答がないのが当然で、判断に使えない。
      // 例: 対象外のページのエラーの後に、そのページの読み込みが終わる）。
      const state = await store.enqueue(tabId, () => deps.getJobState(tabId));
      // 読み取り中に新しい処理・解除・タブ閉鎖が起きていたら、それに任せる（#111）。
      if (!store.isUnchanged(tabId, before)) return;
      const injected = state.status === "done" || (state.status === "loading" && state.stage !== "prepare");
      if (!injected) return;
    }
    const alive = await deps.sendToTab(tabId, { type: "PING" }).then(
      () => true,
      () => false,
    );
    // 確かめている間に、新しい処理が始まった・別の解除が行われたなら、それに任せる。
    if (alive || !store.isUnchanged(tabId, before)) return;
    await store.resetIfCurrent(tabId, store.interruptJob(tabId));
  }

  return {
    rememberUrl: (tabId, url) => {
      tabUrls.set(tabId, url);
    },
    urlOf: (tabId) => tabUrls.get(tabId),
    handleTabRemoved,
    handleTabUpdated,
  };
}
