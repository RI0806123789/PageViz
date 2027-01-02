// 網点（ハーフトーン）の図の、CSS だけでは決まらない部分（#206）。見た目の定義は、部品集（kit.ts）にある。
//
//  1. 点の間隔: 図（SVG）は、段組みの枠に合わせて伸び縮みし、中の点も一緒に伸び縮みする。どの図でも、画面上の間隔が
//     DOT_PITCH_PX になるよう、図ごとに、図の座標での間隔を求め、変数（--viz-cell）として、図のインラインのスタイルに入れる。
//     大きさ・位置には影響しない変数なので、段組みは変わらない。
//  2. 矢じり: 流れの矢印（viz-arrow）の <marker>。モデルに書かせると、線の太さに合わない・色が付かないことがあるため、
//     こちらで用意する。marker は CSS だけでは作れないので、文書のルートの直下（<body> の外）に、大きさ 0 の SVG を 1 つ置く。
//
// 生成物が書いた要素の構造は、変えない。文書の操作は、natives.ts の保持した関数で行う。
import { DOT_PITCH_PX } from "../shared/constants";
import {
  appendTo,
  attributeOf,
  createElementIn,
  createSvgElementIn,
  docRoot,
  queryAllOf,
  rectOf,
  setAttributeOf,
  setStyleProperty,
} from "./natives";
import { pushOwn, stringCharCodeAt, stringSlice, toNumber, toText } from "./primordials";

/** 矢じりの id と大きさ。viz-head は網点の太い矢印、viz-head-s は点線の細い矢印（kit.ts が marker-end で参照する）。 */
const HEADS = [
  { id: "viz-head", size: 22, refX: 5 },
  { id: "viz-head-s", size: 10, refX: 8 },
] as const;

// viewBox の数の区切り（ASCII の空白）と、コンマ。
const isSpace = (code: number): boolean => code === 32 || (code >= 9 && code <= 13);
const isSeparator = (code: number): boolean => code === 44 || isSpace(code);

/**
 * viewBox の、position 番目（0 から）の数。なければ 0、数でなければ NaN。
 * String.prototype の trim・split は、生成物が差し替えられるので、1 文字ずつ読む（primordials.ts。#265）。
 */
function viewBoxNumber(viewBox: string, position: number): number {
  const { length } = viewBox;
  let from = 0;
  while (from < length && isSpace(stringCharCodeAt(viewBox, from))) from += 1;
  for (let index = 0; from < length; index += 1) {
    let to = from;
    while (to < length && !isSeparator(stringCharCodeAt(viewBox, to))) to += 1;
    if (index === position) return toNumber(stringSlice(viewBox, from, to));
    while (to < length && isSeparator(stringCharCodeAt(viewBox, to))) to += 1;
    from = to;
  }
  return 0;
}

/**
 * 図の座標での、点の間隔を求める（DOM に触れない計算。単体テストの対象）。
 * 図は、比率を保って枠に収まる（preserveAspectRatio の既定）ので、倍率は、縦と横の小さいほう。
 * @param viewBox 図の viewBox 属性
 * @returns 求められない（viewBox がない・大きさが 0）ときは null（部品集の既定の間隔のままにする）
 */
export function dotPitchFor(viewBox: string | null, width: number, height: number): number | null {
  const boxWidth = viewBoxNumber(viewBox ?? "", 2);
  const boxHeight = viewBoxNumber(viewBox ?? "", 3);
  const scale = Math.min(width / boxWidth, height / boxHeight);
  if (!(boxWidth > 0 && boxHeight > 0 && scale > 0 && scale < Infinity)) return null;
  return Math.round((DOT_PITCH_PX / scale) * 100) / 100;
}

/** すべての図に、点の間隔を当てる。書き込み・追記・画面の大きさの変化で、図の大きさが決まった後に呼ぶ。 */
export function fitDots(doc: Document): void {
  // 先にすべての図の大きさを読み、後でまとめて書く（#330）。読み書きを交互にすると、図ごとにレイアウトの再計算が走る。
  const fits: { svg: Element; pitch: number }[] = [];
  for (const svg of queryAllOf(docRoot(doc), "svg.viz-fig")) {
    const { width, height } = rectOf(svg);
    const pitch = dotPitchFor(attributeOf(svg, "viewBox"), width, height);
    if (pitch !== null) pushOwn(fits, { svg, pitch });
  }
  for (let i = 0; i < fits.length; i += 1) setStyleProperty(fits[i]!.svg, "--viz-cell", `${fits[i]!.pitch}px`);
}

/**
 * 矢じりの定義を、文書に置く。すでにある <marker> は、置かない。文書を開き直すたびに呼ぶ。
 * あるかどうかは、矢じりごとに、<marker> で判断する（生成物が、ほかの要素に id="viz-head" を付けていると、id だけの判断では、
 * もう一方の矢じりまで置かれなかった。#265）。
 */
export function installArrowHeads(doc: Document): void {
  const root = docRoot(doc);
  const svg = createSvgElementIn(doc, "svg");
  let added = false;
  for (const { id, size, refX } of HEADS) {
    if (queryAllOf(root, `svg marker#${id}`).length > 0) continue;
    const marker = createSvgElementIn(doc, "marker");
    setAttributeOf(marker, "id", id);
    setAttributeOf(marker, "viewBox", "0 0 10 10");
    setAttributeOf(marker, "refX", toText(refX));
    setAttributeOf(marker, "refY", "5");
    setAttributeOf(marker, "orient", "auto");
    setAttributeOf(marker, "markerUnits", "userSpaceOnUse");
    setAttributeOf(marker, "markerWidth", toText(size));
    setAttributeOf(marker, "markerHeight", toText(size));
    const path = createSvgElementIn(doc, "path");
    setAttributeOf(path, "d", "M0 0L10 5L0 10z");
    setAttributeOf(path, "fill", "context-stroke"); // 矢印の線と同じ色（Chrome 124 以降。manifest の最低は 140）
    appendTo(marker, path);
    appendTo(svg, marker);
    added = true;
  }
  if (!added) return;

  // display:none の SVG の中の marker は、描かれないことがあるので、大きさ 0 で置く。
  setAttributeOf(svg, "width", "0");
  setAttributeOf(svg, "height", "0");
  const holder = createElementIn(doc, "div");
  setAttributeOf(holder, "aria-hidden", "true");
  setStyleProperty(holder, "position", "absolute");
  setStyleProperty(holder, "width", "0");
  setStyleProperty(holder, "height", "0");
  setStyleProperty(holder, "overflow", "hidden");
  appendTo(holder, svg);
  appendTo(root, holder);
}
