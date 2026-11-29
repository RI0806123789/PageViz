// scripts/measure.mjs の、引数の解釈と、計測するページの URL の検証（#23）。Chromium にも、ファイルにも触れない
// （scripts/measureArgs.test.mjs が確かめる）。
//
// 以前は、引数を緩く解釈していた: 知らないオプションは、黙って無視し、「--runs 3」のような空白区切りの値は、
// URL として扱い、--scheme の打ち間違いは、黙ってライトにしていた。URL のスキームも、確かめていなかった。
// 計測は、実際の API キーを設定した拡張機能で、ページの本文を Gemini へ送る。意図しない指定を、黙って受け入れない。
import { parseArgs } from "node:util";

/** 1 回の実行で、同じ URL を計測する回数の上限（打ち間違いで、API を大量に呼ばない）。 */
export const MAX_RUNS = 50;

const SCHEMES = new Set(["light", "dark"]);
// モデル名（設定画面の一覧の名前。例: gemini-flash-latest）。URL のパスに入るので、文字を限る。
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * 計測するページの URL を確かめて、正規化した URL を返す。http・https の絶対 URL だけ。
 * ユーザー名・パスワードを含む URL は、受け付けない（結果の JSON・画面に、そのまま出るため）。
 */
export function validatePageUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`URL として解釈できません: ${text}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`http・https の URL だけを計測できます: ${text}`);
  }
  if (url.username || url.password) {
    throw new Error(`ユーザー名・パスワードを含む URL は、使えません: ${url.protocol}//${url.host}${url.pathname}`);
  }
  return url.href;
}

/**
 * 拡張機能の検証用コピーに与えるホスト権限（マッチパターン）。計測するページのホストだけ
 * （<all_urls> は与えない。ページが、別のホストへ移動しても、拡張機能は、そのページを読めない）。
 * マッチパターンは、ポートを書かないと、すべてのポートに一致する。
 */
export function hostPatternOf(pageUrl) {
  const url = new URL(pageUrl);
  return `${url.protocol}//${url.hostname}/*`;
}

/** 移動の後のページが、計測を頼んだページと、同じオリジンか（リダイレクトで、別のオリジンへ移っていないか）。 */
export function isSameOrigin(requested, actual) {
  try {
    return new URL(requested).origin === new URL(actual).origin;
  } catch {
    return false;
  }
}

/**
 * 引数を解釈する。正しくない指定は、例外にする（メッセージは、そのまま利用者に見せる）。
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{ runs: number, model: string | null, scheme: "light" | "dark", envFile: string | null, mock: string | null, check: boolean, urls: string[] }}
 */
export function parseMeasureArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        runs: { type: "string" },
        model: { type: "string" },
        scheme: { type: "string" },
        "env-file": { type: "string" },
        mock: { type: "string" },
        check: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new Error(`引数が正しくありません: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { values, positionals } = parsed;
  const nonEmpty = (name) => {
    const value = values[name];
    if (value === undefined) return null;
    if (value.trim() === "") throw new Error(`--${name} の値が空です。`);
    return value;
  };

  const runsText = nonEmpty("runs");
  let runs = 1;
  if (runsText !== null) {
    if (!/^\d+$/.test(runsText)) throw new Error(`--runs は、1 以上の整数で指定してください: ${runsText}`);
    runs = Number(runsText);
    if (runs < 1 || runs > MAX_RUNS) throw new Error(`--runs は、1〜${MAX_RUNS} で指定してください: ${runsText}`);
  }

  const schemeText = nonEmpty("scheme") ?? "light";
  if (!SCHEMES.has(schemeText)) throw new Error(`--scheme は、light か dark です: ${schemeText}`);

  const model = nonEmpty("model");
  if (model !== null && !MODEL_PATTERN.test(model)) throw new Error(`--model の名前が正しくありません: ${model}`);

  const mock = nonEmpty("mock");
  const envFile = nonEmpty("env-file");
  if (mock !== null && envFile !== null) throw new Error("--mock では、API キーを使わないので、--env-file は指定できません。");

  return {
    runs,
    model,
    scheme: /** @type {"light" | "dark"} */ (schemeText),
    envFile,
    mock,
    check: values.check === true,
    urls: positionals.map(validatePageUrl),
  };
}
