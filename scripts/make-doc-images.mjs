// 公開用の画像を自作記事と手書きフィクスチャから再生成する。Gemini API は呼ばない。
// npm run build の後に npm run docs:images。画像は docs/assets/ にだけ保存する。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspace, launchExtension, prepareExtension, startServer } from "../e2e/helpers/suite.mjs";
import { findViewerFrame, mockGemini, openSender, seedStorage, tabIdOf } from "../e2e/helpers/shared.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = path.join(root, "docs/assets");
fs.mkdirSync(out, { recursive: true });
const article = fs.readFileSync(path.join(root, "docs/demo-article.html"), "utf8");
const artifact = fs.readFileSync(path.join(root, "e2e/fixtures/sample-artifact.html"), "utf8");
const work = createWorkspace("docs-images");
let context;
let server;
try {
  server = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(article);
  });
  const extPath = prepareExtension(work.dir, { hostPermissions: ["http://127.0.0.1/*"] });
  const launched = await launchExtension({ extPath, profileDir: path.join(work.dir, "profile"), viewport: { width: 1280, height: 900 }, args: ["--disable-lcd-text"] });
  ({ context } = launched);
  const { sw, id } = launched;
  await seedStorage(sw);
  await mockGemini(sw, artifact);
  const { sender, send } = await openSender(context, id);
  const articlePage = await context.newPage();
  await articlePage.emulateMedia({ reducedMotion: "reduce" });
  for (const scheme of ["light", "dark"]) {
    await articlePage.emulateMedia({ colorScheme: scheme });
    await articlePage.goto(server.url("/article"));
    await articlePage.evaluate(() => document.fonts.ready);
    await articlePage.screenshot({ path: path.join(out, `before-${scheme}.png`) });
    const tabId = await tabIdOf(sw, server.url("/article"));
    const state = await send({ type: "START", tabId });
    if (state.status !== "done") throw new Error(`図解の表示に失敗: ${state.status}`);
    const viewer = findViewerFrame(articlePage);
    if (!viewer) throw new Error("viewer が見つかりません。");
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"));
    await viewer.evaluate(() => document.fonts.ready);
    // START の応答は、viewer の最初の描画を待たない。すぐ撮ると、図解が真っ白に写る（#206）。
    await viewer.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await articlePage.waitForTimeout(500);
    await articlePage.screenshot({ path: path.join(out, `after-${scheme}.png`) });
    await send({ type: "RESTORE", tabId });
    await articlePage.waitForFunction(() => !document.getElementById("pageviz-root"));
  }
  // 同意画面を撮影。キー入力欄や API キーは写さない。
  await sw.evaluate(() => chrome.storage.local.remove("consent"));
  await articlePage.bringToFront();
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 680 });
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole("button", { name: "ページを図解する", exact: true }).click();
  await popup.getByRole("button", { name: /同意/ }).waitFor();
  await popup.screenshot({ path: path.join(out, "consent.png") });
  await popup.close();
  await sender.close();

  // 実画面を並べた比較画像と、1280×640 の Social Preview 候補。
  const page = await context.newPage();
  const dataImage = (name) => `data:image/png;base64,${fs.readFileSync(path.join(out, name)).toString("base64")}`;
  for (const scheme of ["light", "dark"]) {
    await page.setViewportSize({ width: 1280, height: 530 });
    await page.setContent(`<!doctype html><html lang="ja"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:${scheme === "light" ? "#f5f5f5" : "#171717"};color:${scheme === "light" ? "#171717" : "#fafafa"};font-family:"Yu Gothic",sans-serif}main{display:flex;gap:24px}section{width:604px}h2{font-size:18px;margin:0 0 16px}img{display:block;width:604px;border:1px solid #777;border-radius:12px}footer{font-size:13px;margin-top:16px}</style><main><section><h2>01 / 元のページ</h2><img src="${dataImage(`before-${scheme}.png`)}"></section><section><h2>02 / PageViz の図解表示</h2><img src="${dataImage(`after-${scheme}.png`)}"></section></main><footer>自作記事 + 手書きフィクスチャを使った実画面です。Gemini の生成結果ではありません。</footer></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, `comparison-${scheme}.png`) });
  }
  const icon = fs.readFileSync(path.join(root, "assets/icon.svg"), "utf8");
  for (const scheme of ["light", "dark"]) {
    const dark = scheme === "dark";
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.setContent(`<!doctype html><html lang="ja"><style>*{box-sizing:border-box}body{margin:0;background:${dark ? "#111" : "#f5f5f5"};color:${dark ? "#fafafa" : "#171717"};font-family:"Yu Gothic",sans-serif;overflow:hidden}main{display:grid;grid-template-columns:570px 1fr;gap:38px;padding:64px 54px}.brand{display:flex;align-items:center;gap:18px;font-size:30px;font-weight:700;letter-spacing:-1px}.brand svg{width:60px;height:60px}h1{font-size:47px;line-height:1.5;letter-spacing:-2px;margin:44px 0 22px}p{font-size:17px;line-height:1.9;margin:0;color:${dark ? "#bbb" : "#555"}}.badges{display:flex;gap:10px;margin-top:32px}.badges span{font-size:12px;border:1px solid #777;border-radius:30px;padding:9px 14px}.preview{position:relative;height:510px}.preview img{position:absolute;width:510px;border:1px solid #777;border-radius:14px;box-shadow:0 12px 40px #0003}.before{top:0;left:0;opacity:.5}.after{top:74px;left:40px}.caption{position:absolute;bottom:0;left:40px;font-size:11px}</style><main><section><div class="brand">${icon}<span>PageViz</span></div><h1>ウェブページを、<br>図と表で読む。</h1><p>自分の Gemini API キーで、長い記事を図解へ。<br>元のページには、いつでも戻れます。</p><div class="badges"><span>Chrome 拡張機能</span><span>自分の API キー</span><span>Light &amp; Dark</span></div></section><section class="preview"><img class="before" src="${dataImage(`before-${scheme}.png`)}"><img class="after" src="${dataImage(`after-${scheme}.png`)}"><p class="caption">実画面 / 自作記事 + 手書きの図解見本（Gemini 生成ではありません）</p></section></main></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, `header-${scheme}.png`) });
  }
  // ツールバー実寸を比較する確認用シート。元のアイコンは変更しない。
  await page.setViewportSize({ width: 800, height: 240 });
  await page.setContent(`<!doctype html><style>body{margin:0;display:flex;font:14px sans-serif}section{width:400px;height:240px;padding:24px;box-sizing:border-box}section+section{background:#171717;color:#fafafa}.icons{display:flex;align-items:center;gap:28px;height:150px}figure{margin:0;text-align:center}figcaption{margin-top:12px}</style>${["ライト", "ダーク"].map((theme) => `<section>${theme}背景 / 実寸<div class="icons">${[16,32,48,128].map((size) => `<figure><img width="${size}" height="${size}" src="data:image/png;base64,${fs.readFileSync(path.join(root, `public/icons/icon-${size}.png`)).toString("base64")}"><figcaption>${size}px</figcaption></figure>`).join("")}</div></section>`).join("")}`);
  await page.screenshot({ path: path.join(out, "icon-review.png") });
  console.log("公開用画像を docs/assets/ に生成しました（Gemini API の呼び出しなし）。");
} finally {
  await context?.close();
  await server?.close();
  work.cleanup();
}
