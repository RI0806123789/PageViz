// 描画後の配色の補正（#286）。
//
// 生成物は、指示に反して、文字の色を書くことがある（白い地に白い文字、ダークの黒い地に黒い文字など）。部品集（kit.ts）は、
// :root の変数と、図の文字の既定の塗り・地の色の台を固定するが、インラインの style や <style> の直接の指定には負ける。
// そこで、書き込み・追記・読み込み後・配色の切り替え・画面の大きさの変化のたびに、文字ごとに、描画される色と背景のコントラスト比を確かめ、
// WCAG AA（4.5:1）に届かないものだけを、読める配色に直す（読める色は、変えない）。
//
// 対象は、直接の文字（空白以外）を持つ要素。SVG の文字は、塗り（fill）と台（stroke）を、ほかの要素は、文字の塗り
// （-webkit-text-fill-color）と、祖先の背景を重ねた色を調べる。
// 対象外は、意図して見せないもの（塗りが完全に透明な文字、.viz-yes・.viz-no の読み上げ用の文字、<title>・<defs> など）。
// 考慮しないもの: opacity・filter・mix-blend-mode と、重ねた兄弟要素（図形の上に置いた HTML など）。opacity は、描画
// アニメーション（draw.ts）が、描画前の要素を隠すのにも使うので、見ない。
//
// 直し方は、インラインの style（!important。生成物の <style> の !important やアニメーションにも勝つ）。色は、部品集の
// 変数が値のままなら var() で書き（配色の切り替えに追従する）、上書きされていれば、パレットの値を書く。
//
// 確かめ直すとき（#304）: 前回の補正を、いったん外し、生成物の指定に戻してから調べる。補正を残したまま調べると、画面の幅や
// 配色で背景が変わって、元の色で読めるようになっても、補正の色と、敷いた地の色が残り続けるため。外して付け直すまでは、
// 1 回の同期の処理なので、途中の状態は描かれない。
//
// 文書の操作は、natives.ts の、保持した関数で行う（DOM Clobbering・組み込みの差し替えへの備え）。

import { ARTIFACT_PALETTE, TEXT_PLATE_WIDTH_PX } from "../shared/constants";
import { type Rgb, WCAG_AA, composite, contrastOf, hexToRgb } from "../shared/contrast";
import {
  type InlineValue,
  childNodesOf,
  closestOf,
  computedStyleOf,
  docBody,
  inlineValueOf,
  localNameOf,
  namespaceOf,
  nodeTypeOf,
  parentElementOf,
  queryAllOf,
  restoreInlineValue,
  setImportantStyle,
  textOf,
} from "./natives";
import { pushOwn, stringCharCodeAt, stringIndexOf, stringSlice, toNumber, weakMemo } from "./primordials";

/** 要素の計算済みのスタイルを読む関数を作る（テストでは、模型を渡す）。 */
export type StyleReader = (el: Element) => ReadStyle;
type ReadStyle = (name: string) => string;
type Scheme = keyof typeof ARTIFACT_PALETTE;
type ColorName = keyof typeof ARTIFACT_PALETTE.light;
interface Color {
  rgb: Rgb;
  alpha: number;
}

// パレットの値は、読み込み時（生成物より前）に RGB にしておく。
const rgbOfPalette = (values: Record<ColorName, string>): Record<ColorName, Rgb> => ({
  bg: hexToRgb(values.bg),
  border: hexToRgb(values.border),
  text: hexToRgb(values.text),
  muted: hexToRgb(values.muted),
  accent: hexToRgb(values.accent),
});
const PALETTE_RGB: Record<Scheme, Record<ColorName, Rgb>> = {
  light: rgbOfPalette(ARTIFACT_PALETTE.light),
  dark: rgbOfPalette(ARTIFACT_PALETTE.dark),
};

const SVG_NS = "http://www.w3.org/2000/svg";
const TEXT_NODE = 3;
// 直接の文字があっても、調べないもの（描かれないもの・意図して隠すもの）
const SKIP_SELECTOR = "script,style,title,desc,metadata,noscript,template,option,defs,marker,clipPath,mask,pattern,symbol,.viz-yes,.viz-no";
// 注目点（赤）と、補足の色で直す文字
const ACCENT_SELECTOR = ".viz-accent:not(tr),tr.viz-accent>:first-child";
const MUTED_SELECTOR = ".viz-caption,.viz-note";
const MIN_ALPHA = 0.01; // これより透明な塗りは、意図して見せないもの
const PLATE_ALPHA = 0.9; // 台とみなす stroke の、不透明度の下限
const PLATE_MIN_PX = 3; // 台とみなす stroke の、幅の下限
const MAX_BACKDROPS = 24; // 背景の色の候補の上限

const isFiniteNumber = Number.isFinite;

// ---------- 計算済みの値の読み取り（正規表現・split を使わない） ----------

const startsWith = (text: string, prefix: string): boolean => stringSlice(text, 0, prefix.length) === prefix;

// 数の字（0-9・.・+・-・e・E）
const isNumberChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || code === 46 || code === 43 || code === 45 || code === 69 || code === 101;

/** text の from 以降の数を、4 個まで読む（区切りは、数の字でない文字）。 */
function numbersIn(text: string, from: number): number[] {
  const values: number[] = [];
  let start = -1;
  for (let i = from; i <= text.length && values.length < 4; i += 1) {
    if (i < text.length && isNumberChar(stringCharCodeAt(text, i))) {
      if (start < 0) start = i;
      continue;
    }
    if (start >= 0) pushOwn(values, toNumber(stringSlice(text, start, i)));
    start = -1;
  }
  return values;
}

/** 長さ（"7px"）や不透明度（"0.5"）の数。なければ fallback。 */
const numberOf = (value: string, fallback: number): number => numbersIn(value, 0)[0] ?? fallback;

/** 計算済みの色（rgb()・rgba()・color(srgb …)）を読む。ほかの形（oklch()・lab() など）は null（確かめられない）。 */
function parseColor(value: string): Color | null {
  const srgb = startsWith(value, "color(srgb ");
  if (!srgb && !startsWith(value, "rgb(") && !startsWith(value, "rgba(")) return null;
  const values = numbersIn(value, stringIndexOf(value, "(") + 1);
  if (values.length < 3) return null;
  const scale = srgb ? 255 : 1; // color(srgb …) は 0〜1
  const rgb: Rgb = [values[0]! * scale, values[1]! * scale, values[2]! * scale];
  const alpha = values[3] ?? 1;
  return isFiniteNumber(rgb[0] + rgb[1] + rgb[2] + alpha) ? { rgb, alpha } : null;
}

// 関数の名前の字（a-z・0-9・-）
const isNameChar = (code: number): boolean => (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45;
const isHarmlessFunction = (name: string): boolean =>
  stringSlice(name, name.length - 8) === "gradient" || name === "calc" || name === "min" || name === "max" || name === "clamp";

/**
 * background-image の中の色（グラデーションの色の指定）を読む。url() の画像や、読めない形の色など、確かめられないものが
 * あれば null。
 */
function gradientColors(image: string): Color[] | null {
  const colors: Color[] = [];
  let from = 0;
  for (;;) {
    const open = stringIndexOf(image, "(", from);
    if (open < 0) return colors.length > 0 ? colors : null;
    let start = open;
    while (start > 0 && isNameChar(stringCharCodeAt(image, start - 1))) start -= 1;
    const name = stringSlice(image, start, open);
    if (name === "rgb" || name === "rgba" || name === "color") {
      const close = stringIndexOf(image, ")", open);
      const color = close < 0 ? null : parseColor(stringSlice(image, start, close + 1));
      if (!color) return null;
      pushOwn(colors, color);
      from = close + 1;
    } else if (isHarmlessFunction(name)) {
      from = open + 1;
    } else {
      return null;
    }
  }
}

// ---------- 背景と、読めるかの判定 ----------

/** under の各色の上に、colors の各色を重ねた色の一覧（keepUnder なら、下の色も残す＝一部だけを塗る）。 */
function paintOver(under: Rgb[], colors: Color[], keepUnder: boolean): Rgb[] {
  const out: Rgb[] = [];
  if (keepUnder) for (let i = 0; i < under.length; i += 1) pushOwn(out, under[i]!);
  for (let c = 0; c < colors.length; c += 1) {
    for (let u = 0; u < under.length && out.length < MAX_BACKDROPS; u += 1) {
      pushOwn(out, composite(colors[c]!.rgb, colors[c]!.alpha, under[u]!));
    }
  }
  return out;
}

/** 要素 1 つの背景の指定（計算済みの値）。色が読めなければ color が null。 */
interface Background {
  color: Color | null;
  image: string;
  size: string;
}

function backgroundOf(style: ReadStyle): Background {
  const color = parseColor(style("background-color"));
  if (!color) return { color, image: "none", size: "auto" };
  const image = style("background-image");
  return { color, image, size: image !== "none" ? style("background-size") : "auto" };
}

// ---------- 走査の中の読み取りの再利用（#331） ----------

/** 要素ごとの計算済みのスタイルと背景を、覚えて返す。 */
interface Reads {
  styleOf: StyleReader;
  backgroundFor: (el: Element) => Background;
  /** 覚えた値を捨てる。文書に書く前に呼ぶ。 */
  forget: () => void;
}

/**
 * 表のセルは、同じ行・表・本文の背景を読むので、1 回の走査の中で使い回す。文書に書くと、ほかの要素の計算済みの値も
 * 変わりうる（継承・currentColor・style 属性の選択子）ので、書く前（startCorrection）に、まとめて捨てる。
 */
function reusableReads(read: StyleReader): Reads {
  const remember = (): Pick<Reads, "styleOf" | "backgroundFor"> => {
    const styleOf = weakMemo(read);
    return { styleOf, backgroundFor: weakMemo((el: Element) => backgroundOf(styleOf(el))) };
  };
  let memo = remember();
  return {
    styleOf: (el) => memo.styleOf(el),
    backgroundFor: (el) => memo.backgroundFor(el),
    forget: () => {
      memo = remember();
    },
  };
}

/**
 * el の文字の後ろに見える背景の色の候補。祖先の背景を、外側から重ねる（不透明な背景色で打ち切る）。グラデーションは、
 * 色の指定ごとの候補にする。url() の画像や、読めない形の色があって、確かめられなければ null。
 */
function backdropsOf(el: Element, reads: Reads, pageBg: Rgb): Rgb[] | null {
  const layers: { color: Color; image: string; size: string }[] = [];
  for (let node: Element | null = el; node !== null; node = parentElementOf(node)) {
    // SVG の中の要素の background は、描かれない（いちばん外側の svg のものは、描かれる）。
    if (namespaceOf(node) === SVG_NS && localNameOf(node) !== "svg") continue;
    const { color, image, size } = reads.backgroundFor(node);
    if (!color) return null;
    if (image !== "none" || color.alpha > 0) pushOwn(layers, { color, image, size });
    if (color.alpha >= 1) break;
  }
  let backdrops: Rgb[] = [pageBg];
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    const { color, image, size } = layers[i]!;
    backdrops = paintOver(backdrops, [color], false);
    if (image === "none") continue;
    const stops = gradientColors(image);
    if (!stops) return null;
    // 大きさを指定した画像（下線など）は一部にしか塗られないので、下の色も候補に残す。
    backdrops = paintOver(backdrops, stops, size !== "auto");
  }
  return backdrops;
}

const readableOn = (fg: Color, bg: Rgb): boolean => contrastOf(composite(fg.rgb, fg.alpha, bg), bg) >= WCAG_AA;

// グラデーションは、どれかの色の上で読めれば、そのままにする（直すと、背景の見た目を壊すため）。
function readableOnSome(fg: Color, backdrops: Rgb[]): boolean {
  for (let i = 0; i < backdrops.length; i += 1) if (readableOn(fg, backdrops[i]!)) return true;
  return false;
}

/** 直すときの色の候補（先のものを優先する）。注目点は赤、注記は補足の色。 */
function candidatesFor(el: Element): ColorName[] {
  const names: ColorName[] = [];
  if (closestOf(el, ACCENT_SELECTOR)) pushOwn(names, "accent");
  if (closestOf(el, MUTED_SELECTOR)) pushOwn(names, "muted");
  pushOwn(names, "text");
  pushOwn(names, "bg");
  return names;
}

/** 候補のうち、すべての背景の上で読める、最初の色。なければ null。 */
function pick(names: ColorName[], scheme: Scheme, backdrops: Rgb[]): ColorName | null {
  for (let i = 0; i < names.length; i += 1) {
    const color = { rgb: PALETTE_RGB[scheme][names[i]!], alpha: 1 };
    let ok = true;
    for (let b = 0; b < backdrops.length; b += 1) ok = ok && readableOn(color, backdrops[b]!);
    if (ok) return names[i]!;
  }
  return null;
}

/** パレットの色の書き方。変数が部品集の値のままなら var()（配色の切り替えに追従する）、上書きされていれば値。 */
function paletteColor(style: ReadStyle, scheme: Scheme, name: ColorName): string {
  const literal = ARTIFACT_PALETTE[scheme][name];
  return style(`--${name}`) === literal ? `var(--${name})` : literal;
}

// ---------- 補正の記録と、取り消し（#304） ----------

/** 補正した指定 1 つ: 書き換える前の値と、書いた値（読み直した形）。 */
interface Change {
  name: string;
  // 戻すときに使う名前。まとめた書き方（background など）があれば、それ。var() を含むまとめた書き方は、個別の名前では
  // 空にしか読めず、個別に戻すと、生成物の指定が失われるため。
  restoreName: string;
  before: InlineValue;
  written: string;
}
interface Correction {
  el: Element;
  changes: Change[];
}
const TRANSITION = "transition-property";
const NO_VALUE: InlineValue = { value: "", priority: "" };

// 前回までに直した要素。要素に印は付けない（生成物の DOM を変えず、生成物に読まれも書かれもしないように）。
let corrections: Correction[] = [];

/** 補正を始める。この後は文書に書くので、書く前に読んだ値（reads）を捨てる。 */
function startCorrection(el: Element, reads: Reads): Correction {
  reads.forget();
  const correction: Correction = { el, changes: [] };
  pushOwn(corrections, correction);
  // 色が、読めない色から徐々に変わらないように（ほかの指定より先に書く）。
  correct(correction, TRANSITION, "none");
  return correction;
}

const shorthandOf = (name: string): string | null =>
  name === TRANSITION ? "transition" : startsWith(name, "background-") ? "background" : null;

function correct({ el, changes }: Correction, name: string, value: string): void {
  const shorthand = shorthandOf(name);
  let restoreName = name;
  let before = inlineValueOf(el, name);
  if (shorthand !== null) {
    let saved: Change | null = null;
    for (let i = 0; i < changes.length; i += 1) if (changes[i]!.restoreName === shorthand) saved = changes[i]!;
    const whole = saved ? saved.before : inlineValueOf(el, shorthand);
    if (whole.value !== "") {
      restoreName = shorthand;
      before = whole;
    }
  }
  setImportantStyle(el, name, value);
  pushOwn(changes, { name, restoreName, before, written: inlineValueOf(el, name).value });
}

/** 補正した後に、生成物のスクリプトが書き換えていないか（書き換えていれば、そちらが、いまの指定）。 */
function isOurs(el: Element, change: Change): boolean {
  const now = inlineValueOf(el, change.name);
  return now.priority === "important" && now.value === change.written;
}

/** 補正した指定（transition を戻す回か、それ以外を戻す回か）を、生成物の指定に戻す。 */
function undo({ el, changes }: Correction, transition: boolean): void {
  // まとめた書き方に戻すと、同じまとまりの指定も変わるので、先に、すべての指定を調べておく。
  const owned: boolean[] = [];
  for (let i = 0; i < changes.length; i += 1) pushOwn(owned, isOurs(el, changes[i]!));
  for (let i = 0; i < changes.length; i += 1) {
    const { name, restoreName, before } = changes[i]!;
    if ((name === TRANSITION) !== transition || !owned[i]) continue;
    // まとまりの一部を、生成物のスクリプトが書き換えていたら、まとめては戻さず、補正した指定だけを外す。
    let whole = true;
    for (let k = 0; k < changes.length; k += 1) if (changes[k]!.restoreName === restoreName && !owned[k]) whole = false;
    if (whole) restoreInlineValue(el, restoreName, before);
    else restoreInlineValue(el, name, NO_VALUE);
  }
}

/**
 * 前回の補正を、すべて取り消す。生成物が transition を指定していると、色を戻したときに、補正の色からの変化が始まり、計算済みの
 * 値が、しばらく補正の色のままになる。transition を止めたまま色を戻し、計算済みの値を読んで確定させてから、transition を戻す。
 */
function undoCorrections(read: StyleReader): void {
  const previous = corrections;
  corrections = [];
  const each = (step: (correction: Correction) => void): void => {
    for (let i = 0; i < previous.length; i += 1) {
      try {
        step(previous[i]!);
      } catch {
        // その要素は戻さず、続ける
      }
    }
  };
  each((correction) => undo(correction, false));
  each(({ el }) => void read(el)("color"));
  each((correction) => undo(correction, true));
}

// ---------- HTML の文字 ----------

function fixHtmlText(el: Element, reads: Reads, scheme: Scheme): boolean {
  const style = reads.styleOf(el);
  const fill = parseColor(style("-webkit-text-fill-color"));
  if (fill && fill.alpha < MIN_ALPHA) return false;
  const pageBg = PALETTE_RGB[scheme].bg;
  const backdrops = backdropsOf(el, reads, pageBg);
  if (fill && backdrops && readableOnSome(fill, backdrops)) return false;

  const correction = startCorrection(el, reads);
  const names = candidatesFor(el);
  let name = backdrops ? pick(names, scheme, backdrops) : null;
  if (name === null) {
    // 背景が確かめられない・どの色でも読めないときは、文字の下に地の色を敷く。
    correct(correction, "background-color", paletteColor(style, scheme, "bg"));
    correct(correction, "background-image", "none");
    name = pick(names, scheme, [pageBg]) ?? "text";
  }
  const color = paletteColor(style, scheme, name);
  correct(correction, "color", color);
  correct(correction, "-webkit-text-fill-color", color);
  return true;
}

// ---------- SVG の文字 ----------

/** 文字の下に敷かれる台の色（paint-order が stroke で、ほぼ不透明で、十分な幅の stroke）。なければ null。 */
function plateOf(style: ReadStyle): Rgb | null {
  if (!startsWith(style("paint-order"), "stroke")) return null;
  const color = parseColor(style("stroke"));
  if (!color || color.alpha * numberOf(style("stroke-opacity"), 1) < PLATE_ALPHA) return null;
  return numberOf(style("stroke-width"), 0) >= PLATE_MIN_PX ? color.rgb : null;
}

/** 塗りのない文字（fill: none）が、線（stroke）の縁取りとして読めるか。 */
function outlineReadable(style: ReadStyle, base: Rgb): boolean {
  const color = parseColor(style("stroke"));
  if (!color) return false;
  const alpha = color.alpha * numberOf(style("stroke-opacity"), 1);
  return alpha >= MIN_ALPHA && numberOf(style("stroke-width"), 0) > 0 && readableOn({ rgb: color.rgb, alpha }, base);
}

const channel = (value: number): number => (value + 0.5) | 0;

function setPlate(correction: Correction, style: ReadStyle, scheme: Scheme, base: Rgb): void {
  const pageBg = PALETTE_RGB[scheme].bg;
  const same = base[0] === pageBg[0] && base[1] === pageBg[1] && base[2] === pageBg[2];
  const color = same ? paletteColor(style, scheme, "bg") : `rgb(${channel(base[0])}, ${channel(base[1])}, ${channel(base[2])})`;
  correct(correction, "stroke", color);
  correct(correction, "stroke-width", `${TEXT_PLATE_WIDTH_PX}px`);
  correct(correction, "stroke-linejoin", "round");
  correct(correction, "stroke-opacity", "1");
  correct(correction, "paint-order", "stroke");
}

function fixSvgText(el: Element, reads: Reads, scheme: Scheme): boolean {
  const style = reads.styleOf(el);
  const paint = style("fill");
  let fill: Color | null = null;
  if (paint !== "none") {
    const color = parseColor(paint);
    fill = color && { rgb: color.rgb, alpha: color.alpha * numberOf(style("fill-opacity"), 1) };
    if (fill && fill.alpha < MIN_ALPHA) return false;
    const plate = plateOf(style);
    if (fill && plate && readableOn(fill, plate)) return false;
  }
  // 台の色は、文字の後ろの HTML の背景（1 色に決まれば）。決まらなければ、地の色。
  const pageBg = PALETTE_RGB[scheme].bg;
  const backdrops = backdropsOf(el, reads, pageBg);
  let base = backdrops && backdrops.length === 1 ? backdrops[0]! : pageBg;
  if (paint === "none" && outlineReadable(style, base)) return false;

  const correction = startCorrection(el, reads);
  if (!(fill && readableOn(fill, base))) {
    const names = candidatesFor(el);
    let name = pick(names, scheme, [base]);
    if (name === null) {
      base = pageBg;
      name = pick(names, scheme, [base]) ?? "text";
    }
    correct(correction, "fill", paletteColor(style, scheme, name));
    correct(correction, "fill-opacity", "1");
  }
  setPlate(correction, style, scheme, base);
  return true;
}

// ---------- 対象の走査 ----------

function hasOwnText(el: Element): boolean {
  const nodes = childNodesOf(el);
  for (let i = 0; i < nodes.length; i += 1) {
    if (nodeTypeOf(nodes[i]!) !== TEXT_NODE) continue;
    const text = textOf(nodes[i]!);
    for (let c = 0; c < text.length; c += 1) if (stringCharCodeAt(text, c) > 32) return true;
  }
  return false;
}

function fixElement(el: Element, reads: Reads, scheme: Scheme): boolean {
  if (!hasOwnText(el) || closestOf(el, SKIP_SELECTOR)) return false;
  if (namespaceOf(el) !== SVG_NS) return fixHtmlText(el, reads, scheme);
  // SVG の文字は、<text> とその中だけ（ほかの要素の直接の文字は、描かれない）。
  return closestOf(el, "text") !== null && fixSvgText(el, reads, scheme);
}

/**
 * 読めない色の文字を直し、直した要素の数を返す。前回の補正は、取り消してから調べる（#304）ので、前回から続けて直している
 * 要素も、数に入る。親を先に（文書の順で）直すので、子は、直した親の色を継承した状態で確かめる。
 * @param dark ダークモードか（パレットと、地の色の基準）
 */
export function fixContrast(doc: Document, dark: boolean, read: StyleReader = computedStyleOf): number {
  undoCorrections(read);
  const body = docBody(doc);
  if (!body) return 0;
  const scheme: Scheme = dark ? "dark" : "light";
  // この走査の中だけで使い回す。テーマの切り替え・リサイズ・追記の後の走査は、読み直す。
  const reads = reusableReads(read);
  let fixed = 0;
  const visit = (el: Element): void => {
    try {
      if (fixElement(el, reads, scheme)) fixed += 1;
    } catch {
      // その要素は直さず、続ける
    }
  };
  visit(body);
  const elements = queryAllOf(body, "*");
  for (let i = 0; i < elements.length; i += 1) visit(elements[i]!);
  return fixed;
}
