// E2E: ポップアップ（同意・API キー誘導）と設定画面（保存・削除・同意取り消し）の動作を検証する。
// 事前に: npm run build && npx playwright install chromium
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = fileURLToPath(new URL("../dist", import.meta.url));
const OUT = os.tmpdir(); // スクリーンショットの出力先
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-ui-"));

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 360, height: 520 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const ok = (name, cond, detail = "") => console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;

  // ---- ポップアップ（未同意・キー未設定の初期状態）----
  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", (e) => errors.push(String(e)));
  popup.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
  await popup.screenshot({ path: `${OUT}/popup-idle.png` });
  ok("ポップアップが描画される", true);

  await popup.getByRole("button", { name: "ページを図解する" }).click();
  await popup.getByRole("button", { name: "同意して実行" }).waitFor();
  await popup.screenshot({ path: `${OUT}/popup-consent.png` });
  ok("未同意なら同意画面が出る", true);

  await popup.getByRole("button", { name: "キャンセル" }).click();
  await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
  ok("キャンセルで元の画面に戻る", true);

  // 同意 → キー未設定の案内
  await popup.getByRole("button", { name: "ページを図解する" }).click();
  await popup.getByRole("button", { name: "同意して実行" }).click();
  await popup.getByText("API キーが未設定です").waitFor();
  await popup.screenshot({ path: `${OUT}/popup-nokey.png` });
  ok("同意後、キー未設定なら設定への誘導が出る", true);
  const consent = await sw.evaluate(async () => (await chrome.storage.local.get("consent")).consent);
  ok("同意がストレージに保存される", consent?.version === 1);

  // ---- 設定画面 ----
  const options = await context.newPage();
  await options.setViewportSize({ width: 720, height: 640 });
  options.on("pageerror", (e) => errors.push(String(e)));
  await options.goto(`chrome-extension://${id}/options.html`);
  await options.getByLabel("Gemini API キー").fill("secret-test-key");
  await options.getByLabel("モデル名").fill("gemini-test-model");
  await options.getByRole("button", { name: "保存", exact: true }).click();
  await options.getByText("保存しました。").waitFor();
  await options.screenshot({ path: `${OUT}/options.png` });
  const saved = await sw.evaluate(() => chrome.storage.local.get(["apiKey", "settings"]));
  ok("API キーとモデルが storage.local に保存される", saved.apiKey === "secret-test-key" && saved.settings?.model === "gemini-test-model");
  ok("保存後は入力欄が空になりキーが画面に残らない", (await options.getByLabel("Gemini API キー").inputValue()) === "");
  const syncKeys = await sw.evaluate(() => chrome.storage.sync.get(null));
  ok("API キーは storage.sync に入らない", Object.keys(syncKeys).length === 0);

  await options.getByRole("button", { name: "保存済みの API キーを削除" }).click();
  await options.getByText("API キーを削除しました。").waitFor();
  ok("API キーを削除できる", (await sw.evaluate(() => chrome.storage.local.get("apiKey"))).apiKey === undefined);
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
  await popup.screenshot({ path: `${OUT}/popup-progress.png` });
  await popup.waitForTimeout(1600);
  const v2 = Number(await bar.getAttribute("aria-valuenow"));
  ok("生成中: 時間とともに進み具合が増える", v2 > v1, `${v1} → ${v2}`);
  ok("生成中: 完了前に 100% にならない", v2 < 100);
  const fillOffset = await popup.locator(".ring-fill").getAttribute("stroke-dashoffset");
  ok("生成中: 円弧が進み具合に対応する", Number(fillOffset) > 0 && Number(fillOffset) < 2 * Math.PI * 55);

  await setJob({ status: "loading", stage: "render", startedAt: now - 9000, stageStartedAt: Date.now() });
  await popup.locator(".step.current").getByText("表示").waitFor({ timeout: 3000 });
  ok("段階が進むと、完了の印が増える", (await popup.locator(".step.done").count()) === 3);
  ok("段階が進むと、進み具合も前進する", Number(await bar.getAttribute("aria-valuenow")) >= 90);

  await setJob({ status: "done" });
  await popup.getByRole("button", { name: "元の表示に戻す" }).waitFor({ timeout: 3000 });
  ok("完了すると、プログレスバーが消える", (await popup.getByRole("progressbar").count()) === 0);
  await popup.evaluate((k) => chrome.storage.session.remove(k), `job:${popupTabId}`);

  ok("コンソール/ページエラーがない", errors.length === 0, errors.join(" | "));
} finally {
  await context.close();
}
