// 図表の描画アニメーションの見た目（CSS）と、要素への印の付け外し。
// 動きの定義（CSS）はこちらで固定し、モデルには書かせない。時間は drawPlan.ts の STEP_DURATIONS_MS（draw.ts が --pv-ms で設定）、
// 緩急は shared/constants.ts の EASE_CURVE が唯一の定義。
//
// 隠すのは、viewer のスクリプトが動いた後に、クラス（html.pv-armed と各要素の .pv-*）を付けて行う。
// CSS だけで最初から隠さない（スクリプトが動かなくても、完成形が見えるように）。
import { EASE_CURVE } from "../shared/constants";
import type { Step } from "./drawCollect";
import type { StepKind } from "./drawPlan";
import { addClass, removeClasses, removeStyleProperty, setStyleProperty } from "./natives";

export const KIND_CLASS: Record<StepKind, string> = {
  pop: "pv-pop",
  draw: "pv-draw",
  "grow-y": "pv-grow-y",
  "grow-x": "pv-grow-x",
  sweep: "pv-sweep",
  swell: "pv-swell",
  frame: "pv-frame",
};
/** 描画中の印（pv-on）と、出方の印。描画の後に、すべて外す。 */
const ALL_CLASSES = ["pv-on", ...Object.values(KIND_CLASS)];

// カーソルが追う動きは、アニメーションの経過割合と位置を一致させる。
const animation = (kind: StepKind, easing = "linear"): string =>
  `animation: ${KIND_CLASS[kind]} var(--pv-ms) ${easing} var(--pv-d) backwards;`;

// 緩急は「ぬるっと」（弾ませない）。PageViz 自身の切り替えと同じ。
export const STYLE = `
:root { --pv-ease: ${EASE_CURVE}; }
@keyframes pv-pop { from { opacity: 0; translate: 0 8px; } }
@keyframes pv-draw {
  from { stroke-dashoffset: var(--pv-len); marker-start: none; marker-mid: none; marker-end: none; }
  to { stroke-dashoffset: 0; marker-start: none; marker-mid: none; marker-end: none; }
}
@keyframes pv-grow-y { from { scale: 1 0; } }
@keyframes pv-grow-x { from { scale: 0 1; } }
@keyframes pv-sweep {
  from { clip-path: inset(-100vmax 100% -100vmax -100vmax); }
  to { clip-path: inset(-100vmax 0% -100vmax -100vmax); }
}
/* 網点の面（#206）: 点が、大きさ 0 から、その濃さの大きさまで、ふくらむ。--viz-r は部品集（kit.ts）が長さとして登録した変数 */
@keyframes pv-swell { from { --viz-r: 0px; } }
@keyframes pv-frame { from, to { opacity: 0; } }
/* 印刷では隠さず、動かさない（画面の外で、まだ描き始めていない図表も、完成形で印刷する）。 */
@media not print {
/* 描画前: 隠す（クラスは、スクリプトが動いた後に付ける） */
html.pv-armed .pv-pop:not(.pv-on),
html.pv-armed .pv-sweep:not(.pv-on),
html.pv-armed .pv-swell:not(.pv-on),
html.pv-armed .pv-frame:not(.pv-on),
html.pv-armed .pv-grow-y:not(.pv-on),
html.pv-armed .pv-grow-x:not(.pv-on) { opacity: 0 !important; }
html.pv-armed .pv-draw:not(.pv-on) {
  stroke-dasharray: var(--pv-len) !important; stroke-dashoffset: var(--pv-len) !important;
  marker-start: none !important; marker-mid: none !important; marker-end: none !important;
}
/* border-collapse の罫線は行のクリップ外でも表全体に描かれる。描き終えた行から罫線を戻す。 */
html.pv-armed tr.pv-sweep > :is(th, td) { border-color: transparent !important; }
/* 描画中。終わったらクラスを外し、作者の指定どおりの見た目に戻す。 */
.pv-on.pv-pop { ${animation("pop", "var(--pv-ease)")} }
.pv-on.pv-sweep { ${animation("sweep")} }
.pv-on.pv-swell { ${animation("swell", "var(--pv-ease)")} }
.pv-on.pv-frame { ${animation("frame")} }
.pv-on.pv-draw { stroke-dasharray: var(--pv-len) !important; ${animation("draw")} }
/* 網点の矢印（#206）: 描画中は矢じりを出さない（marker-end: none）。Chromium は、描き終えて矢じりが戻っても、マスクの範囲を
   計算し直さず、矢じりが欠けたままになる。変形が変わると計算し直すので、描画中だけ、見えないほど小さくずらしておく。 */
.viz-arrow.pv-on.pv-draw { translate: 0 0.01px; }
.pv-on.pv-grow-y { transform-box: fill-box; transform-origin: 50% 100%; ${animation("grow-y")} }
.pv-on.pv-grow-x { transform-box: fill-box; transform-origin: 0 50%; ${animation("grow-x")} }
}
`;

// 要素の classList・style は、直接読まず、natives.ts の、保持した関数で操作する。
// 生成物が、<form><input name="style"> のような名前つきの要素で、フォームの style・classList を覆い隠していても
// （DOM Clobbering）、印の付け外しが、例外にならない（外せずに、隠れたまま残らない）。

/** 出方の印を付ける（隠した状態にする）。 */
export function markStep(step: Step): void {
  if (step.kind === "draw") setStyleProperty(step.el, "--pv-len", String(step.length));
  addClass(step.el, KIND_CLASS[step.kind]);
}

/** 描画を始める印（pv-on）と、開始の遅れ（--pv-d）を付ける。 */
export function startStep(el: Element, delayMs: number, durationMs: number): void {
  setStyleProperty(el, "--pv-d", `${delayMs}ms`);
  setStyleProperty(el, "--pv-ms", `${durationMs}ms`);
  addClass(el, "pv-on");
}

/**
 * 付けた印と変数をすべて外し、作者の指定どおりの見た目に戻す（点線が実線のまま残らない）。
 * 一部が失敗しても、残りは続ける（印のクラスを、先に外す。隠れた状態が、残らないように）。
 */
export function clearStep(el: Element): void {
  try {
    removeClasses(el, ALL_CLASSES);
  } catch {
    // 続ける
  }
  try {
    removeStyleProperty(el, "--pv-len");
    removeStyleProperty(el, "--pv-d");
    removeStyleProperty(el, "--pv-ms");
  } catch {
    // 変数が残っても、隠す指定（クラス）は外れているので、見た目には影響しない
  }
}
