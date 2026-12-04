// e2e/run-all.mjs の、引数の解釈（#51）。ブラウザにも、子プロセスにも触れないので、単体テストできる（runArgs.test.mjs）。
//
// 以前は、引数を緩く解釈していた: 知らないオプション（--retyr=1 など）は、黙って「スイート名ではないもの」として
// 捨て、--retry=abc・--timeout=0 は、黙って既定値にし、空白区切りの値（--retry 1）は、スイート名として扱って
// 「知らないスイート」で止まった。打ち間違いを、黙って受け入れず、止めて、直し方を示す。
import { parseArgs } from "node:util";

/** 失敗したスイートを再実行する回数の上限（打ち間違いで、何十回も走らせない）。 */
export const MAX_RETRIES = 10;
/** 1 つのスイートの、制限時間の上限（秒）。 */
export const MAX_TIMEOUT_SECONDS = 3600;
export const DEFAULT_TIMEOUT_SECONDS = 300;

/**
 * 引数を解釈する。正しくない指定は、例外にする（メッセージは、そのまま利用者に見せる）。
 * @param {string[]} argv process.argv.slice(2)
 * @param {readonly string[]} suites 使えるスイート名（実行の順）
 * @returns {{ list: boolean, retries: number, timeoutMs: number, selected: string[] }}
 *   selected: 走らせるスイート（名前の指定がなければ、すべて。実行の順にそろえ、重複は 1 つにする）
 */
export function parseRunArgs(argv, suites) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        retry: { type: "string" },
        timeout: { type: "string" },
        list: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new Error(`引数が正しくありません: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { values, positionals } = parsed;

  const integer = (name, min, max, fallback) => {
    const text = values[name];
    if (text === undefined) return fallback;
    if (!/^\d+$/.test(text)) throw new Error(`--${name} は、${min} 以上の整数で指定してください: ${text === "" ? "（空）" : text}`);
    const number = Number(text);
    if (number < min || number > max) throw new Error(`--${name} は、${min}〜${max} で指定してください: ${text}`);
    return number;
  };
  const retries = integer("retry", 0, MAX_RETRIES, 0);
  const timeoutSeconds = integer("timeout", 1, MAX_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS);

  const unknown = positionals.filter((name) => !suites.includes(name));
  if (unknown.length > 0) {
    throw new Error(`知らないスイート: ${unknown.join(", ")}（使えるもの: ${suites.join(", ")}）`);
  }
  const selected = positionals.length > 0 ? suites.filter((suite) => positionals.includes(suite)) : [...suites];

  return { list: values.list === true, retries, timeoutMs: timeoutSeconds * 1000, selected };
}
