import { type FormEvent, useEffect, useState } from "react";
import { DEFAULT_MODEL } from "../shared/constants";
import {
  clearApiKey,
  getApiKey,
  getSettings,
  hasConsent,
  revokeConsent,
  saveSettings,
  setApiKey,
} from "../shared/storage";
import { Header } from "../ui/Header";

export function Options() {
  const [hasKey, setHasKey] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [consented, setConsented] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      setHasKey((await getApiKey()) !== null);
      setModel((await getSettings()).model);
      setConsented(await hasConsent());
    })();
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (keyInput.trim() !== "") {
      await setApiKey(keyInput);
      setKeyInput("");
      setHasKey(true);
    }
    await saveSettings({ model: model.trim() || DEFAULT_MODEL });
    setModel((await getSettings()).model);
    setMessage("保存しました。");
  };

  const removeKey = async () => {
    await clearApiKey();
    setHasKey(false);
    setMessage("API キーを削除しました。");
  };

  const withdrawConsent = async () => {
    await revokeConsent();
    setConsented(false);
    setMessage("同意を取り消しました。次回の実行時に再度確認します。");
  };

  return (
    <div className="panel">
      <Header title="PageViz 設定" />

      <form onSubmit={(event) => void save(event)}>
        <section className="card">
          <label>
            Gemini API キー
            <input
              type="password"
              autoComplete="off"
              value={keyInput}
              placeholder={hasKey ? "設定済み（新しく入力すると上書きします）" : "AIza..."}
              onChange={(event) => setKeyInput(event.target.value)}
            />
            <span className="hint">
              ご自身のキーを使います。このブラウザ内にだけ保存され、同期や外部への送信（Gemini API
              の呼び出しを除く）はされません。取得先:{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                Google AI Studio
              </a>
            </span>
          </label>
          {hasKey && (
            <button type="button" onClick={() => void removeKey()}>
              保存済みの API キーを削除
            </button>
          )}
        </section>

        <section className="card">
          <label>
            モデル名
            <input type="text" value={model} onChange={(event) => setModel(event.target.value)} />
            <span className="hint">
              既定は {DEFAULT_MODEL}。応答が遅い・エラーになる場合は、利用可能なモデル名に変更してください。
            </span>
          </label>
        </section>

        <button type="submit" className="primary">
          保存
        </button>
      </form>

      <section className="card">
        <h2>データ送信への同意</h2>
        <p>{consented ? "同意済みです。" : "未同意です。次回の実行時に確認します。"}</p>
        {consented && (
          <button type="button" onClick={() => void withdrawConsent()}>
            同意を取り消す
          </button>
        )}
      </section>

      {message && (
        <p className="notice ok" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
