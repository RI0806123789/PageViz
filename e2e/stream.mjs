// E2E: 逐次の表示。Gemini の応答を、完結した <section> の単位ごとに、テストが出すタイミングで流し、
// 途中の表示・失敗・中止・利用者による解除・打ち切り（MAX_TOKENS）・「視覚効果を減らす」を検証する。
// 事前に: npm run build && npx playwright install chromium
//   元のページ = 橙（#ffe4b5）、結果の単位 = 青（#0b3d91）・赤（#b00020）・緑（#1b7f3b）の 200px の帯
import { AI_NOTICE_TEXT, clickOverlayClose, DESKTOP_LAUNCH, findViewerFrame, hasOverlay, openSender, overlayGone, overlayShown, seedStorage, serveHtml, sleep, sseEvent as event, openArticlePage, tallArticle, waitForStage as waitForStageOf, waitForViewerFrame } from "./helpers/shared.mjs";
import { createPixelReader, near } from "./helpers/pixels.mjs";
import { overlayBox, overlayElement, waitOverlayRevealed } from "./helpers/shadow.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { holdDrawOnStart, isArmed, waitDrawSettled, cursorTips, scrollThroughDrawing, seekDrawStep } from "./helpers/drawing.mjs";

const ORIGINAL = [255, 228, 181];
const BLUE = [11, 61, 145];
const RED = [176, 0, 32];
const GREEN = [27, 127, 59];

const ARTICLE = tallArticle('id="h"');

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
const NORMAL = [event(HEAD + SEC.a), event(SEC.b), event(SEC.c), event(SCRIPT, "STOP")];
const FIGURE = `<section id="sa" class="a"><svg width="180" height="70" viewBox="0 0 90 35">
  <path id="arrow" d="M10 10 H70 V30" stroke="white" stroke-width="2" fill="none"/>
  <rect x="15" y="20" width="30" height="10" fill="white"/>
</svg></section>`;
const TABLE = `<section id="sb" class="b"><table><tr><td>一</td></tr><tr><td>二</td></tr></table></section>`;
const CURSOR_STREAM = [event(HEAD + FIGURE), event(TABLE), event(SEC.c), event(SCRIPT, "STOP")];

await runSuite("stream", { serve: serveHtml(ARTICLE), launch: DESKTOP_LAUNCH }, async ({ context, sw, id, check, url }) => {
  await seedStorage(sw);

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

  const { send } = await openSender(context, id);

  const { pixel } = await createPixelReader(context);

  const open = (reducedMotion = "no-preference") => openArticlePage(context, sw, url("/"), { reducedMotion });
  const waitForStage = (tabId, stage, timeoutMs) => waitForStageOf(send, tabId, stage, timeoutMs);
  const viewerOf = (page) => waitForViewerFrame(page);
  const sections = (viewer) => viewer.evaluate(() => document.querySelectorAll("section").length);
  const waitSections = (viewer, n, timeout = 4000) =>
    viewer.waitForFunction((count) => document.querySelectorAll("section").length === count, n, { timeout }).then(() => true, () => false);
  const cleanup = async (page, tabId) => {
    await send({ type: "RESTORE", tabId });
    await overlayGone(page);
    await page.close();
  };

  // ---------- A. 通常の流れ: 最初の単位が届いてから表示し、単位ごとに追記する ----------
  {
    const { page, tabId } = await open();
    await configure(CURSOR_STREAM, 0);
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

    await viewer.waitForFunction(() => {
      const shape = document.querySelector("#sa svg rect");
      return shape && !shape.classList.contains("pv-sweep");
    }, null, { timeout: 6000 }).catch(() => {});
    check("A: 最初の単位を描き終えても、生成の途中は、隠れた状態を片付けない（続きを描くため）", await isArmed(viewer));
    check("A: 続きの到着を待っている間は、描き終えた図のカーソルが消える", (await viewer.locator(".pv-cursor").count()) === 0);
    check("A: 最初の画面は、最初の単位（青）", near(await pixel(page, 640, 100), BLUE), `${await pixel(page, 640, 100)}`);
    const ai = await overlayElement(page, "ai-notice");
    const box = await overlayBox(page, "ai-notice");
    check("A: 生成の途中から、Shadow DOM に AI 生成と誤りの可能性を表示する",
      ai.text === AI_NOTICE_TEXT && box && box.right > box.left && box.bottom > box.top);

    // 次の単位を保留し、viewer 自身の同期書き込みが終わった時点の保護を確認する（#209・#210）。
    const guards = await viewer.evaluate(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rejected = (run, name) => {
        try {
          run();
          return false;
        } catch (error) {
          return error.name === name;
        }
      };
      const writeBlocked = rejected(() => document.write(""), "InvalidStateError");
      const stopBlocked = rejected(() => window.stop(), "NotSupportedError");
      const anchor = document.createElement("a");
      anchor.href = "#sa";
      anchor.textContent = "A";
      document.body.append(anchor);
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      anchor.firstChild.dispatchEvent(click);
      anchor.remove();
      return {
        writeBlocked, stopBlocked, linkBlocked: click.defaultPrevented,
        dnsOff: document.querySelector('meta[http-equiv="x-dns-prefetch-control"]')?.content === "off",
      };
    });
    check("A: 逐次表示の待機中は文書の書き込みと読み込み停止を拒否する", guards.writeBlocked && guards.stopBlocked);
    check("A: テキストのリンク移動を止め、DNS 先読みの禁止を維持する", guards.linkBlocked && guards.dnsOff);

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

    await scrollThroughDrawing(viewer); // 画面の外の図表は、画面に入るまで描かない
    await waitDrawSettled(viewer, 8000).catch(() => {});
    check("A: すべて描き終えたら、隠れた状態が残らない", !(await isArmed(viewer)));
    check("A: 生成が完了し、スクロールした後も AI の注意書きが同じ位置に残る",
      JSON.stringify(await overlayBox(page, "ai-notice")) === JSON.stringify(box));
    check("A: 追記した図表の描画後も、すべてのカーソルが取り除かれる", (await viewer.locator(".pv-cursor").count()) === 0);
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
    await configure(CURSOR_STREAM, 0);
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await release(1);
    check("C: 途中まで表示される", await overlayShown(page));
    const viewer = await viewerOf(page);
    // 次の単位が届くまで、最初の描画の途中で止める。
    await holdDrawOnStart(viewer);
    await viewer.waitForFunction(() => document.querySelector("#arrow.pv-on"), null, { timeout: 5000 }).catch(() => {});
    await seekDrawStep(viewer, "#arrow", 0.5);
    const firstTips = await cursorTips(viewer);
    const svg = await viewer.locator("svg").first().boundingBox();
    check("C: 最初の図にはカーソルが 1 本あり、拡大された線の先端に重なる", svg !== null && firstTips.length === 1 &&
      Math.hypot(firstTips[0][0] - svg.x - 100, firstTips[0][1] - svg.y - 20) < 2, JSON.stringify(firstTips));

    await release(2);
    await viewer.waitForFunction(() => document.querySelector("table.pv-on"), null, { timeout: 5000 }).catch(() => {});
    await seekDrawStep(viewer, "table", 0.5);
    const bothTips = await cursorTips(viewer);
    check("C: 次の単位の表が届くと、描画中のカーソルが 2 本になる", bothTips.length === 2, JSON.stringify(bothTips));
    const frameThenRows = await viewer.evaluate(() => {
      const steps = [...document.querySelectorAll("table, tr")].map((el) => el.getAnimations()[0]?.effect.getComputedTiming());
      return steps.length === 3 && steps.every(Boolean) &&
        steps.slice(1).every((timing, i) => Math.abs(timing.delay - steps[i].delay - steps[i].duration) < 0.1);
    });
    check("C: 追記された表も外枠を描き終え、上から行を描く", frameThenRows);

    const detached = page.waitForEvent("framedetached", {
      predicate: (frame) => frame === viewer,
      timeout: 5000,
    }).then(() => true, () => false);
    const idle = await send({ type: "CANCEL", tabId });
    check("C: 中止は idle を返す", idle.status === "idle", JSON.stringify(idle));
    const result = await Promise.race([started, sleep(4000).then(() => "timeout")]);
    check("C: 実行中だった START も、idle で終わる（エラーにならない）", result?.status === "idle", JSON.stringify(result));
    check("C: 重ねていた表示が取り除かれる", await overlayGone(page));
    check("C: 中止でカーソルが表示されていた viewer が取り除かれる", await detached && !findViewerFrame(page));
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

    await clickOverlayClose(page);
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
    // 通知は、生成物の文書（viewer）の中ではなく、オーバーレイの Shadow DOM（closed）の中に出る。生成物は、隠せない。
    const notice = await overlayElement(page, "notice");
    check("E: 「ここで打ち切られました」が、オーバーレイの通知として表示される（隠れていない）", notice.found && !notice.hidden && /ここで打ち切られました/.test(notice.text ?? ""), JSON.stringify(notice));
    await waitOverlayRevealed(page);
    const ai = await overlayBox(page, "ai-notice");
    const banner = await overlayBox(page, "notice");
    check("E: 打ち切りの通知で AI の注意書きが隠れない", ai && banner && ai.bottom < banner.top);
    const dismiss = await overlayBox(page, "notice-close");
    if (dismiss) await page.mouse.click((dismiss.left + dismiss.right) / 2, (dismiss.top + dismiss.bottom) / 2);
    check("E: 打ち切りの通知だけを閉じても AI の注意書きは消えない",
      (await overlayElement(page, "notice")).hidden && !!(await overlayBox(page, "ai-notice")));
    check("E: 通知は、生成物の文書の中には、出ない", await viewer.evaluate(() => !document.querySelector(".viz-notice") && !(document.body?.textContent ?? "").includes("打ち切られました")));
    check("E: 文書が閉じられる", (await viewer.evaluate(() => document.readyState)) === "complete");
    await scrollThroughDrawing(viewer); // 画面の外の図表は、画面に入るまで描かない
    await waitDrawSettled(viewer, 8000).catch(() => {});
    check("E: 描画の後に、隠れた状態が残らない", !(await isArmed(viewer)));
    check("E: 3 つ目の位置（緑）には、何も出ない", !near(await pixel(page, 640, 760), GREEN));
    await cleanup(page, tabId);
  }

  // ---------- F. 「視覚効果を減らす」設定: 隠れた状態を作らず、追記した単位がすぐ見える ----------
  {
    const { page, tabId } = await open("reduce");
    await configure(CURSOR_STREAM, 4);
    const result = await send({ type: "START", tabId });
    check("F: 視覚効果を減らす設定でも done になる", result.status === "done", JSON.stringify(result));
    await sleep(400);
    const viewer = await viewerOf(page);
    check("F: 隠れた状態を作らない", !!viewer && !(await isArmed(viewer)));
    check("F: 図と表が揃い、カーソルを作らない", !!viewer && (await viewer.locator("#arrow, table tr").count()) === 3 &&
      (await viewer.locator(".pv-cursor").count()) === 0);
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

  // ---------- H. ストリーム開始直後の失敗・中止と即再実行で、孤立オーバーレイ残留や新表示の消失が起きない ----------
  {
    const { page, tabId } = await open();
    // (1) 同一読み込みバッチ内で、第 1 セクションの直後に API エラーイベントが続く場合
    const batchError = [
      event(HEAD + SEC.a) + `data: ${JSON.stringify({ error: { code: 500, message: "stream boom" } })}\n\n`,
    ];
    await configure(batchError, 1);
    const failed = await send({ type: "START", tabId });
    check("H: 第 1 単位と同一バッチでエラーになっても API_ERROR を返す", failed.status === "error" && failed.code === "API_ERROR", JSON.stringify(failed));
    await sleep(300);
    check("H: 同一バッチエラーの後に、閉じられない孤立オーバーレイが残らない", !(await hasOverlay(page)));

    // (2) 第 1 単位到着直後（viewer 準備中を含む極短時間）に中止し、即座に再実行しても 5 秒後に新しい表示が消えない
    await configure(NORMAL, 0);
    const first = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await release(1);
    await sleep(10); // RENDER_START が飛び始めた直後
    await send({ type: "CANCEL", tabId });
    await first;

    await configure(NORMAL, 4);
    const rerun = await send({ type: "START", tabId });
    check("H: 中止直後の再実行が done になる", rerun.status === "done", JSON.stringify(rerun));
    await sleep(5300); // VIEWER_READY_TIMEOUT_MS（5 秒）を過ぎても、前の残骸タイマーが新オーバーレイを消さない
    check("H: 5 秒経過後も再実行のオーバーレイが消えずに残っている", await hasOverlay(page));
    await cleanup(page, tabId);
  }
});
