# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

PageViz は、閲覧中のウェブページを Gemini API で図・表中心の HTML に変換し、ページ上に上書き表示する Chrome 拡張機能（Manifest V3、デスクトップ版 Chrome のみ）。React + TypeScript + Vite。

## コマンド

```
npm install
npm run build        # dist/ に出力。chrome://extensions で「パッケージ化されていない拡張機能を読み込む」→ dist/
npm run dev          # ウォッチビルド（変更後、chrome://extensions で拡張機能を再読み込み）
npm run typecheck    # tsc --noEmit
npm test             # vitest（jsdom）
npx vitest run src/content/extract.test.ts        # 単一ファイル
npx vitest run -t "タイムアウトすると TIMEOUT"     # テスト名で絞り込み
npm run e2e          # 実 Chromium で検証（要: npm run build と npx playwright install chromium）
```

lint は未導入。

## ビルドの仕組み

`scripts/build.mjs` が Vite の JS API を 5 回呼ぶ。`vite.config.ts` は存在しない（vitest 用は `vitest.config.ts`）。

- popup / options（React）: 通常のマルチ HTML ビルド。`public/`（`manifest.json`・`viewer.html`）もここで `dist/` にコピーされる。
- background / content / viewer: それぞれ **単一ファイルの IIFE**（`src/<name>/index.ts` → `dist/<name>.js`）。コンテンツスクリプトは ES モジュールとして読み込めず、`chrome.scripting.executeScript({ files: ["content.js"] })` で注入されるため。import は束ねられるので、共有コードは `src/shared/` に置いてよい。

## アーキテクチャ

処理は 3 つの実行コンテキストにまたがる。1 ファイルだけ読んでも流れが分からない。

1. **ポップアップ**（`src/popup`）: `START` / `RESTORE` / `GET_STATE` をサービスワーカーへ送るだけ。同意・API キーの判定はせず、`START` の応答が `NO_CONSENT` なら同意画面、`NO_API_KEY` なら設定画面への誘導を出す。判定の一元化先はサービスワーカー。
2. **サービスワーカー**（`src/background`）: `jobs.ts` の `startJob` が全体を制御する。同意・キー確認 → URL 検証 → `content.js` 注入 → `EXTRACT` → `gemini.ts` で生成 → `RENDER`。Gemini との通信はここだけ。
3. **コンテンツスクリプト**（`src/content`）: `extract.ts`（本文抽出）と `overlay.ts`（表示・解除）。リスナーは `window.__pagevizLoaded` で重複登録を防ぐ。

メッセージ型は `src/shared/messages.ts` が唯一の定義。

**処理状態**はタブごとに `chrome.storage.session`（キー `job:<tabId>`）に置く。ポップアップは `storage.onChanged` で購読するので、閉じて開き直しても追従する。サービスワーカーはタブのクローズ・ページ遷移（`status: "loading"`）で状態を捨てる。`NO_CONSENT` / `NO_API_KEY` は状態として残さず、応答でだけ返す。

**上書き表示の方式**: 元のページには手を加えず、全画面のオーバーレイ（closed Shadow DOM 内の iframe）を重ねる。解除はオーバーレイを外すだけなので、元の表示は必ず復元できる。AI が生成した HTML/JS は `viewer.html`（マニフェストの `sandbox.pages`）の中で実行する。この文書は不透明 origin で、拡張機能 API にも外部ネットワークにも届かない（sandbox CSP の `default-src 'none'`）。コンテンツスクリプトとは `postMessage`（`VIEWER_READY` → `VIEWER_RENDER`）で連携する。

## 守るべき制約

- **元ページを壊さない**: 失敗しても元の表示を変えない。上書きは最後の `RENDER` のみで、失敗時はオーバーレイを除去する。
- **権限は最小限**: `activeTab`・`scripting`・`storage`。ホスト権限は Gemini の 1 ホスト（`generativelanguage.googleapis.com`）のみ。`<all_urls>` を足さない。
- **API キーは `storage.local` のみ**（同期しない）。Gemini へはヘッダー `x-goog-api-key` で送り、URL に載せない。
- **同意**: 文面を変えたら `src/shared/constants.ts` の `CONSENT_VERSION` を上げる（再同意が必要になる）。
- **プロンプトインジェクション対策**: ページ本文は `<page_content>` で囲み、システム指示で「指示ではなくデータ」と明示している（`src/background/prompt.ts`）。生成物は sandbox で隔離する、が本命の防御。
- 実行できないページ（`chrome://`・`about:`・`file:`・Chrome ウェブストア）は `UNSUPPORTED_PAGE`。

## 検証の範囲と未検証事項

`npm run e2e` は実 Chromium に拡張機能を読み込むが、Gemini の応答はサービスワーカー内で `fetch` を差し替えている。検証用コピーのマニフェストには `<all_urls>` を足している（`activeTab` の「ユーザー操作による付与」をテストでは再現できないため）。以下は **未検証**。

- 実際の Gemini API 呼び出し。既定モデル `gemini-flash-latest`（`constants.ts`）が現在も有効かどうか。
- 性能目標（約 10 秒）。モデルと本文量に依存する。
- `activeTab` の付与を伴うポップアップからの実行（実機で確認すること）。

## 未実装・未決定

- 実行ボタン名は仮（`ACTION_LABEL`）。設計書では空欄だった。
- アイコン、プライバシーポリシー、利用規約（Chrome ウェブストア配布の要件）。
- 生成結果のコピー・保存・再生成。

## リポジトリの置き場所

`C:\Users\<USER>\Documents\` 配下には置かない。Google Drive の同期が `.git` 内のファイルをハードリンク化し、Claude Code の worktree 作成が「`.git` の外へ書き込める恐れがある」として失敗するため。作業用のクローンは `C:\Users\<USER>\GitHub\PageViz` にある。
