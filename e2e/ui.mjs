// E2E: ポップアップ（同意・API キー誘導）と設定画面（保存・削除・同意取り消し）の動作を検証する。
// 事前に: npm run build && npx playwright install chromium
// 画面の画像は、shots（runSuite。PAGEVIZ_OUT_DIR を指定したときだけ残る）に書く。
import { CONSENT_VERSION, clearAllStorage } from "./helpers/shared.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { checkOptionsSync } from "./helpers/optionsSync.mjs";

// このスイートは、設定画面・ポップアップだけを調べ、タブを URL で探して START を送ることがない。
// そのため、マニフェストを書き換えず、本番どおりの権限（dist/ のまま）で読み込む。
await runSuite("ui", { patchManifest: false, launch: { viewport: { width: 360, height: 520 } } }, async ({ context, sw, id, check: ok, shots }) => {
  // 開発用ビルド（build:dev）の dist/ でも「未同意・キー未設定」から検証できるよう、onInstalled の初期化後にストレージを空にする。
  await clearAllStorage(sw);

  // ---- ポップアップ（未同意・キー未設定の初期状態）----
  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", (e) => errors.push(String(e)));
  popup.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
  await popup.screenshot({ path: `${shots}/popup-idle.png` });
  ok("ポップアップが描画される", true);

  await popup.getByRole("button", { name: "ページを図解する" }).click();
  await popup.getByRole("button", { name: "同意して実行" }).waitFor();
  await popup.screenshot({ path: `${shots}/popup-consent.png` });
  ok("未同意なら同意画面が出る", true);

  await popup.getByRole("button", { name: "キャンセル" }).click();
  await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
  ok("キャンセルで元の画面に戻る", true);

  // 同意 → キー未設定の案内
  await popup.getByRole("button", { name: "ページを図解する" }).click();
  await popup.getByRole("button", { name: "同意して実行" }).click();
  await popup.getByText("API キーが未設定です").waitFor();
  await popup.screenshot({ path: `${shots}/popup-nokey.png` });
  ok("同意後、キー未設定なら設定への誘導を通知する", await popup.getByRole("status").getByText("API キーが未設定です").isVisible());
  const consent = await sw.evaluate(async () => (await chrome.storage.local.get("consent")).consent);
  ok("同意がストレージに保存される", consent?.version === CONSENT_VERSION);

  // 遅い環境（CI の runner など）でも、同意の直後に案内が出ること（#34 の CI の theme で見つかった競合）。
  // 以前は、job.status を見る useEffect が、START の応答（NO_API_KEY）の後に遅れて走り、案内を消していた。
  // ポップアップの CPU を 6 倍遅くすると、変更前のビルドでは、20 回中 20 回、案内が出なかった。
  {
    const TRIES = 3;
    let shownCount = 0;
    const slow = await context.newPage();
    const cdp = await context.newCDPSession(slow);
    for (let i = 0; i < TRIES; i += 1) {
      await sw.evaluate(() => chrome.storage.local.remove("consent"));
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      await slow.goto(`chrome-extension://${id}/popup.html`);
      await slow.getByRole("button", { name: "ページを図解する" }).click();
      await slow.getByRole("button", { name: "同意して実行" }).click();
      const shown = await slow
        .getByText("API キーが未設定です")
        .waitFor({ timeout: 5000 })
        .then(() => true, () => false);
      if (shown) shownCount += 1;
    }
    await slow.close();
    ok("CPU が遅くても、同意の直後に、キー未設定の案内が出る", shownCount === TRIES, `${shownCount}/${TRIES} 回`);
  }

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

  // ---- 生成中の円形プログレスバー（ポップアップのタブ自身の処理状態を書き換えて確認）----
  const popupTabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  const setJob = (state) => popup.evaluate(([k, s]) => chrome.storage.session.set({ [k]: s }), [`job:${popupTabId}`, state]);
  const now = Date.now();
  await popup.bringToFront();
  await setJob({ status: "loading", stage: "generate", startedAt: now - 5000, stageStartedAt: now - 1000 });
  const bar = popup.getByRole("progressbar");
  await bar.waitFor({ timeout: 3000 });
  ok("生成中: 「生成中…」と表示される", await popup.getByRole("heading", { name: "生成中…" }).isVisible());
  ok("生成中: 円形プログレスバーが表示される", await bar.isVisible());
  const v1 = Number(await bar.getAttribute("aria-valuenow"));
  ok("生成中: 現在の段階（図解の生成）が示される", (await popup.locator(".step.current").innerText()).includes("図解の生成"));
  ok("生成中: 完了した段階にチェック（準備・本文の抽出）", (await popup.locator(".step.done").count()) === 2);
  ok("生成中: 経過秒数が表示される", Number(await popup.locator(".ring-seconds").innerText()) >= 5);
  ok("生成中: 目安である旨が表示される", await popup.getByText("進み具合は目安です").isVisible());
  await popup.screenshot({ path: `${shots}/popup-progress.png` });
  await popup.waitForTimeout(1600);
  const v2 = Number(await bar.getAttribute("aria-valuenow"));
  ok("生成中: 時間とともに進み具合が増える", v2 > v1, `${v1} → ${v2}`);
  ok("生成中: 完了前に 100% にならない", v2 < 100);
  const fillOffset = await popup.locator(".ring-fill").getAttribute("stroke-dashoffset");
  // 円周は、画面の円の半径（r 属性。GenerationProgress.tsx の RADIUS）から求める（半径を、この検査に書き写さない）。
  const ringRadius = Number(await popup.locator(".ring-fill").getAttribute("r"));
  ok("生成中: 円の半径が読み取れる", Number.isFinite(ringRadius) && ringRadius > 0, `r=${ringRadius}`);
  ok("生成中: 円弧が進み具合に対応する", Number(fillOffset) > 0 && Number(fillOffset) < 2 * Math.PI * ringRadius,
    `dashoffset=${fillOffset} / 円周=${(2 * Math.PI * ringRadius).toFixed(1)}`);

  // ---- 「中止」ボタン ----
  const cancelButton = popup.getByRole("button", { name: "中止" });
  ok("生成中: 「中止」ボタンが表示される", await cancelButton.isVisible());
  ok("生成中: 「ページを図解する」ボタンは隠れる（押せないボタンと並べない）", (await popup.getByRole("button", { name: "ページを図解する" }).count()) === 0);
  await cancelButton.click();
  await popup.getByText("生成を中止しました。元のページは変更されていません。").waitFor({ timeout: 3000 });
  ok("中止: プログレスバーが消える", (await popup.getByRole("progressbar").count()) === 0);
  ok("中止: 「中止しました」の通知が出る", await popup.locator(".notice.ok").isVisible());
  ok("中止: 「ページを図解する」ボタンが戻る（もう一度実行できる）", await popup.getByRole("button", { name: "ページを図解する" }).isEnabled());
  ok("中止: サービスワーカーに伝わり、状態が待機に戻る", (await popup.evaluate(([t]) => chrome.runtime.sendMessage({ type: "GET_STATE", tabId: t }), [popupTabId])).status === "idle");

  await setJob({ status: "loading", stage: "render", startedAt: now - 9000, stageStartedAt: Date.now() });
  await popup.locator(".step.current").getByText("表示").waitFor({ timeout: 3000 });
  ok("段階が進むと、完了の印が増える", (await popup.locator(".step.done").count()) === 3);
  ok("段階が進むと、進み具合も前進する", Number(await bar.getAttribute("aria-valuenow")) >= 90);

  await setJob({ status: "done" });
  await popup.getByRole("button", { name: "元の表示に戻す" }).waitFor({ timeout: 3000 });
  ok("完了すると、プログレスバーが消える", (await popup.getByRole("progressbar").count()) === 0);
  ok("完了を通知する", await popup.getByRole("status").getByText("図解を表示しています。").isVisible());
  await setJob({ status: "error", code: "EMPTY_PAGE", message: "本文がありません。" });
  await popup.getByText("本文がありません。").waitFor({ timeout: 3000 });
  ok("エラーは alert で通知する", await popup.getByRole("alert").getByText("本文がありません。").isVisible());
  await popup.evaluate((k) => chrome.storage.session.remove(k), `job:${popupTabId}`);

  ok("コンソール/ページエラーがない", errors.length === 0, errors.join(" | "));
});
