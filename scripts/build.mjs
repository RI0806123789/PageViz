// 拡張機能のビルドスクリプト。
// - popup / options（React）は通常の Vite ビルド（複数 HTML エントリ）
// - background / content / viewer は単一ファイルの IIFE にまとめる
//   （コンテンツスクリプトは ES モジュールとして読み込めないため）
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("..", import.meta.url));
const watch = process.argv.includes("--watch");
const watchOption = watch ? {} : null;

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
