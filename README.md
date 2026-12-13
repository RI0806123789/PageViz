# <img src="public/icons/icon-128.png" width="32" height="32" align="center" alt=""> PageViz

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/header-dark.png">
  <img src="docs/assets/header-light.png" alt="PageViz — ウェブページを、図と表で読む。自分の Gemini API キーで記事を図解し、元のページに戻せます。" width="1280" height="640">
</picture>

閲覧中のウェブページを、Gemini API で「図・表中心の表示」に変換して上書き表示する Chrome 拡張機能です。長い記事を読む代わりに、図や表で内容をつかめます。

- デスクトップ版 Google Chrome（Manifest V3）専用です。
- ページ内容は、あなた自身の Gemini API キーで Gemini API に送信されます（[プライバシー](#プライバシー)を参照）。
- 元のページは書き換えません。結果を重ねて表示するだけなので、いつでも元の表示に戻せます。

## 表示の見本

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/comparison-dark.png">
  <img src="docs/assets/comparison-light.png" alt="左は文章中心の自作記事、右は同じ題材をフロー図・数値タイル・ガント図で表示した PageViz の実画面。" width="1280" height="530">
</picture>

画像は、[自作デモ記事](docs/demo-article.html)と[手書きの図解見本](e2e/fixtures/sample-artifact.html)を使い、実際の拡張機能で撮影したものです。Gemini の生成結果ではありません。実際の図解の構成・品質・所要時間は、ページとモデルによって変わります。[ライト版](docs/assets/comparison-light.png)・[ダーク版](docs/assets/comparison-dark.png)を拡大して確認できます。

## インストール

Chrome ウェブストアでは未公開です。デスクトップ版 Chrome に、ソースからビルドして読み込みます。

このリポジトリの「Code」→「Download ZIP」で取得して展開するか、Git でクローンし、展開したプロジェクトのフォルダで次を実行してください。

必要なもの: Node.js `^20.19.0 || >=22.12.0`、Google Chrome、[Gemini API キー](https://aistudio.google.com/apikey)

```
npm ci
npm run build
```

1. Chrome で `chrome://extensions` を開き、「デベロッパー モード」をオンにする。
2. 「パッケージ化されていない拡張機能を読み込む」から、ビルドで生成された `dist/` を選ぶ。

## 使い方

1. 初回のみ、API キーを設定する。ポップアップ下部の「設定」（または `chrome://extensions` の PageViz →「拡張機能のオプション」）を開き、API キーを入力して「認証してモデルを取得」を押す。認証できたキーだけが保存され、**この API キーで使えるモデルが、プルダウンに表示される**。使うモデルを選んで「保存」を押す（モデル名を手で入力する必要はありません）。
2. 図解したいページで拡張機能のアイコンを押し、「ページを図解する」を押す。初回のみ、ページ内容の送信への同意が求められる。生成中は、ポップアップに「生成中…」と円形のプログレスバーが表示され、準備 → 本文の抽出 → 図解の生成 → 表示のどこまで進んだかが分かります（進み具合は目安です）。
   生成を止めたいときは、ポップアップの「中止」を押します。Gemini への通信が打ち切られ、元のページはそのまま残ります。
3. 最初のまとまりが届くと、ページが上から下へ塗り替わるように、図解表示へ切り替わります。そのあと、図や表が順に描かれ、続きは届いたぶんから追記されます（生成が終わるのを待ちません。OS の「視覚効果を減らす」設定では、アニメーションなしですぐ表示します）。
4. 元の表示に戻すには、ポップアップの「元の表示に戻す」、またはページ右上のボタンを押す。図解が下から上へ引き戻されるように消え、元のページが現れる。

設定画面では、使用するモデルの変更、API キーの削除、送信への同意の取り消しもできます。モデルは、認証したときに一覧が出ます（既定は `gemini-flash-latest`）。応答が遅い、またはエラーになる場合は、一覧から別のモデル（flash や flash-lite がおすすめ）を選んでください。保存済みのモデルが、このキーで使える一覧にないときは、警告を表示します。一覧にないモデルは保存できないので、一覧から選び直して「保存」を押してください。

<details>
<summary>初回の同意画面を見る</summary>

<img src="docs/assets/consent.png" alt="ページのタイトル・URL・本文を Gemini API に送ることと、API キーの保存先を確認する同意画面。キャンセルと同意して実行を選べます。" width="380" height="680">

</details>

## うまく動かないとき

エラーには、原因の要約と、技術的な詳細（`HTTP 403 ACCESS_DENIED` など）が表示されます。

| 表示 | 主な原因と対処 |
| --- | --- |
| API キーが無効です（`API_KEY_INVALID`） | キーのコピーし損ね、余計な文字の混入、キーの再発行・削除。[Google AI Studio](https://aistudio.google.com/apikey) でキーを確認し、設定で入力し直す。 |
| この API キーでは利用できません（HTTP 403） | キーの制限（HTTP リファラー・アプリケーションの制限、API の制限）、Generative Language API の有効化、モデルの利用権限（プランや地域）。拡張機能からの通信は、「ウェブサイト」で制限したキーでは拒否されることがあります。 |
| 指定したモデルが見つかりません（HTTP 404） | モデル名の間違い。設定の一覧から選び直す（モデル名は `gemini-` で始まります。例: `gemini-3.1-flash-lite`）。 |
| API の利用上限に達しました（HTTP 429） | しばらく待つ。無料枠の上限の可能性があります。 |

## 制限

- `chrome://`、`about:`、`file:`、Chrome ウェブストアなど、拡張機能が動作しないページでは実行できません（その旨が表示されます）。
- 本文は 6 万字を超えると、後半を省略して処理します。
- 本文が極端に短いページ（約 100 字未満）は処理しません。
- 生成には時間がかかります。図表の多い図解では 1 分を超えることもあります（モデルとページの長さによって前後します）。生成の途中から、届いた部分を順に表示します。応答が 60 秒たっても始まらないとき、または途中で 30 秒以上止まったときは中断します。生成は最長 3 分で、それを超えたときは、届いた部分までを表示します。
- 生成結果は AI によるもので、内容が正確とは限りません。重要な情報は元のページで確認してください。
- 図解は、文章を減らし、図（フローチャート・グラフ・年表・マトリクスなど）と表を多く使うよう、AI に指示しています。図表が多いぶん、生成に時間がかかる場合があります。生成の途中から、届いた部分を順に表示します。出力が長すぎて途中で打ち切られた場合は、届いた部分までを表示し、最後に「ここで打ち切られました」と示します（何も届かないうちに打ち切られた場合はエラーになります。別のモデルを選ぶか、ページを短くしてください）。
- 図解は、グレースケールを基本に、役割を決めた 4 色（青 = 主役、赤 = 最重要・警告、琥珀 = 注意、青緑 = 良い・完了）だけを使うよう AI に指示しています。色だけでなく、記号や文言でも意味を示します。ライトモードとダークモードの両方に対応します（ブラウザの設定に従います）。ただし AI の出力ですので、指示どおりの配色にならない場合があります。

## プライバシー

- 実行すると、表示中のページの**タイトル・URL・本文テキスト**が Gemini API へ送信されます。個人情報や機密情報を含むページ（メール、ネットバンキング、社内ページなど）では使用しないでください。
- ページ内容の送信は、初回の同意と「ページを図解する」の実行後に行います。API の利用料金・上限・送信内容の取り扱いは、ご自身の Google のプランと設定を確認してください（[Gemini API の利用規約](https://ai.google.dev/gemini-api/terms)）。
- API キーは各自のものを使い、このブラウザの `storage.local`（同期されない領域）に保存します。キーは Gemini API へのヘッダーで送信し、URL には載せません。開発者のキーは含まれていません。設定画面からキーの削除・同意の取り消しができます。
- 付与する権限は `activeTab`・`scripting`・`storage` と、Gemini API への通信のみです。全サイトへの常時アクセス権限は要求しません。
- AI が生成した HTML / JavaScript は、拡張機能のサンドボックス内で実行されます。外部へのネットワークアクセスや、拡張機能 API へのアクセスはできません。ページの移動やポップアップも許しません（ページの内容を URL に載せて外へ出す経路を防ぐため）。図解の中のリンクは、押したときだけ、新しいタブで開きます（http・https のみ）。
- 生成結果の公開・再配布はしないでください。対象サイトの利用規約と法令は、ご自身で守ってください。

## ディレクトリ構成

```
PageViz/
├── src/
│   ├── popup/        ポップアップ（React）。実行・中止・元に戻す、生成中のプログレスバー、同意画面
│   ├── options/      設定画面（React）。API キーの認証、モデルの選択（判断は modelSelection.ts）、同意の取り消し
│   ├── background/   サービスワーカー。全体の制御（jobs.ts が拡張機能の API につなぎ、処理の流れは jobCoordinator.ts）、Gemini との通信（gemini.ts）、プロンプト（prompt.ts）
│   ├── content/      ページに注入されるスクリプト。本文の抽出（extract.ts）、上書き表示・解除（overlay.ts。overlayDom.ts・topLayer.ts・hostGuard.ts・viewerChannel.ts に分けている）
│   ├── shell/        viewer を子フレームとして包む殻（CSP で、生成物が外へ移動するのを防ぐ）
│   ├── viewer/       サンドボックス内で、生成された図解を表示する（生成物への防御は hints.ts・linkFilter.ts・primordials.ts・natives.ts）
│   ├── shared/       共通のコード（メッセージ型、ストレージ、定数、Gemini のエラー・モデル一覧）
│   └── ui/           画面の共通部品（ヘッダー、ロゴ）とスタイル（ui.css）
├── public/           manifest.json、shell.html、viewer.html、icons/（dist/ にコピーされる）
├── docs/             自作デモ記事、公開用画像、公開前の確認手順
├── assets/           アイコンの元画像（icon.svg）
├── e2e/              実 Chromium で拡張機能を動かす検証（Playwright。共通の部品は helpers/）
├── scripts/          ビルド（build.mjs）、アイコン生成、プライバシーチェック、図解の計測（measure.mjs。集計は measureAnalyze.mjs）
├── popup.html        ポップアップの入口
├── options.html      設定画面の入口
├── PageViz-flow.drawio   処理の流れ（分岐・エラーコード・メッセージ）の図
└── .env.example      開発用の API キーのひな形（.env は Git に含めない）
```

`*.test.ts` は、各ソースと同じ場所にあります。ビルドの出力先 `dist/` は、Git に含めません。

## 開発

開発コマンド（`npm test`・`npm run e2e`・`npm run lint` など）、構成、テストの方針は [CLAUDE.md](CLAUDE.md) を参照してください。処理の流れは、[PageViz-flow.drawio](PageViz-flow.drawio) に図示してあります（[draw.io](https://app.diagrams.net/) で開けます）。

API キーを毎回入力したくない開発者向けに、ひな形の `.env.example` があります。`.env` にコピーして `GEMINI_API_KEY` を記入し、`npm run build:dev` でビルドすると、保存済みのキーが空のときに限り、その値で初期化されます。配布用の `npm run build` にはキーは含まれません。`.env` は Git に含めないでください。

実際の Gemini で、図解の出力（図表の数・文字の大きさ・色の使い方・表示までの時間など）を計測するには、`.env` にキーを入れ、`npm run build` の後に `npm run measure -- <URL>` を実行します（使い方は `scripts/measure.mjs` の冒頭）。

公開用の画像は `npm run docs:images` で再生成できます（先に配布用ビルドと Chromium の準備が必要、Gemini API の呼び出しなし）。画像の出典・寸法・公開時の確認項目は [公開準備](docs/release.md) に記録しています。

## コントリビュート

バグの報告、機能の提案、プルリクエストを歓迎します。手順は [CONTRIBUTING.md](CONTRIBUTING.md) を、参加するときの約束は[行動規範](CODE_OF_CONDUCT.md)を参照してください。

## セキュリティ

脆弱性は、公開の issue に書かず、[SECURITY.md](SECURITY.md) の方法で非公開に報告してください。

## ライセンス

[MIT License](LICENSE.md) です。これはソースコードに対するライセンスです。生成された図解には、元のページの著作権が及ぶ場合があります（「プライバシー」を参照）。
