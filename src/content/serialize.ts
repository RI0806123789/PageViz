// 取り除き済みの複製 → 簡易 Markdown（#98。extract.ts から分けた）。
// 受け取るのは、visibility.ts の cleanClone が作った複製（PrunedClone）だけ。複製は文書に属さず、フォームも
// 取り除き済みなので、ふつうのプロパティ（tagName・getAttribute・childNodes など）を使ってよい。
import { MAX_PAGE_CHARS } from "../shared/constants";
import { isListLine, looksLikeStructure, startsWithHeading } from "../shared/markdownMarkers";
import type { PrunedClone } from "./visibility";

const INLINE_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font",
  "i", "img", "ins", "del", "kbd", "label", "mark", "q", "s", "samp", "small",
  "span", "strike", "strong", "sub", "sup", "time", "u", "var", "wbr",
  "ruby", "rb", "output", "big", "tt", "acronym", "nobr", "picture",
]);

// 意味を持つ印を付ける要素。印がないと、前後の数字とつながって、値が変わる。上付き（指数・脚注番号のどちらもある
// ので、指数とは決めつけない）は <sup>…</sup> で範囲を残す（#322）。取り消し線（訂正前の値）は ~~…~~ にし、後ろに
// 空白を足して、続く新しい値と分ける（#323）。
const STRUCK: readonly [string, string] = ["~~", "~~ "];
const MARKS = new Map<string, readonly [string, string]>([
  ["sup", ["<sup>", "</sup>"]],
  ["del", STRUCK],
  ["s", STRUCK],
  ["strike", STRUCK],
]);

// 要素の文字を、印で囲む。前後の空白は、印の外に残す。文字がなければ、何も付けない。
function withMark(tag: string, text: string): string {
  const mark = MARKS.get(tag);
  const inner = mark ? text.trim() : "";
  if (!mark || !inner) return text;
  const lead = /^\s/.test(text) ? " " : "";
  const tail = /\s$/.test(text) ? " " : "";
  return `${lead}${mark[0]}${inner}${mark[1]}${tail}`;
}

function isInline(el: Element, tag: string): boolean {
  if (!tag.includes("-")) return INLINE_TAGS.has(tag);
  const display = el instanceof HTMLElement ? el.style.display : "";
  return !display || display === "contents" || display.startsWith("inline");
}

export function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// 段落などの文字を 1 行として出すときは、必ずここを通す。インラインのコード例（```html・# echo など）の先頭の記号を、
// 本物の見出し・フェンス・表・リストと区別するため、\ を前置する（文字そのものは残す。#305）。
function textLine(text: string): string {
  return looksLikeStructure(text) ? `\\${text}` : text;
}

// 見出し・表セル・インライン要素の中を再帰的にたどり、<br> の空白化と <img alt> の抽出を行う。
function extractInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return " ";
  if (tag === "wbr") return "";
  if (tag === "img") {
    const alt = normalize(el.getAttribute("alt") ?? "");
    return alt ? ` [画像: ${alt}] ` : "";
  }

  let out = "";
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const childTag = (child as Element).tagName.toLowerCase();
      if (childTag !== "br" && !isInline(child as Element, childTag)) {
        out += ` ${extractInline(child)} `;
        continue;
      }
    }
    out += extractInline(child);
  }
  return withMark(tag, out);
}

// 中にブロックがないか（印で囲む要素の中にブロックがあるときは、囲まずに、ブロックとして書き出す）。
function isInlineOnly(el: Element): boolean {
  return Array.from(el.querySelectorAll("*")).every((child) => {
    const tag = child.tagName.toLowerCase();
    return tag === "br" || isInline(child, tag);
  });
}

function walkChildren(parent: Element, out: string[], depth: number): void {
  let buffer = "";
  const flush = (): void => {
    const text = normalize(buffer);
    if (text) out.push(textLine(text));
    buffer = "";
  };

  // インラインの入れ子は同じバッファに書き、実際にブロックに出会った所でだけ区切る。
  function visit(child: Node): void {
    if (child.nodeType === Node.TEXT_NODE) {
      buffer += child.textContent ?? "";
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;

    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "br" || tag === "img" || tag === "wbr" || (MARKS.has(tag) && isInlineOnly(el))) {
      buffer += extractInline(el);
    } else if (isInline(el, tag)) {
      el.childNodes.forEach(visit);
    } else {
      flush();
      walkBlock(el, tag, out, depth);
    }
  }
  parent.childNodes.forEach(visit);
  flush();
}

function preText(el: Element): string {
  const parts: string[] = [];
  function boundary(): void {
    if (parts.length && !parts.at(-1)?.endsWith("\n")) parts.push("\n");
  }
  function visit(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) parts.push(node.textContent);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toLowerCase();
    if (tag === "br") {
      parts.push("\n");
      return;
    }
    const line = tag === "div" || tag === "li" || tag === "p";
    if (line) boundary();
    node.childNodes.forEach(visit);
    if (line) boundary();
  }
  el.childNodes.forEach(visit);
  return parts.join("");
}

function listNumber(value: string | null, fallback: number): number {
  if (!value || !/^[+-]?\d+$/.test(value.trim())) return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

// 次の行にも続くセルだけを列ごとに保持する。行グループの境界で rowspan="0" も終わる。
function tableRows(table: HTMLTableElement): string {
  const spans = new Map<number, { text: string; end: number }>();
  let group: Element | null = null;
  const lines: string[] = [];
  let remaining = MAX_PAGE_CHARS + 1;
  for (const [index, row] of Array.from(table.rows).entries()) {
    if (group !== row.parentElement) {
      group = row.parentElement;
      spans.clear();
    }
    const cells: string[] = [];
    for (const [column, span] of spans) {
      cells[column] = span.text;
      if (index >= span.end) spans.delete(column);
    }
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      const text = normalize(extractInline(cell)).replace(/\|/g, "\\|");
      const end = cell.rowSpan === 0 ? Infinity : index + cell.rowSpan - 1;
      // DOM の colSpan は 1〜1000。1 行で本文上限を超える列数も展開しない。
      for (let offset = 0; offset < cell.colSpan; offset += 1) {
        while (cells[column] !== undefined) column += 1;
        cells[column] = text;
        if (end > index) spans.set(column, { text, end });
        column += 1;
      }
      if (column * 3 > MAX_PAGE_CHARS) break;
    }
    if (!cells.some(Boolean)) continue;
    // 行の区切りは次の行があるときだけ数え、上限ちょうどの後に続く行を検出する。
    if (lines.length) remaining -= 1;
    // 長い文字を結合幅の分だけ複製する前に、切り詰めの判定に必要な長さで止める。
    let line = "|";
    for (const value of cells) {
      line += ` ${value ?? ""} |`;
      if (line.length >= remaining) break;
    }
    lines.push(line.slice(0, remaining));
    remaining -= line.length;
    if (remaining <= 0) break;
  }
  return lines.join("\n");
}

function codeFenceFor(code: string): string {
  let maxRun = 0;
  for (const match of code.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

function walkBlock(el: Element, tag: string, out: string[], depth: number): void {
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    const text = normalize(extractInline(el));
    if (text) out.push(`${"#".repeat(Number(heading[1]))} ${text}`);
    return;
  }

  switch (tag) {
    case "ul":
    case "ol": {
      // 1 つのリストは、1 つのブロック（改行でつないだ行）にする。ブロックの境界が、リストの境界になるので、続く
      // リスト（<ul> のあとの <ol> など）と融合しない。複数の段落を持つ <li> も、1 項目 = 1 行（+ 入れ子のリスト）にする
      // （段落ごとに空行を入れると、項目の数だけ別のリストに数えられた。#50）。
      const block: string[] = [];
      const items = Array.from(el.children).filter((item) => item.tagName.toLowerCase() === "li");
      const reversed = el.hasAttribute("reversed");
      let index = listNumber(el.getAttribute("start"), reversed ? items.length : 1);
      for (const item of items) {
        index = listNumber(item.getAttribute("value"), index);
        const marker = tag === "ol" ? `${index}.` : "-";
        index += reversed ? -1 : 1;
        const lines: string[] = [];
        walkChildren(item, lines, depth + 1);
        // 先頭の、字下げのない行（段落）は、1 行にまとめる。入れ子のリストなど、そのほかの行は、そのまま続ける。
        let plainCount = 0;
        while (plainCount < lines.length && isPlainLine(lines[plainCount] as string)) plainCount += 1;
        const rest = lines.slice(plainCount);
        const first = plainCount > 0 ? lines.slice(0, plainCount).join(" ") : undefined;
        // コードフェンス・表・子リストの先頭にリスト記号を付けると、構造の判定が崩れる。
        const prefix = "  ".repeat(depth) + marker;
        if (first !== undefined) block.push(`${prefix} ${first}`);
        else if (rest[0] && !rest[0].startsWith("  ")) block.push(prefix);
        // 見出しと続きの段落は、同じ項目に属する行として字下げする。
        for (const line of rest) {
          const continuation = isPlainLine(line) || startsWithHeading(line);
          block.push(continuation ? "  ".repeat(depth + 1) + line : line);
        }
      }
      if (block.length > 0) out.push(block.join("\n"));
      return;
    }
    case "table": {
      if (!(el instanceof HTMLTableElement)) {
        walkChildren(el, out, depth);
        return;
      }
      const caption = el.caption && normalize(extractInline(el.caption));
      if (caption) out.push(textLine(caption));
      const rows = tableRows(el);
      if (rows) out.push(rows);
      return;
    }
    case "pre": {
      // 1 行目のインデントは保ったまま、前後の空行だけを除く。内部に ``` があればより長いフェンスで囲む。
      // 末尾の空白は trimEnd で除く（`\s+$` は、途中の長い空白で 2 乗の時間がかかる。#87）。
      const raw = preText(el).replace(/^(?:\r?\n)+/, "").trimEnd();
      if (raw.trim()) {
        const fence = codeFenceFor(raw);
        out.push(`${fence}\n${raw}\n${fence}`);
      }
      return;
    }
    case "blockquote": {
      const lines: string[] = [];
      walkChildren(el, lines, depth);
      // リスト・表は、複数行の 1 ブロックなので、行ごとに分けて、すべての行に引用の記号を付ける。
      out.push(...lines.flatMap((line) => line.split("\n")).map((line) => `> ${line}`));
      return;
    }
    case "hr":
      return;
    default:
      walkChildren(el, out, depth);
  }
}

// 字下げがなく、ほかの構造（見出し・リスト・表・引用・コード）でもない行（段落の文章）か。
// 表と引用は、ここで書き出した形（記号 + 空白）だけを見る。
function isPlainLine(line: string): boolean {
  if (/^\s/.test(line) || line.includes("\n")) return false;
  if (startsWithHeading(line) || isListLine(line)) return false;
  return !line.startsWith("| ") && !line.startsWith("> ") && !line.startsWith("```");
}

// 引用の行は詰めて、ほかのブロック（段落・リスト・表。リストと表は、1 つで 1 ブロック）は空行で区切る。
const TIGHT_LINE = /^> /;

function joinBlocks(blocks: string[]): string {
  let result = "";
  blocks.forEach((block, index) => {
    if (index === 0) {
      result = block;
      return;
    }
    const previous = blocks[index - 1] ?? "";
    result += TIGHT_LINE.test(block) && TIGHT_LINE.test(previous) ? "\n" : "\n\n";
    result += block;
  });
  return result;
}

/** 本文（ブロックの並び）を、Markdown 風のテキストにする。 */
export function serializeBlocks(root: PrunedClone): string {
  const blocks: string[] = [];
  walkChildren(root, blocks, 0);
  return joinBlocks(blocks);
}

/** 見出しなどのインラインの文字（空白を詰めたもの）。 */
export function inlineText(el: PrunedClone): string {
  return normalize(extractInline(el));
}
