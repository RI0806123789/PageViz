// E2E で共通の小さな部品。
//
// src/ の定数（同意の版・塗り替えの時間・パレットなど）は、正規表現で読み取らず、Vite で本物のモジュールとして読み込む
// （scripts/loadTs.mjs）。本体の値を変えても、E2E の値が自動でついてくる。
import { loadTsModule } from "../../scripts/loadTs.mjs";

const constants = await loadTsModule("src/shared/constants.ts");

export const {
  AI_NOTICE_TEXT,
  ARTIFACT_COLOR_ROLES,
  ARTIFACT_PALETTE,
  CONCEAL_MS,
  CONSENT_VERSION,
  DOT_PITCH_PX,
  DRAW_UNIT_MAX_MS,
  REVEAL_MS,
  SCREEN_CLASS,
  SCREEN_HEIGHT,
  SCREEN_MIN_SCALE,
  SCREEN_WIDTH,
  VIEWER_PLAY_WAIT_MS,
} = constants;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 生成物を表示する viewer.html のフレームか。拡張機能の ID には、依存しない
// （web_accessible_resources の use_dynamic_url: true では、URL のホストが、ID ではなく、セッションごとの GUID になる）。
const isViewerFrame = (frame) => /^chrome-extension:\/\/[^/]+\/viewer\.html/.test(frame.url());

/** ページの中の、viewer のフレーム（なければ undefined）。 */
export const findViewerFrame = (page) => page.frames().find(isViewerFrame);

/**
 * viewer のフレームが現れるまで待つ（interval ミリ秒ごとに、tries 回まで。現れなければ null）。
 * #125: draw.mjs・security.mjs・stream.mjs に、同じものが複製されていた。
 */
export async function waitForViewerFrame(page, { tries = 80, interval = 50 } = {}) {
  for (let i = 0; i < tries; i++) {
    const frame = findViewerFrame(page);
    if (frame) return frame;
    await sleep(interval);
  }
  return null;
}

/** 同意の保存値。version を渡すと、古い版（再同意が必要）などを作れる。 */
export const consentValue = (version = CONSENT_VERSION) => ({ version, acceptedAt: 1 });

/** サービスワーカーから、storage.local に保存する。 */
export const setStorage = (sw, items) => sw.evaluate((i) => chrome.storage.local.set(i), items);

/** API キーと同意を済ませた状態にする（キーはダミー。Gemini への通信は、各スイートが差し替える）。 */
export const seedStorage = (sw, { apiKey = "k" } = {}) => setStorage(sw, { apiKey, consent: consentValue() });

/** Gemini の応答（全体が 1 つの JSON）の本文。html を、そのまま 1 つのパートに入れる。 */
const geminiBody = (html, finishReason) =>
  JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason }] });

/** サービスワーカーの fetch を、常に html を返すものに差し替える。 */
export const mockGemini = (sw, html, { finishReason = "STOP" } = {}) =>
  sw.evaluate((body) => {
    self.fetch = async () => new Response(body);
  }, geminiBody(html, finishReason));

/** SSE の 1 イベント。finishReason を渡すと、最後のチャンクになる。 */
export const sseEvent = (text, finishReason) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }] })}\n\n`;

/** URL のパターン（例: "http://127.0.0.1:1234/*"）に合うタブの ID（いちばん新しいもの）。 */
export const tabIdOf = (sw, urlPattern) =>
  sw.evaluate(async (pattern) => (await chrome.tabs.query({ url: pattern })).pop()?.id, urlPattern);

/**
 * URL がちょうど一致する、または、その URL で始まるタブの ID（いちばん新しいもの）。任意のページの URL
 * （クエリ・フラグメントつき）は、chrome.tabs.query のパターンにできないので、全部のタブから探す（計測が使う）。
 */
export const tabIdOfUrl = (sw, url) =>
  sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u || t.url?.startsWith(u)).pop()?.id, url);

/**
 * 開発用ビルド（build:dev）の dist/ でも「未同意・キー未設定」から検証できるよう、onInstalled の初期化（キーの書き込み）が
 * 終わるのを少し待ってから、storage.local と storage.session を空にする（#125。ui.mjs・theme.mjs に複製されていた）。
 */
export const clearAllStorage = (sw) =>
  sw.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 50));
    await chrome.storage.local.clear();
    await chrome.storage.session.clear();
  });

/** 拡張機能のページ（ポップアップなど）から、サービスワーカーへメッセージを送る。 */
export const sendMessage = (page, message) => page.evaluate((m) => chrome.runtime.sendMessage(m), message);

// ---------- 検証用のページとサーバー ----------

/** html を、どのパスにも、そのまま返す、HTTP サーバーの処理（runSuite の serve に渡す）。 */
export const serveHtml = (html) => (_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
};

/** 画面が 1280×800 の Chromium で走らせる（runSuite の launch に渡す）。 */
export const DESKTOP_LAUNCH = { viewport: { width: 1280, height: 800 } };

/**
 * 背景が薄い橙色で、縦に長い（3000px）、検証用の記事のページ。塗り替えの前後を、背景の画素で見分ける。
 * @param {string} headingAttrs 見出し（<h1>）に足す属性（例: 'id="h"'）
 */
export const tallArticle = (headingAttrs = "") => `<!doctype html><html lang="ja"><head><title>t</title>
<style>html,body{margin:0;background:#ffe4b5;height:3000px}</style></head><body>
<main><h1${headingAttrs ? ` ${headingAttrs}` : ""}>見出し</h1><p>${"これは検証用の本文です。".repeat(30)}</p></main></body></html>`;

// ---------- 拡張機能のページから、メッセージを送る ----------

/**
 * 処理の状態が、生成中の stage になるまで、GET_STATE で待つ（なれば true、時間切れなら false）。
 * #125: cancel.mjs・stream.mjs に、同じものが複製されていた。
 * @param send openSender が返す send
 */
export async function waitForStage(send, tabId, stage, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const s = await send({ type: "GET_STATE", tabId });
    if (s.status === "loading" && s.stage === stage) return true;
    await sleep(30);
  }
  return false;
}

/** 拡張機能のページ（ポップアップ）を開き、サービスワーカーへメッセージを送る関数を返す。 */
export async function openSender(context, id) {
  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  return { sender, send: (message) => sendMessage(sender, message) };
}

// ---------- オーバーレイ（#pageviz-root）の有無 ----------

/** ページに、オーバーレイのホストがあるか。 */
export const hasOverlay = (page) => page.evaluate(() => !!document.getElementById("pageviz-root"));

/** オーバーレイが取り除かれるまで待つ（解除は、逆向きの演出の後に取り除くので、待つ）。取り除かれたら true、時間切れなら false。 */
export const overlayGone = (page, timeout = 4000) =>
  page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout }).then(() => true, () => false);

/** オーバーレイが現れるまで待つ。現れたら true、時間切れなら false。 */
export const overlayShown = (page, timeout = 4000) =>
  page.waitForFunction(() => !!document.getElementById("pageviz-root"), null, { timeout }).then(() => true, () => false);

/** 前面に出した記事のタブと、読み込み時からのページエラーを返す。 */
export async function openArticlePage(context, sw, articleUrl, { reducedMotion, viewport } = {}) {
  const page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  if (reducedMotion) await page.emulateMedia({ reducedMotion });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(articleUrl);
  await page.bringToFront();
  const tabId = await tabIdOf(sw, `${new URL(articleUrl).origin}/*`);
  return { page, tabId, errors };
}

// 閉じた Shadow DOM の右上にある「元の表示に戻す」の内側を押す。
export async function clickOverlayClose(page) {
  // 表示直後にボタンが押せるようになるまで 2 フレーム待つ。
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const width = await page.evaluate(() => window.innerWidth);
  await page.mouse.click(width - 60, 28);
}
