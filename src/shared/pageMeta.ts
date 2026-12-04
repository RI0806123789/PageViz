// Gemini へ送るページのタイトル・URL の整形（コンテンツスクリプトで 1 回、サービスワーカーでもう 1 回通す）。
//
// タイトルと URL は、ページ由来の信頼できない入力で、そのまま外部（Gemini）へ送られる。そのため:
//  - URL: ユーザー名・パスワード（https://user:pass@host/）と、フラグメント（#以降）を取り除く。
//    フラグメントには、認証のトークン（OAuth のコールバックなど）が載ることがある。
//    http・https 以外・解釈できない URL は、空にする（送らない）。長すぎる URL は、クエリを落とし、それでも長ければ切る。
//  - タイトル: 空白をそろえ、長すぎれば切る。
// 本文を含めた全体の上限（MAX_PAGE_CHARS）とは別に、タイトルと URL だけで、大きな文字列を、送らせない。
import {
  BLOCKED_URL_PATTERNS,
  MAX_PAGE_CHARS,
  MAX_PAGE_TITLE_CHARS,
  MAX_PAGE_URL_CHARS,
  SUPPORTED_URL_PATTERN,
} from "./constants";
import type { ExtractedPage } from "./messages";
import { sliceSafe } from "./text";

// 長さで切るときに付ける印
const ELLIPSIS = "…";

// サロゲートペアを途中で切らない切り詰め（印を含めて max 文字以内）。
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${sliceSafe(text, max - ELLIPSIS.length)}${ELLIPSIS}`;
}

/**
 * PageViz が実行できる URL か（http・https で、Chrome ウェブストアなど、拡張機能が動かないページでない）。
 * 拡張機能を動かすタブの URL の確認（jobs.ts）と、コンテンツスクリプトが返した抽出結果の URL の再確認の、両方で使う。
 */
export function isSupportedUrl(url: string | undefined): boolean {
  if (!url || !SUPPORTED_URL_PATTERN.test(url)) return false;
  return !BLOCKED_URL_PATTERNS.some((pattern) => pattern.test(url));
}

export function sanitizeTitle(title: unknown): string {
  if (typeof title !== "string") return "";
  return clip(title.replace(/\s+/g, " ").trim(), MAX_PAGE_TITLE_CHARS);
}

/**
 * サービスワーカーが、コンテンツスクリプトから受け取った抽出結果を、送る前にもう一度整形する（受け取った値を信用しない）。
 * 形が違う値は、空・false にし、本文は、上限（MAX_PAGE_CHARS）を超えていたら、切る。
 */
export function sanitizePage(page: ExtractedPage): ExtractedPage {
  const rawText = typeof page.text === "string" ? page.text : "";
  const overLimit = rawText.length > MAX_PAGE_CHARS;
  return {
    title: sanitizeTitle(page.title),
    url: sanitizeUrl(page.url),
    text: overLimit ? sliceSafe(rawText, MAX_PAGE_CHARS) : rawText,
    truncated: page.truncated === true || overLimit,
  };
}

/** 送ってよい形の URL。取り除いた後が、http・https の絶対 URL でなければ、空文字。 */
export function sanitizeUrl(url: unknown): string {
  if (typeof url !== "string") return "";
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  let result = parsed.href;
  if (result.length > MAX_PAGE_URL_CHARS) {
    // まず、長くなりがちなクエリを落とす。それでも長ければ、切る。
    parsed.search = "";
    result = parsed.href;
  }
  return clip(result, MAX_PAGE_URL_CHARS);
}
