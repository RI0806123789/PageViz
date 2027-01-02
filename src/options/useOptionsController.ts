// 設定画面の、状態と操作（読み込み・別の画面の変更への追従・認証・保存・キーの削除・同意の取り消し）（#126。
// Options.tsx から分けた）。非同期の競合（遅れて返った一覧・削除との競合・自分の書き込みの通知）を、ここで扱う。
// Options.tsx は描画だけ。保存と通信は deps で受け取るので、jsdom の単体テストで確かめられる（useOptionsController.test.ts）。
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_MODEL } from "../shared/constants";
import { type ModelInfo, ModelListError, listModels } from "../shared/models";
import {
  clearApiKey,
  getApiKey,
  getSavedModel,
  hasConsent,
  type LocalStorageKey,
  revokeConsent,
  saveSettings,
  setApiKey,
  STORAGE_KEYS,
  subscribeLocalChanges,
} from "../shared/storage";
import { useMountedRef } from "../ui/useMountedRef";
import {
  type ModelListResult,
  type Notice,
  chooseModelForListing,
  decideModelToSave,
  failureNotice,
  staleListNotice,
  summarizeModelList,
} from "./modelSelection";
import { writeWithRollback } from "./storageSync";

/** 設定画面が外の世界に頼るもの。実際は storage.ts・models.ts（optionsDeps）、テストでは偽物。 */
export interface OptionsDeps {
  readonly getApiKey: typeof getApiKey;
  readonly setApiKey: typeof setApiKey;
  readonly clearApiKey: typeof clearApiKey;
  readonly getSavedModel: typeof getSavedModel;
  readonly saveSettings: typeof saveSettings;
  readonly hasConsent: typeof hasConsent;
  readonly revokeConsent: typeof revokeConsent;
  readonly subscribeLocalChanges: typeof subscribeLocalChanges;
  readonly listModels: typeof listModels;
}

export const optionsDeps: OptionsDeps = {
  getApiKey,
  setApiKey,
  clearApiKey,
  getSavedModel,
  saveSettings,
  hasConsent,
  revokeConsent,
  subscribeLocalChanges,
  listModels,
};

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function useOptionsController(deps: OptionsDeps = optionsDeps) {
  // 保存済みの API キー（画面の中でだけ持つ。表示はしない）
  const [apiKey, setApiKeyState] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState("");
  // 利用者が選んで保存したモデル。選んでいなければ null
  const [savedModel, setSavedModel] = useState<string | null>(null);
  const [selectedModel, setSelectedModelState] = useState<string>(DEFAULT_MODEL);
  // 遅れて届いた一覧が、取得を始めた時点の描画の値ではなく、今の選択を参照できるようにする（#302）。
  const selectedModelRef = useRef<string>(DEFAULT_MODEL);
  const setSelectedModel = useCallback((model: string): void => {
    selectedModelRef.current = model;
    setSelectedModelState(model);
  }, []);
  // 認証して取得した、使えるモデルの一覧。未認証・失敗なら null
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  // 別の画面の変更の通知は、描画の外で届くので、表示中の一覧を参照できるようにする。
  const modelsRef = useRef<ModelInfo[] | null>(null);
  useEffect(() => {
    modelsRef.current = models;
  }, [models]);
  const [loading, setLoading] = useState(false);
  // 保存済みの設定の読み込みが終わった（終わる前の操作は、空の状態で認証・保存してしまうので、受け付けない。#50）
  const [ready, setReady] = useState(false);
  const [operating, setOperating] = useState(false);
  const [consented, setConsented] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = !ready || loading || operating;
  const busyRef = useRef(false);

  const mountedRef = useMountedRef();
  const manualSelection = useRef(false);
  // 通信・削除の世代番号（遅れて完了した一覧が削除や新しい認証を上書きしないため）
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  // 自分自身の書き込みによる storage.onChanged と外部変更を見分ける参照値
  const knownApiKeyRef = useRef<string | null>(null);
  const knownSavedModelRef = useRef<string | null>(null);

  const cancelPendingRequest = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  // 閉じるときは、進行中の一覧の取得を打ち切る
  useEffect(() => cancelPendingRequest, [cancelPendingRequest]);

  // 進行中の一覧の取得を破棄し、世代を進める（遅れて返った結果を反映しない）。新しい世代番号を返す。
  // refetching には、続けて新しい取得を始めるかを渡す。
  const discardRequest = useCallback(
    (refetching: boolean): number => {
      cancelPendingRequest();
      setLoading(refetching);
      return ++requestIdRef.current;
    },
    [cancelPendingRequest],
  );

  // キーが変わった（消えた）ことを画面に反映する。前のキーの一覧と通知は、残さない。
  const applyKeyChange = useCallback((key: string | null, next: Notice | null): void => {
    setApiKeyState(key);
    setModels(null);
    setNotice(next);
  }, []);

  // 一覧を画面に反映する。保存済みのモデルがこのキーで使えない場合は、勝手に差し替えず、警告する。
  const applyModels = useCallback((list: ModelInfo[], saved: string | null, authenticated: boolean): string => {
    const manual = manualSelection.current && saved !== knownSavedModelRef.current;
    const { selected, notice: next } = summarizeModelList(list, saved, authenticated, manual);
    setModels(list);
    setSelectedModel(selected);
    setNotice(next);
    return selected;
  }, [setSelectedModel]);

  // 別の画面で保存されたモデルを、画面に反映する。未保存の手動の選択より、新しい保存値を優先する。
  const applyExternalModel = useCallback((saved: string | null): void => {
    if (saved === knownSavedModelRef.current) return;
    knownSavedModelRef.current = saved;
    setSavedModel(saved);
    manualSelection.current = false;
    setSelectedModel(saved ?? DEFAULT_MODEL);
    // 表示中の一覧にないモデルが保存されたら、直前が成功の通知や通知なしでも、その時点で伝える（#316）。
    // それ以外は、警告を、表示中の一覧と新しい保存済みモデルで出し直す（前のモデルの警告は残さず、
    // まだ当てはまる警告は消さない）。失敗と一覧の個数の通知は、そのまま残す（#263）
    const list = modelsRef.current;
    setNotice((current) => {
      if (list === null || current?.kind === "error") return current;
      const stale = staleListNotice(list, saved);
      if (stale) return stale;
      if (current?.kind !== "warn") return current;
      const { notice: next } = summarizeModelList(list, saved, false);
      return next.kind === "warn" ? next : null;
    });
  }, [setSelectedModel]);

  const fetchModelsForKey = useCallback(
    async (
      key: string,
      authenticated: boolean,
      typedToPersist?: string,
    ): Promise<ModelListResult | null> => {
      const reqId = discardRequest(true);
      const controller = new AbortController();
      abortRef.current = controller;
      if (authenticated) setNotice(null);

      try {
        const list = await deps.listModels(key, { signal: controller.signal });
        if (!mountedRef.current || requestIdRef.current !== reqId) return null;

        if (typedToPersist) {
          try {
            await writeWithRollback(knownApiKeyRef, typedToPersist, () => deps.setApiKey(typedToPersist));
          } catch (error) {
            if (!mountedRef.current || requestIdRef.current !== reqId) return null;
            setNotice(failureNotice("API キーの保存に失敗しました", error, [typedToPersist, knownApiKeyRef.current ?? ""]));
            return null;
          }
          if (!mountedRef.current || requestIdRef.current !== reqId) return null;
          setApiKeyState(typedToPersist);
          setKeyInput("");
        }
        // 優先するモデルは、取得を始めた時点の値ではなく、一覧が届いた今の値で決める。
        // 待っている間に、別の画面でモデルが保存されることがある（以前は、古い選択に戻した。#302）。
        const preferred = chooseModelForListing(
          selectedModelRef.current, knownSavedModelRef.current, manualSelection.current);
        return { list, selected: applyModels(list, preferred, authenticated) };
      } catch (error) {
        if (!mountedRef.current || requestIdRef.current !== reqId || isAbortError(error)) return null;
        if (!typedToPersist || typedToPersist === knownApiKeyRef.current) setModels(null);
        setNotice(error instanceof ModelListError
          ? { kind: "error", text: error.message }
          : failureNotice("モデル一覧の取得に失敗しました", error, [key, knownApiKeyRef.current ?? ""]));
        return null;
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (mountedRef.current && requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [deps, applyModels, discardRequest, mountedRef],
  );

  // 開いたとき: 保存済みの API キーがあれば、使えるモデルの一覧を取得する。
  useEffect(() => {
    // 初期読み込みより先に変更通知が届いた項目は、通知側の読み直しを優先する。
    const changedKeys = new Set<LocalStorageKey>();
    void (async () => {
      try {
        const [key, saved, consent] = await Promise.all([deps.getApiKey(), deps.getSavedModel(), deps.hasConsent()]);
        if (!mountedRef.current) return;
        if (!changedKeys.has(STORAGE_KEYS.settings)) {
          knownSavedModelRef.current = saved;
          setSavedModel(saved);
          // 新しいキーの一覧からすでに選んだモデルを保つ。
          if (saved) setSelectedModel(saved);
        }
        if (!changedKeys.has(STORAGE_KEYS.consent)) setConsented(consent);
        setReady(true);
        if (changedKeys.has(STORAGE_KEYS.apiKey)) return;
        knownApiKeyRef.current = key;
        setApiKeyState(key);
        if (!key) return;
        await fetchModelsForKey(key, false);
      } catch (error) {
        if (mountedRef.current) {
          setReady(true); // 読み込めなかった場合も、操作はできるようにする（エラーを出している）
          setNotice(failureNotice("設定の読み込みに失敗しました", error, [knownApiKeyRef.current ?? ""]));
        }
      }
    })();

    // 別の画面（ポップアップでの同意や別タブの設定画面）で行われた変更に追従する。
    return deps.subscribeLocalChanges((changed) => {
      for (const key of changed) changedKeys.add(key);
      void (async () => {
        try {
          if (changed.has(STORAGE_KEYS.consent)) {
            const consent = await deps.hasConsent();
            if (mountedRef.current) setConsented(consent);
          }
          if (changed.has(STORAGE_KEYS.settings)) {
            const saved = await deps.getSavedModel();
            if (mountedRef.current) applyExternalModel(saved);
          }
          if (changed.has(STORAGE_KEYS.apiKey)) {
            const nextKey = await deps.getApiKey();
            if (!mountedRef.current || nextKey === knownApiKeyRef.current) return;
            knownApiKeyRef.current = nextKey;
            const revision = discardRequest(!!nextKey);
            applyKeyChange(nextKey, null);
            if (nextKey) {
              const knownModel = knownSavedModelRef.current;
              let saved: string | null;
              try {
                saved = await deps.getSavedModel();
              } catch {
                if (mountedRef.current && revision === requestIdRef.current) setLoading(false);
                return;
              }
              if (!mountedRef.current || revision !== requestIdRef.current || nextKey !== knownApiKeyRef.current) return;
              // 読んでいる間に、モデルの変更の通知が先に反映されていたら、そちらを優先する。
              if (knownSavedModelRef.current === knownModel) applyExternalModel(saved);
              manualSelection.current = false;
              await fetchModelsForKey(nextKey, false);
            }
          }
        } catch {
          // 外部変更の同期失敗は画面を壊さない
        }
      })();
    });
  }, [deps, applyExternalModel, applyKeyChange, discardRequest, fetchModelsForKey, mountedRef, setSelectedModel]);

  // 描画前の連続操作も防ぐ。保存時の認証と書き込みは、まとめて 1 回の操作とする。
  const runExclusive = useCallback(
    async <T>(operation: () => Promise<T>, skipped: T): Promise<T> => {
      if (busy || busyRef.current) return skipped;
      busyRef.current = true;
      setOperating(true);
      try {
        return await operation();
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setOperating(false);
      }
    },
    [busy, mountedRef],
  );

  /** 入力したキー（なければ保存済みのキー）で認証し、使えるモデルを取得する。失敗したら null。 */
  const authenticateKey = useCallback(async (): Promise<ModelListResult | null> => {
    const typed = keyInput.trim();
    const key = typed || apiKey;
    if (!key) {
      setNotice({ kind: "warn", text: "API キーを入力してください。" });
      return null;
    }
    return fetchModelsForKey(key, true, typed || undefined);
  }, [apiKey, fetchModelsForKey, keyInput]);

  const saveModel = useCallback(async (): Promise<void> => {
    // 判断に使う一覧と選択。新しいキーが入力されていれば、まず認証し（失敗したら、何も保存しない）、
    // その結果を使う。状態（models・selectedModel）は、押した時点の描画の値のままで、認証で取り直した
    // 一覧を反映していない（新規インストールなら、一覧なし・既定のモデル）。以前は、それで判断して、
    // 一覧にないモデルを保存し、認証の警告を「保存しました。」で上書きした（#3）。
    let list = models;
    let selected = selectedModel;
    if (keyInput.trim()) {
      const result = await authenticateKey();
      if (!result) return;
      ({ list, selected } = result);
    }

    const decision = decideModelToSave(list, selected);
    if (!decision.ok) {
      setNotice(decision.notice);
      return;
    }
    const { model } = decision;

    try {
      await writeWithRollback(knownSavedModelRef, model, () => deps.saveSettings({ model }));
      if (!mountedRef.current) return;
      manualSelection.current = false;
      setSavedModel(model);
      setSelectedModel(model);
      setNotice({ kind: "ok", text: "保存しました。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice(failureNotice("設定の保存に失敗しました", error, [keyInput, knownApiKeyRef.current ?? ""]));
    }
  }, [authenticateKey, deps, keyInput, models, mountedRef, selectedModel, setSelectedModel]);

  const clearKey = useCallback(async (): Promise<void> => {
    discardRequest(false);
    try {
      await writeWithRollback(knownApiKeyRef, null, deps.clearApiKey);
      if (!mountedRef.current) return;
      applyKeyChange(null, { kind: "ok", text: "API キーを削除しました。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice(failureNotice("API キーの削除に失敗しました", error, [keyInput, knownApiKeyRef.current ?? ""]));
    }
  }, [applyKeyChange, deps, discardRequest, keyInput, mountedRef]);

  const clearConsent = useCallback(async (): Promise<void> => {
    try {
      await deps.revokeConsent();
      if (!mountedRef.current) return;
      setConsented(false);
      setNotice({ kind: "ok", text: "同意を取り消しました。次回の実行時に再度確認します。" });
    } catch (error) {
      if (!mountedRef.current) return;
      setNotice(failureNotice("同意の取り消しに失敗しました", error, [keyInput, knownApiKeyRef.current ?? ""]));
    }
  }, [deps, keyInput, mountedRef]);

  // 返す操作。usePopupJob.ts と同じく、使う値が変わらない限り、同じ関数を返す（#263）。
  const selectModel = useCallback((model: string): void => {
    manualSelection.current = true;
    setSelectedModel(model);
  }, [setSelectedModel]);
  const authenticate = useCallback(() => runExclusive(authenticateKey, null), [authenticateKey, runExclusive]);
  const save = useCallback(() => runExclusive(saveModel, undefined), [runExclusive, saveModel]);
  const removeKey = useCallback(() => runExclusive(clearKey, undefined), [clearKey, runExclusive]);
  const withdrawConsent = useCallback(() => runExclusive(clearConsent, undefined), [clearConsent, runExclusive]);

  return {
    apiKey,
    keyInput,
    setKeyInput,
    savedModel,
    selectedModel,
    setSelectedModel: selectModel,
    models,
    loading,
    consented,
    notice,
    busy,
    authenticate,
    save,
    removeKey,
    withdrawConsent,
  };
}
