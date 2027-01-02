// ページ本文の抽出。ナビゲーションや広告などの定型要素は可能な範囲で除き、
// 見出し・リスト・表の構造を簡易 Markdown 風のテキストとして残す。
// 全体の流れ（本文の根の選び方・切り詰め）だけを持つ。見えない要素の刈り取りは visibility.ts、
// Markdown への書き出しは serialize.ts（#98）。
import { MAX_PAGE_CHARS } from "../shared/constants";
import type { ExtractedPage } from "../shared/messages";
import { sanitizeTitle, sanitizeUrlForPrompt } from "../shared/pageMeta";
import { sliceSafe } from "../shared/text";
import { docBody, docRoot, docTitle, elClosest, parentElementOf, queryAllIn } from "./dom";
import { inlineText, normalize, serializeBlocks } from "./serialize";
import { HEADING_NOISE_SELECTOR, type PrunedClone, cleanClone, combinePruned, isEditable } from "./visibility";

// ホストページは、名前つきの要素で、文書とフォームの組み込みのプロパティを覆い隠せる（DOM Clobbering。#46）。
// 文書と、フォームでありうる要素（生きた DOM の要素・祖先・ルートの候補）には、./dom の関数を使うこと
// （<form><button name="remove"> の form.remove()、<form><input name="matches"> の form.matches() は、TypeError になる）。
// 複製（clone）からは、フォームを不要要素として取り除いた後に、ふつうのプロパティを使う（serialize.ts）。

const MIN_ROOT_CHARS = 200;

function pickCleanedRoot(doc: Document): PrunedClone | null {
  // 1 つの要素の複製と走査は、1 回だけにする（#320）。<main role="main"> は 2 つの検索条件に、<article role="main"> と
  // <body role="main"> は後の候補にも当たる。文字数が足りずに次へ進むと、同じ結果を作り直していた。
  const cleanedOf = new Map<Element, PrunedClone | null>();
  const clean = (el: Element, insideArticle: boolean): PrunedClone | null => {
    let cleaned = cleanedOf.get(el);
    if (cleaned === undefined) {
      cleaned = cleanClone(el, insideArticle);
      cleanedOf.set(el, cleaned);
    }
    return cleaned;
  };

  for (const selector of ["main", "[role='main']"]) {
    for (const candidate of queryAllIn(doc, selector)) {
      const cleaned = clean(candidate, Boolean(elClosest(candidate, "article")));
      if (cleaned && normalize(cleaned.textContent ?? "").length >= MIN_ROOT_CHARS) {
        return cleaned;
      }
    }
  }

  // <main> がないページでは、トップレベルの <article>（複数並ぶ場合も含む）を集める。
  const topArticles = queryAllIn(doc, "article").filter((el) => {
    const parent = parentElementOf(el);
    return !parent || !elClosest(parent, "article");
  });
  if (topArticles.length > 0) {
    const cleanedArticles = topArticles
      .map((article) => clean(article, true))
      .filter((el): el is PrunedClone => el !== null);
    const totalChars = cleanedArticles.reduce((sum, el) => sum + normalize(el.textContent ?? "").length, 0);
    if (totalChars >= MIN_ROOT_CHARS) {
      if (cleanedArticles.length === 1) return cleanedArticles[0]!;
      return combinePruned(doc, cleanedArticles);
    }
  }

  const fallback = docBody(doc) ?? docRoot(doc);
  if (!fallback) return null;
  return clean(fallback, false);
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: "", truncated: text.length > 0 };
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = sliceSafe(text, maxChars);
  const lastBreak = cut.lastIndexOf("\n\n");
  // 段落の切れ目が十分手前にあれば、そこで切る。
  const end = lastBreak > maxChars * 0.8 ? lastBreak : cut.length;
  return { text: sliceSafe(cut, end).trimEnd(), truncated: true };
}

// <title> が空のときの、タイトルの代わり: 最初の見える <h1> の文字（#50）。
// 生きた DOM の <h1> は読まず、不要要素・非表示の要素を取り除いた複製から作る（DOM Clobbering と、非表示の文字の混入を避ける。#92）。
// 不要要素の中・非表示の <h1> と、取り除いた後に文字が残らない <h1> は飛ばして、次の <h1> を使う。
function headingTitle(doc: Document, root: PrunedClone | null): string {
  // 本文に残った見出しは、フォームの内外を問わず文書順で扱う。
  for (const heading of root?.querySelectorAll<PrunedClone>("h1") ?? []) {
    const text = inlineText(heading);
    if (text) return text;
  }
  // main の外にだけ見出しがある場合も拾う。
  for (const heading of queryAllIn(doc, "h1")) {
    if (elClosest(heading, HEADING_NOISE_SELECTOR)) continue;
    const cleaned = cleanClone(heading);
    const text = cleaned ? inlineText(cleaned) : "";
    if (text) return text;
  }
  return "";
}

export function extractPage(doc: Document, maxChars: number = MAX_PAGE_CHARS): ExtractedPage {
  const root = pickCleanedRoot(doc);
  const { text, truncated } = truncate(root ? serializeBlocks(root) : "", maxChars);
  // document.title は本文の刈り取りを通らない。編集可能な <title> も送信しない。
  const titleElement = queryAllIn(doc, "title").find((el) => el instanceof HTMLTitleElement);
  const title = titleElement && isEditable(titleElement) ? "" : normalize(docTitle(doc));

  return {
    // タイトルと URL は、そのまま Gemini へ送られる。ここで整形する（URL のユーザー情報・クエリ・フラグメントを除く。長さの上限）。
    title: sanitizeTitle(title || headingTitle(doc, root)),
    url: sanitizeUrlForPrompt(doc.location?.href ?? ""),
    text,
    truncated,
  };
}
