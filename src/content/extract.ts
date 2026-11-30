// ページ本文の抽出。ナビゲーションや広告などの定型要素は可能な範囲で除き、
// 見出し・リスト・表の構造を簡易 Markdown 風のテキストとして残す。
import { MAX_PAGE_CHARS } from "../shared/constants";
import type { ExtractedPage } from "../shared/messages";
import { sanitizeTitle, sanitizeUrl } from "../shared/pageMeta";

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

// インラインの style が、要素と子孫のすべてを隠す指定（子孫が上書きできない）。
const SUBTREE_HIDDEN_STYLE_PATTERN = /(?:^|;)\s*(?:display\s*:\s*none|content-visibility\s*:\s*hidden)\b/i;
// 上に加えて、visibility（継承するが、子孫が visibility:visible で上書きできる）。画面を持たない文書でだけ使う。
const HIDDEN_STYLE_PATTERN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\b/i;

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// インラインの style で隠されているか。画面を持つ文書では、visibility を、ここでは見ない（子孫が上書きして見える
// ことがある。<div style="visibility:hidden"><p style="visibility:visible">…</p></div> の p を、親ごと消さない。
// visibility は、計算済みのスタイルで、要素ごとに判断する。#50）。
function isHiddenByInlineStyle(el: Element): boolean {
  const style = el.getAttribute("style");
  if (style === null) return false;
  const pattern = el.ownerDocument.defaultView ? SUBTREE_HIDDEN_STYLE_PATTERN : HIDDEN_STYLE_PATTERN;
  return pattern.test(style);
}

// --- CSS（スタイルシート・継承を含む、計算済みのスタイル）で、利用者には見えない要素・文字 ---
// インラインの style だけでは、<style>・外部のスタイルシートで隠された文字（プロンプトインジェクションの定番）を、取り除けない。
// 計算済みのスタイルは、複製（文書に属さない）では取れないので、生きた DOM と複製を、同じ形のまま並べてたどる。
// 元のページには、何も書き込まない（読むだけ）。

// 計算済みのスタイル。文書が画面を持たない（DOMParser で作った文書など）ときは、null。
function computedStyleOf(el: Element): CSSStyleDeclaration | null {
  const view = el.ownerDocument.defaultView;
  return view ? view.getComputedStyle(el) : null;
}

// 要素と、その子孫のすべてが、描かれない: 箱がない（display:none）・透明（opacity:0。子孫は上書きできない）・描画の省略。
function hidesSubtree(style: CSSStyleDeclaration): boolean {
  if (style.display === "none" || style.contentVisibility === "hidden") return true;
  return style.opacity !== "" && Number(style.opacity) === 0;
}

// 要素の「直接の文字」が、描かれない: 見えない（visibility は継承するが、子孫が上書きできる）・文字の大きさが 0。
// 子孫は、それぞれのスタイルで、別に判断する。
function hidesOwnText(style: CSSStyleDeclaration): boolean {
  if (style.visibility === "hidden" || style.visibility === "collapse") return true;
  return style.fontSize !== "" && parseFloat(style.fontSize) === 0;
}

// 祖先を含めて、箱がない（display:none の中にある）か。ルートの判定に使う。
function hasNoBox(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = computedStyleOf(node);
    if (style && style.display === "none") return true;
  }
  return false;
}

// live（生きた DOM の要素）と clone（その複製）の、子を並べてたどり、見えないものを clone から取り除く。
// 不要要素（NOISE_SELECTOR）の中は、後で、まとめて取り除くので、調べない（速度のため）。
function pruneHidden(live: Element, clone: Element): void {
  const liveNodes = Array.from(live.childNodes);
  const cloneNodes = Array.from(clone.childNodes);
  if (liveNodes.length !== cloneNodes.length) {
    // 並びが合わない（カスタム要素のコンストラクタが、複製の子を変えた、など）。対応づけられないので、
    // 見えない文字を残さないよう、この要素の中身は、捨てる。
    clone.replaceChildren();
    return;
  }
  const ownStyle = computedStyleOf(live);
  const ownTextHidden = ownStyle !== null && hidesOwnText(ownStyle);

  liveNodes.forEach((liveNode, index) => {
    const cloneNode = cloneNodes[index];
    if (!cloneNode) return;
    if (liveNode.nodeType === Node.TEXT_NODE) {
      if (ownTextHidden) cloneNode.parentNode?.removeChild(cloneNode);
      return;
    }
    if (liveNode.nodeType !== Node.ELEMENT_NODE) return;

    const el = liveNode as Element;
    if (el.matches(NOISE_SELECTOR)) return;
    const style = computedStyleOf(el);
    if (style && hidesSubtree(style)) {
      cloneNode.parentNode?.removeChild(cloneNode);
      return;
    }
    pruneHidden(el, cloneNode as Element);
  });
}

// この要素（のルート）が、利用者に見えるか。インラインの style（画面を持たない文書でも判断できる）と、計算済みのスタイル。
function isRootHidden(el: Element): boolean {
  if (isHiddenByInlineStyle(el) || hasNoBox(el)) return true;
  const style = computedStyleOf(el);
  return style !== null && hidesSubtree(style);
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
      const raw = (el.textContent ?? "").replace(/^\r?\n+|\s+$/g, "");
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

// 要素の複製から不要要素・非表示要素を取り除く。ルート自身が非表示・不要要素なら null。
function cleanClone(root: Element, insideArticle = false): Element | null {
  if (root.matches(NOISE_SELECTOR) || isRootHidden(root)) return null;
  const clone = root.cloneNode(true) as Element;

  // CSS で見えない要素・文字を、先に取り除く（生きた DOM と対応づけられる、複製したままの形のうちに）。
  pruneHidden(root, clone);
  clone.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());
  // 計算済みのスタイルが使えない文書（画面を持たない）や、インラインの指定の取りこぼしへの、備え。
  clone.querySelectorAll("[style]").forEach((el) => {
    if (isHiddenByInlineStyle(el)) el.remove();
  });
  // header は記事の見出しを含むことがあるため、記事の外にあるものだけ除く。
  const rootIsArticle = insideArticle || clone.tagName.toLowerCase() === "article";
  clone.querySelectorAll("header").forEach((el) => {
    if (!rootIsArticle && !el.closest("article")) el.remove();
  });
  return clone;
}

function pickCleanedRoot(doc: Document): Element | null {
  for (const selector of ["main", "[role='main']"]) {
    for (const candidate of Array.from(doc.querySelectorAll(selector))) {
      const cleaned = cleanClone(candidate, Boolean(candidate.closest("article")));
      if (cleaned && normalize(cleaned.textContent ?? "").length >= MIN_ROOT_CHARS) {
        return cleaned;
      }
    }
  }

  // <main> がないページでは、トップレベルの <article>（複数並ぶ場合も含む）を集める。
  const topArticles = Array.from(doc.querySelectorAll("article")).filter(
    (el) => !el.parentElement?.closest("article"),
  );
  if (topArticles.length > 0) {
    const cleanedArticles = topArticles
      .map((article) => cleanClone(article, true))
      .filter((el): el is Element => el !== null);
    const totalChars = cleanedArticles.reduce((sum, el) => sum + normalize(el.textContent ?? "").length, 0);
    if (totalChars >= MIN_ROOT_CHARS) {
      if (cleanedArticles.length === 1) return cleanedArticles[0]!;
      const wrapper = doc.createElement("div");
      wrapper.append(...cleanedArticles);
      return wrapper;
    }
  }

  const fallback = doc.body ?? doc.documentElement;
  if (!fallback) return null;
  return cleanClone(fallback);
}

// サロゲートペアを途中で切断しないスライス。
function safeSlice(text: string, end: number): string {
  if (end <= 0) return "";
  if (end >= text.length) return text;
  const last = text.charCodeAt(end - 1);
  const safeEnd = last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
  return text.slice(0, safeEnd);
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: "", truncated: text.length > 0 };
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = safeSlice(text, maxChars);
  const lastBreak = cut.lastIndexOf("\n\n");
  // 段落の切れ目が十分手前にあれば、そこで切る。
  const end = lastBreak > maxChars * 0.8 ? lastBreak : cut.length;
  return { text: safeSlice(cut, end).trimEnd(), truncated: true };
}

export function extractPage(doc: Document, maxChars: number = MAX_PAGE_CHARS): ExtractedPage {
  const root = pickCleanedRoot(doc);
  const blocks: string[] = [];
  if (root) {
    walkChildren(root, blocks, 0);
  }
  const { text, truncated } = truncate(joinBlocks(blocks), maxChars);

  // 最初の <h1> が不要要素の中・非表示なら、次の（見える）<h1> を使う（#50）。
  const visibleH1 = Array.from(doc.querySelectorAll("h1")).find((h) => !h.closest(NOISE_SELECTOR) && !isRootHidden(h));
  const h1 = visibleH1 ? normalize(extractInline(visibleH1)) : "";
  return {
    // タイトルと URL は、そのまま Gemini へ送られる。ここで整形する（URL の認証情報・フラグメントを除く。長さの上限）。
    title: sanitizeTitle(normalize(doc.title) || h1),
    url: sanitizeUrl(doc.location?.href ?? ""),
    text,
    truncated,
  };
}
