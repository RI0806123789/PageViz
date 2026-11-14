// E2E: 配色がグレースケールであること（色の画素がないこと）の検証。
// ライト/ダークの両テーマで、ポップアップ（初期・同意・生成中・完了・エラー・キー未設定）、
// 設定画面、拡張機能のアイコンの画素を調べる。色リテラルのテスト（src/ui/theme.test.ts）が
// 「書いてある色」を、こちらが「実際に描画された色」を保証する。
// 事前に: npm run build && npx playwright install chromium
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const OUT = path.join(os.tmpdir(), "pageviz-theme");
fs.mkdirSync(OUT, { recursive: true });

// 画素の最大の「色み」（R, G, B の最大値 − 最小値）の許容値。
// 文字のアンチエイリアスの端で生じる、わずかな誤差だけを許す。
const MAX_CHROMA = 6;

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

for (const scheme of ["light", "dark"]) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `pageviz-theme-${scheme}-`));
  const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
    channel: "chromium",
    headless: true,
    colorScheme: scheme,
    viewport: { width: 340, height: 600 },
    // --disable-lcd-text: 文字の描画を、灰色の階調だけにする。Windows のサブピクセル描画（ClearType）は、
    // 文字の縁に赤・青の色のにじみを出すが、それは OS の文字描画であり、デザインの配色ではないため。
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--disable-lcd-text"],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const id = new URL(sw.url()).host;

    // 画像の最大の色みを求める（別ページの canvas で読む）
    const decoder = await context.newPage();
    const maxChroma = (buf) =>
      decoder.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;
        let max = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue; // 透明は対象外
          max = Math.max(max, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]));
        }
        return max;
      }, buf.toString("base64"));

    const verify = async (page, name) => {
      const file = path.join(OUT, `${scheme}-${name}.png`);
      const buf = await page.screenshot({ path: file, fullPage: true });
      const chroma = await maxChroma(buf);
      check(`[${scheme}] ${name}: 画素に色がない`, chroma <= MAX_CHROMA, `最大の色み=${chroma}`);
    };
    const fit = async (page) => {
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 340, height: Math.max(h, 120) });
    };

    // ---- ポップアップ ----
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
    await fit(popup);
    await verify(popup, "ポップアップ-初期");

    await popup.getByRole("button", { name: "ページを図解する" }).click();
    await popup.getByRole("button", { name: "同意して実行" }).waitFor();
    await fit(popup);
    await verify(popup, "同意画面");

    await popup.getByRole("button", { name: "同意して実行" }).click();
    await popup.getByText("API キーが未設定です").waitFor();
    await fit(popup);
    await verify(popup, "キー未設定の案内");

    const tabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);
    const setJob = (state) => popup.evaluate(([k, s]) => chrome.storage.session.set({ [k]: s }), [`job:${tabId}`, state]);
    const now = Date.now();
    await setJob({ status: "loading", stage: "generate", startedAt: now - 7000, stageStartedAt: now - 4000 });
    await popup.getByRole("progressbar").waitFor();
    await popup.waitForTimeout(600);
    await fit(popup);
    await verify(popup, "生成中");

    await setJob({ status: "done" });
    await popup.getByText("図解を表示しています。").waitFor();
    await fit(popup);
    await verify(popup, "完了");

    await setJob({ status: "error", code: "API_ERROR", message: "API キーが無効か、このモデルを使う権限がありません。設定で API キーとモデル名を確認してください。" });
    await popup.getByText("API キーが無効か").waitFor();
    await fit(popup);
    await verify(popup, "エラー");

    // ---- 設定画面 ----
    await sw.evaluate(() => chrome.storage.local.set({ apiKey: "dummy-key", settings: { model: "gemini-flash-latest" } }));
    const options = await context.newPage();
    await options.setViewportSize({ width: 760, height: 700 });
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.getByRole("button", { name: "保存", exact: true }).waitFor();
    await options.getByRole("button", { name: "保存", exact: true }).click();
    await options.getByText("保存しました。").waitFor();
    await options.setViewportSize({ width: 760, height: await options.evaluate(() => document.documentElement.scrollHeight) });
    await verify(options, "設定画面");

    // ---- アイコン ----
    if (scheme === "light") {
      for (const size of [16, 32, 48, 128]) {
        const chroma = await maxChroma(fs.readFileSync(path.join(DIST, "icons", `icon-${size}.png`)));
        check(`アイコン ${size}px: 画素に色がない`, chroma <= MAX_CHROMA, `最大の色み=${chroma}`);
      }
    }
  } finally {
    await context.close();
  }
}

console.log(failed ? `\n${failed} 件失敗（画像: ${OUT}）` : `\nすべて成功（画像: ${OUT}）`);
process.exitCode = failed ? 1 : 0;
