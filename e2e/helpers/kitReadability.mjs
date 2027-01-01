// #69・#206: 実際の viewer で、rem の基準と、網点の図形とその上の文字を確かめる。theme スイートの両モードで使う。
import path from "node:path";
import { ARTIFACT_PALETTE, findViewerFrame, mockGemini, sendMessage } from "./shared.mjs";
import { hexToRgb, near } from "./pixels.mjs";
import { waitDrawSettled, scrollThroughDrawing } from "./drawing.mjs";
import { isPlateFilled, isSolidText, readTextAndPlate } from "./textPlate.mjs";

// 網点の図形: 箱（枠だけが網点で、中は地の色）・全面を塗った箱・棒。それぞれ、薄い・既定・ほぼ黒・赤の 4 通り。
const KINDS = { node: "viz-node", filled: "viz-node viz-fill", bar: "viz-bar" };
const TONES = { light: "viz-tone-1", plain: "", dense: "viz-tone-5", accent: "viz-accent" };
const [WIDTH, HEIGHT] = [160, 64];
const SHAPES = Object.entries(KINDS).flatMap(([kind, kindClass], row) => Object.entries(TONES).map(([tone, toneClass], col) => ({
  id: `${kind}-${tone}`, kind, tone, className: `${kindClass} ${toneClass}`.trim(), x: col * 180 + 8, y: row * 96 + 8,
})));
const artifact = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"></head><body><main><section>
<h1>文字サイズと網点の可読性</h1><h2>節の見出し</h2><h3>小見出し</h3>
<p id="body-text">本文は表と同じ大きさ。</p><p class="viz-note">注記は本文より少し小さく。</p>
<table><tr><th>項目</th><td>表の本文</td></tr></table>
<span id="font-control" style="font-size:initial;position:absolute;visibility:hidden">ブラウザの既定文字サイズ</span>
<svg class="viz-fig" viewBox="0 0 720 290" role="img" aria-label="網点の図形と文字">
${SHAPES.map(({ id, tone, className, x, y }) => `<rect id="${id}" class="${className}" x="${x}" y="${y}" width="${WIDTH}" height="${HEIGHT}"/><text id="${id}-text" class="viz-value viz-mid${tone === "accent" ? " viz-accent" : ""}" x="${x + WIDTH / 2}" y="${y + 38}">■■■</text>`).join("")}
</svg></section></main></body></html>`;

// 文字の範囲のまわりに、余分に読む幅（台の 3.5px と、縁を探す余裕を含む）
const TEXT_MARGIN = 8;

/**
 * 図の中の「■■■」ごとの、文字ごとの左右の端と、文字の中心の高さ（図の画像の座標。#298）。
 * 幅はフォントで変わるので、ブラウザに測らせる。要素の画像は、左上を整数の画素に切り下げて撮られるので、原点もそろえる。
 */
const measureTexts = (viewer, ids) => viewer.evaluate((ids) => {
  const box = document.querySelector("svg.viz-fig").getBoundingClientRect();
  const origin = { x: Math.floor(box.left + 0.001), y: Math.floor(box.top + 0.001) };
  return Object.fromEntries(ids.map((id) => {
    const text = document.getElementById(id);
    const matrix = text.getScreenCTM();
    const toImage = (x, y) => {
      const point = new DOMPoint(x, y).matrixTransform(matrix);
      return { x: point.x - origin.x, y: point.y - origin.y };
    };
    const cells = Array.from({ length: text.getNumberOfChars() }, (_, i) => {
      const extent = text.getExtentOfChar(i);
      return { left: toImage(extent.x, extent.y).x, right: toImage(extent.x + extent.width, extent.y).x };
    });
    const baseline = text.getStartPositionOfChar(0);
    // ■ の中心は、どのフォントでも、ベースラインから、文字の大きさの 0.26〜0.38 倍ほど上にある。
    const centerY = toImage(baseline.x, baseline.y - parseFloat(getComputedStyle(text).fontSize) * 0.35).y;
    return [id, { cells, centerY }];
  }));
}, ids);

export async function verifyKitReadability({ context, sw, article, sender, tabId, scheme, check, shots, regionsOf }) {
  await mockGemini(sw, artifact);
  const result = await sendMessage(sender, { type: "START", tabId });
  check(`[${scheme}] 可読性: START が done を返す`, result.status === "done", JSON.stringify(result));
  const viewer = findViewerFrame(article);
  if (!viewer) throw new Error("可読性を検査する viewer がありません");
  await article.bringToFront();
  await scrollThroughDrawing(viewer); // 画面の外の図表は、画面に入るまで描かない
  await waitDrawSettled(viewer, 15_000);

  // viewer を含むターゲットに設定する。同じプロセスの親と CDP を共有する場合は、その親のセッションを使う。
  // 生成物の CSS で root を上書きする検査では、ブラウザの既定値の問題を再現できない。
  let target = viewer;
  let cdp;
  while (!cdp) {
    try {
      cdp = await context.newCDPSession(target.parentFrame() ? target : article);
    } catch (error) {
      if (!error.message.includes("does not have a separate CDP session") || !target.parentFrame()) throw error;
      target = target.parentFrame();
    }
  }
  try {
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 10 } });
    const fonts = await viewer.evaluate(() => Object.fromEntries(
      ["html", "body", "#body-text", "h1", "h2", "h3", ".viz-note", "th", "td", "#font-control", ".viz-value"].map(
        (selector) => [selector, parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)],
      ),
    ));
    check(`[${scheme}] 可読性: ブラウザの既定文字サイズを 10px にできている（対照）`, fonts["#font-control"] === 10, JSON.stringify(fonts));
    for (const [selector, expected] of Object.entries({ html: 16, body: 16, "#body-text": 16, h1: 32, h2: 24, h3: 18.4, ".viz-note": 13.6, th: 16, td: 16, ".viz-value": 15 })) {
      check(`[${scheme}] 可読性: 既定 10px でも ${selector} は ${expected}px`, Math.abs(fonts[selector] - expected) < 0.01, `${fonts[selector]}px`);
    }

    const palette = ARTIFACT_PALETTE[scheme];
    const image = await viewer.locator("svg.viz-fig").screenshot({ path: path.join(shots, `${scheme}-網点と文字.png`) });
    const texts = await measureTexts(viewer, SHAPES.map(({ id }) => `${id}-text`)); // 撮った後の位置（撮るときに、スクロールしうる）
    // 読む範囲（図形ごとに、左上の角の近くと、文字のまわり）を先に決め、画像を 1 回だけデコードして、まとめて読む（#300）。
    const areas = SHAPES.map(({ id, kind, x, y }) => {
      const offset = kind === "node" ? -5 : 4; // 箱の網点は、縁を中心にした太い枠
      const size = kind === "node" ? 10 : 24;
      const corner = { x: x + (kind === "node" ? 24 : 4), y: y + offset, width: 24, height: size };
      // 文字の位置は、フォントで変わるので、文字の実測の範囲から決める（textPlate.mjs。#298）。
      const { cells, centerY } = texts[`${id}-text`];
      const [left, top] = [Math.floor(cells[0].left) - TEXT_MARGIN, Math.floor(centerY) - TEXT_MARGIN];
      const width = Math.ceil(cells.at(-1).right) + TEXT_MARGIN - left;
      return { corner, around: { x: left, y: top, width, height: TEXT_MARGIN * 2 + 1 }, cells, centerY };
    });
    const regions = await regionsOf(image, areas.flatMap(({ corner, around }) => [corner, around]));
    // 図形の左上の角の近く（文字のない所）を、点の並びより広い範囲で読み、色の付いた画素の割合（網点の濃さ）を調べる。
    const coverage = {};
    for (const [index, { id, tone }] of SHAPES.entries()) {
      const ink = hexToRgb(palette[tone === "accent" ? "accent" : "text"]);
      const ground = hexToRgb(palette.bg);
      const [pixels, around] = regions.slice(index * 2, index * 2 + 2);
      // 地から文字の色までの、どこにあるか（0 = 地、1 = 文字の色）。
      const depth = (px) => Math.max(...px.map((v, i) => Math.abs(v - ground[i]))) / Math.max(...ink.map((v, i) => Math.abs(v - ground[i])));
      coverage[id] = pixels.reduce((sum, px) => sum + depth(px), 0) / pixels.length;
      const inside = pixels.filter((px) => px.every((v, i) => v >= Math.min(ink[i], ground[i]) - 3 && v <= Math.max(ink[i], ground[i]) + 3));
      check(`[${scheme}] 網点: ${id} は、地と${tone === "accent" ? "赤" : "文字の色"}の 2 色だけで描かれる`,
        inside.length === pixels.length && pixels.some((px) => near(px, ink, 24)) && (tone === "dense" || pixels.some((px) => near(px, ground, 24))),
        `範囲内=${inside.length}/${pixels.length}`);
      // 文字（■）は網点にせず、くっきり描く。文字のまわり（■の列の左右）には、地の色の台が敷かれる。
      const { cells, centerY, around: { x: left, y: top, width } } = areas[index];
      const found = readTextAndPlate({ pixels: around, width }, {
        cells: cells.map((cell) => ({ left: cell.left - left, right: cell.right - left })),
        centerY: centerY - top,
      }, ink);
      const worst = found.plate.reduce((a, b) => (near(a, ground) ? b : a));
      check(`[${scheme}] 網点: ${id} の上の文字は、くっきり描かれ、地の色の台が敷かれる`, isSolidText(found, ink) && isPlateFilled(found, ground),
        `文字=${found.text.join()} 台=${worst.join()} 文字の範囲=${cells[0].left.toFixed(1)}〜${cells.at(-1).right.toFixed(1)}`);
    }
    for (const kind of Object.keys(KINDS)) {
      const [light, plain, dense] = ["light", "plain", "dense"].map((tone) => coverage[`${kind}-${tone}`]);
      check(`[${scheme}] 網点: ${kind} は、濃さの番号が大きいほど濃い`, light + 0.05 < plain && plain + 0.05 < dense, [light, plain, dense].map((v) => v.toFixed(2)).join(" < "));
    }
    check(`[${scheme}] 網点: いちばん濃い段は、ほぼ塗りつぶしになる`, coverage["bar-dense"] > 0.75, coverage["bar-dense"].toFixed(2));
  } finally {
    try {
      await cdp.send("Page.setFontSizes", { fontSizes: { standard: 16 } });
    } finally {
      await cdp.detach();
    }
  }
}
