// Gemini へ送るページのタイトル・URL の整形（抽出時・受信時に整形し、URL はプロンプトの組み立て時にも通す）。
//
// タイトルと URL は、ページ由来の信頼できない入力で、そのまま外部（Gemini）へ送られる。そのため:
//  - URL: ユーザー名・パスワード・クエリ（?以降）・フラグメント（#以降）を取り除く。
//    クエリやフラグメントには、認証情報が載ることがある。未知のパラメータ名もあるため、クエリはすべて除く。
//    http・https 以外・解釈できない URL は、空にする（送らない）。長すぎる URL は切る。
//    タブの遷移判定に、この整形を使わない（クエリが異なる URL を区別できなくなる）。
//  - タイトル: 空白をそろえ、長すぎれば切る。
// 本文を含めた全体の上限（MAX_PAGE_CHARS）とは別に、タイトルと URL だけで、大きな文字列を、送らせない。
import {
  MAX_PAGE_CHARS,
  MAX_PAGE_TITLE_CHARS,
  MAX_PAGE_URL_CHARS,
  SUPPORTED_URL_PATTERN,
} from "./constants";
import type { ExtractedPage } from "./messages";
import { clipWithEllipsis, sliceSafe } from "./text";

/**
 * PageViz が実行できる URL か（http・https で、Chrome ウェブストアなど、拡張機能が動かないページでない）。
 * 拡張機能を動かすタブの URL の確認（jobs.ts）と、コンテンツスクリプトが返した抽出結果の URL の再確認の、両方で使う。
 */
export function isSupportedUrl(url: string | undefined): boolean {
  if (!url || !SUPPORTED_URL_PATTERN.test(url)) return false;
  try {
    const { hostname, pathname, protocol } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return false;
    const host = hostname.toLowerCase().replace(/\.+$/, "");
    return host !== "chromewebstore.google.com" && !(host === "chrome.google.com" && /^\/+webstore(?:\/|$)/i.test(pathname));
  } catch {
    return false;
  }
}

export function sanitizeTitle(title: unknown): string {
  if (typeof title !== "string") return "";
  return clipWithEllipsis(title.replace(/\s+/g, " ").trim(), MAX_PAGE_TITLE_CHARS);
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
    url: sanitizeUrlForPrompt(page.url),
    text: overLimit ? sliceSafe(rawText, MAX_PAGE_CHARS) : rawText,
    truncated: page.truncated === true || overLimit,
  };
}

/** プロンプト用の URL（遷移判定には使わない）。ユーザー情報・クエリ・フラグメントを除き、http・https 以外は空文字。 */
export function sanitizeUrlForPrompt(url: unknown): string {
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
  parsed.search = "";
  parsed.hash = "";
  return clipWithEllipsis(parsed.href, MAX_PAGE_URL_CHARS);
}
