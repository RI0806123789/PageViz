# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

PageViz は、閲覧中のウェブページを Gemini API で図・表中心の HTML に変換し、ページ上に上書き表示する Chrome 拡張機能（Manifest V3、デスクトップ版 Chrome のみ）。React + TypeScript + Vite。利用者向けの説明は `README.md`。

## 作業ルール

- **`git push` と PR の作成は、自分の判断でしない。** それまでは commit まで。ユーザーが「作業完了を宣言します」と送信したときだけ、次の **宣言後の手順** を、**順に、最後まで**行う（途中で止めない。push で終わらせない）:
  1. **commit**: 未 commit の変更があれば、commit する（作業用ブランチで。`main` にいたら、先にブランチを切る）。
  2. **プライバシーチェック**（下記）。**0 件**を確かめる。0 件にならなければ、push も PR もしない。
  3. **push**: 作業用ブランチを `origin` へ push する（`-u`）。
  4. **PR の作成**: `gh pr create` で、`main` 向けの PR を作る。タイトルと本文は日本語で、変更の要点・検証の結果・未検証の事項を書く。対応する issue があれば、本文に `Closes #<番号>` を入れる。本文の末尾に、システムの指示の付与行（`🤖 Generated with …`）を付ける。**`Claude-Session:` の行は付けない。**
  5. **報告**: プライバシーチェックの結果（件数・分類・場所）、push したブランチ、PR の URL を報告する。個人の語の検査ができなかった場合は、その旨も書く。
  - すでに同じブランチの PR があれば、新しく作らず、その URL を報告する（`gh pr list --head <ブランチ>` で確かめる）。
- **プライバシーチェック**（宣言を受けたら、push の前に必ず行う。個人情報の確認と、プレースホルダへの変換）:
  1. **範囲は、push される内容すべて**: 追跡ファイル、**履歴の全差分**（ファイルから消しても、履歴には残る）、commit の作者・コミッター・メッセージ、ブランチ名、リモートの URL、未追跡のファイル名。
  2. `npm run privacy`（`scripts/privacy-check.mjs`）で、汎用の検出（ユーザー名つきのパス、メールアドレス、電話番号、API キー・トークン、秘密鍵）を行う。**個人の語**（氏名・住所・学籍番号・家族の情報・アカウント名など）は、ユーザーの設定（`~/.claude/CLAUDE.md`、メモリ、このセッションの発言など）から一覧を作り、**リポジトリの外**（一時フォルダ）のファイルに置いて、`npm run privacy -- --terms <ファイル>` で渡す。この一覧を、リポジトリや commit に入れない。**一覧の元が見つからない環境では、個人の語の検査をしていないことを、報告に明記する**（「0 件」だけで済ませない）。それでも、汎用の検出が 0 件なら、push と PR は進めてよい（止めて確認を求めない）。CI（下の「CI（GitHub Actions）」）も汎用の検出を行うが、push の**後**に走る（公開を止められない）ので、この手順を省かない。
  3. 見つけた値は、報告でもそのまま書かず、伏せる（場所・分類・件数だけを示す）。
  4. **変換**: ユーザー名つきのパス → `<USER>`（例: `C:\Users\<USER>\...`）、メール → `user@example.com`、氏名 → `<NAME>`、電話番号 → `<PHONE>`、住所 → `<ADDRESS>`。API キー・トークンは、削除し、無効化（再発行）を促す。
  5. **履歴に残っている場合は、ファイルを直すだけでは消えない。** push 前なら、ローカルの未 push の履歴を書き換えて消す。ただし、commit のハッシュが変わり、作業用の複数のチェックアウトにも影響するため、**書き換えの前に、ユーザーに確認する**。
  6. 変換した後、もう一度チェックして **0 件**を確かめ、結果（件数・分類・場所）を報告してから push する。0 件にならなければ、push しない。
  - 個人を特定しないアドレス（`noreply@anthropic.com`、GitHub の `users.noreply.github.com`、`example.com`）は、検出しない。プレースホルダ（`<USER>` など）も、検出しない。
  - **`scripts/privacy-check.mjs` の作り**（#6）: 検出と整形は、`chrome.*` にも git にも触れない関数（`findIssues`・`scanText`・`addedLinesFromLog`・`namesFromNameStatus`・`parseArgs`・`loadTerms`。`privacy-check.test.mjs` が確かめる）にし、`main()` が git を呼ぶ。**引数は厳格**（知らないオプション・位置引数・値の欠け・空の値・存在しない `--terms` は、エラー。以前は黙って別の動作になった）。履歴は、マージ commit の親ごとの差分（`-m`）も調べ、差分の追加行は、ハンクの構造で見分ける（内容が `++` で始まる行を、ヘッダと取り違えない）。ファイル名（追跡・履歴に現れた名前・未追跡。`-z` と `core.quotePath=false` で、非 ASCII の名前も）と、改行をまたぐ個人の語（CRLF をそろえてから）も調べる。読めなかったファイルは、一覧して終了コード 1。**検出のテストの値は、このリポジトリ自身の検査に引っかからないよう、文字列を分けて組み立てる**（ユーザー名つきのパスや、キーの形を、そのまま書かない。説明の文章にも、書かない）。
- `main` へ直接 push / merge しない。作業はブランチで行う。
- **コミュニティ向けの文書**（`LICENSE`・`CODE_OF_CONDUCT.md`・`CONTRIBUTING.md`・`SECURITY.md`・`.github/PULL_REQUEST_TEMPLATE.md`・`.github/ISSUE_TEMPLATE/`）は、この文書の制約と同期させる。権限・API キー・同意・色・サンドボックス・プライバシーチェックのルールを変えたら、`CONTRIBUTING.md` の「守ってほしい設計上の約束」と、PR テンプレートのチェックリストも直す。`LICENSE` の著作権者は「PageViz contributors」にしてある（氏名やアカウント名を入れない。プライバシーチェックの対象のため）。`CODE_OF_CONDUCT.md` は Contributor Covenant 2.1（CC BY 4.0）の日本語版で、「帰属」の節を消さない。通報の窓口は、個人のメールアドレスを載せず、GitHub の Private vulnerability reporting にしてある（公開したら有効にする。有効でないと `SECURITY.md` と行動規範の「非公開で報告」が使えない）。
- **`AGENTS.md` は、この `CLAUDE.md` の写し**（Claude Code 以外のエージェント向け。#39）。直すのは `CLAUDE.md` だけにし、`cp CLAUDE.md AGENTS.md` で写す。`scripts/agentsDoc.test.mjs` が、両方が同じ内容であること（改行コードと先頭の BOM の違いは無視する）を確かめ、ずれていれば `npm test` が、最初に違う行を示して失敗する（CI でも止まる）。「`CLAUDE.md` を読むこと」だけを書いた短い案内にしなかったのは、`AGENTS.md` を読む道具（Codex CLI・Antigravity CLI など）が、案内に従って `CLAUDE.md` を読むかを、確かめていないため。
- **commit メッセージと PR の本文に、`Claude-Session:` の行（セッションへのリンク）は付けない**（ユーザーの指示。システムの既定の付与より優先する）。`Co-Authored-By` は、従来どおり付ける。
- **履歴を書き換える場合の手順**（プライバシーチェックで、履歴に残る個人情報が見つかったとき）: ① 先に、現在のブランチの退避（`backup/…`。push しない）を作る。② 使い捨てのコピーで書き換えを試し、検出が 0 件になることと、最終のツリー（`git rev-parse HEAD^{tree}`）が書き換え前と一致することを確かめる。③ ユーザーの確認を得てから、本物のブランチを書き換える（`git filter-branch --prune-empty --tree-filter / --msg-filter`）。④ 書き換え後に、ツリーの一致と 0 件を再確認する。⑤ 作業用の別のチェックアウトにも、書き換えたブランチを反映する（`git fetch <パス> +<ブランチ>:<参照>` のあと、`git reset --hard`）。`filter-branch` は `refs/original/` にも元の履歴を残すため、ローカルの退避が不要になったら、退避ブランチと `refs/original/` を削除し、`git gc --prune=now` で消す（push した後で）。

## コマンド

Node.js は `^20.19.0 || >=22.12.0`（Vite 8 の要件）。

```
npm install
npm run build        # dist/ に出力。chrome://extensions で「パッケージ化されていない拡張機能を読み込む」→ dist/
npm run dev          # ウォッチビルド（変更後、chrome://extensions で拡張機能を再読み込み）。.env のキーを埋め込む
npm run build:dev    # 1 回だけの開発ビルド。.env のキーを埋め込む（dist/ は配布しない）
npm run typecheck    # tsc --noEmit
npm test             # vitest（jsdom）
npx vitest run src/content/extract.test.ts        # 単一ファイル
npx vitest run -t "タイムアウトすると TIMEOUT"     # テスト名で絞り込み
npm run lint         # oxlint（型情報つき）。no-floating-promises・コンテキスト別のグローバルの禁止など
npm run e2e          # 実 Chromium で、全 9 スイートを完走して結果表を出す（要: npm run build と npx playwright install chromium）
node e2e/run-all.mjs draw stream --retry=1   # 一部のスイートだけ。--retry=<回数> で失敗を再実行、--timeout=<秒>、--list
npm run privacy      # プライバシーチェック（読み取り専用。個人情報・秘密情報の検出。詳しくは「作業ルール」）
npm run measure -- <URL>   # 実際の Gemini で図解を生成し、出力を計測（要: npm run build と .env のキー。下の「図解の計測」）
npm run measure -- --mock=e2e/fixtures/sample-artifact.html --check   # キーなしで、見本を SSE で流して計測。--check で、仕組みの異常を終了コード 1 にする（CI と同じ）
npm run icons        # assets/icon.svg から public/icons/icon-*.png を作り直す（要: npx playwright install chromium）
```

lint は **oxlint**（`.oxlintrc.json`、`npm run lint` は `oxlint --type-aware`）。ESLint + typescript-eslint にしなかったのは、`typescript-eslint` が `typescript <6.1.0` を前提とし、このリポジトリの TypeScript 7 には JS の compiler API（`createProgram` など）がなく動かないため（2026-11 時点。TypeScript 7 の上に作られた `oxlint-tsgolint` を使う）。守ること:
- `typescript/no-floating-promises`・`no-misused-promises` を有効にしている。待たない Promise は `void` を付けて、意図を示す。
- **実行コンテキストごとのグローバルの禁止**（`no-restricted-globals`）: `src/background` と `src/shared` では `window`・`document`・`localStorage`・`sessionStorage`、`src/viewer` では `chrome`・`browser`（sandbox で拡張機能 API に届かない）。テストファイルは対象外。`tsconfig.json` は DOM と chrome の型を `src/` 全体に付けているため、型だけでは、この誤用を防げない。
- `e2e/`・`scripts/` の `.mjs` も検査する。ブラウザ側で動く関数（`page.evaluate` の中身）も、同じファイルにあるので、指摘は読んで判断する。
- `react/set-state-in-effect` は、エラーにしている（#34）。以前は、`src/popup/App.tsx` の 1 件を警告に留めていたが、その effect が、実際の競合を起こしていた（遅い環境で、同意の直後に「API キーが未設定です」が出ず、最初の画面に戻る。CI の runner で見つかった。下の「CI（GitHub Actions）」）。状態から導くリセットは、effect ではなく、状態を反映するその場で、同期して行うこと（`App.tsx` の `applyJob`）。

## テストの方針

- 単体テスト（`src/**/*.test.ts`、ソースと同じ場所）: `chrome.*` に触れない純粋なロジック（本文抽出、Gemini 応答の解釈、URL 判定）。
- `chrome.*` を使う部分（メッセージ連携、オーバーレイ、ストレージ、UI）は E2E で確認する。`e2e/extension.mjs` は処理の流れとエラー経路、`e2e/ui.mjs` はポップアップと設定画面、`e2e/animation.mjs` は切り替えアニメーション（CDP の Animation ドメインで時刻を固定し、画素の色で「上は結果・下は元のページ」を確かめる）。`extension.mjs` は段階の遷移（`prepare` → … → `done`）、`ui.mjs` は設定画面の認証・モデルのプルダウン（認証の直後の「保存」が、認証で得た一覧で判断すること。#3）と、生成中のプログレスバー・「中止」ボタンも確かめる。`ui.mjs` は、ポップアップの CPU を 6 倍遅くして（CDP の `Emulation.setCPUThrottlingRate`）、同意の直後にキー未設定の案内が出ることも確かめる（effect の競合。変更前のビルドで 0/3 回になる）。`e2e/cancel.mjs` は「中止」（通信の打ち切り、元のページが無変更、**競合**: 打ち切れない処理が中止の後に遅れて成功しても状態・表示を壊さない／中止の直後の再実行で、古い処理が新しい処理を壊さない）。競合の検査は、`cancelJob` の `job.cancelled = true;` を一時的に外すと 6 項目が失敗することを確認してある（変更したら、同じ要領で検査が働くか確かめること）。`e2e/draw.mjs` は、塗り替えの後の**図表の描画**（白いキャンバス → 描画の途中 → 完成形、合図が来ない場合の保険、「視覚効果を減らす」、描画の途中の解除、画面の外の図）。ページ側は CDP、viewer 側（別プロセスの iframe）は `document.getAnimations()` で時刻を固定して画素を調べる。`startDrawing` を無効にしたビルドで 8 項目が失敗することを確認してある。F は、見本の図解（`e2e/fixtures/sample-artifact.html`。部品集だけで描いた、数値タイル・ガント図・評価の点・バッジ・長所と短所・手順・チェックリスト・菱形・点線）で、描画が壊れないことと、部品集が効いていること（本文 16px・h2 の縦線・アイコンの表示・手順の番号・評価の点の幅・✓/✕・図が 720px でラベルが画面上 15px）を確かめる（値が 0 の棒は高さがないため、棒として扱わない仕様）。`e2e/stream.mjs` は、**逐次の表示**（Gemini の SSE 応答を、完結した `<section>` の単位ごとに、テストが出すタイミングで流す）: 最初の単位が届くまでは元のページのまま／単位ごとの追記と、開いたままの `<main>` の中に入ること／`<script>` が最後に実行されること／途中の通信切断（元のページに戻してエラー）／中止／利用者が途中で「元の表示に戻す」を押す／`MAX_TOKENS`（届いた分まで表示 + 打ち切りの表示）／「視覚効果を減らす」／続けて 2 回目。`jobs.ts` の失敗時の `RESTORE`・`OVERLAY_CLOSED` での打ち切り・`draw.ts` の「生成の途中は片付けない」を、それぞれ外すと、対応する項目が失敗することを確認してある。`e2e/security.mjs` は、**攻撃を実際に試す**検査（A: ホストページの割り込み / B: 生成物の外への移動 / C: リンク / D: **DOM Clobbering**（名前つきの要素で `document.write`・フォームの `closest` などを覆い隠す。変更前のビルドで 5 項目が失敗する）/ E: **Top Layer**（ページが popover・modal dialog を重ねても、結果が上に出る。画素で確かめる。変更前のビルドで 4 項目が失敗する。#38 の E4〜E9: 載せ直しの上限を使い切らせる・合図を握りつぶす・`pointer-events: none` の半透明の覆い・ページの closed Shadow DOM の中の popover・フォーカスが外れない・載せ合いでも 1 秒に 5 回まで。変更前のビルドで 6 項目が失敗する）/ F: **ポートの奪取**（#37。生成物が、`MessageEvent.prototype` の `data` の getter・`MessagePort.prototype.postMessage` の差し替え・非 strict の `caller`/`arguments`・`Error.prepareStackTrace` の `getThis()` で、viewer と親をつなぐポートを奪い、リンクではない場所のクリックで、外の URL を開かせる。変更前のビルドで 4 項目が失敗する））。`e2e/hints.mjs` は、生成物が**リソースヒント・WebRTC で、外のサーバーへ通信できない**こと（別のポートのサーバーと、UDP のサーバーで、接続・要求・パケットを数える。対照つき。変更前のビルドで 6 項目が失敗する）。さらに、**取り除いた後の連結**（#40。`<<link>link …>` など、生成物の HTML の経路 3 件）と、**守りの処理の迂回**（組み込みの差し替え・値の二度読み・XML・`appendHTMLUnsafe` などの新しい API・`innerHTML`・`document.write` での連結の 16 経路。変更前のビルドでは、どれも外へ届いた）を確かめる（変更前のビルドで 5 項目が失敗する）。**prerender は、1 つの文書で、最初の 1 件しか出ない**ので、まとめて試す検査は、通信を数えるだけでは、2 件目以降の漏れを見落とす。経路ごとに、文書に入った `<link>` の数も数えること。検査する側も、覆い隠されない取り出し方を使うこと（`document.documentElement` を直接読むと、D の検査が空振りした）。いずれも `dist/` を読み込むので、先にビルドすること（`PAGEVIZ_DIST=<パス>` で、別のビルド＝変更前のものなどを検査できる）。
- **E2E の共通部品**（`e2e/helpers/`）: `suite.mjs` の `runSuite(名前, { serve, patchManifest, launch }, 本体)` が、拡張機能のコピー（`<all_urls>` の追加。`patchManifest: false` なら `dist/` のまま。`ui.mjs` だけ）・Chromium の起動・HTTP サーバー・結果の集計・**後片付け**（ブラウザ・サーバー・一時ディレクトリ。プロファイルを含む）を行う。**画面の画像**（デバッグ用）は、本体に渡す `shots` に書く（#23）。`PAGEVIZ_OUT_DIR=<フォルダ>` を指定したときだけ、その下の、名前の衝突しないフォルダ（`createOutputDir`。`pageviz-<名前>-<ランダム>`。POSIX では 0700）に残し、指定しなければ、作業用ディレクトリの中に書いて、終わりに消す（以前は、一時フォルダの直下に、固定の名前（`popup-idle.png` など）で書いていて、同時に走らせると、上書きし合った）。`prepareExtension` の `hostPermissions` で、足すホスト権限を絞れる（計測が使う）。`launchExtension` の `handleSignals: false` は、Playwright のシグナルの処理（ブラウザを閉じて、その場で `process.exit` する）を使わない（計測が、中断のときに、プロファイルを消すため）。サーバーのポートは、固定せず、空きポートを割り当てる（`url("/パス")`・`origin` で組み立てる）。`pixels.mjs` は画素の読み取り（`createPixelReader`）、`shared.mjs` は同意・API キーの準備と、Gemini の応答の差し替え、`report.mjs` は要約の書式（`run-all.mjs` が読む。`report.test.mjs` が確かめる）、`shadow.mjs` は、**closed な Shadow DOM の中を、CDP（`DOM.getDocument` の `pierce`）で読む**（`overlayElement`。オーバーレイの打ち切りの通知を調べる。`focusOverlayElement` は、CDP の `DOM.focus` で、Shadow DOM の中の要素にフォーカスを移す。ホストに、テスト用の印を付けない）。
- **E2E・計測が使う `src/` の値は、書き写さない**: 同意の版・塗り替えの時間（`REVEAL_MS`・`CONCEAL_MS`）・パレット・`VIEWER_PLAY_WAIT_MS` は `scripts/loadTs.mjs`（Vite で TypeScript を束ねて読み込む）で本物を読み、`measure.mjs` の SSE の解釈も `src/background/sse.ts` を使う。`.env` の読み込みは `scripts/env.mjs`（`build.mjs` と共通）。
- **閉じるボタンは、表示を始めた次の描画で押せるようになる。** START の直後にクリックする検査は、返答が速いと空振りする（変更前のビルドでも起きた）ので、`requestAnimationFrame` を 2 回待ってから押すこと（`extension.mjs` の F）。
- **サービスワーカーの初期化待機**（#25）: 以前、`extension.mjs` の直後の `ui.mjs` や `theme.mjs` で間欠的にタイムアウトが起きていた原因は、サービスワーカーのトップレベル評価（`onMessage.addListener` 登録）が終わる前にポップアップを開き、初回メッセージが `Receiving end does not exist` で失敗することだった。`suite.mjs` の `launchExtension` で `await sw.evaluate(() => true)` を挟んで解消し、`ui.mjs`・`theme.mjs` は開発ビルド後の初期キーも消してから始めるようにしてある。`npm run e2e`（`run-all.mjs`）は、途中で失敗しても最後まで走らせて結果表を出す（`--retry=1` で再実行でき、表に「何回目で」と出るので不安定さは隠れない）。
- 図表の描画中は、図表が「描画前の状態」（隠れた状態）になる。`e2e/theme.mjs` のように、描画された色を測る検査は、viewer の `html.pv-armed` クラスが外れる（描画が完了する）まで待ってから測ること。
- `e2e/theme.mjs` は、ライト/ダークの両テーマで、ポップアップ（初期・同意・キー未設定・生成中・完了・エラー）・設定画面・アイコンの**描画された画素**に色がないことを確かめる（`src/ui/theme.test.ts` が「書いてある色」、こちらが「描画された色」）。Chromium に `--disable-lcd-text` を渡している。Windows のサブピクセル描画（ClearType）は、文字の縁に赤・青の色のにじみを出す（要素の色は灰色でも起きる）が、これは OS の文字描画でありデザインの配色ではないため。
- Vitest は既定で CSS ファイルを空文字で読み込む。`theme.test.ts` が `ui.css` を `?raw` で読むため、`vitest.config.ts` の `test.css.include` で CSS を実際の内容で読ませている。このテストには「全ファイルが空でなく読めている」確認があり、空の検査で素通りしないようにしてある。
- **注意（DPR）**: Playwright の `deviceScaleFactor`（エミュレーション）は、別プロセスの iframe である `viewer.html` に二重にかかり、図解が `1/DPR` に縮んで映る（`viewer` の `innerWidth` が半分になる）。**実機では起きない**。確認済み: Chromium に `--force-device-scale-factor=<n>`（本物の DPR）と `viewport: null` を渡すと、DPR 1 / 1.5 / 2 のいずれでも `viewer` の内側の大きさがウィンドウと一致する。ページ上のオーバーレイを高解像度で撮る・検証するときは、エミュレーションではなくこのフラグを使うこと。

## CI（GitHub Actions）

`.github/workflows/ci.yml`（#34）。`main` 向けの PR（作成・更新）、`main` への push、手動実行（`workflow_dispatch`）で、1 つのジョブ（`Verify & E2E`、`ubuntu-24.04`、Node.js 24）が、軽いものから順に走り、失敗したら、そこで止まる: プライバシーチェック → `npm ci` → `typecheck` → `lint` → `test` → 配布用ビルド（混入検査つき）→ Chromium の準備 → `measure --mock=e2e/fixtures/sample-artifact.html --check` → E2E（全 9 スイート、`--retry` なし）。失敗したときだけ、画面の画像と計測の結果を、成果物（`e2e-screenshots`、7 日）として残す。同じ PR に続けて push すると、古い実行は取り消す（`main` の実行は、取り消さない）。守ること:
- **権限・シークレットを渡さない**: `permissions: contents: read`。`pull_request_target` は使わない（フォークの PR のコードに、権限とシークレットが渡る）。Gemini の API キーなどのシークレットは参照しない（E2E と `measure --mock` は、応答を差し替えて動く）。Action は公式の `actions/checkout`・`actions/setup-node`・`actions/upload-artifact`（v7）だけ。checkout は `persist-credentials: false`。
- **プライバシーチェック**: `fetch-depth: 0` で全履歴を取る（既定の 1 では、PR の途中の commit＝追加して、後の commit で消したものを調べられない）。PR の HEAD は、GitHub が作る仮のマージ commit なので、`--base <PR の base.sha>` で PR の全 commit を、`main` への push は `--base <push の前の位置>` を調べる。手動実行と、全 0 の SHA（初回の push）は、既定（`origin/main` との分岐点から）。存在しない SHA は、範囲を黙って縮めず、失敗する（手元で 4 通りを確かめた）。**個人の語（`--terms`）は渡さない**（一覧を、リポジトリにもシークレットにも置かないため）。CI は push の後に走るので、`main` への取り込みは止められるが、公開は止められない。
- **Chromium のサンドボックス**: Playwright（1.65）は、`chromiumSandbox` を指定しないと、どの OS でも `--no-sandbox` を付けて起動する（`playwright-core` の `options.chromiumSandbox !== true` で付与。手元の Windows の E2E も同じ）。そのため、Ubuntu 24.04 の AppArmor（`kernel.apparmor_restrict_unprivileged_userns=1`）による「No usable sandbox」は起きず、`sysctl` は変えていない（#34 の案にはあったが、前提が当てはまらなかった）。E2E が確かめる隔離（CSP・iframe の `sandbox` 属性・不透明 origin・別プロセスの iframe・`frame-src`）は、OS のサンドボックスではなく、ブラウザの仕組みなので、`--no-sandbox` でも検査は有効。OS のサンドボックスも有効にして走らせるなら、`launchExtension` に `chromiumSandbox: true` を足し、CI に `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` を足す（手元の実行にも影響するので、していない）。
- **ブラウザとフォント**: `npx playwright install --with-deps --no-shell chromium`。E2E と計測は `channel: "chromium"`（新しいヘッドレス）で、完全版の Chromium を使うので、ヘッドレス専用の版（headless shell）は取らない。`--with-deps` は、Ubuntu 24.04 で、日本語の `fonts-ipafont-gothic`（と `fonts-wqy-zenhei`）を含む依存関係を必ず入れる（`installDeps` が `tools` の群を常に足す）ので、`fonts-noto-cjk` などは足していない。
- **残す出力の置き場所**: 計測と E2E の手順だけ、`PAGEVIZ_OUT_DIR` を `${{ runner.temp }}/pageviz-out` にして、画面の画像と計測の結果を、その下（`pageviz-<スイート名>-<ランダム>/`・`pageviz-measure-<ランダム>/`）に残し、失敗時に、そのフォルダごと保存する（#23。以前は `TMPDIR` を変えて、固定の名前の画像を拾っていた）。出力先を変えたら、成果物の `path` も直すこと。
- **`measure --check`**（`scripts/measureCheck.mjs`。`measureCheck.test.mjs` が確かめる）: 以前は、計測が失敗しても、終了コードが 0 のままで、CI に入れても、例外で止まらないことしか分からなかった。`--check` は、完了した（`done`）・表示された・応答の形・描画の完了（`pv-armed` が外れる）・部品集が入った・描画用のクラスと隠れた要素が残らない、を調べ、問題があれば終了コード 1。図解の出来（図表の数・色）と表示の方式（逐次か一括か）は、調べない（モデルしだい・`<section>` のない HTML なら一括が正しい）。`opacity: 0` の段落を残す見本で、不合格になることを確かめてある。
- **版の選び方**: Node.js は 24（手元の開発環境と同じ。#34 の案は 22）。runner は `ubuntu-24.04` に固定（`ubuntu-latest` が新しい版に移って、依存関係が急に変わらないように）。Actions は v7（#34 の案は v4 だった）。
- **所要時間**: 手元（Windows）で、E2E が約 5 分（2026-11-30 の実測で 306 秒）、ほかの検査は合わせて約 40 秒。GitHub の runner では、ジョブ全体で 4 分 41 秒〜5 分 24 秒（そのうち E2E は 200〜233 秒。下の「その後の実行」）。リポジトリは private なので、Actions の分数の枠を使う。シャード・OS の行列・ブラウザのキャッシュは、していない（#34 の「検討した他の方法」）。
- **必須のステータスチェック**: GitHub で動作を確かめた後、Ruleset で `Verify & E2E` を、`main` へのマージに必須にする（リポジトリの設定なので、利用者が行う。1 度も走っていないチェックは、選べない）。トリガーに `paths`・`paths-ignore`（文書だけの変更では走らせない、など）を足さないこと: 必須にしたチェックが走らなかった PR は、チェックが「待機中」のまま残り、マージできなくなる。
- **GitHub での最初の実行**（PR #35、2026-11-29）: E2E の前までの手順（PR の仮のマージ commit を含むプライバシーチェック・`npm ci`・型・lint・単体テスト・ビルド・Chromium の準備・`measure --check`）は、すべて通った。E2E は、9 スイート中 8 つ（security・hints・draw・stream を含む）が全項目通り、`theme` が、ダークの 2 回目の起動で、同意の直後の「API キーが未設定です」を待って 30 秒で止まった。原因は、ポップアップの effect の競合（上の lint の節）で、CI の不安定さではなく、遅い PC の利用者にも起きる不具合だった。CPU を 6 倍遅くすると、手元でも 20 回中 20 回再現し、修正後は 20 回中 0 回になった。
- **その後の実行**（いずれも `--retry` なし。修正後の Linux での E2E の全スイートの完走は、確かめた）: PR #36 と、そのマージ後の `main`（2026-11-29）で、全手順が通り、E2E は 340/340（ジョブ全体で 4 分 41 秒・4 分 47 秒）。PR #41 と、そのマージ後の `main`（2026-11-30）でも、全手順が通り、E2E は 350/350（5 分 24 秒・5 分 16 秒）。
- **未検証**: runner（private のリポジトリは 2 コア）での、`--retry` なしでの、E2E の長い目で見た安定性（修正後は 4 回走らせ、4 回とも通ったが、間欠的な失敗の頻度を言えるほどの回数ではない）。手元では、全スイートの実行で `draw` の A が 1 回だけ失敗し、単独では 3 回とも通った（2026-11-30）。原因（#50）: A は、塗り替えを再開（`wipe.resume()`）して `VIEWER_PLAY` が届くと、遅延 0・700ms の `pv-draw` が始まり、そこから別プロセスの viewer を調べる（`waitForFunction` → `holdDrawAt40`）までの IPC の往復が、負荷で 700ms を超えると、`pv-draw` だけが先に終わっていた。再開の前に viewer へ `animationstart` で全アニメーションを止める備えを入れ（`holdDrawOnStart`）、塗り替えの停止も、2 つ目の開始の瞬間に行うようにした。全スイートでの再現の頻度は、未計測。

## ビルドの仕組み

`scripts/build.mjs` が起動時に 1 回だけ `dist/` を空にした上で、Vite の JS API を 5 回呼ぶ（すべて `emptyOutDir: false` にそろえ、`--watch` 中に UI ファイルだけを編集しても `background.js` 等が消えないようにしている）。`vite.config.ts` は存在しない（vitest 用は `vitest.config.ts`）。

- popup / options（React）: 通常のマルチ HTML ビルド（1 回）。`public/`（`manifest.json`・`viewer.html`・`shell.html`）もここで `dist/` にコピーされる。
- background / content / viewer / shell: それぞれ **単一ファイルの IIFE**（4 回。`src/<name>/index.ts` → `dist/<name>.js`）。コンテンツスクリプトは ES モジュールとして読み込めず、`chrome.scripting.executeScript({ files: ["content.js"] })` で注入されるため。import は束ねられるので、共有コードは `src/shared/` に置いてよい。
  - **IIFE は strict で出力する**（`rolldownOptions.output.strict: true`。先頭に `"use strict"`）。Rolldown の既定（`'auto'`）では付かず、非 strict で動いていた。viewer では、生成物のスクリプトが、非 strict の関数の `caller`・`arguments` や、`Error.prepareStackTrace` の `getThis()` から、呼び出し中の引数（親とのポートのイベント）を辿れた（#37）。外さないこと。
  - **開発用のキー（`__DEV_API_KEY__`）は、background にだけ渡す**（#23）。content・viewer・shell には、常に空文字を渡す（`content.js` は一般のページに注入され、`viewer.js`・`shell.js` は `web_accessible_resources` で公開される。共有のモジュールの import の形が変わっても、キーが混ざらない）。

## アーキテクチャ

処理は 3 つの実行コンテキストにまたがる。1 ファイルだけ読んでも流れが分からない。全体の流れ（分岐・エラーコード・メッセージ）は、リポジトリ直下の `PageViz-flow.drawio`（draw.io）に図示してある。分岐やエラーコードを変えたら、図も更新すること（draw.io で直接編集できる）。

1. **ポップアップ**（`src/popup`）: `START` / `RESTORE` / `CANCEL` / `GET_STATE` をサービスワーカーへ送るだけ。同意・API キーの判定はせず、`START` の応答が `NO_CONSENT` なら同意画面、`NO_API_KEY` なら設定画面への誘導を出す。判定の一元化先はサービスワーカー。
2. **サービスワーカー**（`src/background`）: `jobs.ts` の `startJob` が全体を制御する。同意・キー確認 → URL 検証 → `content.js` 注入 → `EXTRACT` → `gemini.ts` で生成（SSE。完結した `<section>` が届くたびに、`RENDER_START` / `RENDER_CHUNK` / `RENDER_END` で**逐次に**表示。切り出せなければ、`RENDER` で一括）。Gemini との通信はここだけ。
3. **コンテンツスクリプト**（`src/content`）: `extract.ts`（本文抽出）と `overlay.ts`（表示・解除）。リスナーは `window.__pagevizLoaded` で重複登録を防ぐ。

メッセージ型は `src/shared/messages.ts` が唯一の定義。設定画面（`src/options`）はサービスワーカーを介さず、`src/shared/storage.ts` で直接 `storage.local` を読み書きする。

**処理状態**はタブごとに `chrome.storage.session`（キー `job:<tabId>`）に置く。ポップアップは `storage.onChanged` で購読するので、閉じて開き直しても追従する。サービスワーカーはタブのクローズ・ページ遷移（`status: "loading"` および、同一ページ内ハッシュ・同じ URL への `pushState`/`replaceState` を除く SPA の URL 変化）で状態を捨て、SPA 遷移時は残っているオーバーレイも取り除く。表示したページの URL（`#` 以前）は `jobUrl:<tabId>` にも保存し、サービスワーカー再起動後（メモリの `tabUrls` が失われた後）の `#hash` 移動を見分ける（状態が `done` のときだけ参照）。`NO_CONSENT` / `NO_API_KEY` は状態として残さず（前回のエラーも消して）、応答でだけ返す。

**「中止」**（生成中の画面のボタン → `CANCEL` → `jobs.ts` の `cancelJob`）: Gemini への通信を**実際に打ち切り**（`AbortController`）、状態を「待機」に戻す。元のページには何もしない。エラーではなく正常な中断として扱う（`JobCancelledError`、`src/background/cancel.ts`）。守ること:
- 実行中の処理は、タブごとにメモリ上の `runningJobs`（`cancelled` の旗・`AbortController`・世代番号・`streamId`）で持つ。`startJob` は、非同期の処理に入る**前**に登録する（準備の途中で中止されても効くように）。サービスワーカーが再起動して失われても、そのとき処理自体も止まっているので問題ない。
- 通信中でない段階（本文の抽出など）は打ち切れない。そのため、**各段階の境目で `ensureActive()`** を呼び、中止済み・タブ閉鎖済み・後続処理への置換済みなら次の段階に進まない（前提確認の各待機後、`enter` の前後、抽出の後、表示の後、完了の書き込みの前後）。
- **中止された古い処理自身は状態を書かずに終わる。** 「待機」を書くのは明示的な解除・リセット経路（`cancelJob`・`restoreJob`・`OVERLAY_CLOSED`・タブ遷移/クローズ、および未同意/キー未設定時の前回エラー消去）だけとし、タブごとの世代番号と直列キューによって、後から始まった**新しい処理の状態を上書きしない**。同様に、`finally` で `runningJobs` から消すのは、自分のときだけ（新しい処理の登録を消さない）。
- 重ねた表示が出ている段階（`job.render` が `none` 以外。`stream` = 逐次、`bulk` = 一括）まで進んでいた処理が中止されたときだけ、`streamId` を指定した `RESTORE` で自分の表示だけを取り除く（古い処理が、新しい処理の表示を取り除かないため。新しい処理が始まっているときは、逐次の表示だったときだけ送る）。
- 状態を書く・戻す経路は、`jobs.ts` の関数にそろえてある: 処理自身の書き込みは `writeStateIfCurrent`（書く直前に、まだ現行のときだけ）、中断は `interruptJob`（世代番号を進め、同期的に打ち切る）、「待機」へ戻すのは `resetIfCurrent`（世代番号が `interruptJob` で得たままのときだけ）。新しい経路を足すときも、これを使うこと。前提条件の確認は `checkPrerequisites`。
- 生成中は「ページを図解する」ボタンを隠す（押せないボタンと「中止」を並べない）。中止後は「生成を中止しました。元のページは変更されていません。」を出す。
- 「待機」に戻せない「処理中」のまま残った古い状態も、「中止」で消せる。
- **タブが閉じられた・ページが移動した**（`tabs.onRemoved` / `onUpdated` の `loading` および SPA の URL 変化）ときも、`abortRunningJob` で実行中の処理を打ち切る（残すと、新しいページでの開始が「処理中」と判断されて詰まったり、閉じたタブの孤立状態が `storage.session` に残ったりする）。状態は、リスナー側のハンドラが「待機」にする。`e2e/cancel.mjs` の F が確かめる。

**生成中の円形プログレスバー**: `loading` 状態は `stage`（`prepare` → `extract` → `generate` → `render`）と、`startedAt`（全体の開始）・`stageStartedAt`（段階の開始）を持つ。`startJob` が段階に入るたびに `storage.session` を更新し、ポップアップ（`GenerationProgress.tsx`）が購読して表示する。進み具合の計算は `src/popup/progress.ts` の `estimateProgress`。Gemini の生成には進捗を返す仕組みがなく所要時間も分からないため、**段階は実際の状態に基づき、各段階の中は時間に応じた「目安」で動かす**。守ること:
- 100% に到達させない（完了は `done` のときだけ）。指数関数は浮動小数点で 1 になるため、段階内の割合を `MAX_STAGE_FRACTION` で頭打ちにしている。
- 中央は割合ではなく経過秒数を出す（偽の精密さを避ける）。画面に「進み具合は目安です」と明記している。
- 止まって「処理中」のまま残った古い状態（孤立。サービスワーカー再起動後は、メモリ上の `runningJobs` に処理がないのに `storage.session` が `loading`）は、時間を待たず、再実行で新しく始められる（書きかけの表示がありうる段階 `generate`/`render` なら、先に `RESTORE` で取り除く）。「中止」も同じ段階の孤立状態なら `RESTORE` も送る。`chrome.tabs.onReplaced`（プリレンダー等でのタブの置き換え）は、消えた側のタブを `onRemoved` と同じに片付ける。

**上書き表示の方式**: 元のページには手を加えず、全画面のオーバーレイ（closed Shadow DOM 内の iframe）を重ねる。解除はオーバーレイを外すだけなので、元の表示は必ず復元できる。AI が生成した HTML/JS は `viewer.html`（マニフェストの `sandbox.pages`）の中で実行する。この文書は不透明 origin で、拡張機能 API にも外部ネットワークにも届かない（sandbox CSP の `default-src 'none'`）。viewer は、生成物を書き込むとき、`<head>` の直後に**図解の部品集**（`src/viewer/kit.ts`。下の「図解の部品集」）を入れる。メッセージの型と解釈は `src/shared/messages.ts`。一括: `VIEWER_READY` → `VIEWER_RENDER`（`{ html, animate }`）→ `VIEWER_PLAY`。逐次: `VIEWER_READY` → `VIEWER_STREAM_START`（`{ html, animate }`）→ `VIEWER_STREAM_CHUNK` → `VIEWER_STREAM_END`（`{ html }`。打ち切りの情報は、viewer には送らない。下の「Top Layer と打ち切りの通知」）。塗り替えの終了で `VIEWER_PLAY`。

**viewer の隔離**（#4・#5。`e2e/security.mjs` が、攻撃を実際に試して確かめる。変更前のビルドでは 8 件が失敗する）: 悪意のあるホストページと、プロンプトインジェクションで書かされた生成物を、どちらも信頼しない。
- **構成**: ページに重ねる iframe（`sandbox="allow-scripts"`・`referrerPolicy="no-referrer"`）は、`viewer.html` ではなく、**殻**（`shell.html`・`src/shell/index.ts`）を読み込む。`viewer.html` は、殻の子フレームになる。
- **外への移動を防ぐ**: CSP の `default-src 'none'` は、ページの移動を制限しない。生成物が `location = "https://…?d=ページ由来のデータ"` とすると、データが URL に載って外へ出る。サブフレームの移動は、**埋め込んでいる側の文書の CSP**（`frame-src`）で検査される。ホストページの CSP は決められないので、CSP を決められる殻（`frame-src 'self'`）を挟み、`location`・`assign`・`replace`・`window.open(_self)` などを、ブラウザに、要求ごと拒否させる（拒否されたフレームは、エラーページ `chrome-error://` になる。データは出ない）。`allow-popups`・`allow-forms`・`allow-top-navigation` は与えず、`form-action 'none'`・`base-uri 'none'` を足した。**Navigation API（`navigate` イベント）での取り消しは、sandbox の文書では発火せず、使えない**（実ブラウザで確かめた）。
- **リンク**: 文書の中では、移動させない。同一文書内の `#アンカー` は、その場で対象要素へスクロールさせる（空の新しいタブは開かず、`location` も変えない）。外部へのリンクは、利用者本人のクリック（`isTrusted`）だけを `VIEWER_OPEN_LINK` で親に伝え、親が、直前のユーザー操作を確かめて、http・https の絶対 URL を、`noopener` の新しいタブで開く。`javascript:`・`data:`・相対 URL・スクリプトが起こしたクリックは、開かない。`<base target="_blank">` は入れない。
- **接続（ホストページの割り込みを防ぐ）**: viewer が `window.parent.postMessage(READY, "*")` を出していたため、ホストページの main world のスクリプトが、`event.source` を得て、先に任意の HTML を送れた（`window.frames[n]` は、closed Shadow DOM の中の iframe も数える）。今は、親が、使い捨てのトークンを iframe の URL のフラグメントに入れ、`MessageChannel` のポートを `VIEWER_INIT` で 1 回だけ渡す。ホストページは、cross-origin の iframe の URL を読めず、ポートも見えない。以後は、ポートの上だけ。トークンの検証は、殻と viewer の両方で行う。
- **メッセージの送信元・形の検証**: `src/shared/messageGuard.ts`。サービスワーカーは、START・RESTORE・CANCEL・GET_STATE を、**拡張機能のオリジン**（`chrome-extension://<id>/`）のページからだけ、`OVERLAY_CLOSED` を、タブの最上位フレームのコンテンツスクリプトからだけ受け付ける。`tabId` は 0 以上の整数。`sender.tab` の有無では判定しない（E2E は、`popup.html` をタブとして開いて送るため）。コンテンツスクリプトは、同じ拡張機能のサービスワーカーからの、正しい形の依頼だけを受け付ける。
- **`web_accessible_resources`**: `shell.html`・`shell.js`・`viewer.html`・`viewer.js` を、http・https のページに公開している。最上位がホストページなので、殻の中から開く `viewer.html` も、載せないとブラウザに拒否される。**`use_dynamic_url: true` は、適用していない**: 殻は、コンテンツスクリプトが開くので許可されるが、殻の中の `viewer.html`（静的な URL）が拒否されて、動かなくなる（動的な URL を、sandbox の殻へ渡す手段がない）。2026-11 に、`dist/` の一時コピーのマニフェストだけに足して、`e2e/security.mjs` を流して再確認した（`RENDER_FAILED`・表示用ページの読み込みのタイムアウトで、ほぼ全項目が失敗する）。**残る課題**: 任意のサイトが、`chrome-extension://<id>/shell.html` の読み込みの成否で、PageViz の導入を判別できる（拡張機能のフィンガープリント）。トークンを知らないので、埋め込んでも、描画させられない。
- **DOM Clobbering への備え**（#22。`src/viewer/natives.ts`）: 生成物が、名前（`name`・`id`）つきの要素で、`document` やフォームの組み込みのプロパティを覆い隠せる（`<img name="write">` で `document.write`、`<img name="defaultView">`、`<form><input name="closest">` で `form.closest`・`classList`・`style`・`children` など。`Document` と `HTMLFormElement` は、名前つきの要素が優先される）。変更前のビルドで、実 Chromium で再現した（`document.write is not a function`＝2 つ目以降の単位が届かない、`closest is not a function`＝**リンクの阻止が効かず、`<a>` の中のフォームを押すと viewer が移動した**）。対策: 生成物が書き込まれる前に、必要な関数・アクセサを、プロトタイプから取り出して保持し、対象を明示して呼ぶ（`call`）。`draw*.ts`・`guard.ts`・`index.ts` は、**`document.write`・`doc.body`・`el.classList`・`el.style`・`el.closest` などを直接使わず、`natives.ts` の関数を使う**こと（`doc.defaultView` も覆い隠せるので、`window` を使う）。描画アニメーションは、失敗に強くしてある: `settle` は、全体の隠し（`html.pv-armed`）を最初に外し、各段を独立に `try/catch` する。`play`・`extend`・`finish`・観測の通知・`animationend` は、例外が起きたら、外へ出さず、`settle` して完成形にする。`natives.ts` は、lint の `unbound-method` を許可している（保持して呼ぶのが目的）。
- **組み込みの差し替えへの備え**（#37・#4。`src/viewer/primordials.ts`・`natives.ts`）: 生成物のスクリプトは、viewer と同じ Realm で動き、組み込みのプロトタイプを**差し替えられる**（覆い隠しではない）。変更前のビルドで、実 Chromium で、次を確かめた: `MessageEvent.prototype` の `data` の getter を差し替えると、viewer が `event.data` を読んだ瞬間に、`this.target`（親とのポート）を奪える。`MessagePort.prototype.postMessage` を差し替えると、リンクを伝えるときに、`this` としてポートを受け取る。非 strict の関数の `caller`・`arguments`、`Error.prepareStackTrace` の CallSite の `getThis()` でも、呼び出し中のイベント・ポートを辿れた。ポートを奪うと、利用者が図解の（リンクではない）どこかを 1 回押すだけで、`VIEWER_OPEN_LINK` で、任意の URL を新しいタブで開かせられた。さらに、`Function.prototype.call` を差し替えると、保持した関数を `fn.call(…)` で呼んだときに、その関数（取り除きを通らない、元の `document.write` や `innerHTML` の setter）を、`this` として受け取れた。対策: ① `primordials.ts` の `uncurryThis`（`Function.prototype.call.bind(fn)`。呼ぶときに、プロパティを引かない）で、組み込みを呼ぶ。`natives.ts` の関数は、すべてこの形。**保持した関数を `.call`・`.apply` で呼ばない**こと（`Reflect.apply` は、読み込み時のもの＝`reflectApply` を使う）。② ポートとイベントは、`messageDataOf`・`eventTargetOf`・`preventDefaultOf`・`postToPort` で扱う（`isTrusted` は、イベントごとの変更できないプロパティなので、そのまま読んでよい）。③ ビルドを strict にする（上の「ビルドの仕組み」）。④ `lockStackTraces` で、`Error.prepareStackTrace` を undefined のまま変更不可にする。`e2e/security.mjs` の F が確かめる。**限界**: 同じ Realm で動く限り、すべての組み込みを守ることはできない。守っているのは、ポート（親への唯一の連絡手段）と、外への通信の阻止（`hints.ts`）だけ。描画アニメーションなどは、生成物が壊せる（壊しても、生成物自身の表示が崩れるだけ）。なお、**外部へのリンクを、利用者が押すと開く**のは、設計上受け入れている（URL にページ由来のデータを載せられる）。透明なリンクを画面いっぱいに置けば、「どこを押しても開く」も作れる（ポートの奪取がなくても）。`window.open` がユーザーアクティベーションを消費するので、1 回のクリックで開くのは 1 タブだけ（実測。3 件送っても 1 タブ）。開く前に、親の画面（Shadow DOM）で URL を見せて確かめる案は、未実装（利用者の判断待ち）。
- **リソースヒント・WebRTC による外への通信**（#4。`src/viewer/hints.ts`、`e2e/hints.mjs`）: CSP の `default-src 'none'` は、読み込み（fetch・img・script・style・font・media・frame・form・ping・beacon・WebSocket、`<link rel="prefetch|modulepreload|preload|stylesheet|icon">`、Speculation Rules）を止めるが、次は**止まらず、外のサーバーへ届く**ことを、実 Chromium で確かめた: `<link rel="prerender">`（接続に加え、**パス・クエリつきの要求そのもの**）、`<link rel="preconnect">`（ホスト名の解決と接続）、`RTCPeerConnection` の STUN（UDP）。生成物のスクリプトが作った `<link>` も同じ。**新しい window（別の実行環境）を作る経路**（`about:blank`・`srcdoc`・`javascript:`・`data:` の iframe、`object`、`embed`）は、CSP の `frame-src` で止まる（`SecurityError`・window なし）ので、この window の中の対策が迂回されない。**この前提は、CSP の `frame-src` を緩めると崩れる**。対策: ① 生成物の HTML から `<link>` を**すべて**取り除く（rel の値では選ばない。文字参照・大文字小文字でもすり抜けられない）。**線形時間の走査**にした（正規表現だと、閉じていない `<link` を並べた文字列で、文字数の 2 乗になり、viewer を固められる。取り除いた後に走査し直す方法も、`<<<<link>link>link>…` で 2 乗になる）。タグ名は、`<` の次から区切り（空白・`/`・`>`）の前まで（HTML の解釈と同じ。タグ名の途中の `<` は、タグ名の一部）とし、その最後の `:` または `<` の後ろが `link` なら、**最初の `<` から**取り除く。**取り除いた後に、つながってできる `<link>`**（#40。`<<link>link rel="prerender" …>`・`<l<link>ink …>`。以前は、消した後の続きを調べ直さず、実 Chromium で、表示しただけで外へ要求が届いた）は、これでできない。念のため、取り除いた場所に空白を 1 つ置く（`<` の直後が空白なら、タグにならない）。接頭辞つきの `<h:link …/>`（XML の断片の解釈で、XHTML の link になる）も取り除く。**`<script>`・`<style>` の中と思われる範囲**（#50。字句だけで推測する: `<script`・`<style` の開始から、対応する終了タグまで）の `<link` は、取り除かず、`<` の直後に `/**/` を挟む（`<link` → `</**/link`。`</` は、HTML では終了タグか bogus comment で、開始タグの `<link>` には、決してならない。JavaScript では `/**/` はコメントなので、`if (a<link && b>0)` の意味が変わらない。取り除くと、`SyntaxError` になった）。推測が外れても安全側（範囲の外を中と誤認しても、`<link>` にはならない）。末尾の `x<10`・`<50%`（`<` の直後が英字・`<`・`:`・`/` のいずれでもない）は、保留せず、そのまま出す（保留して捨てると、数値が欠けた）。② **書き込みをまたぐ `<link>`**: 終わっていないタグ名（`<`・`<l`・`<lin`・`<p` など。続きで、`<p<link>` になりうるので、名前によらない）と、閉じていない `<link` は、次の書き込みまで保留し、つなげてから調べる（属性の値に `</section>` を入れて、表示の単位をタグの途中で分ける手口や、`document.write` を 2 回に分ける手口を、塞ぐ）。viewer 自身（`filterWrite`）と、生成物の `document.write`（`scriptWriteFilter`）は、**別の流れ**で扱い（共有すると、生成物が書いた `<lin` の保留が、後の viewer の書き込みの先頭に巻き込まれた。#50）、文書を開き直すとき（`openDocument`）に、どちらも `resetWrites` する。③ スクリプトが `<link>` を作る経路を、**足される前に**塞ぐ（`guardLinkSinks`。置き換えは変更不可）。作る経路: `createElement`・`createElementNS`・`DOMImplementation.createDocument`（`link` は `span` にする）・`customElements.define` の `extends: "link"`（拒否）。文字列から作る経路: **名前に `HTML` を含むメソッドとアクセサ**を、対象のプロトタイプ（`Element`・`ShadowRoot`・`Document`（静的なものも）・`Range` など）から列挙し、`HTML_ARGUMENT_INDEX` にあるもの（`innerHTML`・`outerHTML`・`insertAdjacentHTML`・`setHTML(Unsafe)`・`append`/`prepend`/`before`/`after`/`replaceWith` の `HTML(Unsafe)`・`parseHTML(Unsafe)`）は、`<link>` を取り除いて通し、**`stream` で始まるもの（WritableStream で書き込む）と、一覧にないもの（ブラウザに新しく足された API）は、使えなくする**（`getHTML`・`createHTMLDocument` は、そのまま）。Chromium 159 で、`appendHTMLUnsafe`・`beforeHTMLUnsafe`・`streamAppendHTMLUnsafe` が、塞がれずに通り、外へ要求が届いた。ほかに、`createContextualFragment`・`execCommand("insertHTML")`（Chrome は、`<link>` を落とすが、念のため）・`document.write`。**XML の解析は使えなくする**（`DOMParser` の `text/html` 以外の型は、例外。XML では、実体参照 `<!ENTITY e "&#60;link …">` で、文字列の検査をすり抜けて、link を作れた。`XSLTProcessor` も消す。この Chromium にはない）。**守りの処理そのものを迂回させない**: 組み込みは `primordials.ts` のもの（`stringIndexOf`・`toText` など。正規表現・`toLowerCase` は使わない）を使い、元の関数は `reflectApply` で呼ぶ。引数の ToString は 1 回だけ行い、調べた文字列を渡す（`toString` が、1 回目は `span`、2 回目は `link` を返す、値の二度読みを防ぐ）。オプションのオブジェクト（`define` の `extends`）も 1 回だけ読み、自分のプロパティとして作り直して渡す（`Object.prototype` の getter を通らない）。引数の配列は、渡された範囲だけを書き換える。変更前のビルドで、実 Chromium で、`Function.prototype.call`・`String.prototype.indexOf`・`toLowerCase`・`RegExp.prototype.test` の差し替え、`createElement`・`createElementNS`・`define` の二度読み、XML の 3 経路の、どれもが通った（`e2e/hints.mjs`）。viewer 自身の書き込みは、`filterWrite(prepareDocument(html))` の順（部品集を入れる処理も文字列の加工なので、前の表示の生成物が `String.prototype` を差し替えていると、加工の結果に `<link>` を混ぜられる。取り除きは、書き込む直前にかける）。**足された後に外す方法は、間に合わない**（`prerender` の要求は、足された瞬間に出る。実測した）。④ `RTCPeerConnection`・`webkitRTCPeerConnection` を使えなくする（変更不可）。⑤ `kit.ts` が `<meta http-equiv="x-dns-prefetch-control" content="off">` を入れる（**効果は未検証**）。**限界**: 文字列から DOM を作る経路は多く、名前に `HTML` を含まない新しい API が足されると、塞げていない口が増えうる。同じ Realm で動く限り、組み込みの差し替えへの備えも、完全ではない（今回の 16 経路は、塞いだことを確かめた経路にすぎない）。ブラウザの、`<a href>` のホスト名の DNS 先読みは、観測できていない（`x-dns-prefetch-control` で止まる想定。未検証）。**完全に塞ぐには、生成物の JavaScript を実行させない（CSP の `script-src` から `'unsafe-inline'` を外す、または iframe の sandbox から `allow-scripts` を外す。前者は、viewer 自身のスクリプト（`'self'`）を残せる見込みだが、未検証）しかない**。静的な図・表だけになり、インタラクションを使えなくなる（プロンプトは、`<script>` を「必要なときだけ」と指示している）。この判断は、利用者に委ねる（2026-11-30 時点で、未決定。スクリプトは実行する）。
- **Top Layer と打ち切りの通知**（#22。`src/content/overlay.ts`）: ホストの `z-index` が最大でも、ページ側の popover・`<dialog>.showModal()`・全画面表示（Top Layer の要素）の下に潜り、ページが、結果の上に、自分の画面を重ねられた。ホストを `popover="manual"` にして Top Layer に載せ、ページが後から足したら、`hidePopover` → `showPopover` で載せ直す（同じ処理の中で続けて行うので、描画は挟まらず、ホストの中のフォーカスも外れない。実測。自分自身の切り替えには反応しない。popover 非対応なら、従来のまま）。**載せ直しのきっかけ**（#38）: ① **覆われたこと**。Shadow DOM の最前面に、全画面・透明・`pointer-events: none` の見張り（`.sentinel`）を置き、IntersectionObserver v2（`trackVisibility: true`・`delay: 100`）で見る。何かに覆われると `isVisible` が false になる。DOM のイベントではないので、ページは止められない。ブラウザが描画の重なりで判定するので、`pointer-events: none`・半透明・透明・1px の要素・closed Shadow DOM の中の popover・modal dialog にも反応する（実 Chromium で確かめた。`elementFromPoint` は `pointer-events: none` の要素を飛ばすので、使わない）。見張りには、透明度・変形を持たせないこと（IntersectionObserver v2 は、それらがあると、覆われていなくても「見えない」とする）。覆われたままなら、250ms おきに試し直す（`isVisible` が変わったときしか知らせないため）。② ページの `toggle`・`fullscreenchange`・`<dialog>` の `open` 属性（速く反応するための経路。以前はこれだけで、ページが `window` の capture で `stopImmediatePropagation()` を呼ぶと止められ、`toggle` は composed でないので、ページの Shadow DOM の中の popover にも気づけなかった）。**上限は、通算ではなく、時間あたり**（`src/content/promotion.ts`。1 秒に 5 回まで。超えた分は捨てずに遅らせる）。以前は通算 50 回で、ページが popover を 50 回以上出し入れすると、使い切って、それ以後は載せ直さなかった。`e2e/security.mjs` の E4〜E9 が確かめる（変更前のビルドで 6 項目が失敗する）。負荷: 結果を表示したまま、裏のページが回り続ける条件で、ページのプロセスの CPU 時間は、5 秒あたり 11〜17ms（変更前は 11〜13ms。ばらつきの範囲）、レイアウト・スタイルの再計算は 0 回。**限界**: ページが、こちらの載せ直しのたびに、載せ直し返すと、載せ合いになる（最後に載せた側が上。こちらは上限の範囲で続けるので、画面がちらつき、利用者は異常に気づける）。完全には防げない。ページが `showModal()` で開いている間は、ホストも含めて操作できない（inert）。見た目の上では結果が上に出るが、その間は閉じるボタンを押せない。IntersectionObserver v2 に対応していないブラウザでは、② だけで動く（Chrome は 74 から対応）。**ホストの inline style は `all: initial !important` などを持つこと**（UA の popover の既定の `width: fit-content` で、幅・高さが 0 になる。調査中に、これを忘れて、「載せ直しが効かない」と誤認した）。**打ち切り（`MAX_TOKENS`）の通知は、生成物の文書（viewer）の中ではなく、オーバーレイの Shadow DOM（closed）の中の帯**として出す（`TRUNCATED_NOTICE_TEXT`）。以前は、viewer の中に HTML で書き込んでいて、生成物の CSS・スクリプトで隠したり消したりでき、利用者が打ち切りに気づけなくなりうる。`VIEWER_STREAM_END` には、`truncated` を載せない。テストは、`e2e/helpers/shadow.mjs`（CDP）で読む。
- **送るタイトル・URL**（#22。`src/shared/pageMeta.ts`）: URL のユーザー名・パスワード・フラグメント（認証のトークンが載ることがある）を除き、http・https 以外は空にし、長さの上限（URL 2,000 字・タイトル 300 字）を設ける。コンテンツスクリプトで 1 回、サービスワーカー（`jobs.ts` の `extractFromTab`）で、もう 1 回通す（`sanitizePage`）。サービスワーカーは、受け取った抽出結果を信用せず、本文を `MAX_PAGE_CHARS` で切り、URL が対象のページ（`isSupportedUrl`）でなければ、Gemini へ送らず `UNSUPPORTED_PAGE` にする。
- **本文抽出で、CSS で見えない文字を除く**（#22。`src/content/extract.ts` の `pruneHidden`）: 計算済みのスタイルで、`display: none`・`opacity: 0`・`content-visibility: hidden`（要素ごと）、`visibility: hidden`・`font-size: 0`（その要素の直接の文字だけ。子孫が上書きしていれば残す）を除く。複製（計算済みのスタイルが取れない）と生きた DOM を、同じ形のまま並べてたどる（元のページには、書き込まない。並びが合わなければ、その要素の中身を捨てる）。祖先が `display: none` の中にある `main` は使わない。視覚的に隠した、スクリーンリーダー用の文字（`clip`・位置の移動）は、除かない。**限界**: スクロールで現れる演出（`opacity: 0` のまま待つもの）の本文は、含めない。実 Chromium で、約 9 万要素で 0.54 秒（約 4.5 万で 0.24 秒）。

**切り替えのアニメーション**（`overlay.ts` の `playReveal` / `playConceal`）: 結果を上から下へ塗り替えるように見せる。iframe の `clip-path` を上端から下端へ広げ、その縁に光る「筆」（`.brush`）を同じ長さ・同じ緩急で走らせる（1.4 秒、`cubic-bezier(0.45, 0, 0.2, 1)`。「ぬるっと」始まり・止まる形で、弾ませない）。守ること:
- 結果が届くまで iframe は `clip-path` で完全に隠し、元のページを見せる（白い画面を先にかぶせない）。
- `prefers-reduced-motion: reduce` ではアニメーションなしで即表示する。
- `showOverlay` はアニメーションの完了を待たない。タブが裏にあると描画が止まり、`RENDER` の応答が返らず処理が「処理中」のまま残るため。
- 終了後は `clip-path` を外し、アニメーションを `cancel()` して通常の表示に戻す。
- **解除は逆向きの演出**（`hideOverlay(true)`、1.0 秒）: 結果を下から上へ引き戻し、元のページが下から現れる。表示アニメーションの途中で解除されたら、`Animation.reverse()` でその位置から**逆再生**する（新しいアニメーションを作らない。途中で急に消えない）。すでに表示し終えていれば、逆向きのアニメーションを新しく作る。終わったら取り除き、スクロール固定もここで解除する。
- `hideOverlay()`（引数なし）は演出なしの**即時除去**。失敗時のやり直しと、別の結果での置き換え（`showOverlay` の冒頭）に使う。解除中に即時除去を求められたら、演出を打ち切る。
- 状態は `phase`（`loading` → `revealing` → `shown` → `closing`）で管理する。`removeOverlay` は何度呼んでも安全で、後から作られた別のオーバーレイの状態は壊さない。タブが裏にあって演出が進まなくても取り除かれるよう、保険のタイマーを置いている。

**図表の描画アニメーション**（二段目。`src/viewer/draw.ts`（観測・タイマー・状態）・`drawCollect.ts`（対象の収集）・`drawStyle.ts`（CSS と印の付け外し）・`drawPlan.ts`（開始時刻・棒の判定・時間定数）。時間は `drawPlan.ts` の `STEP_DURATIONS_MS`、緩急は `constants.ts` の `EASE_CURVE` が唯一の定義。逐次の追記では、後ろに別の要素が続く＝閉じた要素の内側を、`ctx.complete` で再走査しない。単体テストは `draw.test.ts`・`drawCollect.test.ts`）: 塗り替えで現れるのは、完成した図解ではなく**白いキャンバス**（生成物の地。ライトは白、ダークは濃い灰で、モードに追従する）。その中で、図・表・文章が順に描かれる。「元のページ →（上から下へ）→ 白いキャンバス →（描画）→ 完成形」。
- 流れ: `showOverlay` が `VIEWER_RENDER` に `animate`（= `canAnimate()`）を添えて送る。`animate` が true なら、viewer は書き込んだ直後に `startDrawing` で図表を**描画前の状態**にして待つ。塗り替えが終わると（`playReveal` の `finish`）、`overlay.ts` が `VIEWER_PLAY` を送り、viewer が描き始める。塗り替えの途中で解除（逆再生）されたら、合図は送らない。
- 動きの定義（CSS）は viewer がこちらで固定し、**モデルには書かせない**（出力は変わらない。`OUTPUT_BUDGET_CHARS`・`MAX_TOKENS` に影響しない）。クラスと順序は、**DOM の並び順**で自動付与する: 塗りなしで線だけの `path`/`line` などは `.pv-draw`（`stroke-dashoffset`。長さは `getTotalLength()`。`.pv-on.pv-draw` にも `!important` を付けてインライン破線のフライング表示を防ぎ、矢印の先端は線が引き終わるまで出さない。ただし `pathLength` 属性つき図形や、`stroke-dasharray`/`stroke-dashoffset` を持つ `circle`/`ellipse`＝ドーナツグラフの部分円弧は、100% 円への化けを防ぐため `.pv-pop` にする）、幅と下端（または高さと左端）がそろい、伸びる方向の長さが 2 種類以上ある、3 本以上の `rect` は棒として（同じ大きさの箱が並ぶだけのフローチャートは、棒にしない） `.pv-grow-y` / `.pv-grow-x`（`scale`、基線から伸びる）、そのほか（箱・文字・`use`・`foreignObject`・表（背景や枠線があれば表自身も先頭に含める）と行・`.viz-steps > li` 等のリスト項目・文章のブロック・背景つきのカード）は `.pv-pop`（`opacity` + 軽い `translate`）。`animationend` は擬似要素や `pv-*` 以外のアニメーションでは解除しない。弾ませない（`--pv-ease`）。棒の判定などの計画は `drawPlan.ts`（単体テストあり）、DOM の操作は `draw.ts`。
- 画面に入った単位（図・表・文章のブロック）から描く（`IntersectionObserver`）。同時に入ったものは文書の並び順で、前の単位が終わるのを待って**直列**に始める。1 つの図で最後の要素が出終わるまで約 2.4 秒（`DRAW_UNIT_MAX_MS`。要素が多いと間隔を詰める）、描き始める期限は合図から約 10 秒（`DRAW_TOTAL_MAX_MS`。超えた分は即表示）。
- **失敗しても、必ず完成形が見える**（重要）: 隠すのは、viewer のスクリプトが動いた後に、クラス（`html.pv-armed` と各要素の `.pv-*`）を付けて行う。CSS だけで最初から隠さない。合図が `VIEWER_PLAY_WAIT_MS`（4 秒）までに来なければ、viewer 自身が隠れた状態をすべて解く（タブが裏で塗り替えが終わらない場合の保険）。準備で例外が起きても解く。描画後に、付けたクラスと `--pv-*` は要素から外し、作者の指定どおりの見た目に戻す（点線が実線のまま残らない）。`prefers-reduced-motion: reduce` では `animate` が false で、隠れた状態を作らず、完成形をすぐ出す。
- 解除（引き戻し）は変えない。描画の途中で解除されても、オーバーレイごと取り除くだけで、残る状態はない。
- **限界**: DOM 順が描いてほしい順と合わない図でも、壊れず DOM 順に描かれるだけ。合図から約 10 秒を過ぎて画面に入った図は、アニメーションなしで即表示される。`script` が後から足す要素は、隠れず、そのまま見える。体感の長さ: headed の Chromium で、図表の多い見本（カード・フローチャート・棒グラフ・表・画面外の図）を実時間で測ったところ、描画の開始は約 1.6 秒後、**最初の画面が描き終わるまで約 6.3 秒**（ライト/ダークとも）。作者（RI）が実機で見て「いい感じ」と確認済み。長いと感じたら、定数（`constants.ts` の `DRAW_UNIT_MAX_MS`・`DRAW_TOTAL_MAX_MS`、`drawPlan.ts` の `BLOCK_GAP_MS`・`STEP_GAP_MS`）で詰める。実際の Gemini の出力では未測定。
- 逐次の表示でも、この描画アニメーションを使う（下の「逐次の表示」）。追加された部分だけを対象にする（`extend()`）。

**逐次の表示**（`gemini.ts`・`sectionSplitter.ts`・`codeFence.ts`・`sse.ts`・`renderSession.ts`（送信の直列化・失敗と `closed` の伝え方。`chrome.*` に触れず、単体テストできる）・`jobs.ts`・`overlay.ts`・`viewer/index.ts`。親 ⇔ viewer のメッセージ型と解釈は `shared/messages.ts` の `ViewerMessage`・`parseViewerMessage`）: Gemini の応答を、全部届くのを待たず、完結した `<section>` の単位から順に表示する。生成の待ちと、表示（描画アニメーション）の時間を重ねる。
- **通信**: `:streamGenerateContent?alt=sse`。API キーはヘッダー、`AbortController` も従来どおり。`response.body` を読み、`takeSseEvents`（`sse.ts`。先頭 BOM 除去・`\r\r`/`\r\n\r` 区切り確定・終端の単独 `\r` 正規化に対応）でイベントに分け、思考パート（`thought: true`）を除いたテキストの差分を `SectionSplitter` に渡す。SSE でない応答（全体が 1 つの JSON。配列でもよい）も、チャンクとして読む。ストリーム終端に未完結の断片や壊れた JSON がある場合、および `finishReason` が `STOP`・`MAX_TOKENS` 以外（`SAFETY` 等のブロック理由や、`undefined` の途中クリーン EOF）の場合は、単位を送出済みでも正常完了にせず `API_ERROR` にして `RESTORE` する。終わったら、通信を必ず `abort()` する（途中で呼び出し側が失敗・中断したとき、接続を開いたままにしない）。
- **単位**: 最も外側の `<section>…</section>` が閉じるたびに、**文書の連続した切片**として切り出す（最初の単位は、先頭の `<head>`・`<main>` の開きなどを含む。`SectionSplitter` は 1 文字ずつ進む状態機械で HTML コメント・`<style>`/`<script>`・引用符属性・自己終了 `<section/>` を見分け、コードフェンスの言語指定や末尾の補足文も除く）。つなぐと元の文書に戻る。viewer は、書きかけの文書へ**追記する**（`document.open()` を 1 回 → 単位ごとに `document.write()` → `document.close()`）。開いたままの `<main>` の中に後の単位が入るので、一括のときと同じ構造になり、生成物の `<script>` も、書き込まれたときに実行される。プロンプト（`prompt.ts`）で、`<head>` に CSS をすべて先に出す／本文は `<section>` ごとに完結させる／図・表・文章は `<section>` の中に置く／入れ子にしない／`<script>` は最後の `</section>` の後ろ、と指示している。
- **流れ**: 最初の単位が届いた時点で `RENDER_START`（= 塗り替えの開始）→ 単位ごとに `RENDER_CHUNK` → 最後に `RENDER_END`（残り + `truncated`）。**塗り替えは、最初の単位が届いてから始める**（それまでは、元のページと、ポップアップの進捗が見える）。生成の開始と同時に始めると、最初の内容が届くまで、全面が白いキャンバスになるため（作者が選んだ）。送信は、サービスワーカーの連鎖で**直列**にして順序を守り、生成の通信は止めない。送信の失敗は、次の単位・終わりのときに伝える（`gemini.ts` は、`onUnit` が投げたエラーを、API のエラーと取り違えず、そのまま投げる）。
- **フォールバック**: 単位を 1 つも切り出せなかったとき（`<section>` がない・閉じない）は、従来どおり、全体を検証して `RENDER`（一括）で表示する。
- **失敗・中止・解除**（「元ページを壊さない」）: 生成の途中から重ねるので、途中で失敗（通信切断・タイムアウト・応答の中のエラー・異常 `finishReason`・途中 EOF）したら、`renderSession` の `abort()` で未送信キューを止め、`flush()` と `RESTORE`（`streamId` つき）で重ねた表示を確実に取り除いてエラーにする（届いた分を残さない。作者が選んだ）。`RESTORE` は `streamId` つきで送り、**その処理の表示のときだけ**取り除く（古い処理の遅れた送信が、新しい処理の表示を壊さない）。`RENDER_CHUNK` / `RENDER_END` も、`streamId` が違う・すでに取り除かれていれば、`closed: true` を返す。サービスワーカーは、それを中断として扱う（状態は書かない。「待機」を書くのは `cancelJob` と `OVERLAY_CLOSED` だけ、の原則）。利用者が生成の途中で「元の表示に戻す」を押したら、`OVERLAY_CLOSED` で `abortRunningJob` を呼び、通信も打ち切る。
- **打ち切り（`MAX_TOKENS`）**: 単位を 1 つ以上届けていれば、届いた分まで表示し、書きかけの残り（途中の `<script>` を含む）は捨て、オーバーレイの Shadow DOM の通知（画面の下の帯。生成物の文書の中ではない）で「ここで打ち切られました」を示す（`done`）。単位が 0 なら、従来どおりエラー。
- **受信の上限**（#22。`gemini.ts`・`constants.ts`）: 未完結のイベント（区切りの空行が届いていない部分）が `API_MAX_PENDING_CHARS`（100 万字）を超えたら `API_ERROR`（区切りが届かないまま大きなデータが続くと、毎回、全体を走査し直し、二乗の時間とメモリを使う）。本文の累計が `API_MAX_RESPONSE_CHARS`（100 万字）を超えたら、単位を届けていれば `MAX_TOKENS` と同じ「打ち切り」、なければ `API_ERROR`。SSE でない応答は、`content-length` が上限を超えるなら、読まずに中断する。単位を切り出した後は、本文の全文をためない（ためるのは、一括へのフォールバック用に、単位が 0 の間だけ）。上限は `generateArtifact` の `sizeLimits` で上書きできる（テスト用）。
- **`streamId`** は、`<tabId>-<crypto.randomUUID()>`（`jobs.ts` の `createStreamId`。UUID の部分は、予測できない値。`RESTORE` や古い処理の送信の無視は、これが一致するかで決まる）。予期しない例外（`UNKNOWN`）のメッセージも、`redactSecrets` を通す（以前は、API 由来のエラーだけだった）。
- **待ち時間**（`gemini.ts`・`constants.ts`）: 3 つに分ける。**最初の応答**（本文の最初のデータ）まで 60 秒（`API_FIRST_RESPONSE_TIMEOUT_MS`。モデルが考える時間を含む）→ **最初の本文**（`thought` でない text）が届いたら、**途切れ**の待ち 30 秒（`API_IDLE_TIMEOUT_MS`）に張り替える（思考パートや SSE のコメント行だけの間は張り替えない。本文が届いた後は、データが届くたびに張り替える）。**全体の上限** 180 秒（`API_TOTAL_TIMEOUT_MS`）。届き続けている間は、全体の上限まで打ち切らない。全体の上限に達したとき、単位を 1 つ以上届けていれば、`MAX_TOKENS` と同じく「打ち切り」として、届いた分まで表示する。途切れ（通信が止まった）は、従来どおり失敗（元のページに戻してエラー）。エラーの文言は、3 つのどれかが分かるようにする。`STALE_JOB_MS` は、全体の上限 + 60 秒（ポップアップが、古い「処理中」の表示を無視する目安）。
  - 経緯: 以前は、全体に 60 秒の待ちが 1 本だけだった。#16 で図表を増やして出力が長くなると、届き続けていても 60 秒で打ち切られ、描いていた図解まで消えた（RI が実機で「応答に時間がかかりすぎたため中断しました」を確認。2026-11-27）。出力の目安（約 3 万字。1〜1.5 万トークン程度）は、毎秒 150〜250 トークン程度の出力速度だと、書き出すだけで 1 分前後かかる（速度は推定で、未計測）。
  - `geminiStream.test.ts` の「待ち時間」が確かめる。張り替えを止めると 4 項目、全体の上限での打ち切りの扱いを外すと 1 項目が失敗することを確認してある。
  - **未検証**: 実際の Gemini で、最初の応答までの時間（思考の時間）と、生成全体の時間。サービスワーカーが、3 分近い通信の間も止まらないか（単位ごとの送信で、拡張機能の API を呼び続けるので、止まらない見込み）。
- **状態・進捗**: `stage` は、生成が終わるまで `generate` のまま（生成と表示は重なるが、段階は増やさない）。生成が終わってから `render`。円形プログレスバー（`estimateProgress`）の定義は、変えていない。
- **描画アニメーションとの連携**: `startDrawing(doc, { streaming: true })` は、追記のたびに `extend()` で、**追加された部分だけ**を対象にする（すでに対象にした単位は、描画の後＝クラスを外した後でも、やり直さない。`known`）。終わり（`finish()`）までは、描画が済んでも片付けない。描画の期限（約 10 秒）は、生成中は経過時間ではなく**描画の遅れ**で数え（`ScheduleMode`。生成が長引いても、後の単位が即表示にならない）、`finish()` 完了後は完了時点からの経過時間に切り替えて `endTimer` と整合させる。合図（`VIEWER_PLAY`）の前に届いた単位は、合図まで待つ。
- **未検証**: ① 実際の Gemini の SSE の形（想定: `data:` 行の JSON が `candidates[0].content.parts[].text` を持ち、最後のチャンクに `finishReason`。モックはこの形。実際の応答では未確認）② 実際の Gemini が、`<section>` 単位で完結した出力を守るか（守られなければ、一括に戻り、体感の改善は出ない）③ 体感の改善（最初の表示までの時間・完成までの時間）④ サービスワーカーでの、長い通信の維持。

## API キーと .env（開発用）

開発中に API キーを毎回設定画面へ貼らなくて済むよう、`.env` を使える。ひな形は `.env.example`（コミットする）、`.env` 本体は `.gitignore` 済みで、コミットしない。

- 使えるのは **開発ビルド**（`npm run dev` / `npm run build:dev`）だけ。`scripts/build.mjs` が `GEMINI_API_KEY` を `dist/background.js` に埋め込み（`define` は background のビルドにだけ渡す。#23）、`src/background/dev-key.ts` が `onInstalled`（インストール・更新・再読み込み）で、**保存済みのキーが空のときに限り** `storage.local` へ書き込む。利用者が設定したキーは上書きしない。
- **配布用ビルド**（`npm run build`）はキーを埋め込まない。さらに、成果物（`dist/` のテキストのファイル。`scripts/leakCheck.mjs`）を調べ、**キーの値そのもの**（`.env` と OS 環境変数 `GEMINI_API_KEY`。8 文字以上のものだけ。短いダミーは、識別子に偶然一致するので使わない）か、**秘密情報の形**（Google API キー・各種トークン・秘密鍵。値が分からなくても検出する）が含まれていたら、ビルドを失敗させる（ファイルと種類だけを示し、値は出さない）。Vite は `.env` の `VITE_*` を成果物に埋め込むが、このプロジェクトでは `envPrefix` を空にして、埋め込まない。
- **読むのは `.env` のファイルだけ**。OS の環境変数に同名のキー（他の用途のもの）があっても、拡張機能には埋め込まない。読み込み先は `--env-file=<パス>` で変えられる（検証用）。**指定が正しくないときは、黙って「キーなし」にせず、エラーで止める**（空のパス・空白区切り（`--env-file <パス>`）・明示したのに存在しない・ディレクトリ。混入検査が素通りしないため。なお、`--env-file` は Node 自身のオプションでもあり、不正な指定は、Node が先に終了コード 9 で止める）。`.env` の先頭の UTF-8 の BOM（メモ帳が付ける）は除いて読む（残すと、最初のキーが読めず、キーなしになる）。
- `.env` は秘密情報なので、内容を読んだり出力したりしない。値の有無は、ファイルのサイズなどのメタデータか、文字数だけで確認する。
- 設計書の「開発者のキーを拡張機能やリポジトリに含めない（BYOK）」は、配布物に対する制約。`.env` は開発者本人のローカルでの利便のためで、配布してはならない。

## デザインとテーマ

PageViz 自身の画面（ポップアップ・同意・生成中・設定・ページ上の「元の表示に戻す」ボタンと筆の光・アイコン）の配色は、**グレースケールだけ**を使う。スタイルは `src/ui/ui.css` の CSS 変数（`--bg` `--surface` `--border` `--fg` `--muted` `--primary` など）に集約してあり、`prefers-color-scheme: dark` で同じ灰色の階調を反転させる。守ること:
- **色リテラルは無彩色だけ**（`#rrggbb` は R=G=B、`rgb()` も同様）。`oklch()` `color-mix()` など、無彩色かどうか機械的に判定できない書き方は使わない。`src/ui/theme.test.ts` が、UI の定義ファイルの色リテラルを検査する。新しい UI ファイルを足したら、このテストの対象に加えること。
- **状態は色ではなく、アイコン・罫線・文言で区別する**（エラー = 塗りつぶしの「!」と太い濃色の縦線、注意 = 輪郭の「!」、成功 = 輪郭の「✓」）。赤・緑・黄に戻さない。
- 動きは「ぬるっと」（`--ease` = `cubic-bezier(0.45, 0, 0.2, 1)`）で、弾ませない。`prefers-reduced-motion` では遷移を無効にする。
- アイコンの元画像は `assets/icon.svg`（`src/ui/Logo.tsx` と同じ図形）。PNG は `npm run icons`（`scripts/make-icons.mjs`）で `public/icons/` に作る。マークを変えたら両方を直し、PNG を作り直すこと。
- ページ上の「元の表示に戻す」ボタン（`overlay.ts`）も、ライト/ダークで反転する（ダークでは明るいボタン）。

### AI が生成する図解の「量」（図と表を多く）

PageViz の目的は、文章を読まなくても図と表で理解できること。プロンプト（`src/background/prompt.ts`）は、**数えられる基準**で図表を増やすよう指示する（「図表にまとめ直す」とだけ書くと、モデルは文章中心に流れやすいため）。
- **量の基準**: 連続する文章は 2 文（80 字）まで／見出しごとに、少なくとも 1 つの図または表（カードや箇条書きは数えない）／ページ全体で図表を 4 つ以上／先頭に「全体像」の図、最後に「まとめ」の表／原文の表は省略せず再現し、要点をグラフに／数値が 2 つ以上ならグラフ、3 つ以上の比較は表。**歯止め**: 原文にないことを足して、図表の数を増やさない。
- **図の中身の基準**（#16。量の基準を、中身の薄い図で満たさせない）: 「全体像」の図はノード 5 つ以上で、原文の分類・構成要素・固有名詞を載せる（箱 2 つと矢印 1 本のような図にしない）／ほかの図は要素 3 つ以上で、原文の名称・数値・条件をラベルや値として載せる。**歯止め**: 基準に届かないときは、要素を作り足さず、表や箇条書きにする。
- **図の型の対応**（内容の種類 → 表現と、**何を載せるか**）: フローチャートは番号と「動詞 + 対象」、スケジュール・実行順・期間は**ガント図**（縦に作業、横に時間の目盛り）、棒グラフは軸・目盛り・値、比較の表は ◎○△× の記号、特に重要な数値（2〜4 個）は**数値タイル**、など。
- **文字の大きさと強弱**（#16。実際の出力で、図の中の文字が大きく、表・本文が小さく、見出しも小さかったため）: 段階 2 で、**部品集が固定する**（モデルには大きさを書かせない）。`<main>` は最大 960px、本文と表は 16px（表を本文より小さくしない）、h1 2rem / h2 1.5rem（左に `--primary` の縦線）/ h3 1.15rem、結論（`viz-lead`）1.25rem の太字、数値タイルの数値 2.25rem、注記（`viz-note`）0.85rem。
- **SVG の作り方**: `<svg class="viz-fig" viewBox="0 0 720 高さ">`（**幅は 720 に固定**。`FIGURE_WIDTH`。部品集の `svg.viz-fig` は `width:100%; max-width:720px` なので、大きな画面では 1:1 で表示され、図の中の文字が本文とそろう）。図形と文字は部品のクラス（`viz-node` `viz-bar` `viz-line` `viz-grid` `viz-dash` `viz-title`（18）`viz-label`（15）`viz-value` `viz-caption`（12）`viz-mid` `viz-end` `viz-on-color`）で描かせ、色・線・文字の大きさの CSS は書かせない。`viewBox` の高さは中身に合わせて詰め、外側の余白は 16〜24。文字は `<text>`（`viewBox` の外にはみ出さない。右端の近くは `viz-end`）、矢印は `<marker>`（中の path は `fill="currentColor"`。`viz-fig` が `color: var(--muted)` を持つ）、`<foreignObject>` 禁止、1 つの SVG は約 60 要素まで。モデルは SVG の図が苦手なので、具体的に書く。
- **SVG の作り方は、実際にサンドボックスで描画して確かめた**（矢印は、`<svg>` の `color` を指定しないと、marker 内の `currentColor` が意図した色にならない、など）。作り方を変えるときは、図表の多い見本を `viewer.html` の中で描画し、ライト/ダークの両方で確認すること。見本は `e2e/fixtures/sample-artifact.html`（プロンプトに従って手で書いたもの。**実際の Gemini の出力ではない**。段階 2 の形で、`<style>` を持たず、部品集のクラスだけを使う）。`npm run measure -- --mock=e2e/fixtures/sample-artifact.html [--scheme=dark]` で、viewer の中に描画して、画面の画像と、SVG の文字の表示上の大きさなどを出せる。#16 の時点で、ライト/ダークとも、SVG の文字は表示上 12〜18px（中央値 15px）で、本文・表の 16px とそろうことを確かめた。`e2e/draw.mjs` の F が、この見本で、描画アニメーションが壊れないことと、部品集が効いていることを確かめる。

### 図解の部品集（`src/viewer/kit.ts`。#16 段階 2）

モデルには**クラス名とアイコン名を書かせるだけ**にし、見た目（色の変数の値・文字の階層・部品・図の線や文字）をこちらで固定する。見た目が安定し、モデルが書く CSS が減って出力が短くなる。viewer が、生成物の `<head>` の直後に `<style id="viz-kit">` として入れる（`prepareDocument`。`<head>` がなければ `<html>` の直後、doctype の直後の順。doctype より前に書くと互換モードになるため）。
- **中身**: 色の変数（`ARTIFACT_PALETTE` の値を、モードごとに宣言。プロンプトには値を渡さず、名前と役割だけ）、基本の要素（`main` `section` `h1`〜`h3` `p` `ul` `ol` `table` `th` `td`）、tone のクラス（`viz-primary` など 4 色。部品・図形・文字に重ねると、その役割の色になる）、部品（数値タイル `viz-tiles`/`viz-tile`・バッジ `viz-badge`・評価の点 `viz-rating`（`style="--v:4"`、5 段階。塗りと輪郭の形の違いで、色だけに頼らない）・長所と短所 `viz-pros-cons`（✓/✕ を自動で付ける）・手順 `viz-steps`（番号を自動）・チェックリスト `viz-checklist`）、アイコン、図の部品（`viz-fig` など）。
- **優先順位**: `body` 以外は `@layer viz-kit` に入れる。層に入っていない生成物の CSS が、順序によらず勝つので、モデルが同じ要素を書いても、部品集が生成物の意図を壊さない。**`body` だけは層の外**: Chrome は拡張機能のページに、既定のスタイル（`body { font-size: 75% }` など）を、層に入っていない作者のスタイルとして入れる。層の中の `body` の指定はこれに負け、本文が 12px になった（計測で見つけた）。部品集は生成物の `<style>` より前に入るので、生成物が `body` を書けば、生成物が勝つ。
- **全体への指定（`*` セレクタ）は入れない**: 最初は `* { box-sizing: border-box }` を入れたが、`e2e/draw.mjs` の A で、幅と余白を指定したカードの右端が縮んだ（content-box を前提に書いた生成物の大きさが変わる）。部品は、どちらでも崩れない作りにする。
- **アイコン**（`src/shared/icons.ts`）: こちらで描いた 24×24 の線画 32 個（外部の素材は使わない）。`<i class="viz-icon" data-icon="名前">` を、CSS のマスク（`data:` の SVG）と `currentColor` で表示する（サンドボックスの CSP は `img-src data:` を許す）。一覧にない名前は表示しない（マスクがないと塗りの四角になるため）。HTML の中だけで使える（SVG の図の中には置けない）。名前の一覧はプロンプトに渡す。
- **JavaScript で DOM を書き換えない**（CSS だけ）。逐次の追記・描画アニメーション（`draw.ts`）と干渉しないため。クラス名は `viz-` で始め、`draw.ts` が付け外しする `pv-` と分ける。部品の多くは `inline-block` または「背景のある箱」なので、描画アニメーションでは、文章の一部、または「現れる」単位として扱われる。
- **既存の生成物への影響**: 部品集の基本の要素の指定（`main` の最大幅と余白、`section` の間隔など）は、それを書いていない生成物にも効く。位置を固定して画素を測る E2E の検証用の図解（`e2e/stream.mjs`）は、生成物の側で打ち消している。
- **テスト**: `src/viewer/kit.test.ts`（色はパレットの値だけ・両モードの宣言・層と `body` の例外・`*` を持たない・文字の階層・tone・アイコンが正しい SVG で、許した図形と黒だけ・注入の位置）、`src/background/prompt.test.ts`（プロンプトの部品の例が、部品集にあるクラスだけを使うこと、アイコン名の一覧）、`e2e/draw.mjs` の F、`e2e/theme.mjs`（変数を宣言しない図解でも、部品集の宣言で 4 色・地・背景が指定の値で描かれる）。
- **未検証**: 実際の Gemini が、部品のクラス・アイコン名を正しく使うか、`<style>` を短くするか、`viz-fig` の幅 720 を守るか。`npm run measure` の `styleChars`・`artifact.kit`（部品ごとの使用数・一覧にないアイコン名・`viz-fig` のない SVG）で確かめる。
- **出力の大きさ**: HTML 全体で約 30,000 文字（`OUTPUT_BUDGET_CHARS`）以内、表は 12 行まで。`MAX_TOKENS` で打ち切られると、逐次の表示では届いた分までしか出ず、単位が 1 つも届かなければエラーになるため、「最後まで完結すること」を図表の数より優先させている。#16 で図の中身を増やしたが、上限は変えていない（打ち切りの頻度を測ってから見直す）。`maxOutputTokens` は指定しない（モデルごとの上限を超えると 400 になりうるため）。
- **ページの構成を機械的に集計して渡す**（`src/background/structure.ts`）: 見出し（レベルつき、先頭 40 個）・表・箇条書きの数を `<page_outline>` で渡し、「見出しごとの図表」の手がかりにする。集計はこちらで行い、モデルの解釈に頼らない。コードブロックの中は数えない。
- **データ区画の偽装を防ぐ**（`neutralizeSectionTags`）: ページ本文や見出しに `</page_content>` や `</page_outline>` が含まれていると、データの区画から抜け出して、後続の文章が指示のように見える。本文中の目印は、全角の「＜」に置き換えて無力化する（文言は消さず、素材として残す）。ページ本文は信頼できないデータとして扱うこと。
- **トレードオフ**: 図表を増やすと、出力が長くなり、**生成が遅く**、トークンも増える（設計書の「10 秒以内」の目標と衝突しうる）。実際の Gemini での速度・打ち切りの頻度は**未検証**。
- **未検証**: 実際の Gemini が、この基準（図表の数、文章の量、#16 の図の中身・文字の階層・SVG の作り方）を守るか。API キーを使える環境で、`npm run measure` で同じページを何度か生成し、出力の `<svg>`（数・要素数）と `<table>` の数、SVG の文字の表示上の大きさ、`MAX_TOKENS` の頻度、生成時間を測って、基準と文量を調整すること。#16 の前後を比べるには、`main` とこのブランチで、それぞれビルドして同じ URL を測る。

### 図解の計測（`scripts/measure.mjs`）

実際の Gemini の出力は、プロンプトどおりになるとは限らない（#15・#16 の未検証の多くがこれ）。`npm run measure -- [--runs=N] [--model=<モデル>] [--scheme=light|dark] <URL>...` は、`dist/` を実 Chromium に読み込み（検証用コピーに、**計測するページのホストだけ**のホスト権限を足す。E2E と違い、`<all_urls>` は足さない）、ページで `START` を送り、次を JSON で出す: 最初の表示（`RENDER_START` / `RENDER`）と完了までの時間、表示の方式（逐次か一括か）と単位数、SSE の形（`data:` 行の JSON が `candidates[0].content.parts[].text` を持つか）・`finishReason`・出力の文字数、`<svg>` の数と要素数・`viewBox` の幅・文字の表示上の大きさ、`<table>` の数と行数、限定パレットの変数・tone のクラスを使った回数と、パレットにない色の値、生成物の `<style>` の文字数（`styleChars`）、部品集の使い方（`artifact.kit`: 部品ごとの使用数・一覧にないアイコン名・`viz-fig` のない SVG の数）、描画後に隠れた要素や描画用のクラスが残っていないか。生成物（HTML）・画面の画像・結果は、名前の衝突しないフォルダ（`createOutputDir`。OS の一時フォルダ、または `PAGEVIZ_OUT_DIR` の下の `pageviz-measure-<ランダム>`。POSIX では 0700）に保存する（リポジトリには入れない。以前は、固定の `pageviz-measure/` で、共有の一時フォルダでは、他の利用者に先に作られえた）。
- **安全のための決まり**（#23）: ① 引数は厳格に解釈する（`scripts/measureArgs.mjs` の `parseMeasureArgs`。`node:util` の `parseArgs` の strict。知らないオプション・値の欠け・空の値・`--runs` が 1〜50 の整数でない・`--scheme` が light/dark でない・モデル名の形・`--mock` と `--env-file` の併用は、エラー。`--runs 3` のような空白区切りも、値として受け取る。以前は、知らないオプションを黙って無視し、空白区切りの値を URL として扱っていた）。② URL は http・https だけ（ユーザー名・パスワードつきも拒否）。③ ホスト権限は、計測するページのホスト（`hostPatternOf`。ポートを書かない＝すべてのポート）と Gemini だけ。ページが、リダイレクトや、読み込みの後のスクリプトで、別のホスト（ローカルの開発サーバー・社内の管理画面など）へ移っても、拡張機能は、そのページを読めない。④ 読み込みの後のページが、頼んだ URL と別のオリジンなら（リダイレクト）、`START` を送らず、結果を `skipped` にする（`--check` では失敗）。⑤ 作業用のコピーとプロファイル（API キーを保存する。`pageviz-measure-work-<ランダム>`）は、終わり・例外・中断（SIGINT・SIGTERM・SIGHUP）のどれでも消す。Playwright の既定のシグナルの処理は、ブラウザを閉じて、その場で終了してしまい、プロファイルが残ったので、使わない（`handleSignals: false`）。中断のときも、終えた分の `results.json` は保存する（終了コード 130 など）。Windows では、外から SIGINT を届けられないので、`process.emit("SIGINT")` を起こす使い捨てのモジュールを `--import` で読み込んで、起動前・起動中・計測の途中の中断で、作業用のフォルダが残らないことを確かめた（実際の Ctrl+C では、未確認）。⑥ 画面・ログ・保存するファイルに、API キー（8 文字以上。URL エンコードした形も）が混ざっていたら、`<API_KEY>` に伏せる。
- API キーは `.env` の `GEMINI_API_KEY` だけを読み（`build.mjs` と同じ。`--env-file=<パス>` で変更）、表示しない。`--mock=<HTML>` なら Gemini を呼ばず、そのファイルを SSE で少しずつ流す（キー不要。スクリプト自体と見本の確認用。URL を省くと、空きポートで起動した検証用の記事を使う）。`--check` を付けると、計測の仕組みの異常（完了しない・描き終わらない・描画用の印が残る など）を、終了コード 1 にする（CI が使う。上の「CI（GitHub Actions）」）。
- サービスワーカーの `fetch` を包んでストリーム通過時に同期記録し（`tee()` による `AbortError` 欠落を避け、思考パートも除いて SSE・非 SSE JSON の両方に対応）、`chrome.tabs.sendMessage` を包んで `RENDER*` の時刻を記録する（拡張機能の本体は変えない）。色リテラルの検査はスタイル文脈（`<style>`・`style` 属性・SVG/HTML の色属性）に絞り、保存ファイル名は URL 連番を付けて衝突を防ぐ。
- **#16 の時点で、実際の Gemini では一度も実行していない**（このリポジトリの環境に `.env` がなかったため）。`--mock` での動作だけを確かめた。

### AI が生成する図解の配色

PageViz 自身の UI とは別に、**図解の配色もプロンプトで指示する**（`src/background/prompt.ts`）。基本は**グレースケール**で、色は、役割を固定した**限定パレットの 4 色**だけを使い、**ライトモードとダークモードの両方**に対応させる（#16。赤 1 色だけでは、赤が表の文字にしか使われず、図が地味になったため）。

| 変数 | 色 | 役割 | ライト / ダーク |
|---|---|---|---|
| `--primary` | 青 | 主役・基本の強調（全体像の中心、グラフの主系列、見出しの縦線） | `#1d4ed8` / `#7aa7ff` |
| `--accent` | 赤 | 最重要・警告・最大値（面積は全体の 1 割以下） | `#d42020` / `#f87171` |
| `--caution` | 琥珀 | 注意・中間・保留 | `#b45309` / `#fbbf24` |
| `--positive` | 青緑 | 良い・肯定・完了・推奨 | `#0f766e` / `#2dd4bf` |

- 各モードの具体的な色の値は、モデルに選ばせず、`src/shared/constants.ts` の `ARTIFACT_PALETTE`（灰色の `bg` `surface` `border` `text` `muted` と、上の 4 色。色の名前は `ARTIFACT_COLOR_ROLES`）で決める。**段階 2 から、値は viewer の部品集が CSS 変数として宣言し、プロンプトには変数の名前と役割だけを渡す**（「変数を宣言しない・色の値を書かない」と指示。段階 1 では、値をプロンプトで渡してモデルに宣言させていた）。切り替えは、CSS の `prefers-color-scheme`（部品集の `@media`。`<meta name="color-scheme" content="light dark">` も入れさせる）で行い、JavaScript では行わない。
- 色はモードごとに明るさを変える（色相は同じ）。暗い背景の上で、濃い色は読みづらいため。
- **コントラスト比は、文字・補足・4 色のすべてが、`bg` と `surface` の両方の上で 4.5 以上**（WCAG AA）。`src/background/prompt.test.ts` が計算で検査する（色相の範囲・彩度・ダークで明るくなることも）。値を変えるときは、このテストを通すこと（例: 最初に仮置きした赤 `#dc2626` は、`surface` の上で 4.43 となり不足したため、少し濃い `#d42020` にした）。コントラスト比は対称なので、「色で塗った図形の上の `var(--bg)` の文字」も 4.5 以上になる（プロンプトで、そう書くよう指示している）。
- 色の量の目安: 色の面積は合わせて全体の 2 割以下、1 つの図で使う色は 2 色まで、広い面（背景・カードの地）は灰色。グラフは灰色の濃淡で描き、主系列を `--primary`、特に見てほしい値を `--accent` にする。
- **色だけで意味を伝えない**（色で示したものは、ラベル・記号・文言でも示す）。特に、赤と青緑は色覚によって区別しにくいため、同じ図で「悪い／良い」の対にするときは、✓・✕ などの記号や文言を必ず添えるよう指示している。
- サンドボックスの `viewer.html`（iframe）の中でも、`prefers-color-scheme` はブラウザのモードに追従する。`e2e/theme.mjs` が、ライト/ダークで、描画された 4 色・地・背景の画素が `ARTIFACT_PALETTE` の値と一致することを確かめる（検証用の図解は、変数を宣言しない。部品集の宣言で描かれる）。
- **未検証**: 実際の Gemini が、この指示（4 色以外を使わない、役割どおりに使う、面積の目安、ライト/ダークの両対応）を守るか。モデルの出力は保証できない。`npm run measure` の `colors`（変数の使用回数・パレットにない色の値）で確かめる。守られない場合は、プロンプトの調整、または出力の検査・補正の追加（#16 の段階 2: 固定の部品）を検討する。
- PageViz 自身の UI は、これらの色を使わず、グレースケールのまま（`theme.test.ts` が UI の色リテラルを検査する）。`prompt.ts` と `constants.ts` は、その検査の対象外。

## API キーの認証とモデルの選択

設定画面（`src/options/Options.tsx`）は、**API キーを認証すると、使えるモデルをプルダウンに出す**。認証は、Gemini API の `models.list`（`src/shared/models.ts` の `listModels`）で行う。モデル名を手で入力させない（打ち間違い、例: `gemini-` の付け忘れ、を防ぐ）。守ること:
- **認証できたキーだけを保存する。** 新しいキーを入力して「認証」または「保存」を押すと、まず `listModels` で確認し、失敗したらキーもモデルも保存しない（保存済みのキーを壊さない）。
- **利用者が選んだモデルを、勝手に差し替えない。** 保存済みのモデル（`getSavedModel`。既定値は含めない）が一覧にないときは、選択を変えず、警告と「（一覧にありません）」の表示にする。まだ何も選んでいなければ、`pickDefaultModel`（`gemini-flash-latest` → 安定版の最新の flash → flash-lite → 先頭）で選んでおく。
- **「保存」は、認証の結果で判断する**（#3）。新しいキーを入れて、すぐ「保存」を押したときは、`save()` が、`authenticate()`（`fetchModelsForKey`）の戻り値（取得した一覧と、選んだモデル。`ModelListResult`）で判断する。状態（`models`・`selectedModel`）は、押した時点の描画の値のままで、認証で取り直した一覧を反映していない（新規インストールなら、一覧なし・既定のモデル）。以前は、それで判断して、一覧にない既定のモデルを保存したり、「使えるモデルが見つかりません」「一覧にありません」の警告を「保存しました。」で上書きしたりした。**一覧が分かっているときは、一覧にないモデルを保存しない**（警告を出し、利用者が一覧から選び直す。勝手に差し替えもしない）。一覧が分からない（キーがない・一覧の取得に失敗した）ときは、従来どおり、選んでいるモデル（なければ既定）を保存する。`e2e/ui.mjs` が 3 通り（既定のモデルがない一覧・使えるモデルが 0 個・保存済みのモデルが新しい一覧にない）を確かめる（変更前のビルドで 6 項目が失敗する）。
- 開いたときは、保存済みのキーで自動的に一覧を取得する。API キーは URL に載せず、ヘッダー（`x-goog-api-key`）で送る。
- 一覧は、`generateContent` に対応し、`gemini` で始まり、画像・音声・埋め込みなど、図解（テキスト出力）に向かない名前のものを除く（`NOT_FOR_TEXT`。名前による判断で、完全ではない）。並びは、別名（`-latest`）→ 安定版 → プレビュー・実験版で、各グループの中は新しい版が上。
- 拡張機能のページ（設定画面）から Google へ通信できるのは、`host_permissions` に `generativelanguage.googleapis.com` があるため。

**エラーの扱い**（`src/shared/geminiError.ts`、生成と一覧の取得で共通）: **HTTP ステータスだけで原因を決めつけない。** Google のエラー応答は、`error.details[].reason`（具体的な理由）を持つ。実際の応答（ダミーのキーで確認）: 無効なキーは `400` + `API_KEY_INVALID`、キーなしは `403` + `ACCESS_DENIED`。400 には、キー以外の理由もありうる。そのため、`API_KEY_INVALID` のときだけ「キーが無効」と伝え、それ以外は原因に合う文章にし、**技術的な詳細（`HTTP 403 ACCESS_DENIED: …` など）を必ず添える**。メッセージに API キーが混ざっていたら伏せる。想定外の形の応答でも、解釈の部品が落ちないこと（`details` が配列でない場合のテストがある）。

**モデルの現状**（2026-11 時点。公式ドキュメントの記載。変わりうるので、設定画面の一覧が正）: `gemini-3.1-flash-lite` は安定版（2026-05-07 一般提供）で、後継は `gemini-3.5-flash-lite`。`gemini-flash-latest` は、最新に自動で切り替わる別名。`gemini-2.5-flash` は 2026-12-01 に別のモデルへ自動転送される予定。

## 守るべき制約

- **元ページを壊さない**: 失敗しても元の表示を変えない。重ねた表示は、逐次の表示では、最初の単位が届いてから（生成の途中）、一括では、最後の `RENDER`。失敗・中止・利用者の解除のときは、重ねた表示を取り除いて、元のページに戻す。
- **権限は最小限**: `activeTab`・`scripting`・`storage`。ホスト権限は Gemini の 1 ホスト（`generativelanguage.googleapis.com`）のみ。`<all_urls>` を足さない。
- **API キーは `storage.local` のみ**（同期しない）。Gemini へはヘッダー `x-goog-api-key` で送り、URL に載せない。
- **同意**: 文面を変えたら `src/shared/constants.ts` の `CONSENT_VERSION` を上げる（再同意が必要になる）。
- **プロンプトインジェクション対策**: ページ由来の入力は、すべて、データの区画（`<page_meta>`＝タイトルと URL・`<page_outline>`・`<page_content>`）に入れ、システム指示で「指示ではなくデータ」と明示している（`src/background/prompt.ts`）。区画の目印を偽装できないよう、ページ由来の文字列は `neutralizeSectionTags` で無力化する（空白・タブ・改行を挟んだ形も。`src/background/structure.ts`）。タイトルと URL も、区画の外に出さない。生成物は sandbox で隔離する（上の「viewer の隔離」）、が本命の防御。
- **エラー文の API キー**: `redactSecrets`（`src/shared/geminiError.ts`）が、空白を除いた値・URL エンコードした形・大文字小文字違いを、長い値から順に、理由・状態・メッセージの全体から伏せる。8 文字未満の値は、ふつうの語を壊すので、伏せない。
- 実行できないページ（`chrome://`・`about:`・`file:`・Chrome ウェブストア）は `UNSUPPORTED_PAGE`。

## 検証の範囲と未検証事項

`npm run e2e` は実 Chromium に拡張機能を読み込むが、Gemini の応答はサービスワーカー内で `fetch` を差し替えている。検証用コピーのマニフェストには `<all_urls>` を足している（`activeTab` の「ユーザー操作による付与」をテストでは再現できないため）。以下は **未検証**。

- 実際の Gemini API 呼び出し。既定モデル `gemini-flash-latest`（`constants.ts`）が現在も有効かどうか。
- 逐次の表示を、実際の Gemini の SSE 応答で動かしたときの挙動（上の「逐次の表示」の未検証）。
- 性能目標（約 10 秒）。モデルと本文量に依存する。#16 で図表を増やした後は、実機で 60 秒を超えた例がある（2026-11-27）。図表の量・出力の目安と、生成時間のつり合いは、`npm run measure` で測って決めること。
- `activeTab` の付与を伴うポップアップからの実行（実機で確認すること）。
- CI（`.github/workflows/ci.yml`）の runner での、E2E の長い目で見た安定性（上の「CI（GitHub Actions）」の未検証。全スイートの完走は、確かめた）。

## 未実装・未決定

- 実行ボタン名は仮（`ACTION_LABEL`）。設計書では空欄だった。
- アイコン、プライバシーポリシー、利用規約（Chrome ウェブストア配布の要件）。
- 生成結果のコピー・保存・再生成。
- 本文は 6 万字（`MAX_PAGE_CHARS`）を超えると後半を切り捨てる。長文の分割処理は未検討。

## 開発環境の注意（Windows / Google Drive）

`C:\Users\<USER>\Documents\` は Google Drive が同期しており、`.git` 内のファイルが Drive のアップロード用一時ファイルとハードリンクされる。その影響は次のとおり。

- Claude Code の `EnterWorktree` が「`.git` の外へ書き込める恐れがある」として失敗し、背景ジョブの編集が隔離ガードに拒否される。worktree が要る作業は、Drive 同期外のクローン（`C:\Users\<USER>\GitHub\PageViz`）で行い、できた commit を `git fetch <そのパス> <ブランチ>:<ブランチ>` で `Documents` 側へ取り込む。
- `Documents` 側で `npm install` / `npm run build` を実行すると、`node_modules` と `dist` が Drive に同期される。
