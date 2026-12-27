// CLI の引数を、厳格に解釈する共通の部品（#271）。scripts/measureArgs.mjs と e2e/helpers/runArgs.mjs が使う。
// Chromium にも、ファイルにも触れない（strictArgs.test.mjs が確かめる）。
//
// node:util の parseArgs は、strict でも、同じオプションを 2 回書くと、黙って後のほうを使う。
// ビルド（env.mjs の parseBuildArgs）と同じく、重複は、どちらが意図した値か分からないので、エラーにする。
import { parseArgs } from "node:util";

/**
 * 引数を解釈する。知らないオプション・値の欠け・重複は、例外にする（メッセージは、そのまま利用者に見せる）。
 * 値は「--名前=値」と「--名前 値」の、どちらでも受け取る。
 * @param {string[]} argv process.argv.slice(2)
 * @param {NonNullable<import("node:util").ParseArgsConfig["options"]>} options 使えるオプション
 */
export function parseStrictArgs(argv, options) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, strict: true, allowPositionals: true, tokens: true, options });
  } catch (error) {
    throw new Error(`引数が正しくありません: ${error instanceof Error ? error.message : String(error)}`);
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} の指定が重複しています。`);
    seen.add(token.name);
  }
  return { values: parsed.values, positionals: parsed.positionals };
}
