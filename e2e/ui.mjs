// E2E: ポップアップ（同意・API キー誘導）と設定画面（保存・削除・同意取り消し）の動作を検証する。
// 事前に: npm run build && npx playwright install chromium
// 画面の画像は、shots（runSuite。PAGEVIZ_OUT_DIR を指定したときだけ残る）に書く。
import { AI_NOTICE_TEXT, CONSENT_VERSION, clearAllStorage } from "./helpers/shared.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { checkOptionsPage } from "./helpers/uiOptions.mjs";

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
  await popup.screenshot({ path: `${shots}/popup-consent.png`, fullPage: true });
  ok("未同意なら同意画面が出る", true);
  ok("同意前に AI 生成と誤りの可能性を示す", await popup.getByText(AI_NOTICE_TEXT, { exact: true }).isVisible());
  const terms = popup.getByRole("link", { name: "Gemini API 追加利用規約" });
  ok("同意前に 18 歳以上の条件と公式規約へのリンクを示す",
    await popup.getByText("18 歳以上").isVisible() && await terms.isVisible()
      && await terms.getAttribute("href") === "https://aistudio.google.com/docs/terms");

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

  await checkOptionsPage({ context, sw, id, check: ok, shots, errors });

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
