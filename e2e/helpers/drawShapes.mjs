import { DRAW_UNIT_MAX_MS, REVEAL_MS, overlayGone } from "./shared.mjs";
import { near } from "./pixels.mjs";
import { finishDraw, holdDrawOnStart, isArmed, waitDrawSettled, cursorTips, scrollThroughDrawing, seekDrawStep } from "./drawing.mjs";
import { loadTsModule } from "../../scripts/loadTs.mjs";

// 描画の時間配分は、実装の値をそのまま使う（書き写すと、本体を変えたときに、ずれても気づけない）。
const { LEAD_MIN_MS } = await loadTsModule("src/viewer/drawPlan.ts");

export async function runShapesChecks({ check, send, setResult, pixel, openArticle, viewerOf, holdWipe, WHITE, BLUE }) {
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
    await waitDrawSettled(viewer, 5000).catch(() => {});
    await page.waitForTimeout(150);
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("H: 描画の後: 隠れた状態・描画用のクラス・カーソルが残らない",
      !(await isArmed(viewer)) && leftovers === 0 && (await viewer.locator(".pv-cursor").count()) === 0, `残り: ${leftovers}`);
    const done = [await pixel(page, 40, 150), await pixel(page, 460, 70), await pixel(page, 400, 260)];
    check("H: 描画の後: 枠・箱・線の完成形が見える", done.every((p) => near(p, BLUE)), JSON.stringify(done));
    check("H: 例外が出ない", errors.length === 0, errors.join(" / "));

    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await wipe.detach();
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
    await holdDrawOnStart(viewer);
    await viewer.evaluate(() => window.scrollTo(0, 220)); // 見えるのは 280 px（画面の 1/4 以上、図の 1/4 未満）
    const started = await viewer
      .waitForFunction(() => document.getElementById("t1").classList.contains("pv-on"), null, { timeout: 3000 })
      .then(() => true, () => false);
    check("I: 画面の 1/4 が見えたら、図の 1/4 に届かなくても描き始める", started);
    await seekDrawStep(viewer, "#t1", 0.5);
    const tips = await cursorTips(viewer);
    check("I: 画面より高い図も、カーソルつきで描く", tips.length === 1, JSON.stringify(tips));
    await finishDraw(viewer);
    await scrollThroughDrawing(viewer);
    await waitDrawSettled(viewer, 5000).catch(() => {});
    check("I: 描き終えたら、隠れた状態が残らない", !(await isArmed(viewer)));
    check("I: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await wipe.detach();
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
    await waitDrawSettled(viewer, 5000).catch(() => {});
    await page.waitForTimeout(150);
    const leftovers = await viewer.evaluate(() => document.querySelectorAll('[class*="pv-"]').length);
    check("J: 描画の後: 隠れた状態・描画用のクラス・カーソルが残らない",
      !(await isArmed(viewer)) && leftovers === 0 && (await viewer.locator(".pv-cursor").count()) === 0, `残り: ${leftovers}`);
    check("J: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await wipe.detach();
    await page.close();
  }
}
