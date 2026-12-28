// 設定画面の状態と操作（useOptionsController.ts。#126）。以前は、実 Chromium の e2e/ui.mjs でしか確かめられなかった
// 非同期の競合（自分の書き込みの通知・別の画面の変更・削除と、遅れて返った一覧）を、偽の deps で確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "../shared/models";
import type { LocalStorageKey } from "../shared/storage";
import { flush, renderHookForTest } from "../ui/renderHookForTest";
import { type OptionsDeps, useOptionsController } from "./useOptionsController";

const MODELS: ModelInfo[] = [{ id: "gemini-a", label: "Gemini A" }];
const KEY = "AIza" + "x".repeat(35);
const NEW_KEY = "AIza" + "y".repeat(35);

function makeDeps(initial: { apiKey?: string | null; model?: string | null; consent?: boolean } = {}) {
  const store = { apiKey: initial.apiKey ?? null, model: initial.model ?? null, consent: initial.consent ?? true };
  let emit: (changed: ReadonlySet<LocalStorageKey>) => void = () => undefined;
  const deps: OptionsDeps = {
    getApiKey: vi.fn(async () => store.apiKey),
    setApiKey: vi.fn(async (key: string) => {
      store.apiKey = key;
    }),
    clearApiKey: vi.fn(async () => {
      store.apiKey = null;
    }),
    getSavedModel: vi.fn(async () => store.model),
    saveSettings: vi.fn(async ({ model }: { model: string }) => {
      store.model = model;
    }),
    hasConsent: vi.fn(async () => store.consent),
    revokeConsent: vi.fn(async () => {
      store.consent = false;
    }),
    subscribeLocalChanges: vi.fn((onChange: (changed: ReadonlySet<LocalStorageKey>) => void) => {
      emit = onChange;
      return () => {
        emit = () => undefined;
      };
    }),
    listModels: vi.fn(async () => MODELS),
  };
  return { deps, store, emit: (...keys: LocalStorageKey[]) => emit(new Set(keys)) };
}

let unmount: (() => void) | null = null;
afterEach(() => {
  unmount?.();
  unmount = null;
});

function render(deps: OptionsDeps) {
  const hook = renderHookForTest(() => useOptionsController(deps));
  unmount = hook.unmount;
  return hook;
}

describe("useOptionsController", () => {
  it("開いたとき、保存済みのキーで一覧を取り、同意の状態を読む", async () => {
    const { deps } = makeDeps({ apiKey: KEY });
    const hook = render(deps);
    await flush();
    expect(deps.listModels).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.listModels).mock.calls[0]![0]).toBe(KEY);
    expect(hook.current()).toMatchObject({ apiKey: KEY, models: MODELS, busy: false, consented: true });
  });

  it("初期読み込みが遅れても、別の画面で変えたキーと同意、新しい一覧の選択を保つ", async () => {
    const { deps, store, emit } = makeDeps();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(deps.getApiKey).mockReturnValueOnce(pending.then(() => KEY));
    vi.mocked(deps.hasConsent).mockReturnValueOnce(pending.then(() => false));
    const hook = render(deps);
    store.apiKey = NEW_KEY;
    emit("apiKey", "consent");
    await flush();
    expect(hook.current()).toMatchObject({ apiKey: NEW_KEY, models: MODELS, consented: true });

    release();
    await flush();
    expect(deps.listModels).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.listModels).mock.calls[0]![0]).toBe(NEW_KEY);
    expect(hook.current()).toMatchObject({
      apiKey: NEW_KEY, models: MODELS, selectedModel: "gemini-a", consented: true, busy: false,
    });
  });

  it("初期読み込み中にモデルだけが変わったら、初期のキーで一覧を取り、新しいモデルを選ぶ", async () => {
    const { deps, store, emit } = makeDeps({ apiKey: KEY });
    let release!: (model: string) => void;
    vi.mocked(deps.getSavedModel).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const hook = render(deps);
    store.model = "gemini-a";
    emit("settings");
    await flush();
    release("old");
    await flush();
    expect(hook.current()).toMatchObject({
      apiKey: KEY, models: MODELS, savedModel: "gemini-a", selectedModel: "gemini-a", consented: true, busy: false,
    });
  });

  it("初回の一覧が届く前にモデルが変更されたら、最新の選択で警告を判定する", async () => {
    const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "old" });
    let release!: (list: ModelInfo[]) => void;
    vi.mocked(deps.listModels).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const hook = render(deps);
    await flush();
    store.model = "gemini-a";
    emit("settings");
    await flush();
    release(MODELS);
    await flush();
    expect(hook.current()).toMatchObject({ savedModel: "gemini-a", selectedModel: "gemini-a", notice: { kind: "ok" } });
  });

  it("別の画面でキーが消されたら、一覧を捨てる。同意の取り消しにも追従する", async () => {
    const { deps, store, emit } = makeDeps({ apiKey: KEY });
    const hook = render(deps);
    await flush();
    store.apiKey = null;
    store.consent = false;
    emit("apiKey", "consent");
    await flush();
    expect(hook.current()).toMatchObject({ apiKey: null, models: null, consented: false });
  });

  it("自分が書いたキーの変更の通知では、一覧を取り直さない（参照値で見分ける）", async () => {
    const { deps, emit } = makeDeps();
    const hook = render(deps);
    await flush();
    hook.current().setKeyInput(NEW_KEY);
    await flush();
    await hook.current().authenticate();
    await flush();
    expect(deps.setApiKey).toHaveBeenCalledWith(NEW_KEY);
    expect(deps.listModels).toHaveBeenCalledTimes(1);

    emit("apiKey"); // 自分の書き込みの通知
    await flush();
    expect(deps.listModels).toHaveBeenCalledTimes(1);
    expect(hook.current()).toMatchObject({ apiKey: NEW_KEY, keyInput: "", models: MODELS });
  });

  it("一覧の取得の途中でキーを削除したら、遅れて返った一覧を反映しない", async () => {
    const { deps } = makeDeps({ apiKey: KEY });
    let release: (list: ModelInfo[]) => void = () => undefined;
    vi.mocked(deps.listModels).mockImplementationOnce(
      () =>
        new Promise<ModelInfo[]>((resolve) => {
          release = resolve;
        }),
    );
    const hook = render(deps);
    await flush();
    expect(hook.current().busy).toBe(true); // 一覧の取得中

    // 取得中は busy なので削除を受け付けない。別の画面での削除として、外から消す
    vi.mocked(deps.getApiKey).mockResolvedValue(null);
    vi.mocked(deps.subscribeLocalChanges).mock.calls[0]![0](new Set(["apiKey"]));
    await flush();
    release(MODELS);
    await flush();
    expect(hook.current()).toMatchObject({ apiKey: null, models: null, busy: false });
  });

  it.each(["authenticate", "save", "removeKey", "withdrawConsent"] as const)(
    "%s の開始直後は、描画を待たずに他の操作も連打も防ぐ",
    async (operation) => {
      const { deps } = makeDeps({ apiKey: KEY });
      const hook = render(deps);
      await flush();
      const actions = hook.current();
      const pending = actions[operation]();
      await Promise.all([actions.authenticate(), actions.save(), actions.removeKey(), actions.withdrawConsent()]);
      await pending;
      await flush();
      expect(deps.listModels).toHaveBeenCalledTimes(operation === "authenticate" ? 2 : 1);
      expect(deps.saveSettings).toHaveBeenCalledTimes(operation === "save" ? 1 : 0);
      expect(deps.clearApiKey).toHaveBeenCalledTimes(operation === "removeKey" ? 1 : 0);
      expect(deps.revokeConsent).toHaveBeenCalledTimes(operation === "withdrawConsent" ? 1 : 0);
      expect(hook.current().busy).toBe(false);
    },
  );

  it("同じキーの再認証で保存だけ失敗したら、保存エラーを通知して元の一覧を保つ", async () => {
    const { deps } = makeDeps({ apiKey: KEY });
    const hook = render(deps);
    await flush();
    hook.current().setKeyInput(KEY);
    await flush();
    vi.mocked(deps.listModels).mockResolvedValueOnce([]);
    vi.mocked(deps.setApiKey).mockRejectedValueOnce(new Error("書き込みエラー"));

    expect(await hook.current().authenticate()).toBeNull();
    await flush();
    expect(deps.setApiKey).toHaveBeenCalledWith(KEY);
    expect(hook.current()).toMatchObject({
      busy: false,
      models: MODELS,
      notice: { kind: "error", text: expect.stringContaining("API キーの保存に失敗しました") },
    });
  });

  it("保存時に新しいキーの認証に失敗したら書き込まず、再試行では取得したモデルを保存する", async () => {
    const { deps, store } = makeDeps();
    const hook = render(deps);
    await flush();
    hook.current().setKeyInput(NEW_KEY);
    await flush();
    vi.mocked(deps.listModels).mockRejectedValueOnce(new Error("認証失敗"));
    await hook.current().save();
    await flush();
    expect(deps.setApiKey).not.toHaveBeenCalled();
    expect(deps.saveSettings).not.toHaveBeenCalled();
    expect(hook.current()).toMatchObject({ busy: false, keyInput: NEW_KEY, notice: { kind: "error" } });

    const actions = hook.current();
    vi.mocked(deps.saveSettings).mockImplementationOnce(async ({ model }) => {
      // 認証が済んでも、設定の書き込み中は同じ描画の削除操作を受け付けない。
      await actions.removeKey();
      store.model = model;
    });
    await actions.save();
    await flush();
    expect(deps.clearApiKey).not.toHaveBeenCalled();
    expect(deps.setApiKey).toHaveBeenCalledBefore(vi.mocked(deps.saveSettings));
    expect(store).toMatchObject({ apiKey: NEW_KEY, model: "gemini-a" });
    expect(hook.current()).toMatchObject({ busy: false, keyInput: "", models: MODELS });
  });

  it("キーの削除に失敗したら一覧を保ち、再試行でキーと一覧を消す", async () => {
    const { deps, store } = makeDeps({ apiKey: KEY });
    const hook = render(deps);
    await flush();
    vi.mocked(deps.clearApiKey).mockRejectedValueOnce(new Error("削除失敗"));
    await hook.current().removeKey();
    await flush();
    expect(hook.current()).toMatchObject({ busy: false, apiKey: KEY, models: MODELS, notice: { kind: "error" } });
    await hook.current().removeKey();
    await flush();
    expect(store.apiKey).toBeNull();
    expect(hook.current()).toMatchObject({ busy: false, apiKey: null, models: null, notice: { kind: "ok" } });
  });

  it("保存: 一覧にあるモデルを保存し、知らせる。同意の取り消しも保存する", async () => {
    const { deps } = makeDeps({ apiKey: KEY });
    const hook = render(deps);
    await flush();
    await hook.current().save();
    await flush();
    expect(deps.saveSettings).toHaveBeenCalledWith({ model: "gemini-a" });
    expect(hook.current()).toMatchObject({ savedModel: "gemini-a", notice: { kind: "ok" } });

    await hook.current().withdrawConsent();
    await flush();
    expect(hook.current().consented).toBe(false);
  });
});

it("別キーの認証失敗でも元の一覧で一覧外モデルの保存を拒否する", async () => {
  const { deps } = makeDeps({ apiKey: KEY, model: "missing" });
  const hook = render(deps);
  await flush();
  hook.current().setKeyInput(NEW_KEY);
  await flush();
  vi.mocked(deps.listModels).mockRejectedValueOnce(new Error("failed"));
  await hook.current().authenticate();
  await flush();
  expect(hook.current().models).toEqual(MODELS);
  hook.current().setKeyInput("");
  await flush();
  await hook.current().save();
  expect(deps.saveSettings).not.toHaveBeenCalled();
});

it("外部変更のモデル読み取り中に削除されたキーを再利用しない", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY });
  const hook = render(deps);
  await flush();
  let finish!: () => void;
  vi.mocked(deps.getSavedModel).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve(null);
  }));
  store.apiKey = NEW_KEY;
  emit("apiKey");
  await flush();
  store.apiKey = null;
  emit("apiKey");
  await flush();
  finish();
  await flush();
  expect(deps.listModels).toHaveBeenCalledTimes(1);
  expect(hook.current()).toMatchObject({ apiKey: null, models: null, notice: null });
});

it("モデル未保存でキーを変更すると新しい一覧から既定値を選ぶ", async () => {
  const { deps } = makeDeps({ apiKey: KEY });
  const hook = render(deps);
  await flush();
  hook.current().setKeyInput(NEW_KEY);
  await flush();
  vi.mocked(deps.listModels).mockResolvedValueOnce([{ id: "gemini-b", label: "B" }]);
  await hook.current().save();
  expect(deps.saveSettings).toHaveBeenCalledWith({ model: "gemini-b" });
});

it.each(["local", "external"])("キー削除後も画面に残る手動選択を保存する (%s)", async (source) => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "gemini-a" });
  vi.mocked(deps.listModels).mockResolvedValue([...MODELS, { id: "gemini-b", label: "B" }]);
  const hook = render(deps);
  await flush();
  hook.current().setSelectedModel("gemini-b");
  await flush();
  if (source === "local") {
    await hook.current().removeKey();
  } else {
    store.apiKey = null;
    emit("apiKey");
  }
  await flush();
  expect(hook.current()).toMatchObject({ apiKey: null, selectedModel: "gemini-b" });
  hook.current().setKeyInput(NEW_KEY);
  await flush();
  await hook.current().save();
  expect(deps.saveSettings).toHaveBeenCalledWith({ model: "gemini-b" });
});

it("別の画面でモデルだけが保存し直されたら、前のモデルについての警告を消す", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "missing" });
  const hook = render(deps);
  await flush();
  expect(hook.current()).toMatchObject({ savedModel: "missing", notice: { kind: "warn" } });
  store.model = "gemini-a";
  emit("settings");
  await flush();
  expect(hook.current()).toMatchObject({ savedModel: "gemini-a", selectedModel: "gemini-a", models: MODELS, notice: null });
  expect(deps.listModels).toHaveBeenCalledTimes(1);
});

it("別の画面で保存し直されたモデルも一覧になければ、新しいモデルの警告に出し直す", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "missing-1" });
  const hook = render(deps);
  await flush();
  store.model = "missing-2";
  emit("settings");
  await flush();
  expect(hook.current().notice).toMatchObject({ kind: "warn", text: expect.stringContaining("missing-2") });
});

it("使えるモデルがないキーの警告は、別の画面でモデルが保存し直されても残す", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "gemini-a" });
  vi.mocked(deps.listModels).mockResolvedValueOnce([]);
  const hook = render(deps);
  await flush();
  const before = hook.current().notice;
  expect(before).toMatchObject({ kind: "warn" });
  store.model = "gemini-b";
  emit("settings");
  await flush();
  expect(hook.current()).toMatchObject({ savedModel: "gemini-b", notice: before });
});

it("別の画面でモデルだけが保存し直されても、一覧の取得の失敗の通知は残す", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY, model: "gemini-a" });
  vi.mocked(deps.listModels).mockRejectedValueOnce(new Error("failed"));
  const hook = render(deps);
  await flush();
  store.model = "gemini-b";
  emit("settings");
  await flush();
  expect(hook.current()).toMatchObject({ savedModel: "gemini-b", notice: { kind: "error" } });
});

it("自分が保存したモデルの変更の通知では、「保存しました。」を消さない", async () => {
  const { deps, emit } = makeDeps({ apiKey: KEY });
  const hook = render(deps);
  await flush();
  await hook.current().save();
  await flush();
  emit("settings"); // 自分の書き込みの通知
  await flush();
  expect(hook.current().notice).toEqual({ kind: "ok", text: "保存しました。" });
});

it("操作の関数は、使う値が変わらない再描画では同じものを返し、変わったら新しい値で動く", async () => {
  const { deps, store, emit } = makeDeps({ apiKey: KEY });
  const hook = render(deps);
  await flush();
  const before = hook.current();
  store.consent = false;
  emit("consent");
  await flush();
  const after = hook.current();
  expect(after.consented).toBe(false); // 再描画された
  for (const name of ["authenticate", "save", "removeKey", "withdrawConsent", "setSelectedModel"] as const) {
    expect(after[name], name).toBe(before[name]);
  }

  after.setKeyInput(NEW_KEY);
  await flush();
  await hook.current().authenticate();
  expect(vi.mocked(deps.listModels).mock.calls.at(-1)![0]).toBe(NEW_KEY);
});
