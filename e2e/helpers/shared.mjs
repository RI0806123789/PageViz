// E2E で共通の小さな部品。
//
// src/ の定数（同意の版・塗り替えの時間・パレットなど）は、正規表現で読み取らず、Vite で本物のモジュールとして読み込む
// （scripts/loadTs.mjs）。本体の値を変えても、E2E の値が自動でついてくる。
import { loadTsModule } from "../../scripts/loadTs.mjs";

const constants = await loadTsModule("src/shared/constants.ts");

export const {
  ARTIFACT_COLOR_ROLES,
  ARTIFACT_PALETTE,
  CONCEAL_MS,
  CONSENT_VERSION,
  REVEAL_MS,
  VIEWER_PLAY_WAIT_MS,
} = constants;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 生成物を表示する viewer.html のフレームか。拡張機能の ID には、依存しない
// （web_accessible_resources の use_dynamic_url: true では、URL のホストが、ID ではなく、セッションごとの GUID になる）。
export const isViewerFrame = (frame) => /^chrome-extension:\/\/[^/]+\/viewer\.html/.test(frame.url());

/** ページの中の、viewer のフレーム（なければ undefined）。 */
export const findViewerFrame = (page) => page.frames().find(isViewerFrame);

/** 同意の保存値。version を渡すと、古い版（再同意が必要）などを作れる。 */
export const consentValue = (version = CONSENT_VERSION) => ({ version, acceptedAt: 1 });

/** サービスワーカーから、storage.local に保存する。 */
export const setStorage = (sw, items) => sw.evaluate((i) => chrome.storage.local.set(i), items);

/** API キーと同意を済ませた状態にする（キーはダミー。Gemini への通信は、各スイートが差し替える）。 */
export const seedStorage = (sw, { apiKey = "k" } = {}) => setStorage(sw, { apiKey, consent: consentValue() });

/** Gemini の応答（全体が 1 つの JSON）の本文。html を、そのまま 1 つのパートに入れる。 */
export const geminiBody = (html) =>
  JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason: "STOP" }] });

/** サービスワーカーの fetch を、常に html を返すものに差し替える。 */
export const mockGemini = (sw, html) =>
  sw.evaluate((body) => {
    self.fetch = async () => new Response(body);
  }, geminiBody(html));

/** SSE の 1 イベント。finishReason を渡すと、最後のチャンクになる。 */
export const sseEvent = (text, finishReason) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }] })}\n\n`;

/** URL のパターン（例: "http://127.0.0.1:1234/*"）に合うタブの ID（いちばん新しいもの）。 */
export const tabIdOf = (sw, urlPattern) =>
  sw.evaluate(async (pattern) => (await chrome.tabs.query({ url: pattern })).pop()?.id, urlPattern);

/** 拡張機能のページ（ポップアップなど）から、サービスワーカーへメッセージを送る。 */
export const sendMessage = (page, message) => page.evaluate((m) => chrome.runtime.sendMessage(m), message);
