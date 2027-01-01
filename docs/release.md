# 公開準備と画像素材

## 今回の範囲

GitHub 公開に向け、日本語 README と画像を用意します。現行の無彩色アイコンを維持します。リポジトリの公開設定の変更、Chrome ウェブストアへの申請、英語版 README は今回の変更に含めません。Chrome ウェブストアでは未公開なので、README と SECURITY のその表記は残します。

README は UTF-8（BOM なし、LF）へ変換しました。今後、GitHub 上でも通常のテキスト差分としてレビューできます。ライセンスのファイル名は、文書と PR テンプレートの参照に合わせて `LICENSE.md` に統一しました。

## 素材と出典

画像はすべて自作素材です。外部サイト、ログイン画面、実際の API キー、個人情報は使用していません。図解は Gemini の生成結果ではなく、手書きの見本です。生成品質や速度を保証する画像として使わないでください。

| ファイル（`docs/assets/`） | 寸法 | 用途 |
| --- | --- | --- |
| `header-light.png` / `header-dark.png` | 1280 × 640 | README 冒頭。ライト版は GitHub Social Preview 候補 |
| `comparison-light.png` / `comparison-dark.png` | 1280 × 530 | 元のページと図解の比較。見本であることを画像内にも明記 |
| `before-light.png` / `before-dark.png` | 1280 × 900 | 自作デモ記事の実画面 |
| `after-light.png` / `after-dark.png` | 1280 × 900 | 拡張機能で手書きの見本を重ねた実画面。右上に AI 生成の注意書きと解除ボタン |
| `consent.png` | 380 × 680 | 初回実行時の送信同意画面 |
| `icon-review.png` | 800 × 240 | ライト・ダーク背景で 16 / 32 / 48 / 128px の現行アイコンを実寸確認 |

- 元のページ: [自作デモ記事](demo-article.html)。架空の教育記事で、図解フィクスチャと同じスケジューリングの例を扱います。
- 図解: [既存の手書きフィクスチャ](../e2e/fixtures/sample-artifact.html)。実際の viewer の部品集で描画します。
- マーク: [assets/icon.svg](../assets/icon.svg)。拡張機能内の PNG と UI ロゴは今回変更していません。
- 画像はこのリポジトリの [MIT License](../LICENSE.md) で提供します。

## 再生成

```sh
npm ci
npx playwright install chromium
npm run build
npm run docs:images
```

`make-doc-images.mjs` は一時コピーの拡張機能にローカルホストだけの検証用権限を追加し、ダミーキーとモック応答で実行します。配布用の manifest は変更しません。撮影用プロファイルは終了時に削除します。`docs/assets/` は配布物 `dist/` に入りません。

動きを止めた状態でライト・ダークを撮影します。OS のフォントや Chromium の版で、描画結果は変わる場合があります。撮影後は、画像の欠け・文字の重なり・個人情報がないことを目視で確認してください。

![現行アイコンの実寸確認](assets/icon-review.png)

16px では小さい文章の行と棒の組み合わせ、32px 以上では各図形を区別できます。ライト・ダーク背景で確認済みです。現行デザインをそのまま使い、ストア用の余白変更は配布方針が決まってから行います。[Chrome の画像ガイド](https://developer.chrome.com/docs/webstore/images)では、128px の画像に 96px の本体と各辺 16px の透明余白を求めています。現行の全面アイコンを、その条件に適合済みとは扱いません。

GitHub Social Preview は、公開時に Settings → General → Social preview から `header-light.png` を設定できます。コミットしただけでは設定されません。[GitHub のガイド](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)に合わせ、1280 × 640・1 MB 未満の PNG を用意しています（ガイド確認: 2026-12-14）。

## 公開する前

公開すると、コード以外の情報も閲覧できるようになります。個人情報・秘密情報・非公開ページの内容・会話へのリンクが残っていないか、以下の範囲を確認してください。

- [ ] `npm run typecheck`・`npm run lint`・`npm test`・`npm run build` が通ることを確認する。
- [ ] `main` と **`main` 以外の全リモートブランチ**について、ブランチ名と各先端の内容・全履歴を確認する。`npm run privacy -- --all --terms <ファイル>` の対象は現在の HEAD からたどれる履歴なので、ブランチごとに実行する。個人の語のファイルはリポジトリ外に置く。
- [ ] 作者・コミッターのメールアドレスを含め、検出が 0 件になるまで公開しない。履歴を書き換える場合は `CLAUDE.md` の退避・確認手順に従う。
- [ ] **Issue・PR** は、終了・マージ済みも含めて、タイトル、本文、コメント、レビュー、添付ファイル、[編集履歴](https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment)を確認する。本文から削除したリンクが以前の版に残っていないかも調べる。
- [ ] **CI ログ**は、失敗・中断した実行も含めて確認する。GitHub Actions の成果物に含まれるスクリーンショットや計測結果も調べる。
- [ ] 画像を目視し、API キー・個人情報・非公開ページが写っていないことを確認する（PNG の画素は `privacy` の文字列検査の対象外）。
- [ ] 配布には `npm run build` の成果物を使い、開発用ビルドを配布しない。`dist/THIRD_PARTY_LICENSES.md` に React・React DOM・scheduler の著作権表示とライセンス全文があることを確認する。

## 公開した直後

- [ ] Settings → Advanced Security で [Private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) を有効にする。Security → Advisories に「Report a vulnerability」が表示され、`SECURITY.md` と行動規範の案内から報告画面を開けることを確認する。
- [ ] （任意）同じ画面で [Dependabot alerts](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/configuring-dependabot-alerts) を有効にする。毎週の監査（`audit.yml`）は、リポジトリに 60 日間動きがないと GitHub が止めるので、その間の勧告も受け取れるようにする。
- [ ] Social Preview にヘッダー画像を設定し、README の画像・リンクが GitHub 上で表示されることを確認する。

Chrome ウェブストアへ配布する場合は、データ利用の実装に対応したプライバシーポリシー、Google の取り扱いへの案内、利用規約の要否、ストア用アイコン・スクリーンショット・プロモーション画像、実機での `activeTab` 付与を伴う操作と実際の Gemini 応答を、別途確認します。ここで用意した画像をストア審査に適合済みとは扱いません。
