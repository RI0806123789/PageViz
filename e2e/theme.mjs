// E2E: 配色がグレースケールであること（色の画素がないこと）の検証。
// ライト/ダークの両テーマで、ポップアップ（初期・同意・生成中・完了・エラー・キー未設定）、
// 設定画面、拡張機能のアイコンの画素を調べる。色リテラルのテスト（src/ui/theme.test.ts）が
// 「書いてある色」を、こちらが「実際に描画された色」を保証する。
// 事前に: npm run build && npx playwright install chromium
import { chromium } from "playwright";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const OUT = path.join(os.tmpdir(), "pageviz-theme");
fs.mkdirSync(OUT, { recursive: true });

// 検証用のコピー。activeTab の「ユーザー操作による付与」を再現できないため、全ホスト権限を足す
// （タブを URL で探し、START を送るために必要）。アイコンなど、見た目の検査には影響しない。
const EXT = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-theme-ext-")), "ext");
fs.cpSync(DIST, EXT, { recursive: true });
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"];
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

// 画素の最大の「色み」（R, G, B の最大値 − 最小値）の許容値。
// 文字のアンチエイリアスの端で生じる、わずかな誤差だけを許す。
const MAX_CHROMA = 6;

// ---- AI が生成する図解の配色（src/shared/constants.ts の ARTIFACT_PALETTE と同じ値）----
// 限定パレット: primary（青）・accent（赤）・caution（琥珀）・positive（青緑）。
const PALETTE = {
  light: { bg: "#ffffff", surface: "#f5f5f5", accent: "#d42020", primary: "#1d4ed8", caution: "#b45309", positive: "#0f766e" },
  dark: { bg: "#0a0a0a", surface: "#171717", accent: "#f87171", primary: "#7aa7ff", caution: "#fbbf24", positive: "#2dd4bf" },
};
// 検証用の図解の帯（上から 80px ずつ）。残りは背景（bg）。
const BANDS = ["accent", "surface", "primary", "caution", "positive"];
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const vars = (values) => Object.entries(values).map(([name, value]) => `--${name}:${value}`).join(";");
// 検証用の図解: プロンプトで指示するのと同じ作り（CSS 変数 + prefers-color-scheme）。
const MOCK_ARTIFACT = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>
:root{${vars(PALETTE.light)}}
@media (prefers-color-scheme: dark){:root{${vars(PALETTE.dark)}}}
html,body{margin:0;min-height:100%;background:var(--bg)}
${BANDS.map((name) => `.${name}{height:80px;background:var(--${name})}`).join("")}
</style></head><body>${BANDS.map((name) => `<div class="${name}"></div>`).join("")}</body></html>`;
const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title><style>html,body{margin:0;background:#fff}</style></head><body><main><h1>見出し</h1><p>${"検証用の本文です。".repeat(30)}</p></main></body></html>`;
const server = http.createServer((_q, r) => {
  r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  r.end(ARTICLE);
});
await new Promise((resolve) => server.listen(5193, resolve));

// 定数ファイルと、この検査の値がずれていないこと
const constantsSource = fs.readFileSync(fileURLToPath(new URL("../src/shared/constants.ts", import.meta.url)), "utf8");
for (const [mode, values] of Object.entries(PALETTE)) {
  for (const [name, value] of Object.entries(values)) {
    if (!constantsSource.includes(`"${value}"`)) {
      console.log(`FAIL  ARTIFACT_PALETTE の ${mode}.${name}（${value}）が constants.ts に見つからない`);
      process.exitCode = 1;
    }
  }
}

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
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--disable-lcd-text"],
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
    // 設定画面は、保存済みのキーで「使えるモデルの一覧」を取得する。Google への通信だけ差し替える。
    await context.route("https://generativelanguage.googleapis.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({
          models: ["gemini-flash-latest", "gemini-3.5-flash", "gemini-3.1-flash-lite"].map((n) => ({
            name: `models/${n}`,
            displayName: n,
            supportedGenerationMethods: ["generateContent"],
          })),
        }),
      }),
    );
    await sw.evaluate(() => chrome.storage.local.set({ apiKey: "dummy-key", settings: { model: "gemini-flash-latest" } }));
    const options = await context.newPage();
    await options.setViewportSize({ width: 760, height: 700 });
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.getByRole("button", { name: "保存", exact: true }).waitFor();
    await options.getByText("使えるモデルは 3 個です。").waitFor(); // プルダウンに一覧が出た状態を検査する
    await options.getByRole("button", { name: "保存", exact: true }).click();
    await options.getByText("保存しました。").waitFor();
    await options.setViewportSize({ width: 760, height: await options.evaluate(() => document.documentElement.scrollHeight) });
    await verify(options, "設定画面");

    // ---- AI が生成する図解が、ブラウザのライト/ダークに追従するか（サンドボックスの iframe の中）----
    await sw.evaluate(() => chrome.storage.local.set({ consent: { version: 1, acceptedAt: 1 } }));
    await sw.evaluate((html) => {
      self.fetch = async () =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason: "STOP" }] }));
    }, MOCK_ARTIFACT);
    const article = await context.newPage();
    await article.setViewportSize({ width: 1280, height: 800 });
    await article.goto("http://localhost:5193/");
    await article.bringToFront();
    const articleTab = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://localhost:5193/*" })).pop()?.id);
    // 送信専用の拡張機能ページから START を送る（画面の検査に使ったページとは分ける）
    const sender = await context.newPage();
    await sender.goto(`chrome-extension://${id}/options.html`);
    const started = await sender.evaluate((t) => chrome.runtime.sendMessage({ type: "START", tabId: t }), articleTab);
    check(`[${scheme}] 図解: START が done を返す`, started.status === "done", JSON.stringify(started));
    // 塗り替え（1.4 秒）と、その後の図表の描画の完了を待つ。描画中は、図表が描画前の状態（隠れた状態）に
    // なるため、描画の完了（viewer の pv-armed クラスが外れる）まで待ってから、描画された色を測る。
    await article.waitForTimeout(1600);
    const viewerFrame = article.frames().find((f) => f.url().startsWith(`chrome-extension://${id}/viewer.html`));
    await viewerFrame
      ?.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 15_000 })
      .catch(() => {});
    check(`[${scheme}] 図解: 描画が完了している（隠れた状態が残らない）`, !!viewerFrame
      && (await viewerFrame.evaluate(() => !document.documentElement.classList.contains("pv-armed"))));

    const shotBuf = await article.screenshot({ path: path.join(OUT, `${scheme}-図解（ページ上）.png`) });
    const pixelAt = (buf, x, y) =>
      decoder.evaluate(
        async ([b64, px, py]) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const canvas = new OffscreenCanvas(img.width, img.height);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          return [...ctx.getImageData(px, py, 1, 1).data].slice(0, 3);
        },
        [buf.toString("base64"), x, y],
      );
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
    const expected = PALETTE[scheme];
    const LABELS = { accent: "強調色（赤）", surface: "地（surface）", primary: "主役の色（青）", caution: "注意の色（琥珀）", positive: "肯定の色（青緑）" };
    for (const [i, name] of BANDS.entries()) {
      const px = await pixelAt(shotBuf, 640, 40 + i * 80);
      check(`[${scheme}] 図解: ${LABELS[name]}が、このモードの値（${expected[name]}）になる`, near(px, hexToRgb(expected[name])), `実測=${px}`);
    }
    const bgPx = await pixelAt(shotBuf, 640, 600);
    check(`[${scheme}] 図解: 背景が、このモードの値（${expected.bg}）になる`, near(bgPx, hexToRgb(expected.bg)), `実測=${bgPx}`);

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

server.close();
console.log(failed ? `\n${failed} 件失敗（画像: ${OUT}）` : `\nすべて成功（画像: ${OUT}）`);
process.exitCode = failed ? 1 : 0;
