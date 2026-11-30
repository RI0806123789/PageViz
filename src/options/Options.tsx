import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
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

/** 一覧の取得の結果。取得した一覧と、それに合わせて選んだモデル（使えるモデルがなければ、保存済みのもの、または空）。 */
interface ModelListResult {
  list: ModelInfo[];
  selected: string;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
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
  // 保存済みの設定の読み込みが終わった（終わる前の操作は、空の状態で認証・保存してしまうので、受け付けない。#50）
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [consented, setConsented] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = !ready || loading || saving;

  const mountedRef = useRef(true);
  // 通信・削除の世代番号（遅れて完了した listModels が削除や新しい認証を上書きしないため）
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  // 自分自身の書き込みによる storage.onChanged と外部変更を見分ける参照値
  const knownApiKeyRef = useRef<string | null>(null);
  const knownSavedModelRef = useRef<string | null>(null);

  const cancelPendingRequest = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingRequest();
    };
  }, [cancelPendingRequest]);

  // 一覧を画面に反映する。保存済みのモデルがこのキーで使えない場合は、勝手に差し替えず、警告する。
  const applyModels = useCallback((list: ModelInfo[], saved: string | null, authenticated: boolean): string => {
    setModels(list);
    if (list.length === 0) {
      const nextSelected = saved ?? "";
      setSelectedModel(nextSelected);
      setNotice({
        kind: "warn",
        text: `${authenticated ? "認証しましたが、" : ""}この API キーで図解に使えるモデルが見つかりませんでした。API キーの権限やプランを確認してください。`,
      });
      return nextSelected;
    }

    const nextSelected = saved ?? pickDefaultModel(list, DEFAULT_MODEL) ?? "";
    setSelectedModel(nextSelected);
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
    return nextSelected;
  }, []);

  const failWith = useCallback((error: unknown) => {
    setModels(null);
    setNotice({ kind: "error", text: error instanceof ModelListError ? error.message : String(error) });
  }, []);

  const fetchModelsForKey = useCallback(
    async (
      key: string,
      saved: string | null,
      authenticated: boolean,
      typedToPersist?: string,
    ): Promise<ModelListResult | null> => {
      cancelPendingRequest();
      const reqId = ++requestIdRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      if (authenticated) setNotice(null);

      try {
        const list = await listModels(key, { signal: controller.signal });
        if (!mountedRef.current || requestIdRef.current !== reqId) return null;

        if (typedToPersist) {
          // 自分の書き込みによる storage.onChanged を、外部の変更と取り違えないよう、先に記録する。
          // 書き込みに失敗したら、戻す（記録だけが進むと、保存されていないキーを「保存済み」と誤認する。#50）。
          const previousKey = knownApiKeyRef.current;
          knownApiKeyRef.current = typedToPersist;
          try {
            await setApiKey(typedToPersist);
          } catch (error) {
            knownApiKeyRef.current = previousKey;
            throw error;
          }
          if (!mountedRef.current || requestIdRef.current !== reqId) return null;
          setApiKeyState(typedToPersist);
          setKeyInput("");
        }
        return { list, selected: applyModels(list, saved, authenticated) };
      } catch (error) {
        if (!mountedRef.current || requestIdRef.current !== reqId || isAbortError(error)) return null;
        failWith(error);
        return null;
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (mountedRef.current && requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [applyModels, cancelPendingRequest, failWith],
  );

  // 開いたとき: 保存済みの API キーがあれば、使えるモデルの一覧を取得する。
  useEffect(() => {
    void (async () => {
      try {
        const [key, saved, consent] = await Promise.all([getApiKey(), getSavedModel(), hasConsent()]);
        if (!mountedRef.current) return;
        knownApiKeyRef.current = key;
        knownSavedModelRef.current = saved;
        setApiKeyState(key);
        setSavedModel(saved);
        setSelectedModel(saved ?? DEFAULT_MODEL);
        setConsented(consent);
        setReady(true);
        if (!key) return;
        await fetchModelsForKey(key, saved, false);
      } catch (error) {
        if (mountedRef.current) {
          setReady(true); // 読み込めなかった場合も、操作はできるようにする（エラーを出している）
          setNotice({
            kind: "error",
            text: `設定の読み込みに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
    })();
  }, [fetchModelsForKey]);

  // 別の画面（ポップアップでの同意や別タブの設定画面）で行われた変更に追従する。
  useEffect(() => {
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      void (async () => {
        try {
          if ("consent" in changes) {
            const consent = await hasConsent();
            if (mountedRef.current) setConsented(consent);
          }
          if ("settings" in changes) {
            const saved = await getSavedModel();
            if (mountedRef.current && saved !== knownSavedModelRef.current) {
              knownSavedModelRef.current = saved;
              setSavedModel(saved);
              if (saved) setSelectedModel(saved);
            }
          }
          if ("apiKey" in changes) {
            const nextKey = await getApiKey();
            if (!mountedRef.current || nextKey === knownApiKeyRef.current) return;
            knownApiKeyRef.current = nextKey;
            setApiKeyState(nextKey);
            if (!nextKey) {
              ++requestIdRef.current;
              cancelPendingRequest();
              setLoading(false);
              setModels(null);
            } else {
              const saved = await getSavedModel();
              if (!mountedRef.current) return;
              await fetchModelsForKey(nextKey, saved, false);
            }
          }
        } catch {
          // 外部変更の同期失敗は画面を壊さない
        }
      })();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [cancelPendingRequest, fetchModelsForKey]);

  /** 入力したキー（なければ保存済みのキー）で認証し、使えるモデルを取得する。失敗したら null。 */
  const authenticate = async (): Promise<ModelListResult | null> => {
    const typed = keyInput.trim();
    const key = typed || apiKey;
    if (!key) {
      setNotice({ kind: "warn", text: "API キーを入力してください。" });
      return null;
    }
    // 利用者が、プルダウンで選び直していれば、その選択を優先する（保存済みのモデルを渡すと、選んだものが破棄される。#50）。
    // 選び直していない（初期値のまま）なら、保存済みのモデル（なければ null）。
    const chosen = selectedModel !== (savedModel ?? DEFAULT_MODEL) && selectedModel !== "" ? selectedModel : savedModel;
    return fetchModelsForKey(key, chosen, true, typed || undefined);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;

    // 判断に使う一覧と選択。新しいキーが入力されていれば、まず認証し（失敗したら、何も保存しない）、
    // その結果を使う。状態（models・selectedModel）は、押した時点の描画の値のままで、認証で取り直した
    // 一覧を反映していない（新規インストールなら、一覧なし・既定のモデル）。以前は、それで判断して、
    // 一覧にないモデルを保存し、認証の警告を「保存しました。」で上書きした（#3）。
    let list = models;
    let selected = selectedModel;
    if (keyInput.trim()) {
      const result = await authenticate();
      if (!result) return;
      ({ list, selected } = result);
    }

    if (list !== null && list.length === 0) {
      setNotice({
        kind: "warn",
        text: "使えるモデルがないため保存できません。別の API キーで認証してください。",
      });
      return;
    }

    const model = selected.trim() || (list === null ? DEFAULT_MODEL : pickDefaultModel(list, DEFAULT_MODEL) ?? "");
    if (!model) {
      setNotice({ kind: "warn", text: "保存するモデルを選択してください。" });
      return;
    }
    // 一覧が分かっているときは、一覧にないモデル（このキーで使えないと分かっている、保存済みのもの）を保存しない。
    // 勝手に差し替えもしない（利用者が、一覧から選び直す）。
    if (list !== null && !list.some((item) => item.id === model)) {
      setNotice({
        kind: "warn",
        text: `モデル「${model}」は、この API キーで使えるモデルの一覧にないため、保存できません。下の一覧から選び直して、保存してください。`,
      });
      return;
    }

    setSaving(true);
    try {
      knownSavedModelRef.current = model;
      await saveSettings({ model });
      if (!mountedRef.current) return;
      setSavedModel(model);
      setSelectedModel(model);
      setNotice({ kind: "ok", text: "保存しました。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice({
        kind: "error",
        text: `設定の保存に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const removeKey = async () => {
    if (busy) return;
    ++requestIdRef.current;
    cancelPendingRequest();
    setLoading(false);
    setSaving(true);
    try {
      knownApiKeyRef.current = null;
      await clearApiKey();
      if (!mountedRef.current) return;
      setApiKeyState(null);
      setModels(null);
      setNotice({ kind: "ok", text: "API キーを削除しました。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice({
        kind: "error",
        text: `API キーの削除に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const withdrawConsent = async () => {
    if (busy) return;
    setSaving(true);
    try {
      await revokeConsent();
      if (!mountedRef.current) return;
      setConsented(false);
      setNotice({ kind: "ok", text: "同意を取り消しました。次回の実行時に再度確認します。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice({
        kind: "error",
        text: `同意の取り消しに失敗しました: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  // プルダウンの選択肢。保存済みのモデルが一覧にないときは、その旨を添えて残す。
  const hasUsableModels = models !== null && models.length > 0;
  const options: { id: string; label: string }[] = models ? [...models] : [];
  if (models && models.length > 0 && selectedModel && !models.some((model) => model.id === selectedModel)) {
    options.unshift({ id: selectedModel, label: `${selectedModel}（一覧にありません）` });
  }
  if (models && models.length === 0) {
    options.push({ id: selectedModel, label: selectedModel ? `${selectedModel}（利用可能なモデルなし）` : "利用可能なモデルがありません" });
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
              disabled={busy}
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
          <label>
            モデル
            <select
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
            <span className="hint">
              {hasUsableModels
                ? "この API キーで使えるモデルです。応答の速さを重視するなら、flash や flash-lite がおすすめです。"
                : models !== null
                  ? "この API キーで利用できるモデルが見つかりませんでした。"
                  : "API キーを認証すると、使えるモデルが一覧に表示され、選べるようになります。"}
            </span>
          </label>
        </section>

        {notice && (
          <p className={`notice ${notice.kind}`} role="status">
            {notice.text}
          </p>
        )}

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
