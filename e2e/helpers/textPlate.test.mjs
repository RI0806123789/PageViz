// 文字の台の測り方（#298）。■ の字形・台・網点を合成した画像で、フォントによらず台を見つけることと、台の欠落を見つけることを確かめる。
// 実際のフォントの描画は、e2e/helpers/kitReadability.mjs が、実 Chromium で確かめる。
import { describe, expect, it } from "vitest";
import { isPlateFilled, isSolidText, readTextAndPlate } from "./textPlate.mjs";

const SIZE = { width: 64, height: 26 };
const FONT_PX = 15;
const PLATE = 3.5; // 台（7px の縁取り）の片側
const PITCH = 6; // 網点の間隔
// ■ の送り幅・左右の余白・上端・下端（em。フォントの字形から読んだ値）
const FONTS = {
  "Liberation Sans Bold": { advance: 0.604, inset: 0.06, top: 0.541, bottom: 0.057 },
  "DejaVu Sans Bold": { advance: 0.945, inset: 0.09, top: 0.643, bottom: -0.124 },
  "FreeSans": { advance: 0.8, inset: 0.05, top: 0.7, bottom: 0 },
  "IPA ゴシック（全角）": { advance: 1, inset: 0.128, top: 0.751, bottom: 0.009 },
  "余白のない全角": { advance: 1, inset: 0, top: 0.8, bottom: -0.05 },
};
const SCHEMES = { light: { ink: [0, 0, 0], ground: [255, 255, 255] }, dark: { ink: [240, 246, 252], ground: [13, 17, 23] } };
const TONES = { light: 0.17, plain: 0.33, accent: 0.42, dense: 0.54 }; // 点の半径 ÷ 間隔（kit.ts の TONES）
const SHIFTS = [0, 0.3, 0.5];
const PHASES = [0, 1, 2, 3.5, 5, 6.5];

/** 文字「■■■」と台を、網点の上に描いたときの、画素ごとの文字の色の割合（0〜1。1 画素を 4×4 点で平均する）。 */
function rasterize({ font, tone, plate, shift, phase }) {
  const { advance, inset, top, bottom } = FONTS[font];
  const baseline = 19 + shift;
  const start = SIZE.width / 2 - 1.5 * advance * FONT_PX + shift;
  const cells = [0, 1, 2].map((i) => ({ left: start + i * advance * FONT_PX, right: start + (i + 1) * advance * FONT_PX }));
  const [t, b] = [baseline - top * FONT_PX, baseline - bottom * FONT_PX];
  const tile = PITCH * Math.SQRT2;
  const wrap = (v) => v - tile * Math.round(v / tile);
  const radius2 = (TONES[tone] * PITCH) ** 2;
  const isDot = (x, y) => [0, tile / 2].some((o) => wrap(x + phase - o) ** 2 + wrap(y + phase / 2 - o) ** 2 <= radius2);
  const isInk = (x, y) => {
    let d2 = Infinity; // いちばん近い字形までの距離の 2 乗
    for (const { left, right } of cells) {
      const dx = Math.max(left + inset * FONT_PX - x, 0, x - (right - inset * FONT_PX));
      d2 = Math.min(d2, dx ** 2 + Math.max(t - y, 0, y - b) ** 2);
    }
    return d2 === 0 || (!(plate && d2 <= PLATE ** 2) && isDot(x, y));
  };
  const coverage = [];
  for (let y = 0; y < SIZE.height; y++) for (let x = 0; x < SIZE.width; x++) {
    let hits = 0;
    for (let n = 0; n < 16; n++) if (isInk(x + ((n % 4) + 0.5) / 4, y + (Math.floor(n / 4) + 0.5) / 4)) hits++;
    coverage.push(hits / 16);
  }
  return { coverage, text: { cells, centerY: baseline - 0.35 * FONT_PX } };
}

function measure({ scheme, ...options }) {
  const { ink, ground } = SCHEMES[scheme];
  const { coverage, text } = rasterize(options);
  const pixels = coverage.map((c) => ink.map((v, i) => Math.round(ground[i] + (v - ground[i]) * c)));
  const found = readTextAndPlate({ pixels, width: SIZE.width }, text, ink);
  return { solid: isSolidText(found, ink), filled: isPlateFilled(found, ground), pixels };
}
const casesOf = (font, tones) => tones.flatMap((tone) => SHIFTS.flatMap((shift) => PHASES.map((phase) => ({ font, tone, shift, phase }))));

describe.each(Object.keys(SCHEMES))("網点の上の文字の台（%s）", (scheme) => {
  it.each(Object.keys(FONTS))("%s: 台があれば、濃さ・位置によらず見つける", (font) => {
    const missed = casesOf(font, Object.keys(TONES)).filter((c) => {
      const { solid, filled } = measure({ ...c, scheme, plate: true });
      return !solid || !filled;
    });
    expect(missed).toEqual([]);
  });

  it.each(Object.keys(FONTS))("%s: 台が欠けていれば、不合格にする", (font) => {
    const passed = (tones) => casesOf(font, tones).filter((c) => measure({ ...c, scheme, plate: false }).filled);
    expect(passed(["plain", "accent", "dense"])).toEqual([]);
    // いちばん薄い段は、点が小さく、位置によっては、点の間だけを読むことがある（同じ画面の、ほかの段で見つかる）。
    expect(passed(["light"]).length).toBeLessThan((SHIFTS.length * PHASES.length) / 4);
  });
});

it("以前の固定の座標（中心から左へ 23px）は、幅の狭いフォントで、台の外の網点を拾う（対照）", () => {
  const { pixels } = measure({ scheme: "light", font: "Liberation Sans Bold", tone: "dense", shift: 0, phase: 0, plate: true });
  const column = Array.from({ length: 9 }, (_, i) => pixels[(9 + i) * SIZE.width + SIZE.width / 2 - 23]);
  expect(column.some((px) => px[0] < 20)).toBe(true);
});
