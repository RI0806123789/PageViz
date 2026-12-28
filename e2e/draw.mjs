// E2E: 「白いキャンバスを塗り替え、その中で図表を描く」二段の表示の検証。
// 事前に: npm run build && npx playwright install chromium
// 実時間に頼らず、ページ側は CDP の Animation ドメイン、viewer 側（別プロセスの iframe）は
// Web Animations API（document.getAnimations()）で時刻を固定し、画面の画素の色を調べる。
//   元のページ = 橙（#ffe4b5）、AI の結果の地 = 白、図表 = 濃い青（#0b3d91）
import path from "node:path";
import { DESKTOP_LAUNCH, REVEAL_MS, VIEWER_PLAY_WAIT_MS as PLAY_WAIT_MS, mockGemini, openSender, overlayGone, seedStorage, serveHtml, openArticlePage, tallArticle, waitForViewerFrame } from "./helpers/shared.mjs";
import { createPixelReader, near } from "./helpers/pixels.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { finishDraw, holdDrawOnStart, isArmed, waitDrawSettled, cursorTips, seekDrawStep } from "./helpers/drawing.mjs";
import { runComponentsChecks } from "./helpers/drawComponents.mjs";
import { runShapesChecks } from "./helpers/drawShapes.mjs";
import { runScreenChecks } from "./helpers/drawScreen.mjs";
import { runStageChecks } from "./helpers/screenStage.mjs";
const ORIGINAL = [255, 228, 181];
const WHITE = [255, 255, 255];
const BLUE = [11, 61, 145];

const ARTICLE = tallArticle();

// 図表の見本。svg は左上に 1:1 で置く（画素の位置が、図の座標と一致する）。
//   線: (100,50)→(700,50) 太さ 12 / 棒: 幅 100・下端 300 の 3 本 / 文字 / 表
const FIGURE = `<svg width="800" height="400" viewBox="0 0 800 400">
  <defs><marker id="a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#0b3d91"/></marker></defs>
  <path id="arrow" d="M 100 50 L 700 50" stroke="#0b3d91" stroke-width="12" fill="none" marker-end="url(#a)"/>
  <rect x="100" y="150" width="100" height="150" fill="#0b3d91"/>
  <g transform="rotate(20 300 300)"><rect id="rotated-bar" x="250" y="100" width="100" height="200" fill="#0b3d91"/></g>
  <rect x="400" y="200" width="100" height="100" fill="#0b3d91"/>
  <text x="100" y="340" font-size="20" fill="#0b3d91">ラベル</text>
</svg>`;
const figurePage = (extra = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff;color:#0b3d91}
  table{border-collapse:collapse}td{padding:4px 12px;border-bottom:4px solid #0b3d91}</style></head><body>${FIGURE}
  <table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr><tr><td>c</td><td>3</td></tr></table>
  <div style="position:absolute;left:600px;top:450px;width:300px;padding:20px;background:#f5f5f5"><p style="margin:0;height:40px">カード</p></div>${extra}</body></html>`;
// 画面の外（下）にもう 1 つ図がある長い記事
const LONG = figurePage(
  `<div style="height:2400px"></div>
  <svg id="far" width="800" height="400" viewBox="0 0 800 400">
    <rect x="100" y="150" width="100" height="150" fill="#0b3d91"/>
    <rect x="250" y="100" width="100" height="200" fill="#0b3d91"/>
    <rect x="400" y="200" width="100" height="100" fill="#0b3d91"/>
  </svg>`,
);

await runSuite("draw", { serve: serveHtml(ARTICLE), launch: DESKTOP_LAUNCH }, async ({ context, sw, id, check, url, shots }) => {
  await seedStorage(sw);
  const setResult = (html) => mockGemini(sw, html);

  const { send } = await openSender(context, id);

  const { pixel, pixelAt, regionOf, close: closePixelReader } = await createPixelReader(context);

  const openArticle = (reducedMotion) => openArticlePage(context, sw, url("/"), { reducedMotion });
  const viewerOf = (page) => waitForViewerFrame(page, { tries: 60 });

  // 塗り替え（ページ側の 2 つのアニメーション）を止め、指定の時刻へ動かす。
  const holdWipe = async (page) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    const ids = [];
    // 2 つ目が始まった時点で、すぐ止める（START の応答を待ってから止めると、負荷が高いとき、その間に塗り替えが進む。#50）。
    cdp.on("Animation.animationStarted", (e) => {
      if (ids.length >= 2) return;
      ids.push(e.animation.id);
      if (ids.length === 2) cdp.send("Animation.setPaused", { animations: ids, paused: true }).catch(() => {});
    });
    return {
      ids,
      pause: async () => {
        for (let i = 0; i < 40 && ids.length < 2; i++) await page.waitForTimeout(50);
        await cdp.send("Animation.setPaused", { animations: ids, paused: true });
      },
      seek: async (ms) => {
        await cdp.send("Animation.seekAnimations", { animations: ids, currentTime: ms });
        await page.waitForTimeout(150);
      },
      resume: () => cdp.send("Animation.setPaused", { animations: ids, paused: false }),
    };
  };

  // ---------- A. 二段の流れ: 元のページ → 白いキャンバス → 描画の途中 → 完成形 ----------
  {
    await setResult(figurePage());
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    const result = await send({ type: "START", tabId });
    check("A: START が done を返す", result.status === "done", JSON.stringify(result));
    await wipe.pause();
    const viewer = await viewerOf(page);
    check("A: viewer フレームが存在する", !!viewer);

    // 塗り替えの途中: 上は白いキャンバス、下は元のページ。図の要素はまだ見えない。
    await wipe.seek(REVEAL_MS * 0.35);
    const wipeTop = await pixel(page, 1000, 100);
    const wipeBottom = await pixel(page, 1000, 760);
    check("A: 塗り替えの途中: 上は白いキャンバス、下は元のページ",
      near(wipeTop, WHITE) && near(wipeBottom, ORIGINAL), `上=${wipeTop} 下=${wipeBottom}`);

    // 塗り替えの直後（合図の前）: 全面が白いキャンバスで、図表は描画前の状態。
    await wipe.seek(REVEAL_MS);
    check("A: 塗り替えの直後: 図表が描画前の状態（viewer が待機している）", await isArmed(viewer));
    const rowsHidden = await viewer.evaluate(() => document.querySelectorAll("tr.pv-sweep").length);
    check("A: 表の行が、描画前の状態になっている", rowsHidden === 3, `行: ${rowsHidden}`);
    check("A: 塗り替えが終わるまでカーソルは出ない", (await cursorTips(viewer)).length === 0);
    const early = [await pixel(page, 150, 50), await pixel(page, 150, 250), await pixel(page, 450, 250)];
    check("A: 塗り替えの直後: 線・棒はまだ見えず、全面が白いキャンバス", early.every((p) => near(p, WHITE)), JSON.stringify(early));
    const card = await pixel(page, 930, 520); // 背景つきの入れ物（カード）の、文字のない所
    check("A: 塗り替えの直後: 背景つきのカードも、描画前は見えない（白いキャンバスのまま）", near(card, WHITE, 3), `カード=${card}`);
    await page.screenshot({ path: path.join(shots, "draw-canvas.png") });

    // 合図が届く（塗り替えが終わる）と、描画が始まる。始まった瞬間に止めるよう、先に備える。
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    await seekDrawStep(viewer, "#arrow", 0.4);
    const tips = await cursorTips(viewer);
    check("A: 図と表に 1 本ずつカーソルがあり、矢印を引く先端の座標と一致する",
      tips.length === 2 && tips.some(([x, y]) => Math.abs(x - 340) < 2 && Math.abs(y - 50) < 2), JSON.stringify(tips));
    const sequence = await viewer.evaluate(() => {
      const timings = (selector) => [...document.querySelectorAll(selector)].map((el) => {
        const { delay, duration } = el.getAnimations()[0]?.effect.getComputedTiming() ?? {};
        return { delay, end: delay + duration };
      });
      const follows = (steps) => steps.slice(1).every(({ delay }, i) => Math.abs(delay - steps[i].end) < 0.1);
      return {
        shapes: follows(timings("#arrow, svg rect, svg text")),
        table: follows(timings("table, tr")),
        hidden: getComputedStyle(document.querySelector("table")).opacity === "0",
      };
    });
    check("A: 図の要素は一つずつ、表は外枠から行へ順に描く", sequence.shapes && sequence.table && sequence.hidden, JSON.stringify(sequence));
    const frameTip = await viewer.locator(".pv-table-outline").evaluateAll(([outline]) => {
      if (!outline) return null;
      const progress = 1 - Number(outline.getAttribute("stroke-dashoffset"));
      const point = outline.getPointAtLength(outline.getTotalLength() * progress);
      return progress > 0 && progress < 1 ? [point.x, point.y] : null;
    });
    check("A: 表を描くカーソルの先端が外枠の描画位置と一致する",
      frameTip !== null && tips.some(([x, y]) => Math.hypot(x - frameTip[0], y - frameTip[1]) < 2), JSON.stringify(frameTip));

    // 描画の途中（時間の 40%）: 線は途中まで、棒は下から途中まで。
    const lineLeft = await pixel(page, 150, 50);
    const lineRight = await pixel(page, 680, 50);
    check("A: 描画の途中: 線が途中まで引かれている（左は引かれ、右端はまだ）",
      near(lineLeft, BLUE) && near(lineRight, WHITE), `左=${lineLeft} 右端=${lineRight}`);
    await seekDrawStep(viewer, "svg rect", 0.4);
    const barBottom = await pixel(page, 150, 290);
    const barTop = await pixel(page, 150, 160);
    check("A: 描画の途中: 棒が基線（下）から途中まで伸びている", near(barBottom, BLUE) && near(barTop, WHITE),
      `下=${barBottom} 上=${barTop}`);
    const firstRow = viewer.locator("tr").first();
    const row = await firstRow.boundingBox();
    const rowProgress = await firstRow.evaluate((el) => el.getAnimations()[0]?.effect.getComputedTiming().progress);
    const nextRow = await viewer.locator("tr").nth(1).boundingBox();
    const nextBorderY = Math.round(nextRow.y + nextRow.height) - 1;
    check("A: まだ描いていない行の罫線が先に現れない", !near(await pixel(page, 1000, nextBorderY), BLUE));
    const rowTips = await cursorTips(viewer);
    check("A: 外枠が描けたあと、カーソルの先端が描画途中の行に重なる", row !== null && rowProgress > 0 && rowProgress < 1 &&
      rowTips.some(([x, y]) => Math.hypot(x - row.x - row.width * rowProgress, y - row.y - row.height / 2) < 2), JSON.stringify(rowTips));
    await page.screenshot({ path: path.join(shots, "draw-mid.png") });
    await seekDrawStep(viewer, "#rotated-bar", 0.4);
    const rotatedTips = await cursorTips(viewer);
    const angle = 20 * Math.PI / 180;
    check("A: 回転した棒でも、カーソルの先端が伸びる端の中央に重なる", rotatedTips.some(([x, y]) =>
      Math.hypot(x - (300 + 80 * Math.sin(angle)), y - (300 - 80 * Math.cos(angle))) < 2), JSON.stringify(rotatedTips));

    // 完成形
    await finishDraw(viewer);
    await waitDrawSettled(viewer, 5000).catch(() => {});
    await page.waitForTimeout(150);
    check("A: 描画の後: 隠れた状態が残らない", !(await isArmed(viewer)));
    check("A: 描画の後: すべてのカーソルが取り除かれる", (await viewer.locator(".pv-cursor").count()) === 0);
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("A: 描画の後: 付けたクラスが残らない（作者の指定どおりの見た目に戻る）", leftovers === 0, `残り: ${leftovers}`);
    const done = [await pixel(page, 680, 50), await pixel(page, 150, 160), await pixel(page, 450, 250)];
    check("A: 描画の後: 完成形（線の右端・棒の上端・棒）が見える", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    check("A: 描画の後: 表の罫線が元の色で表示される", near(await pixel(page, 1000, nextBorderY), BLUE));
    const cardDone = await pixel(page, 930, 520);
    check("A: 描画の後: カードの背景が、作者の指定どおり（#f5f5f5）に見える", near(cardDone, [245, 245, 245], 3), `カード=${cardDone}`);
    check("A: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }

  // ---------- B. 合図が来ない（タブが裏などで塗り替えが終わらない）→ 保険で完成形 ----------
  {
    await setResult(figurePage());
    const { page, tabId } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS); // 塗り替えは終わらせない（再開しない）ので、合図は届かない
    const viewer = await viewerOf(page);
    check("B: 合図の前は、図表が描画前の状態", !!viewer && (await isArmed(viewer)) && near(await pixel(page, 150, 250), WHITE));
    await page.waitForTimeout(PLAY_WAIT_MS + 800);
    check("B: 合図が来なくても、保険のタイマーで隠れた状態が解ける", !!viewer && !(await isArmed(viewer)));
    const done = [await pixel(page, 680, 50), await pixel(page, 150, 250), await pixel(page, 450, 250)];
    check("B: 合図が来なくても、完成形が見える（何も見えないまま残らない）", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  // ---------- C. 「視覚効果を減らす」設定: 白いキャンバスを経由せず、完成形をすぐ表示 ----------
  {
    await setResult(figurePage());
    const { page, tabId } = await openArticle("reduce");
    await send({ type: "START", tabId });
    await page.waitForTimeout(400);
    const viewer = await viewerOf(page);
    check("C: 視覚効果を減らす設定: 隠れた状態を作らない", !!viewer && !(await isArmed(viewer)));
    check("C: 視覚効果を減らす設定: カーソルを作らない", !!viewer && (await viewer.locator(".pv-cursor").count()) === 0);
    const done = [await pixel(page, 680, 50), await pixel(page, 150, 250), await pixel(page, 450, 250)];
    check("C: 視覚効果を減らす設定: 完成形をすぐ表示する", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  // ---------- D. 描画の途中で「元の表示に戻す」 ----------
  {
    await setResult(figurePage());
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await wipe.resume();
    await viewer?.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250); // 描画の途中
    await send({ type: "RESTORE", tabId });
    const gone = await overlayGone(page, 3000);
    check("D: 描画の途中で解除しても、オーバーレイが取り除かれる", gone);
    check("D: 描画の途中で解除しても、元のページに戻る", near(await pixel(page, 640, 400), ORIGINAL));
    check("D: 描画の途中で解除しても、スクロール固定が解除される", (await page.evaluate(() => document.documentElement.style.overflow)) === "");
    check("D: 描画の途中で解除しても、例外が出ない", errors.length === 0, errors.join(" / "));
    await page.close();
  }

  // ---------- E. 長い記事: 画面の外の図は、画面に入ってから描く ----------
  {
    await setResult(LONG);
    const { page, tabId } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    await finishDraw(viewer); // 最初の画面の図は描き終える
    await page.waitForTimeout(300);
    const state = () =>
      viewer.evaluate(() => {
        const bar = document.querySelector("#far rect");
        return { armed: document.documentElement.classList.contains("pv-armed"), hidden: bar.classList.contains("pv-grow-y") && !bar.classList.contains("pv-on"), started: bar.classList.contains("pv-on") };
      });
    const before = await state();
    check("E: 最初の画面の図が描き終わっても、画面の外の図は描画前のまま", before.armed && before.hidden, JSON.stringify(before));
    // 以前は、合図から約 13 秒の全体の期限で片付け、後からスクロールした図は、カーソルなしで即表示だった。
    // その期限を過ぎても、画面の外の図は描画前のまま待ち、画面に入ってからカーソルつきで描く。
    await page.waitForTimeout(14_000);
    const later = await state();
    check("E: 合図から 14 秒たっても、画面の外の図は描画前のまま（全体の期限で片付けない）", later.armed && later.hidden, JSON.stringify(later));
    await holdDrawOnStart(viewer);
    await viewer.evaluate(() => window.scrollTo(0, 2300));
    const started = await viewer
      .waitForFunction(() => {
        const bar = document.querySelector("#far rect");
        return bar.classList.contains("pv-on");
      }, null, { timeout: 3000 })
      .then(() => true, () => false);
    check("E: 画面に入ったら、その図の描画が始まる", started);
    await seekDrawStep(viewer, "#far rect", 0.5);
    const farTips = await cursorTips(viewer);
    check("E: 後から画面に入った図も、カーソルつきで描く", farTips.length > 0, JSON.stringify(farTips));
    await finishDraw(viewer);
    await waitDrawSettled(viewer, 3000).catch(() => {});
    check("E: すべて描き終えたら、隠れた状態が残らない", !(await isArmed(viewer)));
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  const env = { context, check, send, setResult, pixel, pixelAt, regionOf, openArticle, viewerOf, holdWipe, shots, WHITE, BLUE };
  await runComponentsChecks(env);
  await runShapesChecks(env);
  await runScreenChecks(env);
  await runStageChecks(env);
  await closePixelReader();
});
