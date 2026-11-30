// E2E: 「白いキャンバスを塗り替え、その中で図表を描く」二段の表示の検証。
// 事前に: npm run build && npx playwright install chromium
// 実時間に頼らず、ページ側は CDP の Animation ドメイン、viewer 側（別プロセスの iframe）は
// Web Animations API（document.getAnimations()）で時刻を固定し、画面の画素の色を調べる。
//   元のページ = 橙（#ffe4b5）、AI の結果の地 = 白、図表 = 濃い青（#0b3d91）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REVEAL_MS, VIEWER_PLAY_WAIT_MS as PLAY_WAIT_MS, findViewerFrame, seedStorage, sendMessage, tabIdOf } from "./helpers/shared.mjs";
import { createPixelReader, near } from "./helpers/pixels.mjs";
import { runSuite } from "./helpers/suite.mjs";

const ORIGINAL = [255, 228, 181];
const WHITE = [255, 255, 255];
const BLUE = [11, 61, 145];

const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title>
<style>html,body{margin:0;background:#ffe4b5;height:3000px}</style></head><body>
<main><h1>見出し</h1><p>${"これは検証用の本文です。".repeat(30)}</p></main></body></html>`;

// 図表の見本。svg は左上に 1:1 で置く（画素の位置が、図の座標と一致する）。
//   線: (100,50)→(700,50) 太さ 12 / 棒: 幅 100・下端 300 の 3 本 / 文字 / 表
const FIGURE = `<svg width="800" height="400" viewBox="0 0 800 400">
  <defs><marker id="a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#0b3d91"/></marker></defs>
  <path d="M 100 50 L 700 50" stroke="#0b3d91" stroke-width="12" fill="none" marker-end="url(#a)"/>
  <rect x="100" y="150" width="100" height="150" fill="#0b3d91"/>
  <rect x="250" y="100" width="100" height="200" fill="#0b3d91"/>
  <rect x="400" y="200" width="100" height="100" fill="#0b3d91"/>
  <text x="100" y="340" font-size="20" fill="#0b3d91">ラベル</text>
</svg>`;
const figurePage = (extra = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff;color:#0b3d91}
  table{border-collapse:collapse}td{padding:4px 12px}</style></head><body>${FIGURE}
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

const serve = (_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(ARTICLE);
};

await runSuite("draw", { serve, launch: { viewport: { width: 1280, height: 800 } } }, async ({ context, sw, id, check, url, origin, shots }) => {
  await seedStorage(sw);
  const setResult = (html) =>
    sw.evaluate((h) => {
      self.fetch = async () =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: h }] }, finishReason: "STOP" }] }));
    }, html);

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => sendMessage(sender, msg);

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
  const viewerOf = async (page) => {
    for (let i = 0; i < 60; i++) {
      const frame = findViewerFrame(page);
      if (frame) return frame;
      await page.waitForTimeout(50);
    }
    return null;
  };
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

  // viewer の描画アニメーションを止め、種類ごとに途中（時間の 40%）へ動かす。
  const holdDrawAt40 = (viewer) =>
    viewer.evaluate(() => {
      const all = document.getAnimations();
      all.forEach((a) => a.pause());
      all.forEach((a) => {
        const t = a.effect.getComputedTiming();
        a.currentTime = Number(t.delay) + Number(t.duration) * 0.4;
      });
      return all.map((a) => a.animationName);
    });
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
    await wipe.seek(REVEAL_MS * 0.5);
    check("A: 塗り替えの途中: 上は白いキャンバス、下は元のページ",
      near(await pixel(page, 1000, 100), WHITE) && near(await pixel(page, 1000, 700), ORIGINAL),
      `上=${await pixel(page, 1000, 100)} 下=${await pixel(page, 1000, 700)}`);

    // 塗り替えの直後（合図の前）: 全面が白いキャンバスで、図表は描画前の状態。
    await wipe.seek(REVEAL_MS);
    check("A: 塗り替えの直後: 図表が描画前の状態（viewer が待機している）", await isArmed(viewer));
    const rowsHidden = await viewer.evaluate(() => document.querySelectorAll("tr.pv-pop").length);
    check("A: 表の行が、描画前の状態になっている", rowsHidden === 3, `行: ${rowsHidden}`);
    const early = [await pixel(page, 150, 50), await pixel(page, 150, 250), await pixel(page, 450, 250)];
    check("A: 塗り替えの直後: 線・棒はまだ見えず、全面が白いキャンバス", early.every((p) => near(p, WHITE)), JSON.stringify(early));
    const card = await pixel(page, 930, 520); // 背景つきの入れ物（カード）の、文字のない所
    check("A: 塗り替えの直後: 背景つきのカードも、描画前は見えない（白いキャンバスのまま）", near(card, WHITE, 3), `カード=${card}`);
    await page.screenshot({ path: path.join(shots, "draw-canvas.png") });

    // 合図が届く（塗り替えが終わる）と、描画が始まる。始まった瞬間に止めるよう、先に備える。
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    const names = await holdDrawAt40(viewer);
    check("A: 合図の後、線・棒・文字・表の行の描画が始まる",
      ["pv-draw", "pv-grow-y", "pv-pop"].every((n) => names.includes(n)), JSON.stringify(names));
    await page.waitForTimeout(200);

    // 描画の途中（時間の 40%）: 線は途中まで、棒は下から途中まで。
    const lineLeft = await pixel(page, 150, 50);
    const lineRight = await pixel(page, 680, 50);
    check("A: 描画の途中: 線が途中まで引かれている（左は引かれ、右端はまだ）",
      near(lineLeft, BLUE) && near(lineRight, WHITE), `左=${lineLeft} 右端=${lineRight}`);
    const barBottom = await pixel(page, 150, 290);
    const barTop = await pixel(page, 150, 160);
    check("A: 描画の途中: 棒が基線（下）から途中まで伸びている", near(barBottom, BLUE) && near(barTop, WHITE),
      `下=${barBottom} 上=${barTop}`);
    await page.screenshot({ path: path.join(shots, "draw-mid.png") });

    // 完成形
    await finishDraw(viewer);
    await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    check("A: 描画の後: 隠れた状態が残らない", !(await isArmed(viewer)));
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("A: 描画の後: 付けたクラスが残らない（作者の指定どおりの見た目に戻る）", leftovers === 0, `残り: ${leftovers}`);
    const done = [await pixel(page, 680, 50), await pixel(page, 150, 160), await pixel(page, 450, 250)];
    check("A: 描画の後: 完成形（線の右端・棒の上端・棒）が見える", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    const cardDone = await pixel(page, 930, 520);
    check("A: 描画の後: カードの背景が、作者の指定どおり（#f5f5f5）に見える", near(cardDone, [245, 245, 245], 3), `カード=${cardDone}`);
    check("A: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 3000 }).catch(() => {});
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
    const gone = await page
      .waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 3000 })
      .then(() => true, () => false);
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
    await viewer.evaluate(() => window.scrollTo(0, 2300));
    const started = await viewer
      .waitForFunction(() => {
        const bar = document.querySelector("#far rect");
        return bar.classList.contains("pv-on") || !bar.classList.contains("pv-grow-y");
      }, null, { timeout: 3000 })
      .then(() => true, () => false);
    check("E: 画面に入ったら、その図の描画が始まる", started);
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
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 }).catch(() => {});
    const arcKind = await viewer.evaluate(() => {
      const all = document.getAnimations();
      all.forEach((a) => {
        a.pause();
        a.currentTime = 50; // 3 番目の要素（delayed-dash、delay 240ms）はまだ遅延待ち中
      });
      const arc = document.getElementById("arc");
      return { pop: arc.classList.contains("pv-pop"), draw: arc.classList.contains("pv-draw") };
    });
    await page.waitForTimeout(150);
    check("G: ドーナツグラフの部分円弧は pv-draw ではなく pv-pop になる", arcKind.pop && !arcKind.draw, JSON.stringify(arcKind));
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
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 3000 }).catch(() => {});
    await page.close();
  }
});
