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
import { attributeOf, createElementIn, createSvgElementIn, docRoot, elementByIdIn, queryAllOf, rectOf, setStyleProperty } from "./natives";

/** 矢じりの id と大きさ。viz-head は網点の太い矢印、viz-head-s は点線の細い矢印（kit.ts が marker-end で参照する）。 */
const HEADS = [
  { id: "viz-head", size: 22, refX: 5 },
  { id: "viz-head-s", size: 10, refX: 8 },
] as const;

/**
 * 図の座標での、点の間隔を求める（DOM に触れない計算。単体テストの対象）。
 * 図は、比率を保って枠に収まる（preserveAspectRatio の既定）ので、倍率は、縦と横の小さいほう。
 * @param viewBox 図の viewBox 属性
 * @returns 求められない（viewBox がない・大きさが 0）ときは null（部品集の既定の間隔のままにする）
 */
export function dotPitchFor(viewBox: string | null, width: number, height: number): number | null {
  const [, , boxWidth = 0, boxHeight = 0] = (viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  const scale = Math.min(width / boxWidth, height / boxHeight);
  if (!(boxWidth > 0 && boxHeight > 0 && scale > 0 && Number.isFinite(scale))) return null;
  return Math.round((DOT_PITCH_PX / scale) * 100) / 100;
}

/** すべての図に、点の間隔を当てる。書き込み・追記・画面の大きさの変化で、図の大きさが決まった後に呼ぶ。 */
export function fitDots(doc: Document): void {
  for (const svg of queryAllOf(docRoot(doc), "svg.viz-fig")) {
    const { width, height } = rectOf(svg);
    const pitch = dotPitchFor(attributeOf(svg, "viewBox"), width, height);
    if (pitch !== null) setStyleProperty(svg, "--viz-cell", `${pitch}px`);
  }
}

/** 矢じりの定義を、文書に置く。すでにあれば、何もしない。文書を開き直すたびに呼ぶ。 */
export function installArrowHeads(doc: Document): void {
  if (elementByIdIn(doc, HEADS[0].id) !== null) return;
  // display:none の SVG の中の marker は、描かれないことがあるので、大きさ 0 で置く。
  const holder = createElementIn(doc, "div");
  holder.setAttribute("aria-hidden", "true");
  holder.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  const svg = createSvgElementIn(doc, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  for (const { id, size, refX } of HEADS) {
    const marker = createSvgElementIn(doc, "marker");
    const attributes = {
      id, viewBox: "0 0 10 10", refX: String(refX), refY: "5", orient: "auto",
      markerUnits: "userSpaceOnUse", markerWidth: String(size), markerHeight: String(size),
    };
    for (const [name, value] of Object.entries(attributes)) marker.setAttribute(name, value);
    const path = createSvgElementIn(doc, "path");
    path.setAttribute("d", "M0 0L10 5L0 10z");
    path.setAttribute("fill", "context-stroke"); // 矢印の線と同じ色（Chrome 124 以降。manifest の最低は 140）
    marker.append(path);
    svg.append(marker);
  }
  holder.append(svg);
  docRoot(doc).append(holder);
}
