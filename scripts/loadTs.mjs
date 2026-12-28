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

// 読み込んだモジュール（の Promise）を、パスごとに覚える（#124）。同じコマンドの中で、同じファイルを何度読んでも、
// Vite のビルドは 1 回だけ（以前は、呼ぶたびに一時フォルダを作って、束ね直していた）。
// 束ねるので、別々に読み込んだモジュールどうしは、依存先（constants.ts など）を共有しない。値だけを使うこと。
const cache = new Map();

/**
 * @param {string} relativePath リポジトリの直下からの、TypeScript ファイルのパス（例: "src/shared/constants.ts"）
 * @returns {Promise<Record<string, any>>} そのモジュールの export
 */
export async function loadTsModule(relativePath) {
  const [loaded] = await loadTsModules([relativePath]);
  return loaded;
}

/**
 * 複数の TypeScript ファイルを、1 回の Vite のビルドで読み込む（まだ読み込んでいないものだけを束ねる）。
 * @param {string[]} relativePaths リポジトリの直下からのパス
 * @returns {Promise<Record<string, any>[]>} それぞれのモジュールの export（relativePaths と同じ順）
 */
export async function loadTsModules(relativePaths) {
  const keys = relativePaths.map((p) => path.normalize(p));
  const missing = [...new Set(keys.filter((key) => !cache.has(key)))];
  if (missing.length > 0) {
    const built = buildModules(missing);
    missing.forEach((key, index) => {
      const loaded = built.then((modules) => modules[index]);
      cache.set(key, loaded);
      // 失敗したものは覚えない（次に呼んだとき、やり直す）
      loaded.catch(() => {
        if (cache.get(key) === loaded) cache.delete(key);
      });
    });
  }
  return Promise.all(keys.map((key) => cache.get(key)));
}

async function buildModules(relativePaths) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-ts-"));
  const entry = Object.fromEntries(relativePaths.map((p, index) => [`module${index}`, path.join(root, p)]));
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
        lib: { entry, formats: ["es"], fileName: (_format, name) => `${name}.mjs` },
      },
    });
    return await Promise.all(
      relativePaths.map((_p, index) => import(pathToFileURL(path.join(outDir, `module${index}.mjs`)).href)),
    );
  } finally {
    // 読み込みは終わっている（ES モジュールは、メモリに残る）ので、ファイルは消してよい。
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
