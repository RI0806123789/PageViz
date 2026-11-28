// 拡張機能のビルドスクリプト。
// - popup / options（React）は通常の Vite ビルド（複数 HTML エントリ）
// - background / content / viewer は単一ファイルの IIFE にまとめる
//   （コンテンツスクリプトは ES モジュールとして読み込めないため）
//
// 開発ビルド（--dev / --watch）のときだけ、.env の GEMINI_API_KEY を background に埋め込む。
// 配布用ビルドでは埋め込まず、成果物にキーが混入していたら失敗させる。
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { envFileArgOf, readGeminiKey, resolveEnvPath } from "./env.mjs";
import { scanBuildOutput } from "./leakCheck.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const watch = process.argv.includes("--watch");
const dev = watch || process.argv.includes("--dev");
const watchOption = watch ? {} : null;

// .env のファイルだけを読む（OS の環境変数の同名のキーは、意図せず拡張機能に埋め込まないよう、使わない）。
// --env-file=<パス> で読み込み先を変えられる。読み込みは scripts/env.mjs（measure.mjs と共通）。
// 指定が正しくない（空・空白区切り・存在しない）ときは、エラーで止まる（「キーなし」として、混入検査が素通りしないように）。
const envFileArg = envFileArgOf(process.argv);
const devApiKey = readGeminiKey(resolveEnvPath(root, envFileArg), { required: envFileArg !== undefined });

// Vite は、.env の VITE_* の変数を、コードから参照できる形で、成果物に埋め込む。このプロジェクトは、そうしない
// （キーは、開発ビルドの define だけで渡す）。.env・.env.production に、VITE_* が書かれても、埋め込まれないように、
// 公開する変数の接頭辞を、空にする。
const envPrefix = [];
// 配布用ビルドの混入検査では、OS 環境変数のキーも対象に含める。
const keysToKeepOut = [devApiKey, (process.env.GEMINI_API_KEY ?? "").trim()].filter(Boolean);

// 起動時に 1 回だけ dist/ を空にする。各 build() の emptyOutDir はすべて false にそろえ、
// --watch（npm run dev）中に UI ファイルだけを編集したときも background.js 等が消えないようにする。
rmSync(join(root, "dist"), { recursive: true, force: true });

// 1. UI ページ（public/ の manifest.json と viewer.html もここでコピーされる）
await build({
  root,
  configFile: false,
  envPrefix,
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: false,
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
for (const name of ["background", "content", "viewer", "shell"]) {
  await build({
    root,
    configFile: false,
    envPrefix,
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

if (dev) {
  if (devApiKey) {
    console.warn("\n[開発ビルド] .env の API キーを dist/background.js に埋め込みました。dist/ は配布しないでください。");
  } else {
    console.warn("\n[開発ビルド] .env の GEMINI_API_KEY が空です。設定画面から API キーを入力してください。");
  }
} else {
  // 配布用ビルドに、秘密情報が混入していないことを確かめる（値は出力しない。ファイルと種類だけ）。
  //  - .env・環境変数のキーの値そのもの（8 文字以上。短いダミーは、識別子などに偶然一致するので、使わない）
  //  - 値が分からなくても、秘密情報の形（Google API キー・各種トークン・秘密鍵）
  // テキストのファイルだけを読む（scripts/leakCheck.mjs）。
  const leaks = scanBuildOutput(join(root, "dist"), keysToKeepOut);
  if (leaks.length > 0) {
    const list = leaks.map((leak) => `${leak.file}（${leak.kinds.join("・")}）`).join(", ");
    throw new Error(`配布用ビルドに、秘密情報が含まれています: ${list}`);
  }
}
