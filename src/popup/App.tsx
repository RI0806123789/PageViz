import { useCallback, useEffect, useRef, useState } from "react";
import { ACTION_LABEL } from "../shared/constants";
import { type BackgroundRequest, type JobState, jobStorageKey, loadingState, parseJobState } from "../shared/messages";
import { giveConsent } from "../shared/storage";
import { ConsentView } from "./ConsentView";
import { Header } from "../ui/Header";
import { GenerationProgress } from "./GenerationProgress";

const IDLE: JobState = { status: "idle" };

// サービスワーカーの応答は、型の宣言を信用せず、実行時に形を確かめる。読めない応答は、通信の失敗として扱う
// （呼び出し側の catch が、エラーの表示にする）。
async function send(request: BackgroundRequest): Promise<JobState> {
  const response: unknown = await chrome.runtime.sendMessage(request);
  const state = parseJobState(response);
  if (!state) throw new Error("サービスワーカーの応答の形式が正しくありません。");
  return state;
}

export function App() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const [job, setJob] = useState<JobState>(IDLE);
  const [showConsent, setShowConsent] = useState(false);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [accepting, setAccepting] = useState(false);

  const mountedRef = useRef(true);
  // ユーザー操作の世代番号（遅れて返った START / CANCEL / RESTORE 応答が新しい状態を上書きしないため）
  const opSeqRef = useRef(0);
  // 初期 GET_STATE 待機中に storage.onChanged や操作が起きたかを記録する旗
  const hasLiveUpdateRef = useRef(false);
  // START / RESTORE の多重送信を防ぐ同期ロック（CANCEL はロックに妨げられない）
  const busyRef = useRef(false);
  const acceptingRef = useRef(false);
  // 「中止」を送って、応答を待っている間。中止の前にサービスワーカーが書いた状態（loading など）が遅れて届いても、
  // 画面を「処理中」に戻したり、「生成を中止しました」の案内を消したりしない（#50）。
  const cancellingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 処理状態を反映する。生成が始まったら前回の「API キー未設定」を消し、非 idle（loading / done / error）に
  // 遷移したら、古い「生成を中止しました」が後の解除時に再出現しないようリセットする。
  // 以前は、この 2 つのリセットを job.status を見る useEffect で行っていた。effect は描画の後に遅れて走るため、
  // loading の描画とその effect の間に START の応答（NO_API_KEY）が届くと、応答が立てた needsApiKey を
  // effect が消し、同意の直後に「API キーが未設定です」が出なかった（遅い環境で再現する。#34 の CI で見つかった）。
  // 状態を反映するその場で、同期して行う。
  const applyJob = useCallback((next: JobState) => {
    if (next.status === "loading") setNeedsApiKey(false);
    if (next.status !== "idle") setCancelled(false);
    setJob(next);
  }, []);

  // 操作対象のタブと、その現在の処理状態を取得する。
  useEffect(() => {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!mountedRef.current || tab?.id === undefined) return;
        setTabId(tab.id);
        const initial = await send({ type: "GET_STATE", tabId: tab.id });
        if (!mountedRef.current || hasLiveUpdateRef.current) return;
        applyJob(initial);
      } catch {
        // サービスワーカー未応答時は IDLE のまま操作可能にする
      } finally {
        if (mountedRef.current) setReady(true);
      }
    })();
  }, [applyJob]);

  // サービスワーカーが更新する処理状態を購読する（ポップアップを開き直しても追従できる）。
  useEffect(() => {
    if (tabId === null) return;
    const key = jobStorageKey(tabId);
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session" || !(key in changes)) return;
      // 取り除かれた（newValue がない）・形が壊れている状態は、待機として扱う（storage.ts の getJobState と同じ）。
      const next = parseJobState(changes[key]?.newValue) ?? IDLE;
      if (cancellingRef.current && next.status !== "idle") return;
      hasLiveUpdateRef.current = true;
      applyJob(next);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [tabId, applyJob]);

  const start = useCallback(async () => {
    if (tabId === null || busyRef.current) return;
    busyRef.current = true;
    hasLiveUpdateRef.current = true;
    cancellingRef.current = false; // 新しい処理の状態は、受け取る
    const seq = ++opSeqRef.current;

    setNeedsApiKey(false);
    setCancelled(false);
    setJob(loadingState("prepare"));

    try {
      const result = await send({ type: "START", tabId });
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      if (result.status === "error" && result.code === "NO_CONSENT") {
        setJob(IDLE);
        setShowConsent(true);
      } else if (result.status === "error" && result.code === "NO_API_KEY") {
        setJob(IDLE);
        setNeedsApiKey(true);
      } else {
        applyJob(result);
      }
    } catch {
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob({
        status: "error",
        code: "UNKNOWN",
        message: "拡張機能のバックグラウンド処理と通信できませんでした。もう一度お試しください。",
      });
    } finally {
      if (opSeqRef.current === seq) busyRef.current = false;
    }
  }, [tabId, applyJob]);

  const restore = useCallback(async () => {
    if (tabId === null || busyRef.current) return;
    busyRef.current = true;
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
      applyJob({
        status: "error",
        code: "UNKNOWN",
        message: "元の表示に戻せませんでした。ページを再読み込みしてください。",
      });
    } finally {
      if (opSeqRef.current === seq) busyRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }, [tabId, applyJob]);

  // 「中止」: Gemini への通信を打ち切り、待機に戻す。元のページには何もしない。
  const cancel = useCallback(async () => {
    if (tabId === null) return;
    busyRef.current = false; // 直後の再実行（START）を妨げない
    hasLiveUpdateRef.current = true;
    const seq = ++opSeqRef.current;
    cancellingRef.current = true;
    setCancelled(true);
    setJob(IDLE); // すぐに画面を戻す（サービスワーカーの応答を待たない）
    try {
      const result = await send({ type: "CANCEL", tabId });
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      applyJob(result);
    } catch {
      // 画面はすでに IDLE に戻している
    } finally {
      if (opSeqRef.current === seq) cancellingRef.current = false;
    }
  }, [tabId, applyJob]);

  const accept = useCallback(async () => {
    if (acceptingRef.current || busyRef.current) return;
    acceptingRef.current = true;
    setAccepting(true);
    try {
      await giveConsent();
    } catch {
      if (mountedRef.current) {
        setShowConsent(false);
        applyJob({
          status: "error",
          code: "UNKNOWN",
          message: "同意状態の保存に失敗しました。もう一度お試しください。",
        });
      }
      acceptingRef.current = false;
      if (mountedRef.current) setAccepting(false);
      return;
    }
    acceptingRef.current = false;
    if (!mountedRef.current) return;
    setAccepting(false);
    setShowConsent(false);
    await start();
  }, [start, applyJob]);

  if (showConsent) {
    return (
      <ConsentView
        disabled={accepting}
        onAccept={() => void accept()}
        onCancel={() => {
          if (!acceptingRef.current) setShowConsent(false);
        }}
      />
    );
  }

  const loading = job.status === "loading";

  return (
    <div className="panel">
      <Header sub="ページを、図と表に変換" />

      {job.status === "loading" && <GenerationProgress job={job} onCancel={() => void cancel()} />}

      {cancelled && job.status === "idle" && (
        <p className="notice ok" role="status">
          生成を中止しました。元のページは変更されていません。
        </p>
      )}

      {job.status === "done" && (
        <>
          <p className="notice ok">図解を表示しています。</p>
          <button type="button" className="primary" disabled={submitting} onClick={() => void restore()}>
            元の表示に戻す
          </button>
        </>
      )}

      {job.status === "error" && <p className="notice error">{job.message}</p>}

      {needsApiKey && (
        <>
          <p className="notice warn">Gemini API キーが未設定です。設定画面で入力してください。</p>
          <button type="button" className="primary" onClick={() => void chrome.runtime.openOptionsPage()}>
            設定を開く
          </button>
        </>
      )}

      {job.status !== "done" && !needsApiKey && !loading && (
        <button
          type="button"
          className="primary"
          disabled={!ready || loading || submitting || tabId === null}
          onClick={() => void start()}
        >
          {ACTION_LABEL}
        </button>
      )}

      <p className="muted">
        ページ内容は Gemini API に送信されます。個人情報や機密情報を含むページでは使用しないでください。
      </p>
      <button type="button" className="link" onClick={() => void chrome.runtime.openOptionsPage()}>
        設定
      </button>
    </div>
  );
}
