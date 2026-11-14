// ページ本文の抽出。ナビゲーションや広告などの定型要素は可能な範囲で除き、
// 見出し・リスト・表の構造を簡易 Markdown 風のテキストとして残す。
import { MAX_PAGE_CHARS } from "../shared/constants";
import type { ExtractedPage } from "../shared/messages";

// 本文として不要な要素。複製した DOM から取り除く。
const NOISE_SELECTOR = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "form",
  "button",
  "select",
  "input",
  "textarea",
  "dialog",
  "nav",
  "aside",
  "footer",
  "[hidden]",
  "[aria-hidden='true']",
  "[role='navigation']",
  "[role='banner']",
  "[role='complementary']",
  "[role='contentinfo']",
  ".ad",
  ".ads",
  ".adsbygoogle",
  "[class*='advert']",
  "[id*='advert']",
  "[class*='sponsor']",
  "[class*='cookie']",
  "[id*='cookie']",
  "[class*='breadcrumb']",
].join(",");

const INLINE_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font",
  "i", "img", "ins", "del", "kbd", "label", "mark", "q", "s", "samp", "small",
  "span", "strong", "sub", "sup", "time", "u", "var", "wbr",
]);

const MIN_ROOT_CHARS = 200;

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function inlineText(el: Element): string {
  if (el.tagName.toLowerCase() === "img") {
    const alt = normalize(el.getAttribute("alt") ?? "");
    return alt ? ` [画像: ${alt}] ` : "";
  }
  return el.textContent ?? "";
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
      buffer += inlineText(el);
    } else {
      flush();
      walkBlock(el, tag, out, depth);
    }
  }
  flush();
}

function walkBlock(el: Element, tag: string, out: string[], depth: number): void {
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    const text = normalize(el.textContent ?? "");
    if (text) out.push(`${"#".repeat(Number(heading[1]))} ${text}`);
    return;
  }

  switch (tag) {
    case "ul":
    case "ol": {
      let index = 1;
      for (const item of Array.from(el.children)) {
        if (item.tagName.toLowerCase() !== "li") continue;
        const lines: string[] = [];
        walkChildren(item, lines, depth + 1);
        const [first, ...rest] = lines;
        if (first === undefined) continue;
        const marker = tag === "ol" ? `${index}.` : "-";
        out.push(`${"  ".repeat(depth)}${marker} ${first}`);
        out.push(...rest);
        index += 1;
      }
      return;
    }
    case "table": {
      for (const row of Array.from(el.querySelectorAll("tr"))) {
        const cells = Array.from(row.querySelectorAll("th,td")).map((cell) =>
          normalize(cell.textContent ?? ""),
        );
        if (cells.some((cell) => cell !== "")) out.push(`| ${cells.join(" | ")} |`);
      }
      return;
    }
    case "pre": {
      const code = (el.textContent ?? "").trim();
      if (code) out.push(`\`\`\`\n${code}\n\`\`\``);
      return;
    }
    case "blockquote": {
      const lines: string[] = [];
      walkChildren(el, lines, depth);
      out.push(...lines.map((line) => `> ${line}`));
      return;
    }
    case "hr":
      return;
    default:
      walkChildren(el, out, depth);
  }
}

// リストや表の行は詰めて、段落同士は空行で区切る。
const TIGHT_LINE = /^\s*(- |\d+\. |\| |> )/;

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

function pickRoot(doc: Document): Element {
  const candidates = ["main", "[role='main']", "article"];
  for (const selector of candidates) {
    const el = doc.querySelector(selector);
    if (el && (el.textContent ?? "").trim().length >= MIN_ROOT_CHARS) return el;
  }
  return doc.body;
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = text.slice(0, maxChars);
  const lastBreak = cut.lastIndexOf("\n\n");
  // 段落の切れ目が十分手前にあれば、そこで切る。
  const end = lastBreak > maxChars * 0.8 ? lastBreak : maxChars;
  return { text: cut.slice(0, end).trimEnd(), truncated: true };
}

export function extractPage(doc: Document, maxChars: number = MAX_PAGE_CHARS): ExtractedPage {
  const clone = pickRoot(doc).cloneNode(true) as Element;

  clone.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());
  // header は記事の見出しを含むことがあるため、記事の外にあるものだけ除く。
  clone.querySelectorAll("header").forEach((el) => {
    if (!el.closest("article")) el.remove();
  });

  const blocks: string[] = [];
  walkChildren(clone, blocks, 0);
  const { text, truncated } = truncate(joinBlocks(blocks), maxChars);

  const h1 = normalize(doc.querySelector("h1")?.textContent ?? "");
  return {
    title: normalize(doc.title) || h1,
    url: doc.location?.href ?? "",
    text,
    truncated,
  };
}
