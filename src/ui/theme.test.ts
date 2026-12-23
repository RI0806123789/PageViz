// 配色はグレースケールだけを使う。UI を定義するファイルに、無彩色以外の色リテラルが
// 紛れ込んだら失敗させる（#rrggbb / rgb() / rgba() / hsl() / hsla()）。
// 対象は PageViz 自身の画面。AI が生成する図解の配色は対象外。
import { describe, expect, it } from "vitest";
import { EASE_CURVE } from "../shared/constants";

// ファイルは Vite の ?raw で文字列として読む（Node の型定義を足さずに済む）。
// 対象は、PageViz 自身の画面を定義するファイル。ファイル名を 1 つずつ並べると、ファイルを分けたとき・足したときに、
// 追加漏れで素通りする（#51: overlay.ts を分割したとき、CSS は overlayDom.ts に移る）ので、フォルダの形（グロブ）で指定する。
// 名前を決め打ちで確かめるのは、下の REQUIRED_FILES（読めていないと、検査が空になる）。
const SOURCES = import.meta.glob(
  [
    "./*.{css,tsx}", // src/ui
    "../popup/*.tsx",
    "../options/*.tsx",
    "../content/overlay*.ts", // overlay.ts・overlayDom.ts（Shadow DOM の CSS）
    "../content/topLayer.ts",
    "../content/hostGuard.ts",
    "../content/viewerChannel.ts",
    "../shell/*.ts", // 殻（shell.html の中のスクリプト）
    "../viewer/drawCursors.ts", // 図表の描画で重ねるカーソル（PageViz 自身の表示。#123）
    "../../public/shell.html",
    "../../assets/icon.svg",
    "!**/*.test.*",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const FILES = Object.keys(SOURCES);

// 必ず含まれていてほしいファイル（グロブが何も拾えなくなったとき・ファイルが移ったときに、検査が空になるのを防ぐ）。
const REQUIRED_FILES = [
  "./ui.css",
  "./Logo.tsx",
  "./Header.tsx",
  "../popup/App.tsx",
  "../popup/ConsentView.tsx",
  "../popup/GenerationProgress.tsx",
  "../options/Options.tsx",
  "../content/overlay.ts",
  "../content/overlayDom.ts",
  "../shell/index.ts",
  "../../public/shell.html",
  "../../assets/icon.svg",
  "../viewer/drawCursors.ts",
];
// ページ上のオーバーレイの定義（CSS・動き）をもつファイル
const OVERLAY_FILES = FILES.filter((file) => /\/overlay[^/]*\.ts$/.test(file));

type Rgb = [number, number, number];

// CSS Color Module Level 4 の名前付きカラーのうち、有彩色のもの（R=G=B でない全キーワード）および有彩システムカラー。
// 無彩色の名前付きカラー（black, silver, gray/grey, white, dimgray/dimgrey, darkgray/darkgrey,
// lightgray/lightgrey, gainsboro, whitesmoke）は除外してある（slategray 系は青みがあるため有彩色に含める）。
const CHROMATIC_NAMED_COLORS = new Set([
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "blanchedalmond",
  "blue", "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse", "chocolate", "coral",
  "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue", "darkcyan", "darkgoldenrod", "darkgreen",
  "darkkhaki", "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon",
  "darkseagreen", "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet",
  "deeppink", "deepskyblue", "dodgerblue", "firebrick", "floralwhite", "forestgreen", "fuchsia",
  "ghostwhite", "gold", "goldenrod", "green", "greenyellow", "honeydew", "hotpink", "indianred",
  "indigo", "ivory", "khaki", "lavender", "lavenderblush", "lawngreen", "lemonchiffon", "lightblue",
  "lightcoral", "lightcyan", "lightgoldenrodyellow", "lightgreen", "lightpink", "lightsalmon",
  "lightseagreen", "lightskyblue", "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow",
  "lime", "limegreen", "linen", "magenta", "maroon", "mediumaquamarine", "mediumblue", "mediumorchid",
  "mediumpurple", "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise",
  "mediumvioletred", "midnightblue", "mintcream", "mistyrose", "moccasin", "navajowhite", "navy",
  "oldlace", "olive", "olivedrab", "orange", "orangered", "orchid", "palegoldenrod", "palegreen",
  "paleturquoise", "palevioletred", "papayawhip", "peachpuff", "peru", "pink", "plum", "powderblue",
  "purple", "rebeccapurple", "red", "rosybrown", "royalblue", "saddlebrown", "salmon", "sandybrown",
  "seagreen", "seashell", "sienna", "skyblue", "slateblue", "slategray", "slategrey", "snow",
  "springgreen", "steelblue", "tan", "teal", "thistle", "tomato", "turquoise", "violet", "wheat",
  "yellow", "yellowgreen",
  // 有彩色になりうる CSS システムカラー
  "accentcolor", "accentcolortext", "activetext", "linktext", "visitedtext", "highlight", "highlighttext", "mark", "marktext",
]);

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/(^|[\s;{}()])\/\/[^\r\n]*/gm, "$1 ");
}

function parseHex(hex: string): Rgb | null {
  const h = hex.slice(1);
  if (![3, 4, 6, 8].includes(h.length)) return null;
  const full = h.length <= 4 ? h.split("").map((c) => c + c).join("") : h; // 16 進数の文字だけなので、UTF-16 の単位でよい
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}

// rgb() / rgba() の括弧内が無彩色（R = G = B）かどうか判定する。相対色（from）や none / var() は不許可。
function isAchromaticRgbArgs(rawArgs: string): boolean {
  const args = rawArgs.trim();
  if (!args || /\b(?:from|none|var|calc|env)\b/i.test(args)) return false;
  // スラッシュ以降の alpha を除き、カンマまたは空白でトークンに分割する
  const withoutSlashAlpha = args.split("/")[0]!.trim();
  const parts = withoutSlashAlpha.includes(",")
    ? withoutSlashAlpha.split(",").map((s) => s.trim()).slice(0, 3)
    : withoutSlashAlpha.split(/\s+/).slice(0, 3);
  if (parts.length !== 3) return false;

  const parsed = parts.map((token) => {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(%?)$/.exec(token);
    if (!m) return null;
    return { value: Number(m[1]), percent: m[2] === "%" };
  });
  type ParsedChannel = { value: number; percent: boolean };
  if (parsed.some((p) => p === null || !Number.isFinite(p.value))) return false;
  const [r, g, b] = parsed as [ParsedChannel, ParsedChannel, ParsedChannel];
  // 0 は単位によらず 0 だが、それ以外は単位（% の有無）と数値がすべて一致するときだけ無彩色とする
  if (r.value === 0 && g.value === 0 && b.value === 0) return true;
  return r.percent === g.percent && g.percent === b.percent && r.value === g.value && g.value === b.value;
}

// hsl() / hsla() の括弧内が無彩色（彩度 = 0%）かどうか判定する。deg / rad / grad / turn / 負角すべて対応。
function isAchromaticHslArgs(rawArgs: string): boolean {
  const args = rawArgs.trim();
  if (!args || /\b(?:from|none|var|calc|env)\b/i.test(args)) return false;
  const withoutSlashAlpha = args.split("/")[0]!.trim();
  const parts = withoutSlashAlpha.includes(",")
    ? withoutSlashAlpha.split(",").map((s) => s.trim())
    : withoutSlashAlpha.split(/\s+/);
  if (parts.length < 3) return false;

  const hueOk = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?$/i.test(parts[0]!);
  const satMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(parts[1]!);
  const lightOk = /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(parts[2]!);
  if (!hueOk || !satMatch || !lightOk) return false;
  return Number(satMatch[1]) === 0;
}

// CSS プロパティ値、SVG の色属性、React の style オブジェクトから、色キーワードが置かれうる値断片を集める。
function collectColorValueContexts(cleanSource: string): string[] {
  const contexts: string[] = [];

  // 1. CSS の宣言値（property: value）— フォント名などの引用符つき文字列と url(...) は除く
  const cssPropPattern =
    /(?:^|[{;(,\s])(?:color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|box-shadow|text-shadow|text-decoration(?:-color)?|fill|stroke|stop-color|flood-color|lighting-color|caret-color|accent-color|column-rule(?:-color)?|--[\w-]+)\s*:\s*([^;{}]+)/gi;
  for (const m of cleanSource.matchAll(cssPropPattern)) {
    contexts.push(m[1]!.replace(/url\([^)]*\)/gi, " ").replace(/"[^"]*"|'[^']*'/g, " "));
  }

  // 2. SVG / HTML の色属性（fill="...", stroke='...', fill={"..."}）
  const attrPattern =
    /\b(?:fill|stroke|stop-color|flood-color|lighting-color|color|bgcolor)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\})/gi;
  for (const m of cleanSource.matchAll(attrPattern)) {
    contexts.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "");
  }

  // 3. JSX のインライン style オブジェクト内の色プロパティ（style={{ color: "red" }} 等）
  const jsxStylePattern =
    /\b(?:color|background|backgroundColor|backgroundImage|border|borderColor|borderTopColor|borderRightColor|borderBottomColor|borderLeftColor|outline|outlineColor|boxShadow|textShadow|textDecorationColor|fill|stroke|caretColor|accentColor)\s*:\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of cleanSource.matchAll(jsxStylePattern)) {
    contexts.push(m[1] ?? m[2] ?? "");
  }

  return contexts;
}

/** ファイル中の色リテラルのうち、無彩色でないものを返す。 */
export function findChromaticColors(source: string): string[] {
  const clean = stripComments(source);
  const found: string[] = [];

  for (const match of clean.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    const rgb = parseHex(match[0]);
    if (!rgb || !(rgb[0] === rgb[1] && rgb[1] === rgb[2])) found.push(match[0]);
  }
  for (const match of clean.matchAll(/\brgba?\s*\(([^)]*)\)/gi)) {
    if (!isAchromaticRgbArgs(match[1]!)) found.push(match[0]);
  }
  for (const match of clean.matchAll(/\bhsla?\s*\(([^)]*)\)/gi)) {
    if (!isAchromaticHslArgs(match[1]!)) found.push(match[0]);
  }
  for (const match of clean.matchAll(/(?<![\w-])(?:oklch|oklab|lch|lab|hwb|color-mix|color|device-cmyk|light-dark)\s*\(/gi)) {
    found.push(match[0]);
  }
  for (const snippet of collectColorValueContexts(clean)) {
    for (const word of snippet.matchAll(/(?<![\w-])([a-zA-Z]+)(?![\w-(])/g)) {
      if (CHROMATIC_NAMED_COLORS.has(word[1]!.toLowerCase())) {
        found.push(word[1]!);
      }
    }
  }
  return found;
}

describe("グレースケールの配色", () => {
  it("検査対象のファイルがすべて読み込めている（空の検査で素通りしない）", () => {
    expect(FILES).toEqual(expect.arrayContaining(REQUIRED_FILES));
    for (const file of FILES) expect(SOURCES[file]!.length, `${file} の内容が空`).toBeGreaterThan(50);
  });

  it("テストファイルは、対象に含めない", () => {
    expect(FILES.filter((file) => /\.test\./.test(file))).toEqual([]);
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
    expect(findChromaticColors("color: OKLCH(0.6 0 0)")).toHaveLength(1);
    expect(findChromaticColors("color: color-mix(in srgb, gray, white)")).toHaveLength(1);
    expect(findChromaticColors("color: light-dark(#000, #fff)")).toHaveLength(1);
    // % 指定・大文字関数・turn / rad / 負角・相対色構文・名前付きカラーも検出する
    expect(findChromaticColors("color: RGB(255, 0, 0)")).toHaveLength(1);
    expect(findChromaticColors("color: rgb(100% 0% 0%)")).toHaveLength(1);
    expect(findChromaticColors("color: rgb(50% 50% 50% / 0.5)")).toEqual([]);
    expect(findChromaticColors("color: rgb(from #888 r g b)")).toHaveLength(1);
    expect(findChromaticColors("color: hsl(0.5turn, 100%, 50%)")).toHaveLength(1);
    expect(findChromaticColors("color: hsl(-120deg 80% 50%)")).toHaveLength(1);
    expect(findChromaticColors("color: HSL(1.5rad 0% 50%)")).toEqual([]);
    expect(findChromaticColors("color: red; border: 1px solid RebeccaPurple;")).toEqual(["red", "RebeccaPurple"]);
    expect(findChromaticColors('<svg><rect fill="tomato" stroke="white" /></svg>')).toEqual(["tomato"]);
    expect(findChromaticColors("color: white; background: black; border-color: gray;")).toEqual([]);
    // TypeScript の識別子やコメント内の単語は誤検知しない
    expect(findChromaticColors("// red blue\nconst red = '説明文の blue';")).toEqual([]);
  });
});

describe("動きの緩急", () => {
  it("UI の CSS（--ease）は、共有の定数（EASE_CURVE）と同じ曲線。CSS は定数を読めないので、一致をここで確かめる", () => {
    expect(SOURCES["./ui.css"]).toContain(`--ease: ${EASE_CURVE};`);
  });

  it("ページ上のオーバーレイは、曲線を直書きせず、共有の定数を使う", () => {
    expect(OVERLAY_FILES.length).toBeGreaterThanOrEqual(2);
    for (const file of OVERLAY_FILES) expect(SOURCES[file], `${file} に曲線の直書き`).not.toMatch(/cubic-bezier\(/);
    // CSS の transition は overlayDom.ts、アニメーションの timing は overlay.ts
    expect(SOURCES["../content/overlay.ts"]).toContain("EASE_CURVE");
    expect(SOURCES["../content/overlayDom.ts"]).toContain("EASE_CURVE");
  });
});

// 拡張機能のアイコン（assets/icon.svg）と、画面のマーク（Logo.tsx）は、同じ図形にしてある（#123）。
// 中の 5 本の棒（文章の行 2 本 + 棒グラフ 3 本）の、位置・大きさ・角の丸みが、食い違っていないかを確かめる。
describe("アイコンと Logo の図形", () => {
  // 外枠（幅 23 以上）を除く <rect> の、数値の属性
  const barsOf = (source: string): string[] =>
    [...source.matchAll(/<rect\b([^>]*)\/?>/g)]
      .map(([, attrs]) =>
        Object.fromEntries([...attrs!.matchAll(/\b(x|y|width|height|rx)="([\d.]+)"/g)].map(([, key, value]) => [key, Number(value)])),
      )
      .filter((rect) => (rect.width ?? 0) < 23)
      .map(({ x, y, width, height, rx }) => `${x},${y},${width},${height},${rx}`);

  it("5 本の棒が、一致する", () => {
    const icon = barsOf(SOURCES["../../assets/icon.svg"]!);
    expect(icon).toHaveLength(5);
    expect(barsOf(SOURCES["./Logo.tsx"]!)).toEqual(icon);
  });
});
