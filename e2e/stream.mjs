// E2E: 逐次の表示。Gemini の応答を、完結した <section> の単位ごとに、テストが出すタイミングで流し、
// 途中の表示・失敗・中止・利用者による解除・打ち切り（MAX_TOKENS）・「視覚効果を減らす」を検証する。
// 事前に: npm run build && npx playwright install chromium
//   元のページ = 橙（#ffe4b5）、結果の単位 = 青（#0b3d91）・赤（#b00020）・緑（#1b7f3b）の 200px の帯
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-stream-"));
const EXT = path.join(work, "ext");
fs.cpSync(DIST, EXT, { recursive: true });
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"]; // activeTab の付与を再現できないため、検証用コピーのみ
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const ORIGINAL = [255, 228, 181];
const BLUE = [11, 61, 145];
const RED = [176, 0, 32];
const GREEN = [27, 127, 59];

const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title>
<style>html,body{margin:0;background:#ffe4b5;height:3000px}</style></head><body>
<main><h1 id="h">見出し</h1><p>${"これは検証用の本文です。".repeat(30)}</p></main></body></html>`;

// 結果。<main> は最初の単位で開いたまま（後の単位は、その中に入る）。<script> は、最後の単位の後ろ。
// 帯の位置で画素を測るため、viewer の部品集（kit.ts）が付ける main の余白と section の間隔を、生成物の側で打ち消す
// （生成物の CSS は、部品集より優先される）。
const HEAD =
  "<!doctype html><html><head><meta charset=\"utf-8\"><style>html,body{margin:0;background:#fff}main{max-width:none;padding:0}section{margin:0}" +
  "section{height:200px;color:#fff;font:20px sans-serif}.a{background:#0b3d91}.b{background:#b00020}.c{background:#1b7f3b}" +
  "</style></head><body><main>";
const SEC = {
  a: '<section id="sa" class="a">A</section>',
  b: '<section id="sb" class="b">B</section>',
  c: '<section id="sc" class="c">C</section>',
};
const SCRIPT = "</main><script>document.body.dataset.ran='yes'</script></body></html>";
const event = (text, finishReason) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }] })}\n\n`;
const NORMAL = [event(HEAD + SEC.a), event(SEC.b), event(SEC.c), event(SCRIPT, "STOP")];

const server = http.createServer((_q, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(ARTICLE);
});
await new Promise((r) => server.listen(5197, r));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const near = (a, b, tol = 14) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  // Gemini の SSE 応答を、サービスワーカー内で差し替える。
  //   __allowed: ここまでのイベントを流してよい（テストが増やす） / __fail: 次の読み込みで、接続を切る
  await sw.evaluate(() => {
    self.__parts = [];
    self.__allowed = 0;
    self.__fail = false;
    self.__calls = 0;
    self.__aborted = 0;
    self.fetch = (_url, init) => {
      self.__calls += 1;
      const encoder = new TextEncoder();
      let next = 0;
      init.signal.addEventListener("abort", () => (self.__aborted += 1), { once: true });
      const stream = new ReadableStream({
        async pull(controller) {
          // 流してよいイベントが増えるまで待つ。打ち切られたら、実際の fetch と同じく、AbortError で失敗する。
          for (;;) {
            if (init.signal.aborted) return controller.error(new DOMException("aborted", "AbortError"));
            if (self.__fail && next > 0) return controller.error(new TypeError("network error"));
            if (next >= self.__parts.length) return controller.close(); // 全部流した
            if (next < self.__allowed) break;
            await new Promise((r) => setTimeout(r, 15));
          }
          controller.enqueue(encoder.encode(self.__parts[next]));
          next += 1;
        },
      });
      return Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    };
  });
  const configure = (parts, allowed = 0) =>
    sw.evaluate(([p, a]) => { self.__parts = p; self.__allowed = a; self.__fail = false; self.__calls = 0; self.__aborted = 0; }, [parts, allowed]);
  const release = (n) => sw.evaluate((count) => { self.__allowed = count; }, n);
  const failNow = () => sw.evaluate(() => { self.__fail = true; });
  const counters = () => sw.evaluate(() => ({ calls: self.__calls, aborted: self.__aborted }));

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => sender.evaluate((m) => chrome.runtime.sendMessage(m), msg);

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

  const open = async (reducedMotion = "no-preference") => {
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion });
    await page.goto("http://localhost:5197/");
    await page.bringToFront();
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://localhost:5197/*" })).pop()?.id);
    return { page, tabId };
  };
  const waitForStage = async (tabId, stage, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const s = await send({ type: "GET_STATE", tabId });
      if (s.status === "loading" && s.stage === stage) return true;
      await sleep(30);
    }
    return false;
  };
  const hasOverlay = (page) => page.evaluate(() => !!document.getElementById("pageviz-root"));
  const overlayGone = (page, timeout = 4000) =>
    page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout }).then(() => true, () => false);
  const overlayShown = (page, timeout = 4000) =>
    page.waitForFunction(() => !!document.getElementById("pageviz-root"), null, { timeout }).then(() => true, () => false);
  const viewerOf = async (page) => {
    for (let i = 0; i < 80; i++) {
      const frame = page.frames().find((f) => f.url().startsWith(`chrome-extension://${id}/viewer.html`));
      if (frame) return frame;
      await sleep(50);
    }
    return null;
  };
  const sections = (viewer) => viewer.evaluate(() => document.querySelectorAll("section").length);
  const waitSections = (viewer, n, timeout = 4000) =>
    viewer.waitForFunction((count) => document.querySelectorAll("section").length === count, n, { timeout }).then(() => true, () => false);
  const armed = (viewer) => viewer.evaluate(() => document.documentElement.classList.contains("pv-armed"));
  const cleanup = async (page, tabId) => {
    await send({ type: "RESTORE", tabId });
    await overlayGone(page);
    await page.close();
  };

  // ---------- A. 通常の流れ: 最初の単位が届いてから表示し、単位ごとに追記する ----------
  {
    const { page, tabId } = await open();
    await configure(NORMAL, 0);
    const started = send({ type: "START", tabId });
    check("A: 生成の段階まで進む", await waitForStage(tabId, "generate"));
    await sleep(400);
    check("A: 最初の単位が届くまでは、元のページのまま（白いキャンバスを先に出さない）",
      !(await hasOverlay(page)) && near(await pixel(page, 640, 400), ORIGINAL));

    await release(1); // <head> と、最初の単位
    check("A: 最初の単位が届くと、表示が始まる", await overlayShown(page));
    const viewer = await viewerOf(page);
    check("A: viewer に、最初の単位だけがある", !!viewer && (await waitSections(viewer, 1)), `単位: ${viewer ? await sections(viewer) : "-"}`);
    const mid = await send({ type: "GET_STATE", tabId });
    check("A: 生成の途中は、処理中のまま（まだ done にならない）", mid.status === "loading" && mid.stage === "generate", JSON.stringify(mid));

    await sleep(3200); // 塗り替え（1.4 秒）と、最初の単位の描画が終わるのに十分な時間
    check("A: 最初の単位を描き終えても、生成の途中は、隠れた状態を片付けない（続きを描くため）", await armed(viewer));
    check("A: 最初の画面は、最初の単位（青）", near(await pixel(page, 640, 100), BLUE), `${await pixel(page, 640, 100)}`);

    await release(2);
    check("A: 2 つ目の単位が追記される", await waitSections(viewer, 2));
    const inMain = await viewer.evaluate(() => document.getElementById("sb")?.parentElement?.localName);
    check("A: 追記した単位は、開いたままの <main> の中に入る（一括と同じ構造）", inMain === "main", `親: ${inMain}`);
    const queued = await viewer
      .waitForFunction(() => /pv-(pop|on)/.test(document.getElementById("sb")?.className ?? ""), null, { polling: "raf", timeout: 3000 })
      .then(() => true, () => false);
    check("A: 追記した単位も、描画の対象になる（描画前の状態から、描かれる）", queued);

    await release(3);
    check("A: 3 つ目の単位が追記される", await waitSections(viewer, 3));
    const beforeEnd = await send({ type: "GET_STATE", tabId });
    check("A: 最後が届くまでは、まだ処理中", beforeEnd.status === "loading", JSON.stringify(beforeEnd));

    await release(4); // 残り（</main> と <script>）と、終了
    const result = await Promise.race([started, sleep(5000).then(() => "timeout")]);
    check("A: 終わりまで届くと、done になる", result?.status === "done", JSON.stringify(result));
    const ran = await viewer.evaluate(() => ({ ran: document.body.dataset.ran, ready: document.readyState }));
    check("A: 生成物の <script> が、最後に実行される", ran.ran === "yes", JSON.stringify(ran));
    check("A: 文書が閉じられる（読み込みが完了する）", ran.ready === "complete", JSON.stringify(ran));

    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 8000 }).catch(() => {});
    check("A: すべて描き終えたら、隠れた状態が残らない", !(await armed(viewer)));
    const done = [await pixel(page, 640, 100), await pixel(page, 640, 300), await pixel(page, 640, 500)];
    check("A: 完成形: 3 つの単位（青・赤・緑）が、上から順に並ぶ",
      near(done[0], BLUE) && near(done[1], RED) && near(done[2], GREEN), JSON.stringify(done));
    await cleanup(page, tabId);
  }

  // ---------- B. 表示の途中で、通信が切れる → 元のページに戻して、エラー ----------
  {
    const { page, tabId } = await open();
    await configure(NORMAL, 0);
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await release(1);
    check("B: 最初の単位が届き、表示が始まる", await overlayShown(page));

    await failNow(); // 続きは届かず、接続が切れる
    const result = await Promise.race([started, sleep(5000).then(() => "timeout")]);
    check("B: 通信が切れると、エラーで終わる（API_ERROR）", result?.status === "error" && result.code === "API_ERROR", JSON.stringify(result));
    check("B: エラーに、途切れたことが書かれる", /途中で途切れ/.test(result?.message ?? ""), result?.message);
    check("B: 重ねていた表示が取り除かれる（元のページに戻る）", await overlayGone(page));
    check("B: 元のページは無変更", near(await pixel(page, 640, 400), ORIGINAL) && (await page.evaluate(() => document.getElementById("h")?.textContent)) === "見出し");
    const state = await send({ type: "GET_STATE", tabId });
    check("B: 状態は error のまま（あとから書き換わらない）", state.status === "error", JSON.stringify(state));
    await page.close();
  }

  // ---------- C. 表示の途中で「中止」 ----------
  {
    const { page, tabId } = await open();
    await configure(NORMAL, 0);
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await release(2);
    check("C: 途中まで表示される", await overlayShown(page));

    const idle = await send({ type: "CANCEL", tabId });
    check("C: 中止は idle を返す", idle.status === "idle", JSON.stringify(idle));
    const result = await Promise.race([started, sleep(4000).then(() => "timeout")]);
    check("C: 実行中だった START も、idle で終わる（エラーにならない）", result?.status === "idle", JSON.stringify(result));
    check("C: 重ねていた表示が取り除かれる", await overlayGone(page));
    check("C: Gemini への通信が打ち切られた", (await counters()).aborted === 1, JSON.stringify(await counters()));
    check("C: 元のページは無変更", near(await pixel(page, 640, 400), ORIGINAL));
    await sleep(600);
    const state = await send({ type: "GET_STATE", tabId });
    check("C: 中止の後も、状態は idle のまま", state.status === "idle", JSON.stringify(state));
    await page.close();
  }

  // ---------- D. 利用者が、表示の途中で「元の表示に戻す」を押す ----------
  {
    const { page, tabId } = await open();
    await configure(NORMAL, 0);
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await release(2);
    await overlayShown(page);
    await sleep(1700); // 塗り替えが終わり、ボタンが押せる

    await page.mouse.click(1210, 30); // 右上の「元の表示に戻す」（Shadow DOM は閉じているので、座標で押す）
    check("D: 押すと、表示が取り除かれる", await overlayGone(page, 5000));
    const result = await Promise.race([started, sleep(4000).then(() => "timeout")]);
    check("D: 生成も打ち切られ、START は idle で終わる（取り除いた後に、表示が戻らない）",
      result?.status === "idle" && (await counters()).aborted === 1, `${JSON.stringify(result)} ${JSON.stringify(await counters())}`);
    await release(4); // 続きを流しても、表示は戻らない
    await sleep(700);
    check("D: 押した後に、続きが届いても、表示は戻らない", !(await hasOverlay(page)));
    const state = await send({ type: "GET_STATE", tabId });
    check("D: 状態は idle", state.status === "idle", JSON.stringify(state));
    await page.close();
  }

  // ---------- E. 途中で打ち切られた（MAX_TOKENS）→ 届いた分までを表示し、打ち切りを示す ----------
  {
    const { page, tabId } = await open();
    const partial = [event(HEAD + SEC.a), event(SEC.b), event('<section id="sc" class="c">C', "MAX_TOKENS")];
    await configure(partial, 3);
    const result = await send({ type: "START", tabId });
    check("E: 打ち切られても、届いた分は表示し、done になる", result.status === "done", JSON.stringify(result));
    const viewer = await viewerOf(page);
    check("E: 完結した 2 つの単位だけが表示される（書きかけの 3 つ目は出さない）", !!viewer && (await waitSections(viewer, 2)), `単位: ${viewer ? await sections(viewer) : "-"}`);
    const notice = await viewer.evaluate(() => document.querySelector(".viz-notice")?.textContent ?? "");
    check("E: 「ここで打ち切られました」が表示される", /ここで打ち切られました/.test(notice), notice);
    check("E: 文書が閉じられる", (await viewer.evaluate(() => document.readyState)) === "complete");
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 8000 }).catch(() => {});
    check("E: 描画の後に、隠れた状態が残らない", !(await armed(viewer)));
    check("E: 3 つ目の位置（緑）には、何も出ない", !near(await pixel(page, 640, 760), GREEN));
    await cleanup(page, tabId);
  }

  // ---------- F. 「視覚効果を減らす」設定: 隠れた状態を作らず、追記した単位がすぐ見える ----------
  {
    const { page, tabId } = await open("reduce");
    await configure(NORMAL, 4);
    const result = await send({ type: "START", tabId });
    check("F: 視覚効果を減らす設定でも done になる", result.status === "done", JSON.stringify(result));
    await sleep(400);
    const viewer = await viewerOf(page);
    check("F: 隠れた状態を作らない", !!viewer && !(await armed(viewer)));
    const done = [await pixel(page, 640, 100), await pixel(page, 640, 300), await pixel(page, 640, 500)];
    check("F: 3 つの単位が、すぐ全面に見える", done[0] && near(done[0], BLUE) && near(done[1], RED) && near(done[2], GREEN), JSON.stringify(done));
    await cleanup(page, tabId);
  }

  // ---------- G. 続けて 2 回目: 古い表示を取り除いて、新しい表示に置き換わる ----------
  {
    const { page, tabId } = await open("reduce");
    await configure(NORMAL, 4);
    await send({ type: "START", tabId });
    await configure(NORMAL, 4);
    const second = await send({ type: "START", tabId });
    check("G: 続けて実行しても done になる", second.status === "done", JSON.stringify(second));
    const hosts = await page.evaluate(() => document.querySelectorAll("#pageviz-root").length);
    check("G: オーバーレイは 1 つだけ（二重に残らない）", hosts === 1, `個数: ${hosts}`);
    const viewer = await viewerOf(page);
    check("G: 新しい結果の単位が、3 つそろう（古い結果と混ざらない）", !!viewer && (await waitSections(viewer, 3)), `単位: ${viewer ? await sections(viewer) : "-"}`);
    await cleanup(page, tabId);
  }
} finally {
  await context.close();
  server.close();
  console.log(failed ? `\n${failed} 件失敗` : "\nすべて成功");
  process.exitCode = failed ? 1 : 0;
}
