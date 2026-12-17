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
import { NOISE_SELECTOR, type PrunedClone, cleanClone, combinePruned, isRootHidden } from "./visibility";

// ホストページは、名前つきの要素で、文書とフォームの組み込みのプロパティを覆い隠せる（DOM Clobbering。#46）。
// 文書と、フォームでありうる要素（生きた DOM の要素・祖先・ルートの候補）には、./dom の関数を使うこと
// （<form><button name="remove"> の form.remove()、<form><input name="matches"> の form.matches() は、TypeError になる）。
// 複製（clone）からは、フォームを不要要素として取り除いた後に、ふつうのプロパティを使う（serialize.ts）。

const MIN_ROOT_CHARS = 200;

function pickCleanedRoot(doc: Document): PrunedClone | null {
  for (const selector of ["main", "[role='main']"]) {
    for (const candidate of queryAllIn(doc, selector)) {
      const cleaned = cleanClone(candidate, Boolean(elClosest(candidate, "article")));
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
      .map((article) => cleanClone(article, true))
      .filter((el): el is PrunedClone => el !== null);
    const totalChars = cleanedArticles.reduce((sum, el) => sum + normalize(el.textContent ?? "").length, 0);
    if (totalChars >= MIN_ROOT_CHARS) {
      if (cleanedArticles.length === 1) return cleanedArticles[0]!;
      return combinePruned(doc, cleanedArticles);
    }
  }

  const fallback = docBody(doc) ?? docRoot(doc);
  if (!fallback) return null;
  return cleanClone(fallback);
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

export function extractPage(doc: Document, maxChars: number = MAX_PAGE_CHARS): ExtractedPage {
  const root = pickCleanedRoot(doc);
  const { text, truncated } = truncate(root ? serializeBlocks(root) : "", maxChars);

  // 最初の <h1> が不要要素の中・非表示なら、次の（見える）<h1> を使う（#50）。
  const visibleH1 = queryAllIn(doc, "h1").find((h) => !elClosest(h, NOISE_SELECTOR) && !isRootHidden(h));
  // 注意: 生きた DOM の <h1> を、取り除き済みの複製として扱っている（DOM Clobbering と、非表示の文字の混入。#92 で直す）。
  // 動作を変えないリファクタ（#98）なので、型の上の例外として、ここに残す。
  const h1 = visibleH1 ? inlineText(visibleH1 as Element as PrunedClone) : "";
  return {
    // タイトルと URL は、そのまま Gemini へ送られる。ここで整形する（URL のユーザー情報・クエリ・フラグメントを除く。長さの上限）。
    title: sanitizeTitle(normalize(docTitle(doc)) || h1),
    url: sanitizeUrlForPrompt(doc.location?.href ?? ""),
    text,
    truncated,
  };
}
