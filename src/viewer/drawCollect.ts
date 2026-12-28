// 図表の描画アニメーションの「対象の収集」。生成された文書を走査し、描画の単位（図・表・文章のブロック）と、
// その中で順に出す要素（Step）を見つける。DOM の変更はしない。
// クラスの付与・観測・タイマーは draw.ts が行う。
//
// 単位:
//  - SVG の図: 描画される図形・文字（rect は棒かどうかを drawPlan.findBars で判定）
//  - 表: 外枠、caption、行
//  - 画像などのメディア: それ自身
//  - 文章のブロック: 子に別の単位になるもの（ブロック・図・表・画像）を持たない要素。背景・罫線のある入れ物は、先に現れる
import { type BarDirection, type Box, type StepKind, type StepRole, findBars } from "./drawPlan";
import {
  attributeOf,
  childrenOf,
  hasClass,
  hasInlineStyle,
  localNameOf,
  nextElementOf,
  parentElementOf,
  queryAllOf,
  textOf,
} from "./natives";
import { accessorOf } from "./primordials";

export type Step =
  | { el: SVGGeometryElement; kind: "draw"; length: number }
  | { el: Element; kind: Exclude<StepKind, "draw"> };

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
const SVG_SHAPES = "path,line,polyline,polygon,circle,ellipse,rect,text,image,use,foreignObject";
// <li> の中にこれらがあるときだけ中身を個別にたどり、それ以外（.viz-steps > li 等のブロック見出しつき項目）は <li> 単位にまとめる
const LIST_NESTED_SELECTOR = ["ul", "ol", "svg", "table", ...MEDIA_TAGS].join(",");

const ZERO_BOX: Box = { x: 0, y: 0, width: 0, height: 0 };

function hiddenWithin(el: Element, root: Element, ctx: CollectContext): boolean {
  for (let node: Element | null = el; node && node !== root; node = parentElementOf(node)) {
    if (SVG_NON_RENDER.has(localNameOf(node)) || ctx.computed(node).display === "none") return true;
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
  const shapes = queryAllOf(svg, SVG_SHAPES).filter((el) => !hiddenWithin(el, svg, ctx));
  const rects = shapes.filter((el) => localNameOf(el) === "rect");
  const bars = new Map<Element, BarDirection | null>();
  findBars(rects.map(boxOf)).forEach((direction, i) => bars.set(rects[i] as Element, direction));

  return shapes.map((el): Step => {
    const tag = localNameOf(el);
    // 棒は、基線から伸びる。棒でない rect（箱・枠）は、ほかの図形と同じく、塗りと線で決める
    // （塗りのない枠線だけの箱は、線が引かれるように描く。塗りのある箱は、現れる）。
    const direction = tag === "rect" ? bars.get(el) : null;
    if (direction === "up") return { el, kind: "grow-y" };
    if (direction === "right") return { el, kind: "grow-x" };
    if (tag === "text" || tag === "image" || tag === "use" || tag === "foreignobject") return { el, kind: "sweep" };
    // 網点の面（扇形・円・面・太い円弧・塗った箱。kit.ts）は、点がふくらんで現れる（#206）。細い点線の囲みは除く。
    if (["viz-bar", "viz-ring", "viz-fill"].some((name) => hasClass(el, name))) return { el, kind: "swell" };
    // pathLength 属性を持つ図形は、getTotalLength() と長さの単位系が異なる（ドーナツグラフ等）ため、現れるだけにする。
    if (attributeOf(el, "pathLength") !== null) return { el, kind: "sweep" };

    // 線だけで描かれた図形（塗りなし）は、線が引かれるように見せる。塗りのあるものは、現れる。
    const style = ctx.computed(el);
    // ドーナツグラフなどの部分円弧（circle / ellipse に stroke-dasharray や stroke-dashoffset があるもの）は、
    // 全周長で上書きすると一旦 100% の円まで伸びて縮んでしまうため、現れるだけにする。
    if (tag === "circle" || tag === "ellipse") {
      const dash = style.strokeDasharray;
      const hasDash = (dash !== "" && dash !== "none") || attributeOf(el, "stroke-dasharray") !== null;
      const hasOffset =
        (parseFloat(style.strokeDashoffset) || 0) !== 0 || attributeOf(el, "stroke-dashoffset") !== null;
      if (hasDash || hasOffset) return { el, kind: "sweep" };
    }
    const stroked = style.stroke !== "none" && parseFloat(style.strokeWidth) > 0;
    // line は、塗りを持たない（fill を指定しなくても、計算値は黒になるが、塗られない）ので、塗りを見ない。
    const unfilled = tag === "line" || style.fill === "none";
    if (stroked && unfilled && isGeometry(el) && hasInlineStyle(el)) {
      try {
        const length = el.getTotalLength();
        if (Number.isFinite(length) && length > 0) {
          return { el, kind: "draw", length };
        }
      } catch {
        // 長さを測れない図形は、現れるだけにする。
      }
    }
    return { el, kind: "sweep" };
  });
}

// 点の印（折れ線の上の小さな丸など）とみなす大きさ（図の座標で、直径）の上限。
const MARKER_MAX = 16;
// カーソルで追わない、文字・画像の要素
const AUX_TAGS = new Set(["text", "image", "use", "foreignobject"]);
// 線として描かれたときに、主役の線（推移の線・矢印の線）とみなす要素。直線の line（軸など）は含めない。
const LEAD_TAGS = new Set(["polyline", "path"]);

// 小さな丸（点の印）か。大きさを測れれば、それで、測れなければ（jsdom など）属性の半径で判断する。
function isMarker(el: Element): boolean {
  const box = boxOf(el);
  if (box.width > 0 || box.height > 0) return Math.max(box.width, box.height) <= MARKER_MAX;
  const radii = ["r", "rx", "ry"].map((name) => parseFloat(attributeOf(el, name) ?? ""));
  const known = radii.filter((r) => Number.isFinite(r));
  return known.length > 0 && known.every((r) => r * 2 <= MARKER_MAX);
}

/**
 * SVG の図の中での、要素の役割（drawPlan.planSteps が、要素の多い図で使う。#82）。DOM を読むだけ。
 * 文字・目盛りの点線（viz-grid）・点の印は補助（"aux"）、塗りのない折れ線・曲線は主役の線（"lead"）、
 * それ以外は形（"shape"）。図の地（svg 自身の背景・枠）は形にする: pv-sweep の clip-path は子の要素まで隠すので、
 * 地を現している間に子の線を描くと、描いている線が見えない（地は、先に現し終えてから、子を描く）。
 * 図でない単位（表・文章のブロック）の要素は、すべて形（"shape"）。
 */
export function stepRole(step: Step, inSvg: boolean): StepRole {
  if (!inSvg) return "shape";
  const { el, kind } = step;
  const tag = localNameOf(el);
  if (AUX_TAGS.has(tag)) return "aux";
  if (hasClass(el, "viz-grid")) return "aux";
  if ((tag === "circle" || tag === "ellipse") && kind !== "draw" && isMarker(el)) return "aux";
  if (kind === "draw" && LEAD_TAGS.has(tag)) return "lead";
  return "shape";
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

const namespaceOf = accessorOf<string | null>(Element.prototype, "namespaceURI");

// MathML などの同名要素は、行を持つ表ではなく通常の入れ物としてたどる。
function collectionTag(el: Element): string {
  const tag = localNameOf(el);
  return tag === "table" && namespaceOf(el) !== "http://www.w3.org/1999/xhtml" ? "" : tag;
}

// それ自体が 1 つの単位になり、子要素へ降りない要素
const isAtomicTag = (tag: string): boolean => tag === "svg" || tag === "table" || MEDIA_TAGS.has(tag);

// 子として「別の単位になるもの」（ブロック・図・表・画像）を持つか。持たなければ、文章のブロック。
function hasBlockChild(el: Element, ctx: CollectContext): boolean {
  return childrenOf(el).some((child) => {
    const tag = collectionTag(child);
    if (SKIP_TAGS.has(tag)) return false;
    const display = ctx.computed(child).display;
    if (display === "none") return false;
    if (display === "contents") return hasBlockChild(child, ctx);
    return isAtomicTag(tag) || !display.startsWith("inline");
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
  const tag = collectionTag(el);
  if (SKIP_TAGS.has(tag)) return;
  const already = ctx.known.has(el);
  if (already && isAtomicTag(tag)) return;

  // 表示されない要素（display:none。裏のタブの図・スプライト・非表示メディアなど）は、
  // 画面に入らず描画の完了も来ない（html.pv-armed が外れなくなる）ため、対象にしない（#50・#115）。
  const style = ctx.computed(el);
  if (style.display === "none") return;
  // 自身に観測できるボックスがないため、子だけを対象にする（#231）。
  if (style.display === "contents") return collectChildren(el, ctx);

  if (tag === "svg") {
    // 背景・枠線のある図は、未開始時に面が露出しないよう、図自身も先頭に入れる（表と同じ）。
    const steps = svgSteps(el, ctx);
    ctx.addUnit(el, hasBox(style) ? [{ el, kind: "sweep" }, ...steps] : steps);
    return;
  }
  if (tag === "table") {
    const table = el as HTMLTableElement;
    const rows: Element[] = [...(table.caption ? [table.caption] : []), ...Array.from(table.rows)];
    const visible = rows.filter((row) => !hiddenWithin(row, table, ctx));
    ctx.addUnit(el, [{ el, kind: "frame" }, ...visible.map((row): Step => ({ el: row, kind: "sweep" }))]);
    return;
  }
  if (MEDIA_TAGS.has(tag)) {
    ctx.addUnit(el, [{ el, kind: "pop" }]);
    return;
  }

  if (tag === "li") {
    const hasMeaningfulContent = textOf(el).trim() !== "" || hasBox(style);
    // 番号丸・縦線・本文は li 単位で出し、入れ子のリストや図表があるときだけ子も調べる。
    if (!already && hasMeaningfulContent) ctx.addUnit(el, [{ el, kind: "pop" }]);
    if (queryAllOf(el, LIST_NESTED_SELECTOR).length > 0) collectChildren(el, ctx);
    return;
  }

  if (!hasBlockChild(el, ctx)) {
    // 文章のブロック（または、中身のない箱）。文字か、背景・罫線があるものだけを対象にする。
    if (!already && (textOf(el).trim() !== "" || hasBox(style))) ctx.addUnit(el, [{ el, kind: "pop" }]);
    return;
  }
  // 背景・罫線のある入れ物（カードなど）は、先に現れ、その中身が続く。数値タイルは、1 画面の図解では枠も背景も
  // 持たない（#202）が、同じ扱いにする（数値の下の説明だけが、描画の前から見えないように）。
  if (!already && (hasBox(style) || hasClass(el, "viz-tile"))) ctx.addUnit(el, [{ el, kind: "pop" }]);
  collectChildren(el, ctx);
}
