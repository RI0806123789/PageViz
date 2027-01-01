# PageViz へのコントリビュート

PageViz に関心を持っていただき、ありがとうございます。バグの報告、機能の提案、ドキュメントの改善、コードの修正を歓迎します。

参加するときは、[行動規範](CODE_OF_CONDUCT.md)に従ってください。

## 目次

- [質問・バグ報告・提案](#質問バグ報告提案)
- [開発を始める](#開発を始める)
- [テスト](#テスト)
- [守ってほしい設計上の約束](#守ってほしい設計上の約束)
- [ブランチ・コミット・プルリクエスト](#ブランチコミットプルリクエスト)
- [ドキュメントを直すとき](#ドキュメントを直すとき)
- [リリースの手順](#リリースの手順)
- [ライセンス](#ライセンス)

## 質問・バグ報告・提案

- **バグ**: Issues の「バグ報告」から報告してください。再現の手順、期待した動作、実際の動作、環境（PageViz・Chrome・OS のバージョン、使用したモデル）を書いてもらえると、早く直せます。まず README の「うまく動かないとき」を確認してください。
- **機能の提案**: Issues の「機能の提案」から。困っていることを先に書いてください。大きな変更は、実装を始める前に issue で相談すると、やり直しを避けられます。
- **質問**: 使い方は README に書いてあります。分からないことは、Issues に書いてください（メンテナーが `question` ラベルを付けます）。
- **取り組む issue を探す**: `good first issue`（始めやすい）と `help wanted`（手伝ってほしい）のラベルを見てください。取り組むときは、issue にコメントして、重複を避けてください。
- **セキュリティ上の問題は、公開の issue に書かないでください。** [SECURITY.md](SECURITY.md) の方法で、非公開に報告してください。

**issue・プルリクエスト・スクリーンショットに、次のものを含めないでください。**

- API キー（`AIza` や `AQ.` で始まる文字列など）
- 個人情報（氏名、住所、メールアドレス、電話番号、ユーザー名つきのファイルパスなど）
- 非公開のページ（メール、ネットバンキング、社内ページなど）の内容

使用言語は日本語を基本とします。英語でも構いません。

## 開発を始める

必要なもの:

- Node.js `^20.19.0 || >=22.12.0`（Vite 8 の要件）
- デスクトップ版 Google Chrome（Manifest V3）
- Gemini API キー（実際の Gemini で動作を確かめるときだけ。[Google AI Studio](https://aistudio.google.com/apikey) で発行）

```
npm install
npm run build
```

1. Chrome で `chrome://extensions` を開き、「デベロッパー モード」をオンにする。
2. 「パッケージ化されていない拡張機能を読み込む」から、`dist/` を選ぶ。

開発中は、`npm run dev`（ウォッチビルド）が便利です。変更した後、`chrome://extensions` で拡張機能を再読み込みしてください。

### API キーを毎回入力したくないとき

`.env.example` を `.env` にコピーして、`GEMINI_API_KEY` を記入します。`npm run dev` または `npm run build:dev` でビルドすると、保存済みのキーが空のときに限り、その値で初期化されます。

- `.env` は **Git に含めないでください**（`.gitignore` 済みです）。
- 配布用の `npm run build` は、キーを埋め込まず、`dist/` にキーが含まれていたらビルドを失敗させます。開発用ビルドの `dist/` は、配布しないでください。

### コマンド

| コマンド | 内容 |
| --- | --- |
| `npm run build` | 配布用ビルド（`dist/` に出力） |
| `npm run dev` | ウォッチビルド（`.env` のキーを埋め込む） |
| `npm run build:dev` | 1 回だけの開発ビルド（`.env` のキーを埋め込む） |
| `npm run typecheck` | 型の検査（`tsc --noEmit`） |
| `npm test` | 単体テスト（Vitest） |
| `npm run lint` | 静的解析（oxlint。型情報つき） |
| `npm run e2e` | 実際の Chromium に拡張機能を読み込んで、全スイートを検証（Playwright）。失敗しても最後まで走り、結果の表を出す |
| `npm run privacy` | 個人情報・秘密情報の検出（読み取り専用） |
| `npm run measure -- <URL>` | 実際の Gemini で図解を生成し、出力を計測（API キーが必要） |
| `npm run measure -- --mock=e2e/fixtures/sample-artifact.html --check` | キーなしで、見本を流して計測の仕組みを確かめる（異常があれば失敗。CI でも実行） |
| `npm run icons` | `assets/icon.svg` から PNG のアイコンを作り直す |
| `npm run docs:images` | 公開用の画像（`docs/assets/`）を撮り直す（先に `npm run build`。Gemini は呼ばない。[公開用の画像](#公開用の画像)） |

`npm run lint` は、型情報つきの [oxlint](https://oxc.rs/docs/guide/usage/linter) です（`.oxlintrc.json`）。待たない Promise（`no-floating-promises`）や、実行コンテキストに合わないグローバル（サービスワーカーでの `window`、viewer での `chrome`）を検出します。

### コードの構成

構成は、README の「ディレクトリ構成」を見てください。処理の流れ（分岐・エラーコード・メッセージ）は、[PageViz-flow.drawio](PageViz-flow.drawio)（[draw.io](https://app.diagrams.net/) で開けます）に図示してあります。

[CLAUDE.md](CLAUDE.md) は、AI のコーディング支援ツール向けに書かれた文書ですが、アーキテクチャ、設計上の判断の理由、検証の範囲と未検証の事項を、最も詳しく記録しています。コードを変更する前に、関係する節を読むことをおすすめします（作業ルールの節は、メンテナー向けの運用です）。

## テスト

変更には、できるだけテストを添えてください。バグの修正は、まず失敗するテストを書くと確実です。

- **単体テスト**（`src/**/*.test.ts`。ソースと同じ場所に置く）: `chrome.*` に触れない、純粋なロジック（本文の抽出、Gemini の応答の解釈、URL の判定など）。
- **E2E**（`e2e/*.mjs`）: `chrome.*` を使う部分（メッセージの連携、オーバーレイ、ストレージ、画面）。実際の Chromium に `dist/` を読み込むので、先にビルドしてください。初回は `npx playwright install chromium` も必要です。

プルリクエストの前に、少なくとも次を実行して、通ることを確かめてください。

```
npm run typecheck
npm run lint
npm test
npm run build
npm run e2e        # 画面・処理の流れ・オーバーレイ・viewer に触れたとき
```

`npm run e2e` は、途中で失敗しても最後まで走り、結果の表を出します。失敗したスイートがあれば、単独で再実行して（例: `node e2e/ui.mjs`、または `node e2e/run-all.mjs ui --retry=1`）、変更が原因で再現するかを確かめてください。

### CI（GitHub Actions）

`main` 向けのプルリクエストを作る・更新すると、GitHub Actions（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）が、`Verify & E2E` のジョブで、次を順に自動で実行します（Ubuntu・Node.js 24）。失敗した段階で止まります。

1. `npm run privacy`（プルリクエストの全コミットの、汎用の検出。個人の語の一覧は渡しません）
2. `npm run typecheck`・`npm run lint`・`npm test`
3. `npm run build`（配布用。成果物に秘密情報が含まれていないかも調べます）
4. `npm run measure -- --mock=e2e/fixtures/sample-artifact.html --check`
5. `npm run e2e`（全スイート。失敗したスイートを再実行しません）

API キーなどのシークレットは使いません。E2E が失敗したときは、ジョブのログと、Artifacts の `e2e-screenshots`（画面の画像と計測の結果。7 日で消えます）を見て、原因を調べてください。CI が通っても、上の手元での確認は省かないでください。

実際の Gemini の応答に依存する変更（プロンプトなど）は、モックのテストでは確かめられません。API キーがあれば、`npm run measure -- <URL>` で出力を計測し、結果をプルリクエストに書いてください。できなかったときは、「未検証」と書いてください。

### 依存関係の監査

依存関係を変えない間にも、新しい脆弱性の勧告は公開されます。そこで、[`.github/workflows/audit.yml`](.github/workflows/audit.yml) が、毎週月曜の朝と、依存関係を変えるプルリクエストで、`npm audit` を実行します。深刻度にかかわらず、1 件でも見つかると失敗し、GitHub の通知でメンテナーに届きます。

失敗したときは、メンテナー（このリポジトリの管理者）が、次の順で対応します。

1. **手元で一覧を見る。** Actions のログは公開されるので、一覧は出していません。失敗した手順で、対象が分かります。ログに `npm error` があれば、監査そのものの失敗（レジストリに届かないなど）なので、ワークフローを再実行します。

   | 失敗した手順 | 手元のコマンド | 対象 | 優先度 |
   | --- | --- | --- | --- |
   | 実行時の依存 | `npm audit --omit=dev` | 拡張機能に同梱され、利用者に届くもの（React など） | 最優先。直したら、新しい版を出す（[リリースの手順](#リリースの手順)） |
   | 開発の依存を含む全体 | `npm audit` | ビルドやテストの道具（開発者の PC と CI で動く） | ふだんのプルリクエストで更新する。悪意のあるコードの混入（malware）なら、最優先 |

2. **PageViz への影響を、非公開で調べる。** 勧告そのものは公開されていますが、PageViz でどう悪用できるかは、直すまで、公開の issue・プルリクエスト・コミットに書かないでください。影響がありそうなら、GitHub の [Security advisory の下書き](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/creating-a-repository-security-advisory)（非公開）に記録して直します。
3. **更新する。** `npm audit fix` で更新し（`--force` は、互換性のない版に上げることがあるので使わない）、上の検査を通してください。修正版がまだなければ、影響と当面の対策を下書きに残し、翌週の結果で見直します。

## 守ってほしい設計上の約束

PageViz は、ページの内容を外部へ送り、AI が生成したコードを実行します。次の約束は、利用者の安全に関わるため、変更するときは、必ず理由を書いて、issue で相談してください。

- **元のページを壊さない**: 失敗・中止・利用者の解除のときは、重ねた表示を取り除いて、元のページに戻します。元のページには手を加えず、全画面のオーバーレイを重ねる方式を保ってください。
- **権限は最小限**: `activeTab`・`scripting`・`storage` と、Gemini の 1 ホスト（`generativelanguage.googleapis.com`）だけです。`<all_urls>` などを足さないでください。
- **API キーの扱い**: `storage.local` にだけ保存します（同期しない）。Gemini へはヘッダー `x-goog-api-key` で送り、URL に載せません。ログやエラーメッセージに出さないでください（予期しない例外の応答も、`toErrorState` で伏せます）。`storage` は、サービスワーカーが `setAccessLevel` で、拡張機能のページとサービスワーカーだけに限っています（`src/background/storageAccess.ts`）。コンテンツスクリプトから `storage` を使う変更はしないでください（ホストページと同じプロセスで動くので、レンダラが侵害されると、API キーを読まれます）。
- **ストレージの制限を確認してから開始**: 起動時・イベント・生成処理は、同じ初期化の結果を共有し、`storage.local` と `storage.session` の両方で `setAccessLevel` が成功するまで、注入・生成と開発用キーの初期保存を待ちます。失敗・API 非対応時は `STORAGE_ACCESS_FAILED` で生成を止め、再読み込み（非対応なら Chrome の更新も）を案内します。同じ起動内では失敗を保持し、制限済みとみなして続行しないでください。
- **送信用のページ URL と遷移判定用の URL を分ける**: Gemini へ送る URL は、`src/shared/pageMeta.ts` の `sanitizeUrlForPrompt` で、ユーザー名・パスワード・クエリ・フラグメントを除きます。クエリは、パラメータ名や長さにかかわらずすべて除いてください。抽出時・サービスワーカーの受信時に加え、プロンプトの組み立て時にも整形します。タブの遷移判定にはこの整形を使わず、クエリを保持して # 以降だけを除いて比較してください（クエリだけの変更も別ページとして扱います。サービスワーカー再起動後も同じです）。これはタイトル・本文・URL のパスを匿名化する処理ではありません。
- **生成物はサンドボックスで実行**: AI が生成した HTML / JavaScript は、`viewer.html`（マニフェストの `sandbox.pages`）の中で動かします。外部ネットワークにも拡張機能 API にも届かない CSP（`default-src 'none'`）を緩める変更は、しないでください。
- **生成物を、ページの外へ移動させない・ホストページに割り込ませない**: `viewer.html` は、CSP（`frame-src 'self'`）を持つ殻（`shell.html`）の子フレームとして開き、`allow-popups`・`allow-forms`・`allow-top-navigation` は与えません。親との連携は、トークン（URL のフラグメント）と `MessageChannel` で行い、`window.postMessage(…, "*")` で準備完了などを出さないでください。この構成を変えたときは、`npm run e2e` の `security`（攻撃を実際に試す検査）が通ることを確かめてください。
- **viewer は、DOM の組み込みを、直接使わない**: 生成物が、名前つきの要素（`<img name="write">`、`<form><input name="closest">` など）で、`document.write` やフォームの `closest`・`classList`・`style` を覆い隠せます（DOM Clobbering）。また、生成物のスクリプトは、viewer と同じ Realm で動き、組み込みのプロトタイプ（`Function.prototype.call`・`String.prototype`・`MessageEvent.prototype` の `data` など）を差し替えられます（差し替えで、親とのポートを奪えました）。`src/viewer/` では、`natives.ts` と `primordials.ts` の関数（生成物が書き込まれる前に、取り出して保持したもの。`Function.prototype.call` を引かずに呼ぶ）を使い、保持した関数を `.call`・`.apply` で呼ばないでください。ポート・イベント（`event.data`・`port.postMessage`）も同じです。ビルドは strict のままにしてください（非 strict の関数は、`caller`・`arguments` から、呼び出し中の引数を辿られます）。
- **生成物から、外へ通信させない**: CSP（`default-src 'none'`）と `frame-src 'self'` を緩めないでください。`<link>`（`prerender`・`preconnect` が、外へ届く）と WebRTC は、`src/viewer/hints.ts` で塞いでいます。**生成物に、子の実行環境（フレーム）を作らせないでください**: `srcdoc` の iframe などで作った文書は、viewer の守り（`<link>` の除去・送信系の API の差し替え・WebRTC の無効化）の外で動きます（#84）。そのため、フレームを作る要素（`iframe`・`frame`・`object`・`embed`・`fencedframe`・`portal`）は、`linkFilter.ts` で取り除き、`hints.ts` で、生成と `srcdoc` の設定を止めています。これらを使えるようにする変更は、しないでください。名前に `HTML` を含むメソッドは、知っているものは `<link>` を取り除いて通し、知らないもの（ブラウザに新しく足された API）は使えなくしています。新しい API を通したいときは、`HTML_ARGUMENT_INDEX` に足し、`hints` の検査を足してください。XML の解析（`DOMParser` の XML の型など）は、使えないままにしてください（実体参照で、文字列の検査をすり抜けられます）。この仕組みを変えたときは、`npm run e2e` の `hints` と `security` が通ることを確かめてください。
- **コンテンツスクリプトも、文書・フォームの組み込みを、直接使わない**: ホストページは、名前つきの要素（`<img name="createElement">`・`<form name="documentElement">`・`<form><button name="remove">` など）で、コンテンツスクリプトが使う `document` やフォームの組み込みも覆い隠せます（Isolated World でも、DOM は共有されます）。`src/content/` では、文書と、フォームでありうる要素に対して、`src/content/dom.ts` の関数を使ってください。重複注入の印は、`window` の自分のプロパティ（`Object.hasOwn`）で判断します。オーバーレイのホスト（`#pageviz-root`）はページから触れるので、属性の改変は元に戻し、取り外し・移動では表示を終えて `OVERLAY_CLOSED` を送ります。この仕組みを変えたときは、`npm run e2e` の `security`（G）が通ることを確かめてください。
- **生成物の文書に、利用者向けの通知を書き込まない**: 生成物の CSS・スクリプトが、隠したり消したりできます。オーバーレイの Shadow DOM（`src/content/overlay.ts`）に出してください。
- **メッセージは、送信元と形を検証する**: `chrome.runtime.onMessage` で受け取るものは、`src/shared/messageGuard.ts` を通します。送信元は、`sender.tab` の有無ではなく、拡張機能のオリジンで判定します。
- **ページ本文は、信頼できないデータ**: プロンプトでは、ページ本文を `<page_content>` で囲み、指示ではなくデータとして扱います。データの区画から抜け出す文字列は無力化します（`neutralizeSectionTags`）。
- **送信前の同意画面**には、18 歳以上の条件、Gemini API 追加利用規約へのリンク、送信内容、AI 生成と誤りの可能性を示してください。文面を変えたら、`src/shared/constants.ts` の `CONSENT_VERSION` を上げてください（再同意が必要になります）。
- **編集中の文章**は本文にもタイトルにも含めないでください。`contenteditable` の継承を考慮し、`contenteditable="false"` で編集不可にした部分は残してください。
- **図解の表示中**は、AI 生成と誤りの可能性を、生成物が操作できない Shadow DOM に常に表示してください。
- **PageViz 自身の画面の色は、無彩色（グレースケール）だけ**: 状態は、色ではなく、アイコン・罫線・文言で区別します。動きは「ぬるっと」させ、弾ませません。`prefers-reduced-motion` では動きを止めます。新しい UI のファイルを足したら、`src/ui/theme.test.ts` の対象に加えてください。
- **図解の文字と網点の可読性**: 部品集の `html`（16px）と本文（1rem）の基準をそろえ、表・注記・見出しの階層を保ってください。図の塗りは網点（`src/viewer/kit.ts` の `mask`）で描き、濃さは `viz-tone-1`〜`5` で示します。網点の上の文字は、網点にせず、地の色の台を敷いてください。色は `ARTIFACT_PALETTE` のモノクロームと、注目点の赤（`viz-accent`）だけです。文字・補足・赤のコントラスト比を、ライト／ダークとも 4.5 以上にし、色や濃さだけで意味を伝えないでください。生成物が色を指定しても文字が地に溶けないように、部品集の既定（`:root` の変数の `!important`・SVG の文字の地の色の台）と、`src/viewer/contrast.ts` の描画後の補正を保ってください（`e2e/helpers/contrastGuard.mjs` が確かめます）。変更時は、`e2e/theme.mjs`（小さい既定文字サイズ・網点と文字の画素・赤以外の色味がないこと）と、1 画面の図解の `e2e/helpers/screenStage.mjs`（`draw` スイート）で、ライト／ダークを確かめてください。
- **処理の流れを変えたら、図も更新**: 分岐・エラーコード・メッセージを変えたときは、`PageViz-flow.drawio` も直してください。
- **CI に、権限とシークレットを渡さない**: `.github/workflows/` の `ci.yml` と `audit.yml` は、`permissions: contents: read` で動き、シークレット（API キーなど）を参照しません。`pull_request_target` を使わないでください（フォークのプルリクエストのコードに、権限とシークレットが渡ります）。使う Action は、GitHub 公式のものだけにしてください。

## ブランチ・コミット・プルリクエスト

- **`main` へ直接 push しないでください。** 作業は、ブランチで行い、プルリクエストで `main` へ取り込みます。
- **ブランチ名**: `<種類>/<内容>` にします。種類は `feat`・`fix`・`docs`・`refactor`・`security` など。issue があれば番号も入れます（例: `fix/issue-2-cancel-on-navigation`、`docs/readme-directory-structure`）。
- **コミット**: メッセージは日本語で、1 行目に、何を変えたか（必要なら理由も）を簡潔に書きます。関係する issue があれば、末尾に番号を付けます（例: `図解の部品集を viewer に入れ、モデルはクラスとアイコン名を書くだけにする（#16 段階 2）`）。1 つのコミットには、1 つの目的だけを入れてください。
- **プルリクエスト**: `main` 向けに作ります。テンプレートに沿って、変更の要点、検証の結果、未検証の事項を書いてください。対応する issue があれば、本文に `Closes #<番号>` を入れます。変更は小さく保つと、レビューが早く進みます。
- **push の前に、プライバシーチェック**: `npm run privacy` を実行して、検出が 0 件であることを確かめてください。ユーザー名つきのパス、メールアドレス、電話番号、API キー・トークン、秘密鍵を検出します。調べる範囲は、追跡ファイル（push される HEAD の中身と、commit していない作業ツリーの変更。UTF-16 のファイルも、BOM で文字コードを判断して読みます）と、`origin/main` との分岐点からの履歴です（`main` の上など、分岐点が HEAD 自身のときは、全履歴。`--all` で、いつでも全履歴を調べられます）。個人の氏名・住所なども調べたいときは、語の一覧を**リポジトリの外**のファイルに置いて、`npm run privacy -- --terms <ファイル>` で渡します（一覧を、リポジトリやコミットに入れないでください）。見つかったものは、ファイルを直すだけでは履歴に残ります。履歴からも消してください。CI も同じ汎用の検出を行いますが、push の**後**に走るので、push する前の確認の代わりにはなりません。
- 個人を特定する情報は、プレースホルダにします（例: `C:\Users\<USER>\...`、`user@example.com`）。

## ドキュメントを直すとき

- 利用者向けの説明は `README.md`、開発者向けの記録は `CLAUDE.md` です。動作を変えたら、該当する箇所も直してください。
- `AGENTS.md` は、`CLAUDE.md` の写しです（Claude Code 以外の AI のコーディング支援ツール向け）。直すのは `CLAUDE.md` だけにし、`cp CLAUDE.md AGENTS.md` で写してください。ずれていると、`npm test`（CI も）が失敗します。
- **Markdown は UTF-8（BOM なし、改行は LF）で保存してください。** `README.md` は #60 で UTF-16LE から UTF-8 に統一しました。
- 画面の見た目を変えたら、公開用の画像も撮り直してください（下の「[公開用の画像](#公開用の画像)」）。

### 公開用の画像

`docs/assets/` の画像は、すべて自作の素材から作っています。元のページは `docs/demo-article.html`（架空の記事）、図解は `e2e/fixtures/sample-artifact.html`（手書きの見本。Gemini の生成結果ではありません）、マークは `assets/icon.svg` です。画像も、このリポジトリの [MIT License](LICENSE.md) で提供します。

| ファイル（`docs/assets/`） | 寸法 | 用途 |
| --- | --- | --- |
| `header-light.png`・`header-dark.png` | 1280 × 640 | README の冒頭。ライト版は、GitHub の Social preview にも使える（リポジトリの Settings で設定する。コミットしただけでは反映されない） |
| `comparison-light.png`・`comparison-dark.png` | 1280 × 530 | README の「表示の見本」。元のページと図解の比較で、見本であることを画像の中にも書いている |
| `before-light.png`・`before-dark.png` | 1280 × 900 | 元のページの画面（上の 2 種類の素材） |
| `after-light.png`・`after-dark.png` | 1280 × 900 | 図解を重ねた画面（上の 2 種類の素材）。右上に、AI 生成の注意書きと「元の表示に戻す」ボタンが写る |
| `consent.png` | 380 × 680 | README の、初回の同意画面 |
| `icon-review.png` | 800 × 240 | 確認用。ライト・ダークの背景に、アイコンを 16・32・48・128px の実寸で並べたもの |

撮り直すときは、次を順に実行します。

```
npm ci
npx playwright install chromium
npm run build
npm run docs:images
```

拡張機能の一時的なコピーに、ローカルホストだけの権限を足し、ダミーのキーとモックの応答で動かします（Gemini は呼ばず、配布用の `manifest.json` も変えません）。OS のフォントや Chromium の版で、見た目は少し変わることがあります。

撮り直したら、画像の欠け・文字の重なりがなく、個人情報・API キー・非公開ページが写っていないことを、目で確かめてください（`npm run privacy` は、画像の中の文字を調べません）。

## リリースの手順

新しい版は、メンテナー（このリポジトリの管理者）が、次の順で出します。例は `0.1.2` のときです。

1. **版番号をそろえる。** 次の 3 つのファイルを変えます。

   - `package.json`・`package-lock.json`: `npm version 0.1.2 --no-git-tag-version` で、まとめて変わります（コミットとタグは作られません）。
   - `public/manifest.json`: `version` を手で直します（`chrome://extensions` に表示される版です）。

   バグ報告のフォーム（`.github/ISSUE_TEMPLATE/bug_report.yml`）に書いてある、バージョンの例も直します。
2. **リリースノートを書く。** `docs/release/ver0.1.2.md` に、前の版と同じ 4 つの節（新機能・不具合修正・内部修正・その他の変更）で書きます。`0.x` の間は、日付を入れません。
3. **`main` に取り込む。** [テスト](#テスト)の検査を通し、プルリクエストでマージします。
4. **GitHub Release を作る。** マージした後の `main` に、タグ `Ver0.1.2`（先頭の `V` は大文字）を付け、リリースノートを本文にして公開します。プレリリースにすると、「Latest」が前の版のまま残るので、通常のリリースにします。

## ライセンス

プルリクエストなどで貢献された内容は、このプロジェクトと同じ [MIT License](LICENSE.md) のもとで提供されるものとみなします。
