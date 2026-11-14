import { useCallback, useEffect, useState } from "react";
import { ACTION_LABEL } from "../shared/constants";
import { type BackgroundRequest, type JobState, jobStorageKey, loadingState } from "../shared/messages";
import { giveConsent } from "../shared/storage";
import { ConsentView } from "./ConsentView";
import { Header } from "../ui/Header";
import { GenerationProgress } from "./GenerationProgress";

const IDLE: JobState = { status: "idle" };

function send(request: BackgroundRequest): Promise<JobState> {
  return chrome.runtime.sendMessage(request) as Promise<JobState>;
}

export function App() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [job, setJob] = useState<JobState>(IDLE);
  const [showConsent, setShowConsent] = useState(false);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [cancelled, setCancelled] = useState(false);

  // 操作対象のタブと、その現在の処理状態を取得する。
  useEffect(() => {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) return;
      setTabId(tab.id);
      setJob(await send({ type: "GET_STATE", tabId: tab.id }));
    })();
  }, []);

  // 生成が始まったら、前回の「API キー未設定」の案内は不要になる（別のポップアップから始めた場合など）。
  useEffect(() => {
    if (job.status === "loading") setNeedsApiKey(false);
  }, [job.status]);

  // サービスワーカーが更新する処理状態を購読する（ポップアップを開き直しても追従できる）。
  useEffect(() => {
    if (tabId === null) return;
    const key = jobStorageKey(tabId);
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "session" || !(key in changes)) return;
      setJob((changes[key]?.newValue as JobState | undefined) ?? IDLE);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [tabId]);

  const start = useCallback(async () => {
    if (tabId === null) return;
    setNeedsApiKey(false);
    setCancelled(false);
    setJob(loadingState("prepare"));

    const result = await send({ type: "START", tabId });
    if (result.status === "error" && result.code === "NO_CONSENT") {
      setJob(IDLE);
      setShowConsent(true);
    } else if (result.status === "error" && result.code === "NO_API_KEY") {
      setJob(IDLE);
      setNeedsApiKey(true);
    } else {
      setJob(result);
    }
  }, [tabId]);

  const restore = useCallback(async () => {
    if (tabId === null) return;
    setJob(await send({ type: "RESTORE", tabId }));
  }, [tabId]);

  // 「中止」: Gemini への通信を打ち切り、待機に戻す。元のページには何もしない。
  const cancel = useCallback(async () => {
    if (tabId === null) return;
    setCancelled(true);
    setJob(IDLE); // すぐに画面を戻す（サービスワーカーの応答を待たない）
    setJob(await send({ type: "CANCEL", tabId }));
  }, [tabId]);

  const accept = useCallback(async () => {
    await giveConsent();
    setShowConsent(false);
    await start();
  }, [start]);

  if (showConsent) {
    return <ConsentView onAccept={() => void accept()} onCancel={() => setShowConsent(false)} />;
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
          <button type="button" className="primary" onClick={() => void restore()}>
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
          disabled={loading || tabId === null}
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
