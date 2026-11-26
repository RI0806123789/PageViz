// 図表の描画アニメーション（viewer の中で動く）。
// 生成された HTML の見た目はそのままに、図・グラフ・表・文章のブロックを「描画前の状態」にして待ち、
// 合図（VIEWER_PLAY）が来たら、画面に入ったものから順に出していく。
//   線・矢印 = 引かれる / 箱・文字・表の行 = 現れる / 棒 = 基線から伸びる
// 動きの定義（CSS）はこちらで固定し、モデルには書かせない。JS・外部ライブラリ・ネットワークは使わない。
//
// 守ること（失敗しても、必ず完成形が見える）:
//  - 隠すのは、このスクリプトが動いた後に、クラスを付けて行う（CSS だけで最初から隠さない）。
//  - 合図が来ない・途中で例外・タブが裏でアニメーションが進まない、のいずれでも、
//    保険のタイマーが、隠した状態をすべて解いて完成形にする。
//  - 描画は、全体で DRAW_TOTAL_MAX_MS を超えて新しく始めない。超えた分は即表示する。
//
// 逐次の表示（streaming）では、文書が書きかけのまま、完結した単位ごとに追記される。そのたびに extend() で、
// 追加された部分だけを対象に、描画前の状態を作る（すでに対象にした要素は、描画の後でも、やり直さない）。
// 終わり（finish）までは、描画が済んでも、片付けない（後から単位が届くため）。
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS, VIEWER_PLAY_WAIT_MS } from "../shared/constants";
import { type Box, findBars, scheduleUnit, type BarDirection } from "./drawPlan";

type StepKind = "pop" | "draw" | "grow-y" | "grow-x";

interface Step {
  el: Element;
  kind: StepKind;
}

interface Unit {
  index: number;
  root: Element;
  steps: Step[];
}

export interface Drawing {
  /** 描画を始める（塗り替えが終わった合図）。 */
  play(): void;
  /** 逐次の表示で、文書に追記した後に呼ぶ。追加された部分を、描画の対象にする。 */
  extend(): void;
  /** 逐次の表示が終わった（これ以上、追記されない）。描画が済んだら、片付ける。 */
  finish(): void;
  /** 隠した状態をすべて解いて完成形にし、タイマーなどを片付ける。何度呼んでも安全。 */
  settle(): void;
}

const KIND_CLASS: Record<StepKind, string> = {
  pop: "pv-pop",
  draw: "pv-draw",
  "grow-y": "pv-grow-y",
  "grow-x": "pv-grow-x",
};
const ALL_CLASSES = ["pv-on", ...Object.values(KIND_CLASS)];

// 子孫の文章・図を数えない要素
const SKIP_TAGS = new Set(["script", "style", "template", "noscript", "br", "head", "link", "meta", "title", "base"]);
// 中身を分けず、まとめて 1 つの単位にする要素
const MEDIA_TAGS = new Set(["img", "canvas", "video", "picture", "iframe"]);
// SVG の中で、描画されない（定義だけの）コンテナ
const SVG_NON_RENDER = new Set(["defs", "marker", "clippath", "mask", "pattern", "symbol", "lineargradient", "radialgradient", "filter"]);
const SVG_SHAPES = "path,line,polyline,polygon,circle,ellipse,rect,text,image";

// 暴走を避ける上限（生成物は約 3 万字なので、通常はここに届かない）
const MAX_UNITS = 2_000;
const MAX_STEPS = 4_000;

// 緩急は「ぬるっと」（弾ませない）。PageViz 自身の切り替えと同じ。
const STYLE = `
:root { --pv-ease: cubic-bezier(0.45, 0, 0.2, 1); }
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
.pv-on.pv-pop { animation: pv-pop 420ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-draw { stroke-dasharray: var(--pv-len); animation: pv-draw 700ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-grow-y { transform-box: fill-box; transform-origin: 50% 100%; animation: pv-grow-y 650ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
.pv-on.pv-grow-x { transform-box: fill-box; transform-origin: 0 50%; animation: pv-grow-x 650ms var(--pv-ease) var(--pv-d, 0ms) backwards; }
`;

const ZERO_BOX: Box = { x: 0, y: 0, width: 0, height: 0 };

function insideNonRender(el: Element, svg: Element): boolean {
  for (let node = el.parentElement; node && node !== svg; node = node.parentElement) {
    if (SVG_NON_RENDER.has(node.localName.toLowerCase())) return true;
  }
  return false;
}

/**
 * 描画前の状態を作る。生成された HTML を書き込んだ直後に呼ぶ。
 * 失敗したら（例外・対象なし）、何も変えずに null を返す。
 */
export function startDrawing(doc: Document, options: { streaming?: boolean } = {}): Drawing | null {
  const view = doc.defaultView;
  const body = doc.body;
  const root = doc.documentElement;
  if (!view || !body) return null;

  const streaming = options.streaming === true;
  const live = new Set<Element>(); // まだ隠した状態（クラスつき）の要素
  const known = new Set<Element>(); // すでに対象にした単位の根（追記のたびに、やり直さないための目印）
  const units: Unit[] = [];
  const unitOfRoot = new Map<Element, Unit>();
  const pending: Unit[] = []; // 追加されたが、まだ観測を始めていない単位
  let stepCount = 0;
  let played = false;
  let settled = false;
  let ended = !streaming; // これ以上、追記されない（一括の表示では、最初から true）
  let playStart = 0;
  let cursor = 0;
  let observer: IntersectionObserver | null = null;
  let waitTimer: number | undefined;
  let endTimer: number | undefined;
  let styleEl: HTMLStyleElement | null = null;

  const computed = (el: Element): CSSStyleDeclaration => view.getComputedStyle(el);

  function addUnit(unitRoot: Element, steps: Step[]): void {
    known.add(unitRoot);
    if (steps.length === 0 || units.length >= MAX_UNITS || stepCount + steps.length > MAX_STEPS) return;
    const unit: Unit = { index: units.length, root: unitRoot, steps };
    units.push(unit);
    unitOfRoot.set(unitRoot, unit);
    stepCount += steps.length;
    steps.forEach((step) => {
      step.el.classList.add(KIND_CLASS[step.kind]);
      live.add(step.el);
    });
    pending.push(unit);
  }

  function cleanup(el: Element): void {
    el.classList.remove(...ALL_CLASSES);
    (el as HTMLElement).style.removeProperty("--pv-len");
    (el as HTMLElement).style.removeProperty("--pv-d");
  }

  // 1 つの要素を、作者の指定どおりの見た目に戻す。すべて戻ったら、全体を片付ける。
  function release(el: Element): void {
    if (!live.delete(el)) return;
    cleanup(el);
    if (live.size === 0 && ended) settle();
  }

  function settle(): void {
    if (settled) return;
    settled = true;
    window.clearTimeout(waitTimer);
    window.clearTimeout(endTimer);
    observer?.disconnect();
    doc.removeEventListener("animationend", onAnimationEnd, true);
    doc.removeEventListener("animationcancel", onAnimationEnd, true);
    root.classList.remove("pv-armed");
    live.forEach(cleanup);
    live.clear();
    styleEl?.remove();
  }

  function onAnimationEnd(event: Event): void {
    const target = event.target;
    if (target instanceof Element && target.classList.contains("pv-on")) release(target);
  }

  // ---------- 対象の収集（描画前の状態を作る） ----------

  function svgSteps(svg: SVGSVGElement): Step[] {
    const shapes = Array.from(svg.querySelectorAll(SVG_SHAPES)).filter((el) => !insideNonRender(el, svg));
    const rects = shapes.filter((el): el is SVGGraphicsElement => el.localName === "rect");
    const boxes = rects.map((rect): Box => {
      try {
        const { x, y, width, height } = rect.getBBox();
        return { x, y, width, height };
      } catch {
        return ZERO_BOX;
      }
    });
    const bars = new Map<Element, BarDirection | null>();
    findBars(boxes).forEach((direction, i) => bars.set(rects[i] as Element, direction));

    return shapes.map((el): Step => {
      const tag = el.localName;
      if (tag === "rect") {
        const direction = bars.get(el);
        return { el, kind: direction === "up" ? "grow-y" : direction === "right" ? "grow-x" : "pop" };
      }
      if (tag === "text" || tag === "image") return { el, kind: "pop" };

      // 線だけで描かれた図形（塗りなし）は、線が引かれるように見せる。塗りのあるものは、現れる。
      const style = computed(el);
      const stroked = style.stroke !== "none" && parseFloat(style.strokeWidth) > 0;
      if (stroked && style.fill === "none") {
        try {
          const length = (el as unknown as SVGGeometryElement).getTotalLength();
          if (Number.isFinite(length) && length > 0) {
            (el as SVGElement).style.setProperty("--pv-len", String(Math.ceil(length) + 1));
            return { el, kind: "draw" };
          }
        } catch {
          // 長さを測れない図形は、現れるだけにする。
        }
      }
      return { el, kind: "pop" };
    });
  }

  function hasBox(style: CSSStyleDeclaration): boolean {
    if (style.backgroundImage !== "none") return true;
    const bg = style.backgroundColor;
    if (bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return true;
    return ["Top", "Right", "Bottom", "Left"].some((side) => {
      const width = parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`));
      return width > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none";
    });
  }

  // 子として「別の単位になるもの」（ブロック・図・表・画像）を持つか。持たなければ、文章のブロック。
  function hasBlockChild(el: Element): boolean {
    return Array.from(el.children).some((child) => {
      const tag = child.localName.toLowerCase();
      if (SKIP_TAGS.has(tag)) return false;
      if (tag === "svg" || tag === "table" || MEDIA_TAGS.has(tag)) return true;
      const display = computed(child).display;
      return display !== "none" && !display.startsWith("inline");
    });
  }

  function collect(el: Element): void {
    const tag = el.localName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    // すでに対象にした単位は、描画で作業が済んで（クラスを外して）いても、やり直さない。
    const already = known.has(el);

    if (tag === "svg") {
      if (!already) addUnit(el, svgSteps(el as SVGSVGElement));
      return;
    }
    if (tag === "table") {
      if (already) return;
      const table = el as HTMLTableElement;
      const rows: Element[] = [...(table.caption ? [table.caption] : []), ...Array.from(table.rows)];
      addUnit(el, rows.map((row): Step => ({ el: row, kind: "pop" })));
      return;
    }
    if (MEDIA_TAGS.has(tag)) {
      if (!already) addUnit(el, [{ el, kind: "pop" }]);
      return;
    }

    const style = computed(el);
    if (style.display === "none") return;

    if (!hasBlockChild(el)) {
      // 文章のブロック（または、中身のない箱）。文字か、背景・罫線があるものだけを対象にする。
      if (!already && ((el.textContent ?? "").trim() !== "" || hasBox(style))) addUnit(el, [{ el, kind: "pop" }]);
      return;
    }
    // 背景・罫線のある入れ物（カードなど）は、先に現れ、その中身が続く。
    if (!already && hasBox(style)) addUnit(el, [{ el, kind: "pop" }]);
    Array.from(el.children).forEach(collect);
  }

  // ---------- 描画（合図の後） ----------

  function startUnit(unit: Unit): void {
    const now = performance.now() - playStart;
    const schedule = scheduleUnit(unit.steps.length, now, cursor, streaming ? "stream" : "page");
    if (schedule.start === null) {
      // 期限を過ぎた分は、アニメーションせず、すぐ完成形にする。
      unit.steps.forEach((step) => release(step.el));
      return;
    }
    cursor = schedule.next;
    const wait = Math.max(0, schedule.start - now);
    unit.steps.forEach((step, i) => {
      (step.el as HTMLElement).style.setProperty("--pv-d", `${Math.round(wait + i * schedule.gap)}ms`);
      step.el.classList.add("pv-on");
    });
  }

  // 期限を過ぎて始めた最後の単位も終わるまでの余裕を見て、残りを片付ける。
  // 逐次の表示では、追記が終わってから数える（生成が長くても、その間に片付けてしまわない）。
  function armEndTimer(): void {
    window.clearTimeout(endTimer);
    endTimer = window.setTimeout(settle, DRAW_TOTAL_MAX_MS + DRAW_UNIT_MAX_MS + 600);
  }

  // 画面に入った単位から描く。画面の外の図を先に描き終えない（長い記事向け）。
  function observePending(): void {
    const units = pending.splice(0);
    if (typeof IntersectionObserver !== "function") {
      units.forEach(startUnit);
      return;
    }
    observer ??= new IntersectionObserver((entries) => {
      entries
        .filter((entry) => entry.isIntersecting)
        .map((entry) => unitOfRoot.get(entry.target))
        .filter((unit): unit is Unit => unit !== undefined)
        .sort((a, b) => a.index - b.index) // 同時に入ったものは、文書の並び順に描く
        .forEach((unit) => {
          observer?.unobserve(unit.root);
          startUnit(unit);
        });
    });
    units.forEach((unit) => observer?.observe(unit.root));
  }

  function play(): void {
    if (played || settled) return;
    played = true;
    window.clearTimeout(waitTimer);
    playStart = performance.now();
    if (ended) armEndTimer();
    observePending();
  }

  function extend(): void {
    if (settled || !body) return;
    Array.from(body.children).forEach(collect);
    if (played) observePending(); // 合図の後に届いた単位は、すぐ観測する（合図の前なら、合図まで待つ）
  }

  function finish(): void {
    if (settled || ended) return;
    ended = true;
    if (played) armEndTimer();
    if (live.size === 0) settle();
  }

  // ---------- 準備 ----------
  try {
    Array.from(body.children).forEach(collect);
    // 一括の表示で、対象がなければ、何もしない。逐次の表示は、後から単位が届くので、対象がなくても始める。
    if (units.length === 0 && !streaming) {
      live.forEach(cleanup);
      return null;
    }
    styleEl = doc.createElement("style");
    styleEl.textContent = STYLE;
    (doc.head ?? root).append(styleEl);
    doc.addEventListener("animationend", onAnimationEnd, true);
    doc.addEventListener("animationcancel", onAnimationEnd, true);
    root.classList.add("pv-armed");
    // 保険: 合図が来なければ（タブが裏にあるなど）、自分で完成形にする。
    waitTimer = window.setTimeout(settle, VIEWER_PLAY_WAIT_MS);
  } catch {
    settle();
    return null;
  }

  return { play, settle, extend, finish };
}
