// 取り除き済みの複製 → 簡易 Markdown（#98。extract.ts から分けた）。
// 受け取るのは、visibility.ts の cleanClone が作った複製（PrunedClone）だけ。複製は文書に属さず、フォームも
// 取り除き済みなので、ふつうのプロパティ（tagName・getAttribute・childNodes など）を使ってよい。
import type { PrunedClone } from "./visibility";

const INLINE_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font",
  "i", "img", "ins", "del", "kbd", "label", "mark", "q", "s", "samp", "small",
  "span", "strong", "sub", "sup", "time", "u", "var", "wbr",
]);

export function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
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
      if (childTag !== "br" && childTag !== "wbr" && !INLINE_TAGS.has(childTag)) {
        out += ` ${extractInline(child)} `;
        continue;
      }
    }
    out += extractInline(child);
  }
  return out;
}

function walkChildren(parent: Element, out: string[], depth: number): void {
  let buffer = "";
  const flush = (): void => {
    const text = normalize(buffer);
    if (text) out.push(text);
    buffer = "";
  };

  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      buffer += child.textContent ?? "";
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "br") {
      buffer += " ";
    } else if (INLINE_TAGS.has(tag)) {
      buffer += extractInline(el);
    } else {
      flush();
      walkBlock(el, tag, out, depth);
    }
  }
  flush();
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
      let index = 1;
      for (const item of Array.from(el.children)) {
        if (item.tagName.toLowerCase() !== "li") continue;
        const lines: string[] = [];
        walkChildren(item, lines, depth + 1);
        // 先頭の、字下げのない行（段落）は、1 行にまとめる。入れ子のリストなど、そのほかの行は、そのまま続ける。
        let plainCount = 0;
        while (plainCount < lines.length && isPlainLine(lines[plainCount] as string)) plainCount += 1;
        const rest = lines.slice(plainCount);
        const first = plainCount > 0 ? lines.slice(0, plainCount).join(" ") : undefined;
        if (first === undefined) {
          if (rest.length === 0) continue;
          // 親 <li> に直接の本文がなく子リストだけがある場合（先頭が子リストのインデントで始まる場合）は二重に記号を付けない。
          if ((rest[0] as string).startsWith("  ")) {
            block.push(...rest);
            continue;
          }
        }
        const marker = tag === "ol" ? `${index}.` : "-";
        block.push(`${"  ".repeat(depth)}${marker} ${first ?? (rest.shift() as string)}`);
        block.push(...rest);
        index += 1;
      }
      if (block.length > 0) out.push(block.join("\n"));
      return;
    }
    case "table": {
      // 入れ子の表の行・セルを二重に拾わないよう、この表に直接属する行・セルだけを対象にする。
      // 1 つの表は、1 つのブロック（行を改行でつないだもの）にする（続く表と融合しない。#50）。
      const rowLines: string[] = [];
      const rows = Array.from(el.querySelectorAll("tr")).filter((row) => row.closest("table") === el);
      for (const row of rows) {
        const cells = Array.from(row.children)
          .filter((child) => {
            const cellTag = child.tagName.toLowerCase();
            return cellTag === "th" || cellTag === "td";
          })
          .map((cell) => normalize(extractInline(cell)).replace(/\|/g, "\\|"));
        if (cells.some((cell) => cell !== "")) rowLines.push(`| ${cells.join(" | ")} |`);
      }
      if (rowLines.length > 0) out.push(rowLines.join("\n"));
      return;
    }
    case "pre": {
      // 1 行目のインデントは保ったまま、前後の空行だけを除く。内部に ``` があればより長いフェンスで囲む。
      // 末尾の空白は trimEnd で除く（`\s+$` は、途中の長い空白で 2 乗の時間がかかる。#87）。
      const raw = (el.textContent ?? "").replace(/^\r?\n+/, "").trimEnd();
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

// 字下げがなく、ほかの構造（リスト・表・引用・コード）でもない行（段落の文章）か。
function isPlainLine(line: string): boolean {
  return !/^\s/.test(line) && !/^(- |\d+\. |\| |> |`{3})/.test(line) && !line.includes("\n");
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
