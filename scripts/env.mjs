// .env の読み込み（scripts/build.mjs と scripts/measure.mjs で共通）。
//
// .env のファイルだけを読む。OS の環境変数にある同名のキー（他の用途で設定されたもの）は、
// 意図せず拡張機能に埋め込んだり、計測に使ったりしないよう、ここでは使わない。
// 値（API キー）は、返すだけで、表示しない。
//
// 指定が正しくないときは、黙って「キーがない」扱いにせず、エラーにする（配布ビルドの混入検査が、素通りしないように）:
//  - --env-file の、書き方（=<パス> の形だけ）・空のパス
//  - --env-file で明示したのに、存在しない・ディレクトリのファイル
//  - 文字コードが分からないファイル（BOM のない UTF-16・不正な UTF-8 など）
// 文字コードは、BOM で判断する（UTF-8・UTF-16LE/BE。メモ帳や Windows PowerShell 5 の > の出力も読める。#107）。
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { decodeText } from "./privacyPatterns.mjs";

/**
 * 引数の中の --env-file=<パス> を探して、パスを返す。なければ undefined。
 * 空白区切り・値なし・空のパス・重複指定は、エラー。
 */
export function envFileArgOf(argv) {
  let envFileArg;
  for (const arg of argv) {
    if (arg === "--env-file") {
      throw new Error("--env-file は、--env-file=<パス> の形で指定してください（空白区切りは使えません）。");
    }
    if (arg.startsWith("--env-file=")) {
      if (envFileArg !== undefined) throw new Error("--env-file の指定が重複しています。");
      const value = arg.slice("--env-file=".length);
      if (value.trim() === "") throw new Error("--env-file=<パス> の、パスが空です。");
      envFileArg = value;
    }
  }
  return envFileArg;
}

/** ビルドの引数を解釈する。--watch は単独でも開発ビルドになる。 */
export function parseBuildArgs(argv) {
  const envFileArg = envFileArgOf(argv);
  const flags = new Set();
  for (const arg of argv) {
    if (arg.startsWith("--env-file=")) continue;
    if (arg !== "--dev" && arg !== "--watch") {
      throw new Error("ビルドに指定できる引数は --dev・--watch・--env-file=<パス> だけです。");
    }
    if (flags.has(arg)) throw new Error(`${arg} の指定が重複しています。`);
    flags.add(arg);
  }
  const watch = flags.has("--watch");
  return { dev: watch || flags.has("--dev"), watch, envFileArg };
}

/** 読み込むファイルのパス。--env-file があればそれ、なければ root/.env。 */
export function resolveEnvPath(root, envFileArg) {
  return envFileArg ? path.resolve(envFileArg) : path.join(root, ".env");
}

/**
 * .env のファイルを読んで、キーと値の組にする。先頭の BOM は除く
 * （残すと、最初のキーの名前の頭に、見えない BOM の文字が付いて、GEMINI_API_KEY として読めず、キーがないものとして、素通りする）。
 * ファイルがなければ、空（required が true なら、エラー。--env-file で明示したときに使う）。
 * ディレクトリ・文字コードが分からないファイルは、エラー（エラー文に、中身は出さない）。
 */
export function readEnvFile(envPath, { required = false } = {}) {
  if (!fs.existsSync(envPath)) {
    if (required) throw new Error(`.env のファイルが見つかりません: ${envPath}`);
    return {};
  }
  if (fs.statSync(envPath).isDirectory()) throw new Error(`.env のパスが、ディレクトリです: ${envPath}`);
  let text;
  try {
    text = decodeText(fs.readFileSync(envPath));
  } catch (error) {
    throw new Error(`.env のファイルを読めません（${error.message}）。UTF-8 か、BOM つきの UTF-16 で保存してください: ${envPath}`);
  }
  return parseEnv(text);
}

/** .env の GEMINI_API_KEY（前後の空白を除く）。なければ空文字。 */
export function readGeminiKey(envPath, options) {
  return (readEnvFile(envPath, options).GEMINI_API_KEY ?? "").trim();
}
