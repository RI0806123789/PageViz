import { configDefaults, defineConfig } from "vitest/config";

const ALL_TESTS = ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.mjs", "e2e/**/*.test.mjs"];

// DOM を使わないテストは、node で動かして、ファイルごとの jsdom の初期化を省く（#321）。ここに当たらないテストは、
// jsdom で動く。新しいテストは jsdom になる（src/background と e2e を除く）。node にするのは、確かめてから足す。
const NODE_TESTS = [
  "src/background/**/*.test.ts", // サービスワーカーには DOM がない
  // src/shared は、テストが DOM を使うことがあるので、名前で並べる。messages.test.ts は、MessageEvent の source の型を確かめる。
  "src/shared/{apiKey,contrast,fetchGuard,geminiError,guards,intrinsics,messageGuard,models,pageMeta,storage,text}.test.ts",
  "src/content/promotion.test.ts",
  "src/options/{modelSelection,storageSync}.test.ts",
  "src/popup/progress.test.ts",
  "src/ui/theme.test.ts",
  "src/viewer/primordials.test.ts",
  // drawio と measureAnalyze は、DOM を使うので、入れない。
  "scripts/{agentsDoc,env,leakCheck,loadTs,measureArgs,measureCheck,measureMain,measureResources,privacy-check,strictArgs}.test.mjs",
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
