// E2E: 「白いキャンバスを塗り替え、その中で図表を描く」二段の表示の検証。
// 事前に: npm run build && npx playwright install chromium
// 実時間に頼らず、ページ側は CDP の Animation ドメイン、viewer 側（別プロセスの iframe）は
// Web Animations API（document.getAnimations()）で時刻を固定し、画面の画素の色を調べる。
//   元のページ = 橙（#ffe4b5）、AI の結果の地 = 白、図表 = 濃い青（#0b3d91）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP_LAUNCH, DRAW_UNIT_MAX_MS, REVEAL_MS, SCREEN_CLASS, SCREEN_HEIGHT, SCREEN_MIN_SCALE, SCREEN_WIDTH, VIEWER_PLAY_WAIT_MS as PLAY_WAIT_MS, openSender, overlayGone, seedStorage, serveHtml, tabIdOf, tallArticle, waitForViewerFrame } from "./helpers/shared.mjs";
import { createPixelReader, near } from "./helpers/pixels.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { cursorTips, scrollThroughDrawing, seekDrawStep } from "./helpers/drawing.mjs";
import { loadTsModule } from "../scripts/loadTs.mjs";

// 描画の時間配分は、実装の値をそのまま使う（書き写すと、本体を変えたときに、ずれても気づけない）。
const { LEAD_MIN_MS } = await loadTsModule("src/viewer/drawPlan.ts");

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

await runSuite("draw", { serve: serveHtml(ARTICLE), launch: DESKTOP_LAUNCH }, async ({ context, sw, id, check, url, origin, shots }) => {
  await seedStorage(sw);
  const setResult = (html) =>
    sw.evaluate((h) => {
      self.fetch = async () =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: h }] }, finishReason: "STOP" }] }));
    }, html);

  const { send } = await openSender(context, id);

  const { pixel } = await createPixelReader(context);

  const openArticle = async (reducedMotion) => {
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(url("/"));
    const tabId = await tabIdOf(sw, `${origin}/*`);
    await page.bringToFront();
    return { page, tabId, errors };
  };
  const viewerOf = (page) => waitForViewerFrame(page, { tries: 60 });
  const isArmed = (viewer) => viewer.evaluate(() => document.documentElement.classList.contains("pv-armed"));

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

  // 描画アニメーションが始まった瞬間に、すべて止める（animationstart は、始まった直後の更新で届く）。
  // これがないと、塗り替えを再開して（VIEWER_PLAY が届いて）から、別プロセスの viewer を調べるまでの間に、
  // 700ms の pv-draw（遅延 0）だけが先に終わり、全スイート実行時の負荷で、A が間欠的に失敗した（#50 の真因）。
  const holdDrawOnStart = (viewer) =>
    viewer.evaluate(() => {
      document.addEventListener(
        "animationstart",
        () => document.getAnimations().forEach((a) => a.pause()),
        true,
      );
    });
  const finishDraw = (viewer) => viewer.evaluate(() => document.getAnimations().forEach((a) => a.finish()));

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
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});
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
    await viewer.evaluate(() => document.getAnimations().forEach((a) => a.finish())); // 最初の画面の図は描き終える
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
    await viewer.evaluate(() => window.scrollTo(0, 2300));
    const started = await viewer
      .waitForFunction(() => {
        const bar = document.querySelector("#far rect");
        return bar.classList.contains("pv-on") || !bar.classList.contains("pv-grow-y");
      }, null, { timeout: 3000 })
      .then(() => true, () => false);
    check("E: 画面に入ったら、その図の描画が始まる", started);
    await page.waitForTimeout(100);
    const farTips = await cursorTips(viewer);
    check("E: 後から画面に入った図も、カーソルつきで描く", farTips.length > 0, JSON.stringify(farTips));
    await finishDraw(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 3000 }).catch(() => {});
    check("E: すべて描き終えたら、隠れた状態が残らない", !(await isArmed(viewer)));
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  // ---------- F. 見本の図解（#16 の部品: 数値タイル・ガント図・記号つきの表・判断の菱形・点線）----------
  // e2e/fixtures/sample-artifact.html は、プロンプトの指示に従って手で書いた見本（実際の Gemini の出力ではない）。
  {
    const SAMPLE = fs.readFileSync(fileURLToPath(new URL("./fixtures/sample-artifact.html", import.meta.url)), "utf8");
    await setResult(SAMPLE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const result = await send({ type: "START", tabId });
    check("F: 見本の図解で、START が done を返す", result.status === "done", JSON.stringify(result));
    const viewer = await viewerOf(page);
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 8000 }).catch(() => {});
    // 値が 0 の棒（高さ 0）は、伸ばす長さがないため、棒として扱わない（drawPlan.ts の仕様）。
    const bars = await viewer.evaluate(() => {
      const rects = [...document.querySelectorAll("svg[aria-label='待ち時間の棒グラフ'] rect")];
      return { growing: rects.filter((r) => r.classList.contains("pv-grow-y")).length, withHeight: rects.filter((r) => r.getBBox().height > 0).length };
    });
    check("F: 棒グラフの、高さのある 4 本は、基線から伸びる棒として描く", bars.growing === 4 && bars.withHeight === 4, JSON.stringify(bars));
    // 画面の外の単位も描かれるよう、下へ送りながら、描画を終わらせる。
    for (let i = 0; i < 40 && (await isArmed(viewer)); i++) {
      await viewer.evaluate((step) => window.scrollTo(0, step * 400), i);
      await page.waitForTimeout(150);
      await finishDraw(viewer);
    }
    const after = await viewer.evaluate(() => ({
      armed: document.documentElement.classList.contains("pv-armed"),
      leftover: document.querySelectorAll("[class*='pv-']").length,
      hidden: [...document.querySelectorAll("svg *, table, tr, p, h1, h2, li, .viz-tile, .viz-pros, .viz-cons")].filter(
        (el) => getComputedStyle(el).opacity === "0",
      ).length,
      dash: getComputedStyle(document.querySelector(".viz-grid")).strokeDasharray,
    }));
    check("F: すべて描き終えたら、隠れた状態・描画用のクラスが残らない", !after.armed && after.leftover === 0, JSON.stringify(after));
    check("F: 描画の後、見えない要素が残らない", after.hidden === 0, `opacity 0 の要素=${after.hidden}`);
    check("F: 部品集の点線（ガント図の目盛り）が、描画の後に元へ戻る", /4/.test(after.dash), `stroke-dasharray=${after.dash}`);
    check("F: ページにエラーがない", errors.length === 0, errors.join(" / "));

    // 部品集（#16 段階 2。src/viewer/kit.ts）: 見本は <style> を持たず、クラスだけで描かれる。
    const kit = await viewer.evaluate(() => {
      const style = (sel, pseudo) => getComputedStyle(document.querySelector(sel), pseudo);
      const icons = [...document.querySelectorAll(".viz-icon")];
      const fig = document.querySelector("svg.viz-fig");
      return {
        injected: document.querySelectorAll("head > style#viz-kit").length,
        bodyFont: style("body").fontSize,
        tdFont: style("td").fontSize,
        h2Bar: style("h2").borderLeftWidth,
        icons: icons.length,
        // バッジ（inline-flex）の中のアイコンは、flex の子なので display が block になる
        iconsShown: icons.filter((el) => {
          const s = getComputedStyle(el);
          return s.display !== "none" && (s.maskImage || s.webkitMaskImage).startsWith('url("data:image/svg+xml');
        }).length,
        step: style(".viz-steps > li", "::before").content,
        rating: style(".viz-rating", "::before").width,
        pros: style(".viz-pros li", "::before").content,
        cons: style(".viz-cons li", "::before").content,
        figWidth: Math.round(fig.getBoundingClientRect().width),
        label: style("svg.viz-fig .viz-label").fontSize,
        labelScreen: Math.round(parseFloat(style("svg.viz-fig .viz-label").fontSize) * document.querySelector("svg.viz-fig .viz-label").getScreenCTM().a),
      };
    });
    check("F: 部品集を <head> に 1 回だけ入れる", kit.injected === 1, JSON.stringify(kit));
    check("F: 本文は 16px で、表と同じ（拡張機能ページの既定 75% に負けない）", kit.bodyFont === "16px" && kit.tdFont === "16px", `${kit.bodyFont} / ${kit.tdFont}`);
    check("F: 節の見出しに、主役の色の縦線（4px）が付く", kit.h2Bar === "4px", kit.h2Bar);
    check("F: アイコンが、すべてマスクの SVG で表示される", kit.icons > 0 && kit.iconsShown === kit.icons, `${kit.iconsShown}/${kit.icons}`);
    check("F: 手順に、番号（カウンター）が付く", /counter\(viz-step\)/.test(kit.step), kit.step);
    check("F: 評価の点（--v:2）が、2 個分だけ塗られる", kit.rating === "28px", kit.rating);
    check("F: 長所・短所に、✓・✕ の記号が付く（色だけで区別しない）", kit.pros === '"✓"' && kit.cons === '"✕"', `${kit.pros} / ${kit.cons}`);
    check("F: 図は 720px（viewBox 720 を 1:1）で、ラベルは画面上でも 15px", kit.figWidth === 720 && kit.label === "15px" && kit.labelScreen === 15, `${kit.figWidth}px / ${kit.label} / ${kit.labelScreen}px`);
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  // ---------- G. ドーナツグラフ・インライン破線・表の背景・.viz-steps の待機隠しと、#アンカー のページ内スクロール ----------
  {
    // 上半分（y=100, r=60 → 上端 (200,40) は塗られ、下端 (200,160) は円周の半分だけなので塗られない）のドーナツ円弧と、
    // 2 番目に出るインライン破線、表の背景、.viz-steps、およびページ内 #anchor リンク。
    const DONUT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;background:#fff}main{max-width:none;padding:0}section{margin:0}
    </style></head><body><main>
      <section>
        <svg id="donut" width="400" height="220" viewBox="0 0 400 220">
          <rect x="20" y="20" width="40" height="40" fill="#0b3d91"/>
          <circle id="arc" cx="200" cy="100" r="60" fill="none" stroke="#0b3d91" stroke-width="24"
            stroke-dasharray="188 377" transform="rotate(-180 200 100)"/>
          <line id="delayed-dash" x1="20" y1="200" x2="380" y2="200" stroke="#0b3d91" stroke-width="10" style="stroke-dasharray: 8 6"/>
        </svg>
        <table id="tbl"><tr><td>セル1</td><td>セル2</td></tr></table>
        <ol class="viz-steps" id="steps"><li><b>手順見出し</b>手順の説明文です</li></ol>
        <p><a id="jump" href="#bottom-sec">下へ移動</a></p>
        <div style="height:1800px"></div>
        <h2 id="bottom-sec">末尾の節</h2>
      </section>
    </main></body></html>`;

    await setResult(DONUT_PAGE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS); // 塗り替え完了・VIEWER_PLAY 合図の前（白いキャンバス待機段階）
    const viewer = await viewerOf(page);

    const tableBox = await viewer.evaluate(() => {
      const r = document.getElementById("tbl").getBoundingClientRect();
      return { x: Math.round(r.x + 20), y: Math.round(r.y + r.height / 2) };
    });
    const stepBox = await viewer.evaluate(() => {
      const r = document.querySelector("#steps > li").getBoundingClientRect();
      return { badgeX: Math.round(r.x + 16), badgeY: Math.round(r.y + 16), textX: Math.round(r.x + 70), textY: Math.round(r.y + r.height - 10) };
    });
    check("G: 白いキャンバス段階: 表の背景面（--surface）が露出しない",
      near(await pixel(page, tableBox.x, tableBox.y), WHITE, 3), `表=${await pixel(page, tableBox.x, tableBox.y)}`);
    check("G: 白いキャンバス段階: .viz-steps の番号丸も説明文も露出しない",
      near(await pixel(page, stepBox.badgeX, stepBox.badgeY), WHITE, 3) && near(await pixel(page, stepBox.textX, stepBox.textY), WHITE, 3),
      `丸=${await pixel(page, stepBox.badgeX, stepBox.badgeY)} 文=${await pixel(page, stepBox.textX, stepBox.textY)}`);

    // 合図を送って描画を開始し、1 つ目の要素（rect）の途中・3 つ目のインライン破線の開始遅延待ち中（t = 50ms）で止める
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 });
    const arcKind = await viewer.evaluate(() => {
      const all = document.getAnimations();
      all.forEach((a) => {
        a.pause();
        a.currentTime = 50; // 3 番目の要素（delayed-dash）はまだ遅延待ち中
      });
      const arc = document.getElementById("arc");
      return { sweep: arc.classList.contains("pv-sweep"), draw: arc.classList.contains("pv-draw") };
    });
    await page.waitForTimeout(150);
    check("G: ドーナツグラフの部分円弧は左から現れる", arcKind.sweep && !arcKind.draw, JSON.stringify(arcKind));
    check("G: 開始遅延待ち中のインライン破線はフライング表示されない",
      near(await pixel(page, 60, 200), WHITE, 3), `破線=${await pixel(page, 60, 200)}`);

    // ドーナツ円弧のアニメーション途中（delay + duration * 0.7）でも、空いている下側（200, 160）が 100% 円で塗られない
    await viewer.evaluate(() => {
      for (const a of document.getAnimations()) {
        const t = a.effect.getComputedTiming();
        a.currentTime = Number(t.delay) + Number(t.duration) * 0.7;
      }
    });
    await page.waitForTimeout(150);
    check("G: アニメーション中もドーナツの空隙側が 100% 円まで伸びて塗られない",
      near(await pixel(page, 200, 160), WHITE, 3), `下端=${await pixel(page, 200, 160)}`);

    await finishDraw(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});

    // ページ内 #アンカー リンクのクリック: 新しい空タブが開かず、viewer 内で対象位置へスクロールする
    const pagesBefore = context.pages().length;
    await viewer.click("#jump");
    await page.waitForTimeout(300);
    const scrollY = await viewer.evaluate(() => window.scrollY);
    check("G: #anchor リンク押下で新しい空タブが開かず、同一文書内でスクロールする",
      context.pages().length === pagesBefore && scrollY > 500 && errors.length === 0,
      `pages=${context.pages().length}/${pagesBefore}, scrollY=${scrollY}`);

    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }

  // ---------- H. 図形の種類ごとの描き方: 枠線だけの箱・塗りのある箱・線・折れ線・文字 ----------
  {
    // 枠（塗りなし）: (40,40)-(340,200) 太さ 8 / 箱（塗りあり・角丸）/ 線 / 折れ線（塗りなし）/ 文字
    const KINDS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body>
      <svg width="800" height="300" viewBox="0 0 800 300">
        <rect id="frame" x="40" y="40" width="300" height="160" fill="none" stroke="#0b3d91" stroke-width="8"/>
        <rect id="box" x="400" y="40" width="120" height="60" rx="8" fill="#0b3d91"/>
        <line id="ln" x1="40" y1="260" x2="740" y2="260" stroke="#0b3d91" stroke-width="8"/>
        <polyline id="poly" points="560,220 620,140 700,200" fill="none" stroke="#0b3d91" stroke-width="8"/>
        <text id="lbl" x="560" y="80" font-size="20" fill="#0b3d91">ラベル</text>
      </svg></body></html>`;
    await setResult(KINDS_PAGE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    const kinds = await viewer.evaluate(() =>
      Object.fromEntries(["frame", "box", "ln", "poly", "lbl"].map((id) => {
        const el = document.getElementById(id);
        return [id, ["draw", "sweep", "grow-y", "grow-x"].find((kind) => el.classList.contains(`pv-${kind}`)) ?? null];
      })));
    check("H: 枠線だけの箱・線・折れ線は線を引くように描き、塗りのある箱と文字は現れる",
      kinds.frame === "draw" && kinds.ln === "draw" && kinds.poly === "draw" && kinds.box === "sweep" && kinds.lbl === "sweep",
      JSON.stringify(kinds));

    // 枠を描く途中: カーソルの先端が枠の線の上にあり、描き始め（上辺の左）は見え、まだの左辺は見えない
    await seekDrawStep(viewer, "#frame", 0.4);
    const tips = await cursorTips(viewer);
    const onFrame = ([x, y]) => {
      const inX = x >= 36 && x <= 344, inY = y >= 36 && y <= 204;
      return (inX && (Math.abs(y - 40) <= 4 || Math.abs(y - 200) <= 4)) || (inY && (Math.abs(x - 40) <= 4 || Math.abs(x - 340) <= 4));
    };
    check("H: 枠線だけの箱を描くとき、カーソルの先端が枠の線の上にある", tips.length === 1 && onFrame(tips[0]), JSON.stringify(tips));
    const frameStart = await pixel(page, 100, 40);
    const frameLeft = await pixel(page, 40, 150);
    check("H: 枠の描画の途中: 描き始めの上辺は見え、まだ描いていない左辺は見えない",
      near(frameStart, BLUE) && near(frameLeft, WHITE), `上辺=${frameStart} 左辺=${frameLeft}`);

    await finishDraw(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("H: 描画の後: 隠れた状態・描画用のクラス・カーソルが残らない",
      !(await isArmed(viewer)) && leftovers === 0 && (await viewer.locator(".pv-cursor").count()) === 0, `残り: ${leftovers}`);
    const done = [await pixel(page, 40, 150), await pixel(page, 460, 70), await pixel(page, 400, 260)];
    check("H: 描画の後: 枠・箱・線の完成形が見える", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    check("H: 例外が出ない", errors.length === 0, errors.join(" / "));

    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }

  // ---------- I. 画面より高い図: 少しだけ見えている間は待ち、画面の 1/4 が見えたら描き始める ----------
  {
    // 画面の高さ 800 px。図（高さ 2000 px）の上端を y=740 に置くと、最初に見えるのは 60 px（画面の 1/4 = 200 px 未満）。
    // 図の高さの 1/4（500 px）ではなく、画面の 1/4 が見えた時点で描き始める（画面より高い図が、いつまでも描かれないことはない）。
    const TALL_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body>
      <div style="height:740px"></div>
      <svg id="tall" width="800" height="2000" viewBox="0 0 800 2000">
        <line id="t1" x1="100" y1="30" x2="700" y2="30" stroke="#0b3d91" stroke-width="8"/>
        <rect x="100" y="1700" width="100" height="200" fill="#0b3d91"/>
        <rect x="250" y="1600" width="100" height="300" fill="#0b3d91"/>
      </svg><div style="height:400px"></div></body></html>`;
    await setResult(TALL_PAGE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await wipe.resume();
    await page.waitForTimeout(800);
    const state = () => viewer.evaluate(() => {
      const line = document.getElementById("t1");
      return { armed: document.documentElement.classList.contains("pv-armed"), marked: line.classList.contains("pv-draw"), started: line.classList.contains("pv-on") };
    });
    const peek = await state();
    check("I: 画面より高い図が 60 px だけ見えている間は、描き始めない（描画前のまま）",
      peek.armed && peek.marked && !peek.started, JSON.stringify(peek));
    await viewer.evaluate(() => window.scrollTo(0, 220)); // 見えるのは 280 px（画面の 1/4 以上、図の 1/4 未満）
    const started = await viewer
      .waitForFunction(() => document.getElementById("t1").classList.contains("pv-on"), null, { timeout: 3000 })
      .then(() => true, () => false);
    check("I: 画面の 1/4 が見えたら、図の 1/4 に届かなくても描き始める", started);
    await viewer.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
    const tips = await cursorTips(viewer);
    check("I: 画面より高い図も、カーソルつきで描く", tips.length === 1, JSON.stringify(tips));
    await finishDraw(viewer);
    await scrollThroughDrawing(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});
    check("I: 描き終えたら、隠れた状態が残らない", !(await isArmed(viewer)));
    check("I: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }

  // ---------- J. 要素の多い推移の図（#82）: 主役の折れ線は、カーソルでなぞって、見て分かる時間をかけて描く ----------
  {
    // 実際の Gemini が描く折れ線グラフと同じくらいの要素数（題・目盛りの点線 5・軸 2・折れ線・点の印 8・目盛りの文字 13・注）。
    const xs = [80, 160, 240, 320, 400, 480, 560, 640];
    const ys = [250, 220, 230, 170, 150, 160, 100, 70];
    const LINE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body>
      <svg width="760" height="340" viewBox="0 0 760 340">
        <text x="80" y="24" font-size="18" fill="#0b3d91">月ごとの利用者数の推移</text>
        ${[50, 100, 150, 200, 250].map((y) => `<line class="viz-grid" x1="60" y1="${y}" x2="680" y2="${y}" stroke="#ccc" stroke-dasharray="4 4"/>`).join("")}
        <line id="x-axis" x1="60" y1="290" x2="680" y2="290" stroke="#0b3d91" stroke-width="2"/>
        <line id="y-axis" x1="60" y1="30" x2="60" y2="290" stroke="#0b3d91" stroke-width="2"/>
        <polyline id="trend" points="${xs.map((x, i) => `${x},${ys[i]}`).join(" ")}" fill="none" stroke="#0b3d91" stroke-width="6"/>
        ${xs.map((x, i) => `<circle cx="${x}" cy="${ys[i]}" r="4" fill="#0b3d91"/>`).join("")}
        ${xs.map((x, i) => `<text class="x-label" x="${x}" y="310" font-size="12" fill="#0b3d91">${i + 1}月</text>`).join("")}
        ${[50, 100, 150, 200, 250].map((y) => `<text x="20" y="${y}" font-size="12" fill="#0b3d91">${300 - y}</text>`).join("")}
        <text x="80" y="334" font-size="12" fill="#0b3d91">単位: 人</text>
      </svg></body></html>`;
    await setResult(LINE_PAGE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});

    const timing = await viewer.evaluate(() => {
      const of = (el) => {
        const a = el.getAnimations().find((x) => x.animationName?.startsWith("pv-"));
        if (!a) return null;
        const { delay, duration } = a.effect.getComputedTiming();
        return { delay, duration };
      };
      const svg = document.querySelector("svg");
      const all = [svg, ...svg.querySelectorAll("*")].map(of).filter(Boolean);
      return {
        count: all.length,
        line: of(document.getElementById("trend")),
        lineKind: document.getElementById("trend").classList.contains("pv-draw"),
        labels: [...document.querySelectorAll(".x-label")].map(of),
        end: Math.max(...all.map((t) => t.delay + t.duration)),
      };
    });
    check("J: 要素の多い折れ線グラフ（30 以上の要素）を描く", timing.count >= 30, `要素: ${timing.count}`);
    check(`J: 主役の折れ線は、線を引くように ${LEAD_MIN_MS} ms 以上かけて描く`,
      timing.lineKind && timing.line !== null && timing.line.duration >= LEAD_MIN_MS - 1, JSON.stringify(timing.line));
    check(`J: 図全体は ${DRAW_UNIT_MAX_MS} ms に収まる`, timing.end <= DRAW_UNIT_MAX_MS + 1, `終わり: ${timing.end}`);
    const lineEnd = timing.line ? timing.line.delay + timing.line.duration : Infinity;
    check("J: 折れ線より後ろの目盛りの文字は、折れ線を描き終えてから現れる",
      timing.labels.every((t) => t !== null && t.delay >= lineEnd - 1), JSON.stringify(timing.labels));

    // 折れ線を描く途中: カーソルは 1 つで、先端が折れ線の上にある（文字・点の印・目盛りの点線は、カーソルで追わない）
    await seekDrawStep(viewer, "#trend", 0.5);
    const tips = await cursorTips(viewer);
    const distance = await viewer.evaluate(([x, y]) => {
      const line = document.getElementById("trend");
      const total = line.getTotalLength();
      const ctm = line.getScreenCTM();
      let best = Infinity;
      for (let i = 0; i <= 400; i++) {
        const p = line.getPointAtLength((total * i) / 400).matrixTransform(ctm);
        best = Math.min(best, Math.hypot(p.x - x, p.y - y));
      }
      return best;
    }, tips[0] ?? [-1000, -1000]);
    check("J: 折れ線を描く途中: カーソルの先端が折れ線の上にある", tips.length === 1 && distance <= 6,
      `${JSON.stringify(tips)} 距離=${distance}`);

    await finishDraw(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("J: 描画の後: 隠れた状態・描画用のクラス・カーソルが残らない",
      !(await isArmed(viewer)) && leftovers === 0 && (await viewer.locator(".pv-cursor").count()) === 0, `残り: ${leftovers}`);
    check("J: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }

  // ---------- K. 1 画面の図解（#80・#108）: 縮小しても通常フローの高さが残らず、縦スクロールと下部余白が出ない ----------
  {
    const SCREEN = fs.readFileSync(fileURLToPath(new URL("./fixtures/screen-artifact.html", import.meta.url)), "utf8");
    const readLayout = (viewer) =>
      viewer.evaluate((screenClass) => {
        const root = document.documentElement;
        const main = document.querySelector(`body > main.${screenClass}`);
        const rect = main.getBoundingClientRect();
        const scaleMatch = /scale\(([\d.]+)\)/.exec(main.style.transform);
        const table = document.getElementById("wide-table");
        return {
          clientWidth: root.clientWidth,
          clientHeight: root.clientHeight,
          scrollWidth: root.scrollWidth,
          scrollHeight: root.scrollHeight,
          position: main.style.position,
          top: main.style.top,
          left: main.style.left,
          transform: main.style.transform,
          scale: scaleMatch ? Number(scaleMatch[1]) : 1,
          mainBottom: rect.bottom,
          tableRight: table ? table.getBoundingClientRect().right : null,
        };
      }, SCREEN_CLASS);

    // (1) 縮小が発動する画面（1280×650）→ 下限超過（1280×450）→ 収まる画面へ復帰（1280×800）
    await setResult(SCREEN);
    const { page, tabId, errors } = await openArticle("reduce");
    await page.setViewportSize({ width: SCREEN_WIDTH, height: 650 });
    const started = await send({ type: "START", tabId });
    check("K: 1 画面の見本で START が done を返す", started.status === "done", JSON.stringify(started));
    const viewer = await viewerOf(page);
    await viewer
      ?.waitForFunction((c) => /scale\(/.test(document.querySelector(`body > main.${c}`)?.style.transform ?? ""), SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const shrunk = await readLayout(viewer);
    check("K: 1280×650 では縮小（scale < 1）と絶対配置が適用される",
      shrunk.scale < 1 && shrunk.scale >= SCREEN_MIN_SCALE && shrunk.position === "absolute", JSON.stringify(shrunk));
    check("K: 縮小発動時に縦スクロール・下部余白が発生しない（scrollHeight <= clientHeight + 1）",
      shrunk.scrollHeight <= shrunk.clientHeight + 1, JSON.stringify(shrunk));

    // 下限超過（1280×450）: 倍率は下限で止まり、視覚下端まで縦スクロールできるが、縮小前の高さによる余計な下部余白は出ない
    await page.setViewportSize({ width: SCREEN_WIDTH, height: 450 });
    await viewer
      ?.waitForFunction(
        ([c, min]) => {
          const m = /scale\(([\d.]+)\)/.exec(document.querySelector(`body > main.${c}`)?.style.transform ?? "");
          return m !== null && Math.abs(Number(m[1]) - min) < 0.001;
        },
        [SCREEN_CLASS, SCREEN_MIN_SCALE],
        { timeout: 3000 },
      )
      .catch(() => {});
    const clamped = await readLayout(viewer);
    check("K: 下限超過時は下限倍率で縦スクロールを保ち、縮小前の高さによる余計な下部余白が出ない",
      Math.abs(clamped.scale - SCREEN_MIN_SCALE) < 0.001
        && clamped.scrollHeight > clamped.clientHeight
        && clamped.scrollHeight <= Math.ceil(clamped.mainBottom) + 2,
      JSON.stringify(clamped));

    // 収まる画面（1280×800）へ広げると、縮小と絶対配置が外れて通常フローに戻る
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
    await viewer
      ?.waitForFunction((c) => document.querySelector(`body > main.${c}`)?.style.transform === "", SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const restored = await readLayout(viewer);
    check("K: 収まる画面へ広げると倍率 1 に戻り、絶対配置と transform が外れる",
      restored.scale === 1
        && restored.position === ""
        && restored.top === ""
        && restored.left === ""
        && restored.transform === ""
        && restored.scrollHeight <= restored.clientHeight + 1,
      JSON.stringify(restored));
    check("K: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();

    // (2) 幅広の表を含む 1 画面の図解: 縮小しても横スクロールが維持され、縦の余白は出ない
    const WIDE_SCREEN = SCREEN.replace("<table>", '<table id="wide-table" style="width:1800px">');
    await setResult(WIDE_SCREEN);
    const wide = await openArticle("reduce");
    await wide.page.setViewportSize({ width: SCREEN_WIDTH, height: 650 });
    await send({ type: "START", tabId: wide.tabId });
    const wideViewer = await viewerOf(wide.page);
    await wideViewer
      ?.waitForFunction((c) => /scale\(/.test(document.querySelector(`body > main.${c}`)?.style.transform ?? ""), SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const wideLayout = await readLayout(wideViewer);
    check("K: 幅広の表がある縮小画面でも、横スクロールが維持され縦スクロールは出ない",
      wideLayout.scale < 1
        && wideLayout.scrollHeight <= wideLayout.clientHeight + 1
        && wideLayout.scrollWidth > wideLayout.clientWidth
        && wideLayout.tableRight !== null
        && wideLayout.scrollWidth >= Math.floor(wideLayout.tableRight) - 2,
      JSON.stringify(wideLayout));
    await send({ type: "RESTORE", tabId: wide.tabId });
    await overlayGone(wide.page, 3000);
    await wide.page.close();
  }
});
