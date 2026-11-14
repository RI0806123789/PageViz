// E2E: 「上から下へ塗り替える」切り替えアニメーションの検証。
// 事前に: npm run build && npx playwright install chromium
// 実時間に頼らず、CDP の Animation ドメインで時刻を固定してから、画面のピクセルの色を調べる。
//   元のページ = 橙（#ffe4b5）、AI の結果 = 濃い青（#0b3d91）
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-anim-"));
const EXT = path.join(work, "ext");
fs.cpSync(DIST, EXT, { recursive: true });
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"]; // activeTab の付与を再現できないため、検証用コピーのみ
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const ORIGINAL = [255, 228, 181];
const ARTIFACT = [11, 61, 145];
const REVEAL_MS = 1400;
const CONCEAL_MS = 1000;

const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title>
<style>html,body{margin:0;background:#ffe4b5;height:3000px}</style></head><body>
<main><h1>見出し</h1><p>${"これは検証用の本文です。".repeat(30)}</p></main></body></html>`;
const MOCK_HTML = `<!doctype html><html><head><style>html,body{margin:0;height:100%;background:#0b3d91;color:#fff}</style></head><body><h1>結果</h1></body></html>`;

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(ARTICLE);
});
await new Promise((r) => server.listen(5189, r));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const near = (a, b, tol = 14) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  await sw.evaluate(() => chrome.storage.local.set({ apiKey: "k", consent: { version: 1, acceptedAt: 1 } }));
  await sw.evaluate((html) => {
    self.fetch = async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason: "STOP" }] }));
  }, MOCK_HTML);

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => sender.evaluate((m) => chrome.runtime.sendMessage(m), msg);

  // 指定位置の画素の色を取り出す（スクリーンショットを別ページの canvas で読む）
  const decoder = await context.newPage();
  const pixel = async (page, x, y) => {
    const png = await page.screenshot();
    return decoder.evaluate(
      async ({ b64, x, y }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
      },
      { b64: png.toString("base64"), x, y },
    );
  };

  const openArticle = async (reducedMotion) => {
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion });
    await page.goto("http://localhost:5189/");
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://localhost:5189/*" })).pop()?.id);
    await page.bringToFront();
    return { page, tabId };
  };

  // ---------- A. アニメーションあり ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    const ids = [];
    cdp.on("Animation.animationStarted", (e) => ids.push(e.animation.id));

    const result = await send({ type: "START", tabId });
    check("START が done を返す", result.status === "done", JSON.stringify(result));
    for (let i = 0; i < 40 && ids.length < 2; i++) await page.waitForTimeout(50);
    check("2 つのアニメーション（結果の表示と筆）が始まる", ids.length === 2, `検出数: ${ids.length}`);

    await cdp.send("Animation.setPaused", { animations: ids, paused: true });
    const at = async (ms) => {
      await cdp.send("Animation.seekAnimations", { animations: ids, currentTime: ms });
      await page.waitForTimeout(150);
    };
    const top = (p) => pixel(p, 640, 100); // 上寄り
    const bottom = (p) => pixel(p, 640, 700); // 下寄り

    await at(0);
    check("開始直後: 元のページがそのまま見える（白い画面が先にかぶさらない）",
      near(await top(page), ORIGINAL) && near(await bottom(page), ORIGINAL),
      `上=${await top(page)} 下=${await bottom(page)}`);

    await at(REVEAL_MS * 0.5);
    const midTop = await top(page);
    const midBottom = await bottom(page);
    check("途中: 上は結果、下はまだ元のページ（上から下へ塗り替わっている）",
      near(midTop, ARTIFACT) && near(midBottom, ORIGINAL), `上=${midTop} 下=${midBottom}`);
    await page.screenshot({ path: path.join(os.tmpdir(), "pageviz-anim-mid.png") });

    await at(REVEAL_MS * 0.25);
    const earlyMid = await pixel(page, 640, 400);
    check("序盤: 画面の中ほどはまだ元のページ（下へ進むほど後で塗り替わる）", near(earlyMid, ORIGINAL), `中央=${earlyMid}`);

    await at(REVEAL_MS);
    await page.waitForTimeout(300);
    check("完了: 上下とも結果になる", near(await top(page), ARTIFACT) && near(await bottom(page), ARTIFACT),
      `上=${await top(page)} 下=${await bottom(page)}`);
    check("完了後もオーバーレイは残っている", await page.evaluate(() => !!document.getElementById("pageviz-root")));

    // ---- 解除: 表示の逆向き（結果を下から上へ引き戻し、元のページが下から現れる）----
    ids.length = 0;
    await send({ type: "RESTORE", tabId });
    for (let i = 0; i < 40 && ids.length < 2; i++) await page.waitForTimeout(50);
    check("解除で 2 つのアニメーション（引き戻しと筆）が始まる", ids.length === 2, `検出数: ${ids.length}`);

    await cdp.send("Animation.setPaused", { animations: ids, paused: true });
    await at(0);
    check("解除の開始直後: 全面が結果のまま", near(await top(page), ARTIFACT) && near(await bottom(page), ARTIFACT),
      `上=${await top(page)} 下=${await bottom(page)}`);

    await at(CONCEAL_MS * 0.5);
    const closeTop = await top(page);
    const closeBottom = await bottom(page);
    check("解除の途中: 上はまだ結果、下は元のページが現れている（下から上へ引き戻される）",
      near(closeTop, ARTIFACT) && near(closeBottom, ORIGINAL), `上=${closeTop} 下=${closeBottom}`);
    await page.screenshot({ path: path.join(os.tmpdir(), "pageviz-anim-conceal-mid.png") });

    await at(CONCEAL_MS * 0.25);
    const closeEarly = await pixel(page, 640, 400);
    check("解除の序盤: 画面の中ほどはまだ結果（上ほど長く残る）", near(closeEarly, ARTIFACT), `中央=${closeEarly}`);

    // 終わる直前まで進めてから再生を再開し、最後に取り除かれることを確かめる
    await at(CONCEAL_MS - 60);
    await cdp.send("Animation.setPaused", { animations: ids, paused: false });
    const gone = await page
      .waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 3000 })
      .then(() => true, () => false);
    check("解除の完了: オーバーレイが取り除かれる", gone);
    check("解除の完了: 元のページに戻る", near(await top(page), ORIGINAL) && near(await bottom(page), ORIGINAL),
      `上=${await top(page)} 下=${await bottom(page)}`);
    check("解除の完了: スクロール固定が解除される", (await page.evaluate(() => document.documentElement.style.overflow)) === "");
    await page.close();
  }

  // ---------- B. 「視覚効果を減らす」設定 ----------
  {
    const { page, tabId } = await openArticle("reduce");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let started = 0;
    cdp.on("Animation.animationStarted", () => (started += 1));

    await send({ type: "START", tabId });
    await page.waitForTimeout(400);
    check("視覚効果を減らす設定: アニメーションを使わない", started === 0, `検出数: ${started}`);
    check("視覚効果を減らす設定: すぐ全面に結果が出る",
      near(await pixel(page, 640, 100), ARTIFACT) && near(await pixel(page, 640, 700), ARTIFACT));
    await page.close();
  }

  // ---------- C. 表示アニメーションの途中で「元の表示に戻す」 ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let started = 0;
    cdp.on("Animation.animationStarted", () => (started += 1));

    await send({ type: "START", tabId });
    await page.waitForTimeout(500); // 表示アニメーションの途中（1400ms のうち 500ms）
    const before = started;
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(300);
    check("途中の解除は、新しいアニメーションを作らず、その位置から逆再生する", started === before, `新規: ${started - before} 件`);

    const gone = await page
      .waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: REVEAL_MS + 1000 })
      .then(() => true, () => false);
    check("途中で解除しても、最後に取り除かれる（残骸が出ない）", gone);
    check("途中で解除しても、元のページに戻る", near(await pixel(page, 640, 400), ORIGINAL) && near(await pixel(page, 640, 100), ORIGINAL));
    check("途中で解除しても、スクロール固定が解除される", (await page.evaluate(() => document.documentElement.style.overflow)) === "");
    await page.close();
  }

  // ---------- D. 「視覚効果を減らす」設定での解除 ----------
  {
    const { page, tabId } = await openArticle("reduce");
    await send({ type: "START", tabId });
    await page.waitForTimeout(300);
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(150);
    check("視覚効果を減らす設定: 解除もすぐに元のページへ戻る",
      !(await page.evaluate(() => !!document.getElementById("pageviz-root"))) && near(await pixel(page, 640, 400), ORIGINAL));
    await page.close();
  }

  // ---------- E. 解除の途中で、もう一度「ページを図解する」 ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    await send({ type: "START", tabId });
    await page.waitForTimeout(REVEAL_MS + 200);
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(250); // 解除アニメーションの途中
    const again = await send({ type: "START", tabId });
    check("解除の途中で再実行しても done になる", again.status === "done", JSON.stringify(again));
    await page.waitForTimeout(REVEAL_MS + 500);
    const hosts = await page.evaluate(() => document.querySelectorAll("#pageviz-root").length);
    check("解除の途中で再実行しても、オーバーレイは 1 つだけ（二重に残らない）", hosts === 1, `個数: ${hosts}`);
    check("再実行の結果が全面に表示される", near(await pixel(page, 640, 100), ARTIFACT) && near(await pixel(page, 640, 700), ARTIFACT));
    await send({ type: "RESTORE", tabId });
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 3000 }).catch(() => {});
    await page.close();
  }
} finally {
  await context.close();
  server.close();
  console.log(failed ? `\n${failed} 件失敗` : "\nすべて成功");
  process.exitCode = failed ? 1 : 0;
}
