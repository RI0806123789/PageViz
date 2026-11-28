// 図表の描画アニメーションの「対象の収集」。生成された文書を走査し、描画の単位（図・表・文章のブロック）と、
// その中で順に出す要素（Step）を見つける。DOM を読むだけで、クラスの付与などの変更はしない（--pv-len を除く）。
// クラスの付与・観測・タイマーは draw.ts が行う。
//
// 単位:
//  - SVG の図: 描画される図形・文字（rect は棒かどうかを drawPlan.findBars で判定）
//  - 表: 行（と caption）
//  - 画像などのメディア: それ自身
//  - 文章のブロック: 子に別の単位になるもの（ブロック・図・表・画像）を持たない要素。背景・罫線のある入れ物は、先に現れる
import { type BarDirection, type Box, type StepKind, findBars } from "./drawPlan";
import {
  childrenOf,
  hasInlineStyle,
  localNameOf,
  nextElementOf,
  parentElementOf,
  queryAllOf,
  setStyleProperty,
  textOf,
} from "./natives";

export interface Step {
  el: Element;
  kind: StepKind;
}

export interface CollectContext {
  /** 要素の計算済みスタイル（view.getComputedStyle） */
  computed(el: Element): CSSStyleDeclaration;
  /** すでに対象にした単位の根。描画が済んで（クラスを外して）いても、やり直さない。 */
  known: Set<Element>;
  /**
   * 閉じた要素（後ろに別の要素が続く）。パーサはすでにその先へ進んでいるので、これ以上、子が増えない。
   * 逐次の表示で、追記のたびに、既処理の部分を再び走査（getComputedStyle の繰り返し）しないために使う。
   */
  complete: WeakSet<Element>;
  /** 単位を登録する（steps が空でも、根は known に入る）。 */
  addUnit(root: Element, steps: Step[]): void;
}

// 子孫の文章・図を数えない要素
const SKIP_TAGS = new Set(["script", "style", "template", "noscript", "br", "head", "link", "meta", "title", "base"]);
// 中身を分けず、まとめて 1 つの単位にする要素
const MEDIA_TAGS = new Set(["img", "canvas", "video", "picture", "iframe"]);
// SVG の中で、描画されない（定義だけの）コンテナ
const SVG_NON_RENDER = new Set(["defs", "marker", "clippath", "mask", "pattern", "symbol", "lineargradient", "radialgradient", "filter"]);
const SVG_SHAPES = "path,line,polyline,polygon,circle,ellipse,rect,text,image";

const ZERO_BOX: Box = { x: 0, y: 0, width: 0, height: 0 };

function insideNonRender(el: Element, svg: Element): boolean {
  for (let node = parentElementOf(el); node && node !== svg; node = parentElementOf(node)) {
    if (SVG_NON_RENDER.has(localNameOf(node))) return true;
  }
  return false;
}

function isGraphics(el: Element): el is SVGGraphicsElement {
  return typeof (el as Partial<SVGGraphicsElement>).getBBox === "function";
}

function isGeometry(el: Element): el is SVGGeometryElement {
  return typeof (el as Partial<SVGGeometryElement>).getTotalLength === "function";
}

function boxOf(el: Element): Box {
  if (!isGraphics(el)) return ZERO_BOX;
  try {
    const { x, y, width, height } = el.getBBox();
    return { x, y, width, height };
  } catch {
    return ZERO_BOX;
  }
}

function svgSteps(svg: Element, ctx: CollectContext): Step[] {
  const shapes = queryAllOf(svg, SVG_SHAPES).filter((el) => !insideNonRender(el, svg));
  const rects = shapes.filter((el) => localNameOf(el) === "rect");
  const bars = new Map<Element, BarDirection | null>();
  findBars(rects.map(boxOf)).forEach((direction, i) => bars.set(rects[i] as Element, direction));

  return shapes.map((el): Step => {
    const tag = localNameOf(el);
    if (tag === "rect") {
      const direction = bars.get(el);
      return { el, kind: direction === "up" ? "grow-y" : direction === "right" ? "grow-x" : "pop" };
    }
    if (tag === "text" || tag === "image") return { el, kind: "pop" };

    // 線だけで描かれた図形（塗りなし）は、線が引かれるように見せる。塗りのあるものは、現れる。
    const style = ctx.computed(el);
    const stroked = style.stroke !== "none" && parseFloat(style.strokeWidth) > 0;
    if (stroked && style.fill === "none" && isGeometry(el) && hasInlineStyle(el)) {
      try {
        const length = el.getTotalLength();
        if (Number.isFinite(length) && length > 0) {
          setStyleProperty(el, "--pv-len", String(Math.ceil(length) + 1));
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
  return ["top", "right", "bottom", "left"].some((side) => {
    const width = parseFloat(style.getPropertyValue(`border-${side}-width`));
    return width > 0 && style.getPropertyValue(`border-${side}-style`) !== "none";
  });
}

// 子として「別の単位になるもの」（ブロック・図・表・画像）を持つか。持たなければ、文章のブロック。
function hasBlockChild(el: Element, ctx: CollectContext): boolean {
  return childrenOf(el).some((child) => {
    const tag = localNameOf(child);
    if (SKIP_TAGS.has(tag)) return false;
    if (tag === "svg" || tag === "table" || MEDIA_TAGS.has(tag)) return true;
    const display = ctx.computed(child).display;
    return display !== "none" && !display.startsWith("inline");
  });
}

/** parent の子を順に収集する。後ろに別の要素が続く子は、閉じた要素として覚える（ctx.complete）。 */
export function collectChildren(parent: Element, ctx: CollectContext): void {
  for (const child of childrenOf(parent)) {
    collect(child, ctx);
    if (nextElementOf(child) !== null) ctx.complete.add(child);
  }
}

/** el を、描画の単位として収集する。すでに対象にした単位・閉じた要素は、やり直さない。 */
export function collect(el: Element, ctx: CollectContext): void {
  if (ctx.complete.has(el)) return;
  const tag = localNameOf(el);
  if (SKIP_TAGS.has(tag)) return;
  const already = ctx.known.has(el);

  if (tag === "svg") {
    if (!already) ctx.addUnit(el, svgSteps(el, ctx));
    return;
  }
  if (tag === "table") {
    if (already) return;
    const table = el as HTMLTableElement;
    const rows: Element[] = [...(table.caption ? [table.caption] : []), ...Array.from(table.rows)];
    ctx.addUnit(el, rows.map((row): Step => ({ el: row, kind: "pop" })));
    return;
  }
  if (MEDIA_TAGS.has(tag)) {
    if (!already) ctx.addUnit(el, [{ el, kind: "pop" }]);
    return;
  }

  const style = ctx.computed(el);
  if (style.display === "none") return;

  if (!hasBlockChild(el, ctx)) {
    // 文章のブロック（または、中身のない箱）。文字か、背景・罫線があるものだけを対象にする。
    if (!already && (textOf(el).trim() !== "" || hasBox(style))) ctx.addUnit(el, [{ el, kind: "pop" }]);
    return;
  }
  // 背景・罫線のある入れ物（カードなど）は、先に現れ、その中身が続く。
  if (!already && hasBox(style)) ctx.addUnit(el, [{ el, kind: "pop" }]);
  collectChildren(el, ctx);
}
