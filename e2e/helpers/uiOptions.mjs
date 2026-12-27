// E2E（ui スイート）の、設定画面の検査（#268。ui.mjs から分けた）: 認証・使えるモデルの一覧・保存・キーの削除・同意の取り消し。
import { checkOptionsSync } from "./optionsSync.mjs";

/**
 * 設定画面を開いて調べる。終わると、API キーと同意は、消えた状態になる。
 * @param {object} ctx
 *   context・sw・id・shots: runSuite が渡すもの。check: 検査の結果を記録する関数。
 *   errors: 画面のコンソール・ページのエラーを足す配列（呼び出し側が、最後に、空であることを確かめる）
 */
export async function checkOptionsPage({ context, sw, id, check: ok, shots, errors }) {
  // ---- 設定画面: 認証 → 使えるモデルのプルダウン ----
  // Google の models.list だけを差し替える。キーが "good-key" のときだけ成功し、それ以外は
  // 実際の Google の応答（ダミーのキーで確認したもの）と同じ形の 400 を返す。
  const MODEL_LIST = {
    models: [
      { name: "models/gemini-flash-latest", displayName: "Gemini Flash Latest", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.5-flash", displayName: "Gemini 3.5 Flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.1-flash-lite", displayName: "Gemini 3.1 Flash-Lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-embedding-001", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-2.5-flash-preview-tts", displayName: "TTS", supportedGenerationMethods: ["generateContent"] },
    ],
  };
  // 一覧の中身が違うキー（#3。認証の直後の「保存」の検査に使う）
  const without = (...ids) => ({ models: MODEL_LIST.models.filter((m) => !ids.includes(m.name.replace(/^models\//, ""))) });
  const OTHER_LISTS = {
    "no-latest-key": without("gemini-flash-latest"), // 既定のモデル（gemini-flash-latest）がない
    "no-lite-key": without("gemini-3.1-flash-lite"), // gemini-3.1-flash-lite がない
    "empty-key": without("gemini-flash-latest", "gemini-3.5-flash", "gemini-3.1-flash-lite"), // 図解に使えるモデルがない
  };
  const CORS = { "access-control-allow-origin": "*" };
  let listCalls = 0;
  let keyLeakedInUrl = false;
  await context.route("https://generativelanguage.googleapis.com/**", async (route) => {
    listCalls += 1;
    const request = route.request();
    const key = request.headers()["x-goog-api-key"];
    if (key && request.url().includes(key)) keyLeakedInUrl = true;
    const list = key === "good-key" ? MODEL_LIST : key && Object.hasOwn(OTHER_LISTS, key) ? OTHER_LISTS[key] : null;
    if (list) {
      return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify(list) });
    }
    const invalid = { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } };
    return route.fulfill({ status: 400, contentType: "application/json", headers: CORS, body: JSON.stringify(invalid) });
  });

  const options = await context.newPage();
  await options.setViewportSize({ width: 720, height: 760 });
  options.on("pageerror", (e) => errors.push(String(e)));
  options.on("console", (m) => {
    if (m.type() !== "error") return;
    // 無効なキーのテストで意図的に返す HTTP 400 に対する Chromium 標準のネットワーク通知は除外し、アプリ側のエラーだけを拾う
    if (
      m.location()?.url?.startsWith("https://generativelanguage.googleapis.com/") &&
      m.text().startsWith("Failed to load resource:")
    ) {
      return;
    }
    errors.push(m.text());
  });
  await options.goto(`chrome-extension://${id}/options.html`);
  const keyInput = options.getByLabel("Gemini API キー", { exact: true });
  const modelSelect = options.getByLabel("モデル", { exact: true });
  const optionTexts = () => modelSelect.locator("option").allInnerTexts();
  const stored = () => sw.evaluate(() => chrome.storage.local.get(["apiKey", "settings"]));

  ok("認証前: モデルの選択は無効で、「未確認」と分かる", (await modelSelect.isDisabled()) && (await optionTexts()).join().includes("未確認"));

  // 補足説明はラベルから分け、入力欄の説明として関連付ける（#193）。
  async function checkLabel(control, name, hintText) {
    await options.getByText(name, { exact: true }).click();
    ok(`${name}のラベルをクリックするとフォーカスが移る`, await control.evaluate((el) => el === document.activeElement));
    const hint = await control.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent);
    ok(`${name}の補足説明を参照できる`, hint?.includes(hintText));
  }
  await checkLabel(keyInput, "Gemini API キー", "Google AI Studio");

  // 無効なキー: 理由つきのエラーになり、キーは保存されない
  await keyInput.fill("bad-key");
  await options.getByRole("button", { name: "認証してモデルを取得" }).click();
  await options.getByText("API キーが無効です").waitFor();
  const errorText = await options.locator(".notice.error").innerText();
  ok("無効なキー: 原因（API_KEY_INVALID）つきのエラーを表示する", errorText.includes("API_KEY_INVALID") && errorText.includes("HTTP 400"), errorText.slice(0, 60));
  ok("無効なキー: キーは保存されない", (await stored()).apiKey === undefined);
  ok("無効なキー: モデルの選択は無効のまま", await modelSelect.isDisabled());

  // 有効なキー: 認証でき、使えるモデルだけがプルダウンに出る
  await keyInput.fill("good-key");
  await options.getByRole("button", { name: "認証してモデルを取得" }).click();
  await options.getByText("認証しました。使えるモデルは 3 個です。").waitFor();
  const texts = await optionTexts();
  ok("認証後: 使えるモデルがプルダウンに出る（3 個）", texts.length === 3, texts.join(" | "));
  ok("認証後: 図解に向かないモデル（embedding・TTS）は出ない", !texts.join().match(/embedding|tts/i));
  ok("認証後: モデルを選べる", await modelSelect.isEnabled());
  ok("認証後: 既定は gemini-flash-latest が選ばれる", (await modelSelect.inputValue()) === "gemini-flash-latest");
  ok("認証後: 認証できたキーが保存される", (await stored()).apiKey === "good-key");
  ok("認証後: 入力欄が空になり、キーが画面に残らない", (await keyInput.inputValue()) === "");
  ok("API キーは URL に載らない（ヘッダーで送る）", !keyLeakedInUrl);

  await checkLabel(modelSelect, "モデル", "この API キーで使えるモデルです");

  // 選んで保存
  await modelSelect.selectOption("gemini-3.1-flash-lite");
  await options.getByRole("button", { name: "保存", exact: true }).click();
  await options.getByText("保存しました。").waitFor();
  await options.screenshot({ path: `${shots}/options.png` });
  ok("選んだモデルが storage.local に保存される", (await stored()).settings?.model === "gemini-3.1-flash-lite");
  const syncKeys = await sw.evaluate(() => chrome.storage.sync.get(null));
  ok("API キーは storage.sync に入らない", Object.keys(syncKeys).length === 0);

  // 開き直すと、保存済みのキーで自動的に一覧を取得し、保存したモデルが選ばれている
  const callsBefore = listCalls;
  await options.reload();
  await options.getByText("使えるモデルは 3 個です。").waitFor();
  ok("開き直し: 保存済みのキーで、自動的に一覧を取得する", listCalls > callsBefore);
  ok("開き直し: 保存したモデルが選ばれている", (await modelSelect.inputValue()) === "gemini-3.1-flash-lite");

  // 保存済みのモデルが、このキーで使えない（一覧にない）場合: 勝手に差し替えず、警告する
  // （例: 「gemini-」を付け忘れたモデル名）
  await sw.evaluate(() => chrome.storage.local.set({ settings: { model: "3.1-flash-lite" } }));
  await options.reload();
  await options.getByText("一覧にありません。下の一覧から選び直して").waitFor();
  ok("一覧にないモデル: 警告を表示する", await options.locator(".notice.warn").isVisible());
  ok("一覧にないモデル: 勝手に別のモデルへ差し替えない", (await modelSelect.inputValue()) === "3.1-flash-lite");
  ok("一覧にないモデル: 「一覧にありません」と分かる", (await optionTexts()).join().includes("3.1-flash-lite（一覧にありません）"));
  await modelSelect.selectOption("gemini-3.5-flash");
  await options.getByRole("button", { name: "保存", exact: true }).click();
  await options.getByText("保存しました。").waitFor();
  ok("選び直して保存できる", (await stored()).settings?.model === "gemini-3.5-flash");

  // 無効なキーを入力して「保存」: 認証に失敗したら、何も保存しない
  await keyInput.fill("bad-key");
  await modelSelect.selectOption("gemini-3.1-flash-lite");
  await options.getByRole("button", { name: "保存", exact: true }).click();
  await options.getByText("API キーが無効です").waitFor();
  const afterBad = await stored();
  ok("無効なキーで保存: 保存済みのキーを壊さない", afterBad.apiKey === "good-key");
  ok("無効なキーで保存: モデルも保存しない", afterBad.settings?.model === "gemini-3.5-flash");
  await keyInput.fill("");

  // ---- 新しいキーを入れて、すぐ「保存」: 認証で得た一覧で判断する（#3）----
  // 以前の save() は、認証で一覧を取り直した後も、押した時点の描画の値（新規インストールなら、一覧なし・既定の
  // モデル）で判断し、一覧にないモデル名を保存したり、認証の警告を「保存しました。」で上書きしたりした。
  const saveButton = options.getByRole("button", { name: "保存", exact: true });
  const noticeText = () => options.locator(".notice").innerText().catch(() => "");
  // ストレージを置き換えて、設定画面を開き直す（キーがあれば、一覧の取得が終わるまで待つ）。同意は残す。
  const reopenWith = async (storage) => {
    await sw.evaluate(async (s) => {
      await chrome.storage.local.remove(["apiKey", "settings"]);
      if (s) await chrome.storage.local.set(s);
    }, storage);
    await options.reload();
    await saveButton.waitFor();
    if (storage?.apiKey) await options.getByText("使えるモデルは").waitFor();
  };
  // 認証が終わる（認証できたキーが保存される）まで待つ。
  const waitForStoredKey = async (key) => {
    for (let i = 0; i < 200; i += 1) {
      if ((await stored()).apiKey === key) return;
      await options.waitForTimeout(25);
    }
    throw new Error(`認証が終わらない（${key}）`);
  };
  // 「保存しました。」が出るか（出ないことを確かめるときは、短く待つ）。
  const savedShownWithin = (ms) => options.getByText("保存しました。").waitFor({ timeout: ms }).then(() => true, () => false);

  // 1. 新規インストールで、既定のモデル（gemini-flash-latest）がない一覧のキー
  await reopenWith(null);
  await keyInput.fill("no-latest-key");
  await saveButton.click();
  await options.getByText("保存しました。").waitFor();
  const first = (await stored()).settings?.model;
  ok("認証の直後の保存（#3）: 既定のモデルがない一覧なら、一覧から選んだモデルを保存する", first === "gemini-3.5-flash", `保存=${first}`);
  ok("認証の直後の保存（#3）: 画面の選択も、保存したモデルと同じ", (await modelSelect.inputValue()) === "gemini-3.5-flash");

  // 2. 新規インストールで、図解に使えるモデルが 0 個のキー
  await reopenWith(null);
  await keyInput.fill("empty-key");
  await saveButton.click();
  await waitForStoredKey("empty-key");
  const shownEmpty = await savedShownWithin(1000);
  const second = (await stored()).settings?.model;
  ok("認証の直後の保存（#3）: 使えるモデルが 0 個なら、モデルを保存しない", second === undefined, `保存=${second}`);
  ok("認証の直後の保存（#3）: 0 個なら、「保存しました。」ではなく、保存できない理由を出す", !shownEmpty && (await noticeText()).includes("保存できません"), await noticeText());

  // 3. 保存済みのモデル（gemini-3.1-flash-lite）が、新しいキーの一覧にない
  await reopenWith({ apiKey: "good-key", settings: { model: "gemini-3.1-flash-lite" } });
  await keyInput.fill("no-lite-key");
  await saveButton.click();
  await waitForStoredKey("no-lite-key");
  const shownMissing = await savedShownWithin(1000);
  ok("認証の直後の保存（#3）: 保存済みのモデルが一覧になければ、「保存しました。」で警告を消さない", !shownMissing && (await options.locator(".notice.warn").isVisible()), await noticeText());
  ok("認証の直後の保存（#3）: 一覧にないモデルは、勝手に差し替えない", (await stored()).settings?.model === "gemini-3.1-flash-lite" && (await modelSelect.inputValue()) === "gemini-3.1-flash-lite");
  await saveButton.click();
  const shownAgain = await savedShownWithin(1000);
  ok("一覧にないモデル: 選び直さずに、もう一度「保存」を押しても、保存しない", !shownAgain && (await noticeText()).includes("保存できません"), await noticeText());
  await modelSelect.selectOption("gemini-3.5-flash");
  await saveButton.click();
  await options.getByText("保存しました。").waitFor();
  ok("一覧にないモデル: 一覧から選び直すと、保存できる", (await stored()).settings?.model === "gemini-3.5-flash");

  await checkOptionsSync({ context, id, options, sw, check: ok, reopenWith });

  // 後の検査のために、この節の前の状態（good-key・gemini-3.5-flash）に戻す
  await reopenWith({ apiKey: "good-key", settings: { model: "gemini-3.5-flash" } });

  await options.getByRole("button", { name: "保存済みの API キーを削除" }).click();
  await options.getByText("API キーを削除しました。").waitFor();
  ok("API キーを削除できる", (await stored()).apiKey === undefined);
  ok("API キーを削除すると、モデルの選択は無効に戻る", await modelSelect.isDisabled());
  await options.getByRole("button", { name: "同意を取り消す" }).click();
  ok("同意を取り消せる", (await sw.evaluate(() => chrome.storage.local.get("consent"))).consent === undefined);
}
