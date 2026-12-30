// 1 つのページを 1 回計測する手順（#268。measure.mjs の main() から分けた）。
//   - startMeasureBrowser: 拡張機能を読み込んだ Chromium を起動し、設定の保存と、記録の仕掛けを済ませる
//   - measureOnce: ページを開いて START を送り、時間・応答・図解の中身を記録し、画面の画像を保存する
//
// e2e/helpers/shared.mjs は、読み込むと Vite のビルドが走る。measure.mjs を import しただけでは何も動かさないよう
// （measureMain.test.mjs）、measure.mjs は、このファイルを main() の中で読み込む（静的に import しない）。
import fs from "node:fs";
import path from "node:path";
import { scrollThroughDrawing } from "../e2e/helpers/drawing.mjs";
import { overlayElement, overlayRevealed, waitOverlayRevealed } from "../e2e/helpers/shadow.mjs";
// 定数と、E2E の共通部品（ストレージの準備・ポップアップ・viewer のフレーム）は、e2e/helpers/shared.mjs のもの（#124）。
import {
  ARTIFACT_COLOR_ROLES,
  ARTIFACT_PALETTE,
  SCREEN_CLASS,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  consentValue,
  findViewerFrame,
  openSender,
  setStorage,
  tabIdOfUrl,
} from "../e2e/helpers/shared.mjs";
import { launchExtension } from "../e2e/helpers/suite.mjs";
import { loadTsModule } from "./loadTs.mjs";
import {
  collectArtifactInPage,
  collectTextColorsInPage,
  colorUsage,
  forbiddenColorSpecs,
  outputFilePrefix,
  parseResponse,
  styleChars,
  summarizeContrast,
  summarizeLog,
  summarizeTextPx,
} from "./measureAnalyze.mjs";
import { isSameOrigin } from "./measureArgs.mjs";
import { installProbe, readProbe, resetProbe } from "./measureProbe.mjs";

const SCREEN_VIEWPORT = { width: SCREEN_WIDTH, height: SCREEN_HEIGHT };
const contrastMath = await loadTsModule("src/shared/contrast.ts"); // コントラスト比の計算（書き写さない）

// 限定パレットの色の値（両モード）。生成物の中の、これ以外の色の値を「パレットにない色」として数える。
const palette = {
  roles: ARTIFACT_COLOR_ROLES,
  paletteValues: new Set(
    Object.values(ARTIFACT_PALETTE).flatMap((mode) => Object.values(mode)).map((value) => value.toLowerCase()),
  ),
};

/**
 * 拡張機能を読み込んだ Chromium を起動し、計測の準備をする。
 * @param {ReturnType<typeof import("./measureResources.mjs").holdMeasureResources>["held"]} held
 *   起動の Promise を入れる（起動の途中の中断でも、閉じてからプロファイルを消せるように）
 * @param {{ extPath: string, scheme: "light" | "dark", apiKey: string, model: string | null, mockText: string | null }} options
 */
export async function startMeasureBrowser(held, { extPath, scheme, apiKey, model, mockText }) {
  // Playwright のシグナルの処理は、使わない（ブラウザを閉じて、すぐ終了してしまい、プロファイルが残る。cleanup が行う）。
  held.launching = launchExtension({
    extPath,
    profileDir: path.join(held.workspace.dir, "profile"),
    colorScheme: scheme,
    viewport: SCREEN_VIEWPORT,
    handleSignals: false,
  });
  const { context, sw, id } = await held.launching;
  const settings = model ? { settings: { model } } : {};
  await setStorage(sw, { apiKey, consent: consentValue(), ...settings });

  // サービスワーカーの中で、Gemini への通信と、コンテンツスクリプトへの送信を記録する（measureProbe.mjs）。
  await sw.evaluate(installProbe, mockText);
  const sendHooked = await sw.evaluate(() => self.__sendHooked);
  if (!sendHooked) console.warn("注意: 送信の記録ができないため、表示の方式と最初の表示までの時間は出しません。");

  const { send } = await openSender(context, id);
  return { context, sw, send, sendHooked };
}

/**
 * page で url を開いて、1 回計測し、その記録を返す（ページは、呼び出し側が開いて、閉じる）。
 * 生成物（HTML）と画面の画像は、out に保存する。
 * @param {import("playwright").Page} page
 * @param {{ url: string, urlIndex: number, run: number, scheme: "light" | "dark" }} target
 * @param {object} env
 *   sw・send・sendHooked: startMeasureBrowser の戻り値。out: 保存先。redact: API キーの伏せ字。
 *   flushSseEvents: SSE の解釈（src/background/sse.ts）
 */
export async function measureOnce(page, { url, urlIndex, run, scheme }, { sw, send, sendHooked, out, redact, flushSseEvents }) {
  const fileBase = path.join(out, `${outputFilePrefix(url, urlIndex)}-${run}`);
  await page.setViewportSize(SCREEN_VIEWPORT);
  await page.goto(url, { waitUntil: "load" });
  await page.bringToFront();
  // リダイレクトで、別のオリジンへ移ったら、計測しない（START を送らない。#23）。
  if (!isSameOrigin(url, page.url())) {
    return {
      url,
      run,
      scheme,
      status: "skipped",
      reason: `リダイレクトで、別のオリジン（${new URL(page.url()).origin}）へ移ったため、計測しませんでした。移った先を計測するなら、その URL を指定してください。`,
    };
  }
  const tabId = await tabIdOfUrl(sw, page.url());

  await sw.evaluate(resetProbe);
  const started = await send({ type: "START", tabId });
  await sw.evaluate(() => self.__mark("done"));
  const { log, raw, contentType } = await sw.evaluate(readProbe);
  const sse = parseResponse(raw, contentType, flushSseEvents);

  const result = {
    url,
    run,
    scheme,
    status: started?.status ?? null,
    error: started?.status === "error" ? started : undefined,
    ...summarizeLog(log, sendHooked),
    sse: { events: sse.events, unexpected: sse.unexpected, finishReason: sse.finishReason },
    outputChars: sse.text.length,
    styleChars: styleChars(sse.text),
    colors: colorUsage(sse.text, palette),
    colorSpecs: forbiddenColorSpecs(sse.text),
  };
  fs.writeFileSync(`${fileBase}.html`, redact(sse.text));

  // 図解の中身（viewer の中の DOM）。
  const viewer = findViewerFrame(page);
  if (started?.status === "done" && viewer) {
    Object.assign(result, await captureArtifact(page, viewer, `${fileBase}-${scheme}`));
  }
  return result;
}

/** 描画が終わって、先頭に戻ったか（viewer の中で動く）。 */
const isDrawnAtTop = () => !document.documentElement.classList.contains("pv-armed") && window.scrollY === 0;

/** 描画の終わりを待って、1 画面の収まり・図解の中身を記録し、画面の画像（-screen.png と、全体の .png）を保存する。 */
async function captureArtifact(page, viewer, imageBase) {
  // START の応答は、塗り替えと図表の描画の終わりを待たずに返る。撮る前に、両方の終わりを待つ（#114）。
  await waitOverlayRevealed(page);
  // 画面の外の図表は、スクロールして画面に入るまで描かれないので、文書の終わりまで送って、先頭に戻る。
  await scrollThroughDrawing(viewer);
  const waitDrawn = () => viewer.waitForFunction(isDrawnAtTop, null, { timeout: 30_000 }).then(() => true, () => false);
  await waitDrawn();
  // 1 画面の図解（#80）: ウィンドウを広げる前の、SCREEN_WIDTH×SCREEN_HEIGHT のままで、スクロールなしで収まったかを記録する。
  // 縮小（src/viewer/fit.ts）が当たるのを少し待ってから読み、その画面の画像（-screen.png）も保存する。
  await page.waitForTimeout(300);
  const screen = await viewer.evaluate(readScreenInPage, SCREEN_CLASS);
  screen.capturedComplete = (await overlayRevealed(page)) && (await viewer.evaluate(isDrawnAtTop));
  await page.screenshot({ path: `${imageBase}-screen.png` });
  // 全体の画像と中身は、ウィンドウを文書の高さまで広げてから。
  const height = await viewer.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: SCREEN_WIDTH, height: Math.min(Math.max(height, SCREEN_HEIGHT), 12000) });
  const drawSettled = await waitDrawn();
  await page.waitForTimeout(300);
  const artifact = await viewer.evaluate(collectArtifactInPage);
  // 打ち切りの通知は、生成物の文書の中ではなく、オーバーレイの Shadow DOM（closed）の中。CDP で読む。
  const notice = await overlayElement(page, "notice");
  artifact.truncatedNotice = notice.found && !notice.hidden;
  artifact.svgTextPx = summarizeTextPx(artifact.svgTextPx);
  // 地に溶ける文字（配色の補正の後に残ったもの。#286）
  artifact.contrast = summarizeContrast(await viewer.evaluate(collectTextColorsInPage), contrastMath);
  await page.screenshot({ path: `${imageBase}.png` });
  return { screen, drawSettled, artifact };
}

/** 1 画面に収まっているかを読む（viewer の中で動く。外の変数に頼らない）。 */
function readScreenInPage(screenClass) {
  const rootEl = document.documentElement;
  const main = document.querySelector(`body > main.${screenClass}`);
  const scale = /scale\(([\d.]+)\)/.exec(main instanceof HTMLElement ? main.style.transform : "")?.[1];
  return {
    layout: Boolean(main), // 1 画面の段組み（<main class="viz-screen">）で書かれたか
    viewport: { width: rootEl.clientWidth, height: rootEl.clientHeight },
    scrollHeight: rootEl.scrollHeight,
    fits: rootEl.scrollHeight <= rootEl.clientHeight + 1,
    scale: scale ? Number(scale) : 1, // 縮小の倍率（1 = 縮めていない）
  };
}
