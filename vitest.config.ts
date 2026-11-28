import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.mjs", "e2e/**/*.test.mjs"],
    // 既定では、Vitest は CSS ファイルを空にして読み込む。src/ui/theme.test.ts が ui.css の
    // 中身（色リテラル）を ?raw で検査するため、CSS も実際の内容で読み込ませる。
    css: { include: [/\.css(\?.*)?$/] },
  },
});
