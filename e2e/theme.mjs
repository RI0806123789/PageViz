// E2E: 配色がグレースケールであること（色の画素がないこと）の検証。
// ライト/ダークの両テーマで、ポップアップ（初期・同意・生成中・完了・エラー・キー未設定）、
// 設定画面、拡張機能のアイコンの画素を調べる。色リテラルのテスト（src/ui/theme.test.ts）が
// 「書いてある色」を、こちらが「実際に描画された色」を保証する。
// 事前に: npm run build && npx playwright install chromium
// 画面の画像は、shots（runSuite。PAGEVIZ_OUT_DIR を指定したときだけ残る。#23）に書く。
import fs from "node:fs";
import path from "node:path";
import { ARTIFACT_PALETTE, clearAllStorage, consentValue, findViewerFrame, mockGemini, overlayGone, sendMessage, serveHtml, openArticlePage, setStorage } from "./helpers/shared.mjs";
import { createPixelReader, hexToRgb, near } from "./helpers/pixels.mjs";
import { overlayElement } from "./helpers/shadow.mjs";
import { DIST, runSuite } from "./helpers/suite.mjs";
import { verifyKitReadability } from "./helpers/kitReadability.mjs";
import { verifyContrastGuard } from "./helpers/contrastGuard.mjs";
import { isArmed, waitDrawSettled, scrollThroughDrawing } from "./helpers/drawing.mjs";

// 画素の最大の「色み」（R, G, B の最大値 − 最小値）の許容値。
// 文字のアンチエイリアスの端で生じる、わずかな誤差だけを許す。
const MAX_CHROMA = 6;

// ---- AI が生成する図解の配色（src/shared/constants.ts の ARTIFACT_PALETTE。本物を読み込む）----
// 地・罫線・文字・補足の階調と、注目点の赤（accent）だけ（#206）。
// 検証用の図解の帯（上から 80px ずつ）。残りは背景（bg）。
const BANDS = ["accent", "border", "text", "muted"];
// 検証用の図解: プロンプトで指示するのと同じ作り。色の変数は宣言しない（viewer の部品集 src/viewer/kit.ts が、
// モードごとに宣言する。#16 段階 2）。ここで描かれる色が、部品集の宣言を確かめる。
const MOCK_ARTIFACT = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>
html,body{margin:0;min-height:100%;background:var(--bg)}
${BANDS.map((name) => `.${name}{height:80px;background:var(--${name})}`).join("")}
</style></head><body>${BANDS.map((name) => `<div class="${name}"></div>`).join("")}</body></html>`;
// 1 画面の図解の見本（プロンプトの指示に従って手で書いたもの。実際の Gemini の出力ではない）
const SCREEN_ARTIFACT = fs.readFileSync(new URL("./fixtures/screen-artifact.html", import.meta.url), "utf8");
const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title><style>html,body{margin:0;background:#fff}</style></head><body><main><h1>見出し</h1><p>${"検証用の本文です。".repeat(30)}</p></main></body></html>`;
// ライト・ダークのそれぞれで、別の Chromium を起動する（colorScheme は、起動の設定）。
await runSuite("theme", { serve: serveHtml(ARTICLE), launch: false }, async ({ launch, check, url, shots }) => {
for (const scheme of ["light", "dark"]) {
  const { context, sw, id } = await launch({
    colorScheme: scheme,
    viewport: { width: 340, height: 600 },
    // --disable-lcd-text: 文字の描画を、灰色の階調だけにする。Windows のサブピクセル描画（ClearType）は、
    // 文字の縁に赤・青の色のにじみを出すが、それは OS の文字描画であり、デザインの配色ではないため。
    args: ["--disable-lcd-text"],
  });

  try {
    // 開発用ビルド（build:dev）の dist/ でも「未同意・キー未設定」から検証できるよう、初期状態を空にする。
    await clearAllStorage(sw);

    // 画像の最大の色みを求める（別ページの canvas で読む）
    const { countTints, maxChroma, pixelAt, pixelsOf, regionOf } = await createPixelReader(context);

    const verify = async (page, name) => {
      const file = path.join(shots, `${scheme}-${name}.png`);
      const buf = await page.screenshot({ path: file, fullPage: true });
      const chroma = await maxChroma(buf);
      check(`[${scheme}] ${name}: 画素に色がない`, chroma <= MAX_CHROMA, `最大の色み=${chroma}`);
    };
    const fit = async (page) => {
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 340, height: Math.max(h, 120) });
    };

    // ---- ポップアップ ----
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.getByRole("button", { name: "ページを図解する" }).waitFor();
    await fit(popup);
    await verify(popup, "ポップアップ-初期");

    await popup.getByRole("button", { name: "ページを図解する" }).click();
    await popup.getByRole("button", { name: "同意して実行" }).waitFor();
    await fit(popup);
    await verify(popup, "同意画面");

    await popup.getByRole("button", { name: "同意して実行" }).click();
    await popup.getByText("API キーが未設定です").waitFor();
    await fit(popup);
    await verify(popup, "キー未設定の案内");

    const tabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);
    const setJob = (state) => popup.evaluate(([k, s]) => chrome.storage.session.set({ [k]: s }), [`job:${tabId}`, state]);
    const now = Date.now();
    await setJob({ status: "loading", stage: "generate", startedAt: now - 7000, stageStartedAt: now - 4000 });
    await popup.getByRole("progressbar").waitFor();
    await popup.waitForTimeout(600);
    await fit(popup);
    await verify(popup, "生成中");

    await setJob({ status: "done" });
    await popup.getByText("図解を表示しています。").waitFor();
    await fit(popup);
    await verify(popup, "完了");

    await setJob({ status: "error", code: "API_ERROR", message: "API キーが無効か、このモデルを使う権限がありません。設定で API キーとモデル名を確認してください。" });
    await popup.getByText("API キーが無効か").waitFor();
    await fit(popup);
    await verify(popup, "エラー");

    // ---- 設定画面 ----
    // 設定画面は、保存済みのキーで「使えるモデルの一覧」を取得する。Google への通信だけ差し替える。
    await context.route("https://generativelanguage.googleapis.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({
          models: ["gemini-flash-latest", "gemini-3.5-flash", "gemini-3.1-flash-lite"].map((n) => ({
            name: `models/${n}`,
            displayName: n,
            supportedGenerationMethods: ["generateContent"],
          })),
        }),
      }),
    );
    await setStorage(sw, { apiKey: "dummy-key", settings: { model: "gemini-flash-latest" } });
    const options = await context.newPage();
    await options.setViewportSize({ width: 760, height: 700 });
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.getByRole("button", { name: "保存", exact: true }).waitFor();
    await options.getByText("使えるモデルは 3 個です。").waitFor(); // プルダウンに一覧が出た状態を検査する
    await options.getByRole("button", { name: "保存", exact: true }).click();
    await options.getByText("保存しました。").waitFor();
    await options.setViewportSize({ width: 760, height: await options.evaluate(() => document.documentElement.scrollHeight) });
    await verify(options, "設定画面");

    // ---- AI が生成する図解が、ブラウザのライト/ダークに追従するか（サンドボックスの iframe の中）----
    await setStorage(sw, { consent: consentValue() });
    await mockGemini(sw, MOCK_ARTIFACT);
    const { page: article, tabId: articleTab } = await openArticlePage(context, sw, url("/"), {
      viewport: { width: 1280, height: 800 },
    });
    // 送信専用の拡張機能ページから START を送る（画面の検査に使ったページとは分ける）
    const sender = await context.newPage();
    await sender.goto(`chrome-extension://${id}/options.html`);
    await article.bringToFront();
    const started = await sendMessage(sender, { type: "START", tabId: articleTab });
    check(`[${scheme}] 図解: START が done を返す`, started.status === "done", JSON.stringify(started));
    // 塗り替え（1.4 秒）と、その後の図表の描画の完了を待つ。描画中は、図表が描画前の状態（隠れた状態）に
    // なるため、描画の完了（viewer の pv-armed クラスが外れる）まで待ってから、描画された色を測る。
    await article.waitForTimeout(1600);
    const viewerFrame = findViewerFrame(article);
    if (viewerFrame) await scrollThroughDrawing(viewerFrame); // 画面の外の図表は、画面に入るまで描かない
    if (viewerFrame) await waitDrawSettled(viewerFrame).catch(() => {});
    check(`[${scheme}] 図解: 描画が完了している（隠れた状態が残らない）`, !!viewerFrame
      && (!(await isArmed(viewerFrame))));

    const shotBuf = await article.screenshot({ path: path.join(shots, `${scheme}-図解（ページ上）.png`) });
    // 部品集の色の値は、厳しく比べる（許容の差 2。pixels.mjs の near の既定は 14）
    const nearExact = (a, b) => near(a, b, 2);
    const expected = ARTIFACT_PALETTE[scheme];
    const LABELS = { accent: "注目点の赤", border: "罫線", text: "文字", muted: "補足の文字" };
    for (const [i, name] of BANDS.entries()) {
      const px = await pixelAt(shotBuf, 640, 40 + i * 80);
      check(`[${scheme}] 図解: ${LABELS[name]}が、このモードの値（${expected[name]}）になる`, nearExact(px, hexToRgb(expected[name])), `実測=${px}`);
    }
    const bgPx = await pixelAt(shotBuf, 640, 600);
    check(`[${scheme}] 図解: 背景が、このモードの値（${expected.bg}）になる`, nearExact(bgPx, hexToRgb(expected.bg)), `実測=${bgPx}`);

    // ---- 打ち切りの通知と、閉じるボタン（オーバーレイの Shadow DOM の中）: 画素に色がない ----
    await sendMessage(sender, { type: "RESTORE", tabId: articleTab });
    await overlayGone(article, 5000);
    await verifyKitReadability({ context, sw, article, sender, tabId: articleTab, scheme, check, shots, pixelAt, regionOf });
    await sendMessage(sender, { type: "RESTORE", tabId: articleTab });
    await overlayGone(article, 5000);
    // ---- 生成物が、地に溶ける色の文字を書いても、描画後に直る（#286）----
    await verifyContrastGuard({ sw, article, sender, tabId: articleTab, scheme, check, shots, pixelsOf });
    await sendMessage(sender, { type: "RESTORE", tabId: articleTab });
    await overlayGone(article, 5000);
    // ---- 1 画面の図解（#206）: 灰色の階調と、注目点の赤だけで描かれる ----
    await mockGemini(sw, SCREEN_ARTIFACT);
    const screenStart = await sendMessage(sender, { type: "START", tabId: articleTab });
    check(`[${scheme}] 1 画面の図解: START が done を返す`, screenStart.status === "done", JSON.stringify(screenStart));
    await article.bringToFront();
    await article.waitForTimeout(1800);
    const screenViewer = findViewerFrame(article);
    if (screenViewer) await waitDrawSettled(screenViewer).catch(() => {});
    check(`[${scheme}] 1 画面の図解: 描画が完了している`, !!screenViewer && !(await isArmed(screenViewer)));
    const tints = await countTints(await article.screenshot({ path: path.join(shots, `${scheme}-1画面の図解.png`) }));
    check(`[${scheme}] 1 画面の図解: 赤以外の色味がない`, tints.other === 0, JSON.stringify(tints));
    check(`[${scheme}] 1 画面の図解: 赤は使われていて、画面の 1 割に満たない`, tints.red > 100 && tints.red < tints.total * 0.1, JSON.stringify(tints));
    await sendMessage(sender, { type: "RESTORE", tabId: articleTab });
    await overlayGone(article, 5000);

    // 図解の色は、無彩色にしておく（部品集の地の色は、ダークでわずかに青みがあり、通知の色みと区別できないため）。
    // 途中で打ち切られた応答（finishReason: MAX_TOKENS）。届いた <section> までを表示し、画面の下に通知を出す。
    const truncatedHtml = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:light-dark(#fff,#111);color:light-dark(#000,#eee)}</style></head><body><main><section><h1>見出し</h1><p>本文です。</p></section></main></body></html>`;
    await mockGemini(sw, truncatedHtml, { finishReason: "MAX_TOKENS" });
    const truncatedStart = await sendMessage(sender, { type: "START", tabId: articleTab });
    check(`[${scheme}] 通知: 打ち切られても START は done を返す`, truncatedStart.status === "done", JSON.stringify(truncatedStart));
    // 裏のタブでは、アニメーションが進まない。前面に出して、塗り替え（1.4 秒）と描画の完了を待つ。
    await article.bringToFront();
    await article.waitForTimeout(1800);
    const noticeViewer = findViewerFrame(article);
    if (noticeViewer) await scrollThroughDrawing(noticeViewer);
    if (noticeViewer) await waitDrawSettled(noticeViewer).catch(() => {});
    const notice = await overlayElement(article, "notice");
    check(`[${scheme}] 通知: 打ち切りの通知が、オーバーレイに表示される`, notice.found && !notice.hidden && /ここで打ち切られました/.test(notice.text ?? ""), JSON.stringify(notice));
    const noticeShot = await article.screenshot({ path: path.join(shots, `${scheme}-打ち切りの通知.png`) });
    const noticeChroma = await maxChroma(noticeShot);
    check(`[${scheme}] 通知と閉じるボタン: 画素に色がない`, noticeChroma <= MAX_CHROMA, `最大の色み=${noticeChroma}`);

    // ---- アイコン ----
    if (scheme === "light") {
      for (const size of [16, 32, 48, 128]) {
        const chroma = await maxChroma(fs.readFileSync(path.join(DIST, "icons", `icon-${size}.png`)));
        check(`アイコン ${size}px: 画素に色がない`, chroma <= MAX_CHROMA, `最大の色み=${chroma}`);
      }
    }
  } finally {
    await context.close();
  }
}
});
