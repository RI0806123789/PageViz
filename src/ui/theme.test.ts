// 配色はグレースケールだけを使う。UI を定義するファイルに、無彩色以外の色リテラルが
// 紛れ込んだら失敗させる（#rrggbb / rgb() / rgba() / hsl() / hsla()）。
// 対象は PageViz 自身の画面。AI が生成する図解の配色は対象外。
import { describe, expect, it } from "vitest";

// ファイルは Vite の ?raw で文字列として読む（Node の型定義を足さずに済む）。
const SOURCES = import.meta.glob(
  [
    "./ui.css",
    "./Logo.tsx",
    "./Header.tsx",
    "../content/overlay.ts",
    "../popup/App.tsx",
    "../popup/ConsentView.tsx",
    "../popup/GenerationProgress.tsx",
    "../options/Options.tsx",
    "../../assets/icon.svg",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const FILES = Object.keys(SOURCES);

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb | null {
  const h = hex.slice(1);
  if (![3, 4, 6, 8].includes(h.length)) return null;
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}

/** ファイル中の色リテラルのうち、無彩色でないものを返す。 */
export function findChromaticColors(source: string): string[] {
  const found: string[] = [];

  for (const match of source.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    const rgb = parseHex(match[0]);
    if (rgb && !(rgb[0] === rgb[1] && rgb[1] === rgb[2])) found.push(match[0]);
  }
  for (const match of source.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)) {
    const [r, g, b] = [match[1], match[2], match[3]];
    if (!(r === g && g === b)) found.push(match[0]);
  }
  for (const match of source.matchAll(/hsla?\(\s*[\d.]+(?:deg)?[\s,]+([\d.]+)%/g)) {
    if (Number(match[1]) !== 0) found.push(match[0]);
  }
  for (const match of source.matchAll(/\b(?:oklch|oklab|lch|lab|hwb|color-mix|color)\(/g)) {
    found.push(match[0]);
  }
  return found;
}

describe("グレースケールの配色", () => {
  it("検査対象のファイルがすべて読み込めている（空の検査で素通りしない）", () => {
    expect(FILES).toHaveLength(9);
    for (const file of FILES) expect(SOURCES[file]!.length, `${file} の内容が空`).toBeGreaterThan(50);
  });

  it.each(FILES)("%s に有彩色の色リテラルがない", (file) => {
    expect(findChromaticColors(SOURCES[file]!)).toEqual([]);
  });

  it("検出器自体が、有彩色を見つけ、無彩色は見逃さない", () => {
    expect(findChromaticColors("color: #2563eb;")).toEqual(["#2563eb"]);
    expect(findChromaticColors("color: #fff; background: #1f1f1f; x: #888")).toEqual([]);
    expect(findChromaticColors("background: rgba(99, 102, 241, 0.2)")).toHaveLength(1);
    expect(findChromaticColors("background: rgba(128, 128, 128, 0.2)")).toEqual([]);
    expect(findChromaticColors("color: hsl(220 80% 50%)")).toHaveLength(1); // 空白区切り
    expect(findChromaticColors("color: hsl(220, 80%, 50%)")).toHaveLength(1);
    expect(findChromaticColors("color: hsl(0, 0%, 50%)")).toEqual([]);
    // 新しい色指定は、無彩色かどうかを機械的に判定できないため、使うこと自体を禁じる。
    expect(findChromaticColors("color: oklch(0.6 0.2 250)")).toHaveLength(1);
    expect(findChromaticColors("color: color-mix(in srgb, red, blue)")).toHaveLength(1);
  });
});
