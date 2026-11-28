// 図表の描画アニメーションの見た目（CSS）と、要素への印の付け外し。
// 動きの定義（CSS）はこちらで固定し、モデルには書かせない。時間は drawPlan.ts の STEP_DURATIONS_MS、
// 緩急は shared/constants.ts の EASE_CURVE が唯一の定義。
//
// 隠すのは、viewer のスクリプトが動いた後に、クラス（html.pv-armed と各要素の .pv-*）を付けて行う。
// CSS だけで最初から隠さない（スクリプトが動かなくても、完成形が見えるように）。
import { EASE_CURVE } from "../shared/constants";
import { STEP_DURATIONS_MS, type StepKind } from "./drawPlan";

export const KIND_CLASS: Record<StepKind, string> = {
  pop: "pv-pop",
  draw: "pv-draw",
  "grow-y": "pv-grow-y",
  "grow-x": "pv-grow-x",
};
/** 描画中の印（pv-on）と、出方の印。描画の後に、すべて外す。 */
export const ALL_CLASSES = ["pv-on", ...Object.values(KIND_CLASS)];

const { pop: POP_MS, draw: DRAW_MS, "grow-y": GROW_Y_MS, "grow-x": GROW_X_MS } = STEP_DURATIONS_MS;

// 緩急は「ぬるっと」（弾ませない）。PageViz 自身の切り替えと同じ。
export const STYLE = `
:root { --pv-ease: ${EASE_CURVE}; }
@keyframes pv-pop { from { opacity: 0; translate: 0 8px; } }
@keyframes pv-draw {
  from { stroke-dashoffset: var(--pv-len); marker-start: none; marker-mid: none; marker-end: none; }
  to { marker-start: none; marker-mid: none; marker-end: none; }
}
@keyframes pv-grow-y { from { scale: 1 0; } }
@keyframes pv-grow-x { from { scale: 0 1; } }
/* 描画前: 隠す（クラスは、スクリプトが動いた後に付ける） */
html.pv-armed .pv-pop:not(.pv-on),
html.pv-armed .pv-grow-y:not(.pv-on),
html.pv-armed .pv-grow-x:not(.pv-on) { opacity: 0 !important; }
html.pv-armed .pv-draw:not(.pv-on) {
  stroke-dasharray: var(--pv-len) !important; stroke-dashoffset: var(--pv-len) !important;
  marker-start: none !important; marker-mid: none !important; marker-end: none !important;
}
/* 描画中。終わったらクラスを外し、作者の指定どおりの見た目に戻す。 */
.pv-on.pv-pop { animation: pv-pop ${POP_MS}ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-draw { stroke-dasharray: var(--pv-len); animation: pv-draw ${DRAW_MS}ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-grow-y { transform-box: fill-box; transform-origin: 50% 100%; animation: pv-grow-y ${GROW_Y_MS}ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-grow-x { transform-box: fill-box; transform-origin: 0 50%; animation: pv-grow-x ${GROW_X_MS}ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
`;

/** style 属性を持つ要素（HTML・SVG とも）。 */
export type Styled = Element & ElementCSSInlineStyle;

export function hasInlineStyle(el: Element): el is Styled {
  return "style" in el && typeof (el as Partial<ElementCSSInlineStyle>).style === "object";
}

/** 出方の印を付ける（隠した状態にする）。 */
export function markStep(el: Element, kind: StepKind): void {
  el.classList.add(KIND_CLASS[kind]);
}

/** 描画を始める印（pv-on）と、開始の遅れ（--pv-d）を付ける。 */
export function startStep(el: Element, delayMs: number): void {
  if (hasInlineStyle(el)) el.style.setProperty("--pv-d", `${delayMs}ms`);
  el.classList.add("pv-on");
}

/** 付けた印と変数をすべて外し、作者の指定どおりの見た目に戻す（点線が実線のまま残らない）。 */
export function clearStep(el: Element): void {
  el.classList.remove(...ALL_CLASSES);
  if (hasInlineStyle(el)) {
    el.style.removeProperty("--pv-len");
    el.style.removeProperty("--pv-d");
  }
}
