import { configDefaults, defineConfig } from "vitest/config";

const ALL_TESTS = ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.mjs", "e2e/**/*.test.mjs"];

// DOM を使わないテストは、node で動かして、ファイルごとの jsdom の初期化を省く（#321）。ここに当たらないテストは、
// jsdom で動く。src/background と src/shared に DOM が要るテストを足すときは、ここから外すこと（迷ったら、足さない）。
const NODE_TESTS = [
  "src/background/**/*.test.ts",
  "src/shared/!(messages).test.ts", // messages.test.ts は、MessageEvent の source の型を確かめる
  "src/content/promotion.test.ts",
  "src/options/{modelSelection,storageSync}.test.ts",
  "src/popup/progress.test.ts",
  "src/ui/theme.test.ts",
  "src/viewer/primordials.test.ts",
  "scripts/!(drawio|measureAnalyze).test.mjs", // この 2 つは、DOM を使う
  "e2e/**/*.test.mjs",
];

export default defineConfig({
  test: {
    // 既定では、Vitest は CSS ファイルを空にして読み込む。src/ui/theme.test.ts が ui.css の
    // 中身（色リテラル）を ?raw で検査するため、CSS も実際の内容で読み込ませる。
    css: { include: [/\.css(\?.*)?$/] },
    // include は、ここ（親）には書かない（extends で、各プロジェクトの一覧に足されてしまう）。
    projects: [
      { extends: true, test: { name: "node", environment: "node", include: NODE_TESTS } },
      { extends: true, test: { name: "jsdom", environment: "jsdom", include: ALL_TESTS, exclude: [...configDefaults.exclude, ...NODE_TESTS] } },
    ],
  },
});
