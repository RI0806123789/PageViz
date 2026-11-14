// 「ページを図解する」1回分の処理の制御。
// 同意・API キーの確認 → 本文抽出 → Gemini → 上書き表示、の順に進める。
// どの段階で失敗しても、元のページ表示には手を加えない（上書きは最後の段階のみ）。
import {
  BLOCKED_URL_PATTERNS,
  MIN_PAGE_CHARS,
  STALE_JOB_MS,
  SUPPORTED_URL_PATTERN,
} from "../shared/constants";
import {
  type ContentRequest,
  type ContentResponse,
  type ErrorCode,
  type ExtractedPage,
  type JobState,
  type LoadingStage,
  loadingState,
} from "../shared/messages";
import { getApiKey, getJobState, getSettings, hasConsent, setJobState } from "../shared/storage";
import { GeminiError, generateArtifact } from "./gemini";

class JobError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "JobError";
    this.code = code;
  }
}

export function isSupportedUrl(url: string | undefined): boolean {
  if (!url || !SUPPORTED_URL_PATTERN.test(url)) return false;
  return !BLOCKED_URL_PATTERNS.some((pattern) => pattern.test(url));
}

function errorState(code: ErrorCode, message: string): JobState {
  return { status: "error", code, message };
}

function toErrorState(error: unknown): JobState {
  if (error instanceof JobError || error instanceof GeminiError) {
    return errorState(error.code, error.message);
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorState("UNKNOWN", `予期しないエラーが発生しました: ${message}`);
}

async function sendToTab(tabId: number, request: ContentRequest): Promise<ContentResponse> {
  const response = (await chrome.tabs.sendMessage(tabId, request)) as ContentResponse | undefined;
  return response ?? { ok: false, message: "ページから応答がありませんでした。" };
}

async function injectContentScript(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  } catch {
    throw new JobError("UNSUPPORTED_PAGE", "このページでは PageViz を実行できません。");
  }
}

async function extractFromTab(tabId: number): Promise<ExtractedPage> {
  let response: ContentResponse;
  try {
    response = await sendToTab(tabId, { type: "EXTRACT" });
  } catch {
    throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
  }
  if (!response.ok || !response.page) {
    throw new JobError("EXTRACT_FAILED", "ページの本文を取得できませんでした。");
  }
  if (response.page.text.length < MIN_PAGE_CHARS) {
    throw new JobError("EMPTY_PAGE", "図解できるだけの本文が見つかりませんでした。");
  }
  return response.page;
}

async function renderInTab(tabId: number, html: string): Promise<void> {
  let response: ContentResponse;
  try {
    response = await sendToTab(tabId, { type: "RENDER", html });
  } catch {
    throw new JobError("RENDER_FAILED", "ページへの表示に失敗しました。ページが移動した可能性があります。");
  }
  if (!response.ok) {
    throw new JobError("RENDER_FAILED", `ページへの表示に失敗しました（${response.message}）。`);
  }
}

export async function startJob(tabId: number): Promise<JobState> {
  const current = await getJobState(tabId);
  // 処理中なら二重に始めない。ただし、サービスワーカーが途中で止まって「処理中」のまま
  // 残った古い状態（タイムアウトを十分に過ぎたもの）は、やり直しを妨げないよう無視する。
  if (current.status === "loading" && Date.now() - current.startedAt < STALE_JOB_MS) return current;

  // 前提条件。満たさない場合は状態としては保存せず（前回のエラーも消して）、
  // ポップアップに直接返す。ポップアップが同意画面・設定画面へ誘導する。
  if (!(await hasConsent())) {
    await setJobState(tabId, { status: "idle" });
    return errorState("NO_CONSENT", "ページ内容を Gemini API へ送信することへの同意が必要です。");
  }
  const apiKey = await getApiKey();
  if (!apiKey) {
    await setJobState(tabId, { status: "idle" });
    return errorState("NO_API_KEY", "Gemini API キーが設定されていません。");
  }

  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!isSupportedUrl(tab?.url)) {
    const state = errorState("UNSUPPORTED_PAGE", "このページでは PageViz を実行できません。");
    await setJobState(tabId, state);
    return state;
  }

  // 段階ごとに状態を更新する（ポップアップの円形プログレスバーが、これを購読して進み具合を示す）。
  const startedAt = Date.now();
  const enter = (stage: LoadingStage): Promise<void> => setJobState(tabId, loadingState(stage, startedAt));

  await enter("prepare");
  try {
    await injectContentScript(tabId);
    await enter("extract");
    const page = await extractFromTab(tabId);
    const { model } = await getSettings();
    await enter("generate");
    const html = await generateArtifact({ apiKey, model, page });
    await enter("render");
    await renderInTab(tabId, html);

    const done: JobState = { status: "done" };
    await setJobState(tabId, done);
    return done;
  } catch (error) {
    const state = toErrorState(error);
    await setJobState(tabId, state);
    return state;
  }
}

export async function restoreJob(tabId: number): Promise<JobState> {
  // コンテンツスクリプトがいない（ページが移動した等）場合も、状態は元に戻す。
  await sendToTab(tabId, { type: "RESTORE" }).catch(() => undefined);
  const idle: JobState = { status: "idle" };
  await setJobState(tabId, idle);
  return idle;
}
