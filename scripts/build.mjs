// 拡張機能のビルドスクリプト。
// - popup / options（React）は通常の Vite ビルド（複数 HTML エントリ）
// - background / content / viewer は単一ファイルの IIFE にまとめる
//   （コンテンツスクリプトは ES モジュールとして読み込めないため）
//
// 開発ビルド（--dev / --watch）のときだけ、.env の GEMINI_API_KEY を background に埋め込む。
// 配布用ビルドでは埋め込まず、成果物にキーが混入していたら失敗させる。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { build } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("..", import.meta.url));
const watch = process.argv.includes("--watch");
const dev = watch || process.argv.includes("--dev");
const watchOption = watch ? {} : null;

// .env のファイルだけを読む。OS の環境変数にある同名のキー（他の用途で設定されたもの）は、
// 意図せず拡張機能に埋め込まないよう、使わない。--env-file=<パス> で読み込み先を変えられる。
const envFileArg = process.argv.find((arg) => arg.startsWith("--env-file="));
const envPath = envFileArg ? resolve(envFileArg.slice("--env-file=".length)) : join(root, ".env");
const fileEnv = existsSync(envPath) ? parseEnv(readFileSync(envPath, "utf8")) : {};
const devApiKey = (fileEnv.GEMINI_API_KEY ?? "").trim();
// 配布用ビルドの混入検査では、OS 環境変数のキーも対象に含める。
const keysToKeepOut = [devApiKey, (process.env.GEMINI_API_KEY ?? "").trim()].filter(Boolean);

// 1. UI ページ（public/ の manifest.json と viewer.html もここでコピーされる）
await build({
  root,
  configFile: false,
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    watch: watchOption,
    rollupOptions: {
      input: {
        popup: fileURLToPath(new URL("../popup.html", import.meta.url)),
        options: fileURLToPath(new URL("../options.html", import.meta.url)),
      },
    },
  },
});

// 2. スクリプト類（それぞれ独立した IIFE）
for (const name of ["background", "content", "viewer"]) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    // 開発ビルドのときだけ、キーを埋め込む（配布用は空文字）
    define: { __DEV_API_KEY__: JSON.stringify(dev ? devApiKey : "") },
    build: {
      outDir: "dist",
      emptyOutDir: false,
      watch: watchOption,
      lib: {
        entry: fileURLToPath(new URL(`../src/${name}/index.ts`, import.meta.url)),
        name: `PageViz_${name}`,
        formats: ["iife"],
        fileName: () => `${name}.js`,
      },
    },
  });
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

if (dev) {
  if (devApiKey) {
    console.warn("\n[開発ビルド] .env の API キーを dist/background.js に埋め込みました。dist/ は配布しないでください。");
  } else {
    console.warn("\n[開発ビルド] .env の GEMINI_API_KEY が空です。設定画面から API キーを入力してください。");
  }
} else if (keysToKeepOut.length > 0) {
  // 配布用ビルドに開発者のキーが混入していないことを確かめる（キーの値は出力しない）。
  const leaked = listFiles(join(root, "dist")).filter((file) => {
    const content = readFileSync(file, "utf8");
    return keysToKeepOut.some((key) => content.includes(key));
  });
  if (leaked.length > 0) {
    throw new Error(`配布用ビルドに API キー（.env または環境変数 GEMINI_API_KEY）が含まれています: ${leaked.join(", ")}`);
  }
}
