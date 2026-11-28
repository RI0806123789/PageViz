// .env の読み込み（scripts/build.mjs と scripts/measure.mjs で共通）。
//
// .env のファイルだけを読む。OS の環境変数にある同名のキー（他の用途で設定されたもの）は、
// 意図せず拡張機能に埋め込んだり、計測に使ったりしないよう、ここでは使わない。
// 値（API キー）は、返すだけで、表示しない。
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** 引数の中の --env-file=<パス> を探して、パスを返す。なければ undefined。 */
export function envFileArgOf(argv) {
  const arg = argv.find((a) => a.startsWith("--env-file="));
  return arg ? arg.slice("--env-file=".length) : undefined;
}

/** 読み込むファイルのパス。--env-file があればそれ、なければ root/.env。 */
export function resolveEnvPath(root, envFileArg) {
  return envFileArg ? path.resolve(envFileArg) : path.join(root, ".env");
}

/** .env のファイルを読んで、キーと値の組にする。ファイルがなければ、空。 */
export function readEnvFile(envPath) {
  return fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, "utf8")) : {};
}

/** .env の GEMINI_API_KEY（前後の空白を除く）。なければ空文字。 */
export function readGeminiKey(envPath) {
  return (readEnvFile(envPath).GEMINI_API_KEY ?? "").trim();
}
