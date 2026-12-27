import { useId } from "react";
import { Header } from "../ui/Header";
import { buildModelOptions, describeModelHint } from "./modelSelection";
import { useOptionsController } from "./useOptionsController";

// 設定画面の描画。状態と操作（非同期の競合の扱いを含む）は useOptionsController.ts（#126）。
export function Options() {
  const keyId = useId();
  const keyHintId = useId();
  const modelId = useId();
  const modelHintId = useId();
  const {
    apiKey,
    keyInput,
    setKeyInput,
    savedModel,
    selectedModel,
    setSelectedModel,
    models,
    loading,
    consented,
    notice,
    busy,
    authenticate,
    save,
    removeKey,
    withdrawConsent,
  } = useOptionsController();

  // プルダウンの選択肢。保存済みのモデルが一覧にないときは、その旨を添えて残す（modelSelection.ts）。
  const hasUsableModels = models !== null && models.length > 0;
  const options = buildModelOptions(models, selectedModel, savedModel);

  return (
    <div className="panel">
      <Header title="PageViz 設定" />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <section className="card">
          <div className="field">
            <label htmlFor={keyId}>Gemini API キー</label>
            <input
              id={keyId}
              aria-describedby={keyHintId}
              type="password"
              autoComplete="off"
              disabled={busy}
              value={keyInput}
              placeholder={apiKey ? "設定済み（新しく入力すると上書きします）" : "Gemini API キーを入力"}
              onChange={(event) => setKeyInput(event.target.value)}
            />
            <span id={keyHintId} className="hint">
              ご自身のキーを使います。このブラウザ内にだけ保存され、同期や外部への送信（Gemini API
              の呼び出しを除く）はされません。取得先:{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                Google AI Studio
              </a>
            </span>
          </div>
          <div className="row">
            <button type="button" disabled={busy} onClick={() => void authenticate()}>
              {loading ? "確認中…" : "認証してモデルを取得"}
            </button>
            {apiKey && (
              <button type="button" disabled={busy} onClick={() => void removeKey()}>
                保存済みの API キーを削除
              </button>
            )}
          </div>
        </section>

        <section className="card">
          <div className="field">
            <label htmlFor={modelId}>モデル</label>
            <select
              id={modelId}
              aria-describedby={modelHintId}
              value={selectedModel}
              disabled={!hasUsableModels || busy}
              onChange={(event) => setSelectedModel(event.target.value)}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <span id={modelHintId} className="hint">
              {describeModelHint(models)}
            </span>
          </div>
        </section>

        <div className="live-notice" role="status">
          {notice && notice.kind !== "error" && <p className={`notice ${notice.kind}`}>{notice.text}</p>}
        </div>
        <div className="live-notice" role="alert">
          {notice?.kind === "error" && <p className="notice error">{notice.text}</p>}
        </div>

        <button
          type="submit"
          className="primary"
          disabled={busy || (models !== null && models.length === 0 && !keyInput.trim())}
        >
          保存
        </button>
      </form>

      <section className="card">
        <h2>データ送信への同意</h2>
        <p>{consented ? "同意済みです。" : "未同意です。次回の実行時に確認します。"}</p>
        {consented && (
          <button type="button" disabled={busy} onClick={() => void withdrawConsent()}>
            同意を取り消す
          </button>
        )}
      </section>
    </div>
  );
}
