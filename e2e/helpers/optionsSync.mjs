// #65・#68: 実際の設定画面を2枚開き、一方の書き込み失敗後に他方から同じ値へ変更する。
export async function checkOptionsSync({ context, id, options, sw, check, reopenWith }) {
  const peer = await context.newPage();
  const selected = options.getByLabel("モデル");
  const save = options.getByRole("button", { name: "保存", exact: true });
  const remove = options.getByRole("button", { name: "保存済みの API キーを削除" });
  const reset = async () => {
    await reopenWith({ apiKey: "good-key", settings: { model: "gemini-flash-latest" } });
    await peer.goto(`chrome-extension://${id}/options.html`);
    await peer.getByText("使えるモデルは 3 個です。").waitFor();
  };
  // 対象画面の次の1回だけ拒否する。他方の画面と、本物の storage.onChanged は差し替えない。
  const failNext = (method, key) => options.evaluate(({ method, key }) => {
    const area = chrome.storage.local;
    const original = area[method].bind(area);
    area[method] = (...args) => {
      const value = args[0];
      const matches = method === "set" ? Object.hasOwn(value, key) : value === key;
      if (!matches) return original(...args);
      area[method] = original;
      return Promise.reject(new Error("injected-storage-write-failure"));
    };
  }, { method, key });
  const failed = () => options.getByText("injected-storage-write-failure").waitFor();
  const stored = () => sw.evaluate(() => chrome.storage.local.get(["apiKey", "settings"]));
  const eventually = (fn, arg) => options.waitForFunction(fn, arg, { timeout: 2000 }).then(() => true, () => false);

  try {
    await reset();
    await failNext("set", "settings");
    await selected.selectOption("gemini-3.1-flash-lite");
    await save.click();
    await failed();
    check("モデル保存の失敗: 保存済みの値を壊さない", (await stored()).settings?.model === "gemini-flash-latest");
    // 失敗した選択のままだと同期しなくても同じ表示になるため、未保存の選択を変えてから調べる。
    await selected.selectOption("gemini-flash-latest");
    await peer.getByLabel("モデル").selectOption("gemini-3.1-flash-lite");
    await peer.getByRole("button", { name: "保存", exact: true }).click();
    await peer.getByText("保存しました。").waitFor();
    check("モデル保存の失敗後: 別画面が保存した同じ値に表示が追従する",
      await eventually(() => document.querySelector("select").value === "gemini-3.1-flash-lite"));

    await reset();
    await failNext("set", "apiKey");
    await options.getByLabel("Gemini API キー").fill("no-lite-key");
    await options.getByRole("button", { name: "認証してモデルを取得" }).click();
    await failed();
    check("認証したキーの保存失敗: 保存済みのキーを壊さない", (await stored()).apiKey === "good-key");
    await options.getByLabel("Gemini API キー").fill("");
    await peer.getByLabel("Gemini API キー").fill("no-lite-key");
    await peer.getByRole("button", { name: "認証してモデルを取得" }).click();
    await peer.getByText("認証しました。使えるモデルは 2 個です。").waitFor();
    check("認証したキーの保存失敗後: 別画面が保存した同じキーの一覧を取得する",
      await eventually(() => document.querySelector("select").options.length === 2 && !document.querySelector("select").disabled));

    await reset();
    await failNext("remove", "apiKey");
    await remove.click();
    await failed();
    check("キー削除の失敗: 保存済みのキーと表示を維持する",
      (await stored()).apiKey === "good-key" && await remove.isVisible() && await selected.isEnabled());
    await peer.getByRole("button", { name: "保存済みの API キーを削除" }).click();
    await peer.getByText("API キーを削除しました。").waitFor();
    check("キー削除の失敗後: 別画面の削除に追従してモデルを無効にする",
      await eventually(() => document.querySelector("select").disabled));
    check("キー削除の失敗後: 別画面の削除に追従して削除ボタンを隠す", await remove.isHidden());
  } finally {
    await peer.close();
  }
}
