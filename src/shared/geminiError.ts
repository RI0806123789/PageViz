// Gemini API のエラー応答を、利用者が原因を判断できる文章にする。
//
// Google のエラー応答は、HTTP ステータスのほかに、具体的な理由（error.details[].reason）を持つ。
// 例: 無効なキー → 400 + reason "API_KEY_INVALID"（400 でも、キー以外の理由もありうる）、
//     キーなし・権限なし → 403 + reason "ACCESS_DENIED"。
// ステータスだけで「キーが無効」と決めつけると、本当の原因が隠れるため、理由を見て書き分ける。

export interface ApiErrorInfo {
  status: number;
  apiStatus?: string;
  reason?: string;
  message?: string;
}

interface ErrorBody {
  error?: {
    status?: string;
    message?: string;
    details?: { reason?: string }[];
  };
}

export function parseApiError(status: number, body: unknown): ApiErrorInfo {
  const error = (body as ErrorBody | null | undefined)?.error;
  // 想定外の形（details が配列でない等）でも、解釈の部品が落ちないようにする。
  const details: unknown[] = Array.isArray(error?.details) ? error.details : [];
  const withReason = details.find(
    (detail): detail is { reason: string } => typeof (detail as { reason?: unknown } | null)?.reason === "string",
  );
  return {
    status,
    apiStatus: typeof error?.status === "string" ? error.status : undefined,
    reason: withReason?.reason,
    message: typeof error?.message === "string" ? error.message : undefined,
  };
}

const MAX_DETAIL_CHARS = 160;

// 詳細（HTTP ステータス・理由・Google のメッセージ）。API キーが紛れ込んでいたら伏せる。
function detailOf(info: ApiErrorInfo, secrets: string[]): string {
  const parts = [`HTTP ${info.status}`];
  if (info.reason) parts.push(info.reason);
  else if (info.apiStatus) parts.push(info.apiStatus);

  let message = info.message ?? "";
  for (const secret of secrets) {
    if (secret) message = message.split(secret).join("***");
  }
  if (message.length > MAX_DETAIL_CHARS) message = `${message.slice(0, MAX_DETAIL_CHARS)}…`;

  return `（${parts.join(" ")}${message ? `: ${message}` : ""}）`;
}

function summaryOf(info: ApiErrorInfo): string {
  const { status, reason, message = "" } = info;

  if (reason === "API_KEY_INVALID" || /API key not valid/i.test(message)) {
    return "API キーが無効です。コピーし損ねや余計な文字の混入、キーの再発行・削除がないか確認してください。";
  }
  if (reason === "API_KEY_EXPIRED" || /API key expired/i.test(message)) {
    return "API キーの有効期限が切れています。新しいキーを発行してください。";
  }
  if (status === 401) {
    return "認証に失敗しました。API キーを確認してください。";
  }
  if (status === 403) {
    return "この API キーでは利用できません。キーの制限（HTTP リファラーやアプリケーションの制限、API の制限）、Generative Language API の有効化、モデルの利用権限（プランや地域）を確認してください。";
  }
  if (status === 404) {
    return "指定したモデルが見つかりません。設定のモデル一覧から選び直してください。";
  }
  if (status === 429) {
    return "API の利用上限に達しました。しばらく待ってからやり直してください。";
  }
  if (status === 400) {
    return "リクエストが受け付けられませんでした。モデルが、この指示の形式に対応していない可能性があります。";
  }
  if (status >= 500) {
    return "Gemini API が一時的に利用できません。しばらく待ってからやり直してください。";
  }
  return "Gemini API がエラーを返しました。";
}

/** 利用者に見せる文章。原因の要約に、技術的な詳細を添える。 */
export function describeApiError(info: ApiErrorInfo, secrets: string[] = []): string {
  return `${summaryOf(info)}${detailOf(info, secrets)}`;
}
