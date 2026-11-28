// TypeScript のモジュール（依存先を含む）を、Vite で ES モジュールにまとめて読み込む。
//
// E2E と計測スクリプト（.mjs）が、src/ の実装（定数・SSE の解釈など）を、そのまま使うためのもの。
// 正規表現で定数のソースを読み取ったり、同じ処理を書き写したりすると、本体を変えたときに、ずれても気づけない。
// Node の型除去（--experimental-strip-types）は、対応する版が限られる（このリポジトリは Node 20.19 も許す）ので、
// すでに依存している Vite のビルドを使う。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * @param {string} relativePath リポジトリの直下からの、TypeScript ファイルのパス（例: "src/shared/constants.ts"）
 * @returns {Promise<Record<string, any>>} そのモジュールの export
 */
export async function loadTsModule(relativePath) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-ts-"));
  try {
    await build({
      root,
      configFile: false,
      publicDir: false,
      logLevel: "silent",
      build: {
        outDir,
        emptyOutDir: true,
        minify: false,
        lib: { entry: path.join(root, relativePath), formats: ["es"], fileName: () => "module.mjs" },
      },
    });
    return await import(pathToFileURL(path.join(outDir, "module.mjs")).href);
  } finally {
    // 読み込みは終わっている（ES モジュールは、メモリに残る）ので、ファイルは消してよい。
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
