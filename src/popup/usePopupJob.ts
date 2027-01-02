// ポップアップの、処理の状態と操作（開始・中止・解除・同意）（#126。App.tsx から分けた）。
// 非同期の競合（遅れて返った応答・中止の間に届いた古い状態・初期の GET_STATE と変更の通知）を、ここで扱う。
// App.tsx は描画だけ。chrome.* は deps で受け取るので、jsdom の単体テストで、競合を確かめられる（usePopupJob.test.ts）。
import { useCallback, useEffect, useRef, useState } from "react";
import { type BackgroundRequest, type JobState, idleState, loadingState, parseJobState } from "../shared/messages";
import { giveConsent, subscribeJobState } from "../shared/storage";
import { useMountedRef } from "../ui/useMountedRef";

/** ポップアップが外の世界に頼るもの。実際は chrome.*（chromePopupDeps）、テストでは偽物。 */
export interface PopupJobDeps {
  /** 操作の対象のタブ（現在のウィンドウの、表示中のタブ）の ID。なければ undefined。 */
  readonly queryActiveTabId: () => Promise<number | undefined>;
  /** サービスワーカーへ送り、応答をそのまま返す（形は、受け取った側で確かめる）。 */
  readonly sendMessage: (request: BackgroundRequest) => Promise<unknown>;
  readonly subscribeJobState: (tabId: number, onChange: (state: JobState) => void) => () => void;
  readonly giveConsent: () => Promise<void>;
}

export const chromePopupDeps: PopupJobDeps = {
  queryActiveTabId: async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  sendMessage: (request) => chrome.runtime.sendMessage(request),
  subscribeJobState,
  giveConsent,
};

const errorOf = (message: string): JobState => ({ status: "error", code: "UNKNOWN", message });

/** 「中止」と、その結果を確かめる GET_STATE の応答を待つ上限。超えたら、応答がないものとして扱う（#303）。 */
export const CANCEL_REPLY_TIMEOUT_MS = 5_000;

/** 開いたときの、対象のタブと状態の確認（GET_STATE）が、この時間を超えたら、待っていることを伝える（#317）。 */
export const STATE_SLOW_MS = 1_000;
/** 対象のタブと状態の確認を待つ上限。超えたら「確認できない」として、再試行できるようにする（#317）。 */
export const STATE_REPLY_TIMEOUT_MS = 5_000;

// 開いたときの確認の進み具合。ready 以外では、状態が分からないので、新しい生成を始めない。
type Startup = "checking" | "slow" | "ready" | "failed" | "noTab";

/** promise を ms まで待つ。間に合わなければ拒否する（遅れて届いた結果は捨てる）。 */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("サービスワーカーの応答がありません。")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function usePopupJob(deps: PopupJobDeps = chromePopupDeps) {
  const [tabId, setTabId] = useState<number | null>(null);
  const [startup, setStartup] = useState<Startup>("checking");
  // 「再試行」の回数。変わると、対象のタブと状態を確認し直す。
  const [attempt, setAttempt] = useState(0);
  const [job, setJob] = useState<JobState>(idleState);
  const [showConsent, setShowConsent] = useState(false);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  // 「中止」に失敗し、生成が続いている（画面は生成中に戻して、もう一度押せるようにする。#303）
  const [cancelFailed, setCancelFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [accepting, setAccepting] = useState(false);

  const mountedRef = useMountedRef();
  // ユーザー操作の世代番号（遅れて返った START / CANCEL / RESTORE 応答が新しい状態を上書きしないため）
  const opSeqRef = useRef(0);
  // 初期 GET_STATE 待機中に storage.onChanged や操作が起きたかを記録する旗
  const hasLiveUpdateRef = useRef(false);
  // START / RESTORE の多重送信を防ぐ同期ロック（CANCEL はロックに妨げられない）
  const busyRef = useRef<"START" | "RESTORE" | null>(null);
  const acceptingRef = useRef(false);
  // 「中止」を送って、応答を待っている間。中止の前にサービスワーカーが書いた状態（loading など）が遅れて届いても、
  // 画面を「処理中」に戻したり、「生成を中止しました」の案内を消したりしない（#50）。
  const cancellingRef = useRef(false);
  // 「中止」を送ってから最後に届いた、状態の変更の通知（画面に反映しなかったものも含む）。中止の結果を確かめるときに使う（#303）。
  const lastNotifiedRef = useRef<JobState | null>(null);

  // サービスワーカーの応答は、型の宣言を信用せず、実行時に形を確かめる。読めない応答は、通信の失敗として扱う
  // （呼び出し側の catch が、エラーの表示にする）。
  const send = useCallback(
    async (request: BackgroundRequest): Promise<JobState> => {
      const state = parseJobState(await deps.sendMessage(request));
      if (!state) throw new Error("サービスワーカーの応答の形式が正しくありません。");
      return state;
    },
    [deps],
  );

  // 非 idle（loading / done / error）に遷移したら、前回の「API キー未設定」と「生成を中止しました」を消す。
  // 以前は、この 2 つのリセットを job.status を見る useEffect で行っていた。effect は描画の後に遅れて走るため、
  // loading の描画とその effect の間に START の応答（NO_API_KEY）が届くと、応答が立てた needsApiKey を
  // effect が消し、同意の直後に「API キーが未設定です」が出なかった（遅い環境で再現する。#34 の CI で見つかった）。
  // 状態を反映するその場で、同期して行う。
  const applyJob = useCallback((next: JobState) => {
    if (next.status !== "idle") {
      setNeedsApiKey(false);
      setCancelled(false);
    }
    if (next.status !== "loading") setCancelFailed(false);
    setJob(next);
  }, []);

  // 対象のタブを調べ、初期状態を取得する。取得中に届く変更も先に購読し、遅い応答では上書きしない。
  // 確認し直す（attempt が変わる）ときは、前の回の後片付けで active が false になり、古い応答は捨てる（#317）。
  useEffect(() => {
    let active = true;
    let unsubscribe = (): void => undefined;
    const slow = setTimeout(() => setStartup((current) => (current === "checking" ? "slow" : current)), STATE_SLOW_MS);
    const check = async (): Promise<void> => {
      const id = await withTimeout(deps.queryActiveTabId(), STATE_REPLY_TIMEOUT_MS).catch(() => undefined);
      if (!active) return;
      if (id === undefined) {
        clearTimeout(slow);
        setStartup("noTab");
        return;
      }
      setTabId(id);
      hasLiveUpdateRef.current = false;
      unsubscribe = deps.subscribeJobState(id, (next) => {
        if (!active) return;
        lastNotifiedRef.current = next;
        if (cancellingRef.current && next.status !== "idle") return;
        hasLiveUpdateRef.current = true;
        // ページ側で閉じると START の応答より先に待機に戻る。次の操作をすぐ受け付ける。
        // 同意・キー未設定の案内は idle の後の応答で届くため、世代は次の操作で進める。
        if (next.status !== "loading" && busyRef.current === "START") busyRef.current = null;
        clearTimeout(slow);
        setStartup("ready"); // 通知が届けば、状態は分かる
        applyJob(next);
      });
      const initial = await withTimeout(send({ type: "GET_STATE", tabId: id }), STATE_REPLY_TIMEOUT_MS).catch(() => null);
      if (!active) return;
      clearTimeout(slow);
      if (initial && !hasLiveUpdateRef.current) applyJob(initial);
      setStartup(initial || hasLiveUpdateRef.current ? "ready" : "failed");
    };
    void check();
    return () => {
      active = false;
      clearTimeout(slow);
      unsubscribe();
    };
  }, [deps, attempt, applyJob, send]);

  /** 対象のタブと状態を、確認し直す。 */
  const retry = useCallback(() => {
    setStartup("checking");
    setAttempt((count) => count + 1);
  }, []);

  const start = useCallback(async () => {
    if (tabId === null || busyRef.current) return;
    busyRef.current = "START";
    hasLiveUpdateRef.current = true;
    cancellingRef.current = false; // 新しい処理の状態は、受け取る
    const seq = ++opSeqRef.current;

    setNeedsApiKey(false);
    setCancelled(false);
    setCancelFailed(false);
    setJob(loadingState("prepare"));

    try {
      const result = await send({ type: "START", tabId });
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      if (result.status === "error" && result.code === "NO_CONSENT") {
        setJob(idleState());
        setShowConsent(true);
      } else if (result.status === "error" && result.code === "NO_API_KEY") {
        setJob(idleState());
        setNeedsApiKey(true);
      } else {
        applyJob(result);
      }
    } catch {
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob(errorOf("拡張機能のバックグラウンド処理と通信できませんでした。もう一度お試しください。"));
    } finally {
      if (opSeqRef.current === seq) busyRef.current = null;
    }
  }, [tabId, send, applyJob, mountedRef]);

  const restore = useCallback(async () => {
    if (tabId === null || busyRef.current) return;
    busyRef.current = "RESTORE";
    setSubmitting(true);
    hasLiveUpdateRef.current = true;
    const seq = ++opSeqRef.current;
    setCancelled(false);

    try {
      const result = await send({ type: "RESTORE", tabId });
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob(result);
    } catch {
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob(errorOf("元の表示に戻せませんでした。ページを再読み込みしてください。"));
    } finally {
      if (opSeqRef.current === seq) {
        busyRef.current = null;
        if (mountedRef.current) setSubmitting(false);
      }
    }
  }, [tabId, send, applyJob, mountedRef]);

  // 「中止」の応答を確かめられなかったとき（#303）。状態を読み直して、分かったことだけを表示する
  // （以前は、送れなかったときも「生成を中止しました」を残した）。次の操作が始まっていたら、何もしない。
  const confirmCancel = useCallback(
    async (tab: number, seq: number): Promise<void> => {
      const notified = lastNotifiedRef.current;
      lastNotifiedRef.current = null;
      cancellingRef.current = false; // ここからの通知は、「処理中」も含めて受け取る
      setCancelled(false);
      const fetched = await withTimeout(send({ type: "GET_STATE", tabId: tab }), CANCEL_REPLY_TIMEOUT_MS).catch(() => null);
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      // 読み直しの間に届いた通知は、応答より新しい。どちらもなければ、中止を待つ間に届いた通知を使う
      // （「処理中」は、中止の前に書かれたものかもしれないので、根拠にしない）。
      const latest = lastNotifiedRef.current ?? fetched ?? (notified?.status === "loading" ? null : notified);
      if (!latest) {
        applyJob(errorOf(
          "中止できたかどうかを確認できませんでした。ポップアップを開き直し、生成が続いている場合は、もう一度「中止」を押してください。",
        ));
        return;
      }
      applyJob(latest);
      if (latest.status === "idle") setCancelled(true);
      if (latest.status === "loading") setCancelFailed(true);
    },
    [send, applyJob, mountedRef],
  );

  // 「中止」: Gemini への通信を打ち切り、待機に戻す。元のページには何もしない。
  const cancel = useCallback(async () => {
    if (tabId === null) return;
    busyRef.current = null; // 直後の再実行（START）を妨げない
    hasLiveUpdateRef.current = true;
    const seq = ++opSeqRef.current;
    setSubmitting(false);
    cancellingRef.current = true;
    lastNotifiedRef.current = null;
    setCancelFailed(false);
    setCancelled(true);
    setJob(idleState()); // すぐに画面を戻す（サービスワーカーの応答を待たない）
    try {
      const result = await withTimeout(send({ type: "CANCEL", tabId }), CANCEL_REPLY_TIMEOUT_MS);
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob(result);
    } catch {
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      await confirmCancel(tabId, seq);
    } finally {
      if (opSeqRef.current === seq) cancellingRef.current = false;
    }
  }, [tabId, send, applyJob, confirmCancel, mountedRef]);

  const accept = useCallback(async () => {
    if (acceptingRef.current || busyRef.current) return;
    acceptingRef.current = true;
    setAccepting(true);
    let accepted = false;
    try {
      await deps.giveConsent();
      accepted = true;
    } catch {
      if (mountedRef.current) {
        setShowConsent(false);
        applyJob(errorOf("同意状態の保存に失敗しました。もう一度お試しください。"));
      }
    } finally {
      // 成功・失敗のどちらでも、同意の操作を終える（以前は、catch と正常系の 2 か所に書いていた。#126）
      acceptingRef.current = false;
      if (mountedRef.current) setAccepting(false);
    }
    if (!accepted || !mountedRef.current) return;
    setShowConsent(false);
    await start();
  }, [deps, start, applyJob, mountedRef]);

  /** 同意の画面を閉じる（同意の保存の途中は、閉じない）。 */
  const dismissConsent = useCallback(() => {
    if (!acceptingRef.current) setShowConsent(false);
  }, []);

  return {
    tabId,
    ready: startup === "ready",
    /** 開いたときの確認で、利用者に伝えること（なければ null） */
    startupNotice: startup === "slow" || startup === "failed" || startup === "noTab" ? startup : null,
    retry,
    job,
    showConsent,
    needsApiKey,
    cancelled,
    cancelFailed,
    submitting,
    accepting,
    start,
    restore,
    cancel,
    accept,
    dismissConsent,
  };
}
