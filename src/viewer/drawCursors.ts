// 図形と表に重ねる表示専用のカーソル。図表の CSS アニメーションと同じ時刻を読み取る。
import type { Step } from "./drawCollect";
import { KIND_CLASS } from "./drawStyle";
import { clientHeightOf, clientWidthOf, createElementIn, createSvgElementIn, docRoot, rectOf } from "./natives";

interface Point {
  x: number;
  y: number;
}

function outlinePoint(box: DOMRect, progress: number): Point {
  const { left, right, top, bottom, width, height } = box;
  const distance = 2 * (width + height) * progress;
  if (distance <= width) return { x: left + distance, y: top };
  if (distance <= width + height) return { x: right, y: top + distance - width };
  if (distance <= 2 * width + height) return { x: right - (distance - width - height), y: bottom };
  return { x: left, y: top + (2 * (width + height) - distance) };
}

function tipOf(step: Step, progress: number): Point | null {
  const { el, kind } = step;
  if (kind === "draw") {
    const matrix = step.el.getScreenCTM();
    return matrix && step.el.getPointAtLength(step.length * progress).matrixTransform(matrix);
  }
  if ("getBBox" in el) {
    const graphic = el as SVGGraphicsElement;
    const matrix = graphic.getScreenCTM();
    const { x, y, width, height } = graphic.getBBox();
    const along = kind === "grow-y" ? 0.5 : kind === "grow-x" ? 1 : progress;
    const down = kind === "grow-y" ? 0 : 0.5;
    return matrix && new DOMPoint(x + width * along, y + height * down).matrixTransform(matrix);
  }
  const box = rectOf(el);
  if (kind === "frame") return outlinePoint(box, progress);
  return { x: box.left + box.width * progress, y: box.top + box.height / 2 };
}

interface Cursor {
  steps: readonly Step[];
  index: number;
  animation: CSSAnimation | undefined;
  shape: SVGElement;
  outline: SVGElement | null;
}

export function createDrawCursors(doc: Document, view: Window, isLive: (el: Element) => boolean) {
  const cursors = new Set<Cursor>();
  let layer: HTMLElement | null = null;
  let canvas: SVGElement | null = null;
  let frame: number | null = null;

  function clear(): void {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
    cursors.clear();
    layer?.remove();
    layer = null;
    canvas = null;
  }

  function makeCanvas(): SVGElement {
    layer = createElementIn(doc, "div");
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = "all:initial;display:block;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    const svg = createSvgElementIn(doc, "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    layer.attachShadow({ mode: "open" }).append(svg);
    docRoot(doc).append(layer);
    return svg;
  }

  function paint(cursor: Cursor, step: Step, progress: number): void {
    const tip = tipOf(step, progress);
    if (!tip || !Number.isFinite(tip.x) || !Number.isFinite(tip.y)) return;
    const { shape, outline } = cursor;
    if (outline) {
      const { left, top, right, bottom } = rectOf(cursor.steps[0]!.el);
      outline.setAttribute("d", `M${left} ${top}H${right}V${bottom}H${left}Z`);
      outline.setAttribute("stroke-dashoffset", String(step.kind === "frame" ? 1 - progress : 0));
      outline.removeAttribute("display");
    }
    // 表の右端など、画面の端に先端が来てもカーソル本体が画面の内側に収まるようにする。
    // 画面の大きさは、文書のルートの内側（スクロールバーを除く）で測る。window.innerWidth・innerHeight は、
    // 生成物が代入で差し替えられるため（[Replaceable]。#117）。
    const root = docRoot(doc);
    const directionX = tip.x + 18 > clientWidthOf(root) ? -1 : 1;
    const directionY = tip.y + 21 > clientHeightOf(root) ? -1 : 1;
    shape.setAttribute("transform", `translate(${tip.x} ${tip.y}) scale(${directionX} ${directionY})`);
    shape.removeAttribute("display");
  }

  function update(cursor: Cursor): void {
    const { shape, outline } = cursor;
    let step = cursor.steps[cursor.index];
    while (step) {
      if (isLive(step.el)) {
        const name = KIND_CLASS[step.kind];
        cursor.animation ??= step.el.getAnimations().find((item): item is CSSAnimation =>
          (item as CSSAnimation).animationName === name);
        // animationend / animationcancel が届く前でも次のステップへ進む（#230）。
        const state = cursor.animation?.playState;
        if (cursor.animation && state !== "finished" && state !== "idle") break;
      }
      cursor.animation = undefined;
      step = cursor.steps[++cursor.index];
    }
    if (!step) {
      shape.remove();
      outline?.remove();
      cursors.delete(cursor);
      return;
    }
    const timing = cursor.animation?.effect?.getComputedTiming();
    // backwards で待機中も progress は 0 になるので、開始時刻を別に見る。
    if (typeof timing?.localTime === "number" && timing.localTime >= (timing.delay ?? 0) && typeof timing.progress === "number") {
      paint(cursor, step, timing.progress);
    } else {
      shape.setAttribute("display", "none");
      outline?.setAttribute("display", "none");
    }
  }

  // 1 本のカーソルの更新が失敗しても、そのカーソルだけを外す（ほかの図表のカーソルを、まとめて消さない）。
  function updateSafely(cursor: Cursor): void {
    try {
      update(cursor);
    } catch {
      cursor.shape.remove();
      cursor.outline?.remove();
      cursors.delete(cursor);
    }
  }

  function tick(): void {
    frame = null;
    try {
      [...cursors].forEach(updateSafely);
      if (cursors.size > 0) frame = view.requestAnimationFrame(tick);
      else clear();
    } catch {
      clear();
    }
  }

  function track(steps: readonly Step[]): void {
    if (typeof Element.prototype.getAnimations !== "function") return;
    const shape = createSvgElementIn(doc, "path");
    shape.setAttribute("class", "pv-cursor");
    shape.setAttribute("d", "M0 0 3 19 7 13 12 20 15 18 10 11 17 11Z");
    shape.setAttribute("fill", "#222");
    shape.setAttribute("stroke", "#fff");
    shape.setAttribute("stroke-width", "1.5");
    shape.setAttribute("stroke-linejoin", "round");
    shape.setAttribute("display", "none");
    canvas ??= makeCanvas();
    let outline: SVGElement | null = null;
    if (steps[0]?.kind === "frame") {
      outline = createSvgElementIn(doc, "path");
      outline.setAttribute("class", "pv-table-outline");
      outline.setAttribute("fill", "none");
      // 色は、表のある場所の補足の色（モードと、生成物の指定で変わる）。
      outline.setAttribute("stroke", view.getComputedStyle(steps[0].el).getPropertyValue("--muted").trim() || "#666");
      outline.setAttribute("stroke-width", "1.5");
      outline.setAttribute("pathLength", "1");
      outline.setAttribute("stroke-dasharray", "1 1");
      outline.setAttribute("display", "none");
      canvas.prepend(outline);
    }
    canvas.append(shape);
    cursors.add({ steps, index: 0, animation: undefined, shape, outline });
    frame ??= view.requestAnimationFrame(tick);
  }

  return { track, clear };
}
