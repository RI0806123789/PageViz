import { type FormEvent, useEffect, useState } from "react";
import { DEFAULT_MODEL } from "../shared/constants";
import { type ModelInfo, ModelListError, listModels, pickDefaultModel } from "../shared/models";
import {
  clearApiKey,
  getApiKey,
  getSavedModel,
  hasConsent,
  revokeConsent,
  saveSettings,
  setApiKey,
} from "../shared/storage";
import { Header } from "../ui/Header";

interface Notice {
  kind: "ok" | "warn" | "error";
  text: string;
}

export function Options() {
  // 保存済みの API キー（画面の中でだけ持つ。表示はしない）
  const [apiKey, setApiKeyState] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  // 利用者が選んで保存したモデル。選んでいなければ null
  const [savedModel, setSavedModel] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState("");
  // 認証して取得した、使えるモデルの一覧。未認証・失敗なら null
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [consented, setConsented] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  // 一覧を画面に反映する。保存済みのモデルがこのキーで使えない場合は、勝手に差し替えず、警告する。
  const applyModels = (list: ModelInfo[], saved: string | null, authenticated: boolean) => {
    setModels(list);
    setSelectedModel(saved ?? pickDefaultModel(list, DEFAULT_MODEL) ?? "");
    if (saved && !list.some((model) => model.id === saved)) {
      setNotice({
        kind: "warn",
        text: `保存済みのモデル「${saved}」は、この API キーで使えるモデルの一覧にありません。下の一覧から選び直して、保存してください。`,
      });
    } else {
      setNotice({
        kind: "ok",
        text: `${authenticated ? "認証しました。" : ""}使えるモデルは ${list.length} 個です。`,
      });
    }
  };

  const failWith = (error: unknown) => {
    setModels(null);
    setNotice({ kind: "error", text: error instanceof ModelListError ? error.message : String(error) });
  };

  // 開いたとき: 保存済みの API キーがあれば、使えるモデルの一覧を取得する。
  useEffect(() => {
    void (async () => {
      const [key, saved, consent] = await Promise.all([getApiKey(), getSavedModel(), hasConsent()]);
      setApiKeyState(key);
      setSavedModel(saved);
      setSelectedModel(saved ?? DEFAULT_MODEL);
      setConsented(consent);
      if (!key) return;

      setLoading(true);
      try {
        applyModels(await listModels(key), saved, false);
      } catch (error) {
        failWith(error);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /** 入力したキー（なければ保存済みのキー）で認証し、使えるモデルを取得する。成功したら true。 */
  const authenticate = async (): Promise<boolean> => {
    const typed = keyInput.trim();
    const key = typed || apiKey;
    if (!key) {
      setNotice({ kind: "warn", text: "API キーを入力してください。" });
      return false;
    }

    setLoading(true);
    setNotice(null);
    try {
      const list = await listModels(key);
      // 認証できたキーだけを保存する（無効なキーを保存しない）。
      if (typed) {
        await setApiKey(typed);
        setApiKeyState(typed);
        setKeyInput("");
      }
      applyModels(list, savedModel, true);
      return true;
    } catch (error) {
      failWith(error);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    // 新しいキーが入力されていれば、まず認証する（失敗したら、何も保存しない）。
    if (keyInput.trim() && !(await authenticate())) return;

    const model = selectedModel || DEFAULT_MODEL;
    await saveSettings({ model });
    setSavedModel(model);
    setNotice({ kind: "ok", text: "保存しました。" });
  };

  const removeKey = async () => {
    await clearApiKey();
    setApiKeyState(null);
    setModels(null);
    setNotice({ kind: "ok", text: "API キーを削除しました。" });
  };

  const withdrawConsent = async () => {
    await revokeConsent();
    setConsented(false);
    setNotice({ kind: "ok", text: "同意を取り消しました。次回の実行時に再度確認します。" });
  };

  // プルダウンの選択肢。保存済みのモデルが一覧にないときは、その旨を添えて残す。
  const options: { id: string; label: string }[] = models ? [...models] : [];
  if (models && selectedModel && !models.some((model) => model.id === selectedModel)) {
    options.unshift({ id: selectedModel, label: `${selectedModel}（一覧にありません）` });
  }
  if (!models) {
    const current = selectedModel || savedModel || DEFAULT_MODEL;
    options.push({ id: current, label: `${current}（未確認）` });
  }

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
              placeholder={apiKey ? "設定済み（新しく入力すると上書きします）" : "AIza..."}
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
          <div className="row">
            <button type="button" disabled={loading} onClick={() => void authenticate()}>
              {loading ? "確認中…" : "認証してモデルを取得"}
            </button>
            {apiKey && (
              <button type="button" onClick={() => void removeKey()}>
                保存済みの API キーを削除
              </button>
            )}
          </div>
        </section>

        <section className="card">
          <label>
            モデル
            <select
              value={selectedModel}
              disabled={!models || loading}
              onChange={(event) => setSelectedModel(event.target.value)}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="hint">
              {models
                ? "この API キーで使えるモデルです。応答の速さを重視するなら、flash や flash-lite がおすすめです。"
                : "API キーを認証すると、使えるモデルが一覧に表示され、選べるようになります。"}
            </span>
          </label>
        </section>

        {notice && (
          <p className={`notice ${notice.kind}`} role="status">
            {notice.text}
          </p>
        )}

        <button type="submit" className="primary" disabled={loading}>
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
    </div>
  );
}
