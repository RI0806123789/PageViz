import { ACTION_LABEL } from "../shared/constants";
import { ConsentView } from "./ConsentView";
import { Header } from "../ui/Header";
import { GenerationProgress } from "./GenerationProgress";
import { usePopupJob } from "./usePopupJob";

// ポップアップの描画。状態と操作（非同期の競合の扱いを含む）は usePopupJob.ts（#126）。
export function App() {
  const {
    tabId,
    ready,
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
  } = usePopupJob();

  if (showConsent) {
    return (
      <ConsentView
        disabled={accepting}
        onAccept={() => void accept()}
        onCancel={dismissConsent}
      />
    );
  }

  const loading = job.status === "loading";

  return (
    <div className="panel">
      <Header sub="ページを、図と表に変換" />

      {job.status === "loading" && <GenerationProgress job={job} onCancel={() => void cancel()} />}

      <div className="live-notice" role="status">
        {cancelled && job.status === "idle" && (
          <p className="notice ok">生成を中止しました。元のページは変更されていません。</p>
        )}
        {job.status === "done" && <p className="notice ok">図解を表示しています。</p>}
        {needsApiKey && <p className="notice warn">Gemini API キーが未設定です。設定画面で入力してください。</p>}
      </div>
      <div className="live-notice" role="alert">
        {cancelFailed && loading && (
          <p className="notice error">中止できませんでした。生成は続いています。もう一度「中止」を押してください。</p>
        )}
        {job.status === "error" && <p className="notice error">{job.message}</p>}
      </div>

      {job.status === "done" && (
        <button type="button" className="primary" disabled={submitting} onClick={() => void restore()}>
          元の表示に戻す
        </button>
      )}

      {needsApiKey && (
        <button type="button" className="primary" onClick={() => void chrome.runtime.openOptionsPage()}>
          設定を開く
        </button>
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
