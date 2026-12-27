// 図解の生成を計測する（#15 の逐次の表示と、#16 の図解の質の検証用）。
// 拡張機能（dist/）を実 Chromium に読み込み、ページを開いて START を送り、次を記録する。
//   - 時間: 最初の表示（RENDER_START か RENDER）まで、完了（done）まで
//   - 表示の方式: 逐次（RENDER_START → RENDER_CHUNK → RENDER_END）か、一括（RENDER）か
//   - 応答: SSE の形（data: 行の JSON が candidates[0].content.parts[].text を持つか）、finishReason、出力の文字数
//   - 図解: <svg> の数と要素数、<table> の数と行数、<section> の数、SVG の文字の表示上の大きさ（px）と本文の文字
//   - 色: 注目点の赤の変数（--accent）とクラス（viz-accent）を使った回数、パレットにない色の値
//   - 部品集（#16 段階 2）: 生成物の <style> の文字数、部品ごとの使用数、一覧にないアイコン名、viz-fig のない SVG の数
//   - 1 画面（#80）: 1280×800 のまま、スクロールなしで収まったか（screen.fits）、縮小の倍率（screen.scale）
//
// 事前に: npm run build と npx playwright install chromium
// 使い方:
//   node scripts/measure.mjs [--runs=1] [--model=<モデル>] [--scheme=light|dark] [--env-file=<パス>] <URL> [<URL> ...]
//     実際の Gemini を呼ぶ。API キーは .env の GEMINI_API_KEY（scripts/build.mjs と同じく、.env のファイルだけを読む）。
//     キーは表示しない（結果に混ざったら、伏せる）。生成物（HTML）・画面の画像・結果（JSON）は、名前の衝突しない
//     フォルダ（OS の一時フォルダ、または PAGEVIZ_OUT_DIR の下の pageviz-measure-<ランダム>）に保存する。
//   node scripts/measure.mjs --mock=<HTML ファイル> [--check] [<URL> ...]
//     Gemini を呼ばず、そのファイルを SSE で少しずつ返す（このスクリプト自体と、見本の確認用。キーは不要）。
//     URL を省くと、検証用の記事のページを使う。
//   --check: 計測の後、仕組みが壊れていないか（完了した・表示された・描き終えた・描画用の印が残っていない など。
//     scripts/measureCheck.mjs）を調べ、問題があれば終了コード 1 にする（CI 用。図解の出来は調べない）。
// 引数は、厳格に解釈する（知らないオプション・値の欠け・重複・http・https 以外の URL は、エラー。scripts/measureArgs.mjs）。
// 終了コード: 使い方の誤り・前提の不足（dist/ や API キーがない）は 2、--check の不合格と、途中の例外は 1（#271）。
// 段階の前後を比べるには、比べたい版（main など）とこのブランチで、それぞれ npm run build してから実行する。
//
// このファイルは、Chromium を動かす手順（main）だけを持つ（#51）。読み込んだだけでは何も動かず、
// `node scripts/measure.mjs` として実行されたときだけ、main を呼ぶ。部品は、役割ごとに分けてある:
//   - measureArgs.mjs   : 引数の解釈と、URL の検証
//   - measureAnalyze.mjs: 応答・色・記録の集計（純粋な関数。viewer の中で動く collectArtifactInPage も含む）
//   - measureProbe.mjs  : サービスワーカーの中に仕掛ける、通信・送信の記録
//   - measureCheck.mjs  : --check の合否
//
// 安全のための決まり（#23）:
//   - 拡張機能の検証用コピーに与えるホスト権限は、計測するページのホストと Gemini だけ（<all_urls> は与えない）。
//     ページが、リダイレクトや、読み込みの後のスクリプトで、別のホスト（ローカルの開発サーバー・社内の管理画面など）へ
//     移っても、拡張機能は、そのページを読めず、本文は Gemini へ送られない。リダイレクトで、別のオリジンに移ったときは、
//     START を送らない。
//   - 作業用のコピーとプロファイル（API キーを保存する）は、終わり・例外・中断（Ctrl+C・SIGTERM）のどれでも消す。
//   - 出力（画面・ログ・保存するファイル）に API キーが混ざっていたら、拡張機能本体と同じ redactSecrets（src/shared/geminiError.ts）で伏せる。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scrollThroughDrawing } from "../e2e/helpers/drawing.mjs";
import { overlayElement, overlayRevealed } from "../e2e/helpers/shadow.mjs";
import { DIST, createOutputDir, createWorkspace, launchExtension, prepareExtension, startServer } from "../e2e/helpers/suite.mjs";
import { readGeminiKey, resolveEnvPath } from "./env.mjs";
import { loadTsModules } from "./loadTs.mjs";
import { hostPatternOf, isSameOrigin, parseMeasureArgs } from "./measureArgs.mjs";
import {
  collectArtifactInPage,
  colorUsage,
  outputFilePrefix,
  parseResponse,
  styleChars,
  summarizeLog,
  summarizeTextPx,
} from "./measureAnalyze.mjs";
import { checkMeasureResults } from "./measureCheck.mjs";
import { installProbe, readProbe, resetProbe } from "./measureProbe.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

// ---- 検証用の記事（--mock で URL を省いたとき）----
const ARTICLE = `<!doctype html><html lang="ja"><head><title>優先度スケジューリング</title></head><body><main>
<h1>優先度スケジューリング</h1><p>${"優先度の高いプロセスから CPU を割り当てる方式の説明です。".repeat(20)}</p></main></body></html>`;

/** エラーを表示して、終了する（使い方の誤り・前提の不足）。--check の不合格（1）と区別できるよう、終了コードは 2。 */
function exitWith(message) {
  console.error(message);
  process.exit(2);
}

/**
 * 計測を実行する。
 * @param {string[]} argv コマンドライン引数（node とスクリプトのパスを除く）
 */
export async function main(argv = process.argv.slice(2)) {
  // ---- 引数 ----
  let args;
  try {
    args = parseMeasureArgs(argv);
  } catch (error) {
    return exitWith(error instanceof Error ? error.message : String(error));
  }
  const { runs, scheme, check } = args;
  const urls = [...args.urls];
  const mockFile = args.mock ? path.resolve(args.mock) : null;
  if (mockFile && !fs.existsSync(mockFile)) return exitWith(`--mock のファイルが見つかりません: ${mockFile}`);
  if (!fs.existsSync(path.join(DIST, "manifest.json"))) {
    return exitWith("dist/ がありません。先に npm run build を実行してください。");
  }

  // ---- API キー（実際の Gemini を呼ぶときだけ。値は表示しない。読み込みは scripts/env.mjs）----
  let apiKey = "k";
  if (!mockFile) {
    // 明示した --env-file が存在しないときは、エラー（キーなしとして、素通りさせない）。
    const envPath = resolveEnvPath(root, args.envFile ?? undefined);
    try {
      apiKey = readGeminiKey(envPath, { required: args.envFile !== null });
    } catch (error) {
      return exitWith(error instanceof Error ? error.message : String(error));
    }
    if (!apiKey) {
      return exitWith(
        `API キーがありません（${path.basename(envPath)} の GEMINI_API_KEY）。--mock=<HTML> なら、キーなしで動作を確かめられます。`,
      );
    }
    if (urls.length === 0) return exitWith("計測するページの URL を指定してください。");
  }
  const mockText = mockFile ? fs.readFileSync(mockFile, "utf8") : null;

  // ---- src/ の実装（定数・SSE の解釈・API キーの伏せ字）。本物のモジュールを読み込む（書き写さない）----
  // 定数と、E2E の共通部品（ストレージの準備・ポップアップ・viewer のフレーム）は、e2e/helpers/shared.mjs のもの（#124）。
  // import しただけで計測が始まらないよう（measureMain.test.mjs）、main() の中で読み込む。
  const {
    ARTIFACT_COLOR_ROLES: roles,
    ARTIFACT_PALETTE,
    SCREEN_CLASS,
    SCREEN_HEIGHT,
    SCREEN_WIDTH,
    consentValue,
    findViewerFrame,
    openSender,
    setStorage,
    tabIdOfUrl,
  } = await import("../e2e/helpers/shared.mjs");
  // 2 つを、1 回の Vite のビルドで読み込む（loadTs.mjs。#124）
  const [{ flushSseEvents }, { redactSecrets }] = await loadTsModules(["src/background/sse.ts", "src/shared/geminiError.ts"]);
  // 限定パレットの色の値（両モード）。生成物の中の、これ以外の色の値を「パレットにない色」として数える。
  const palette = {
    roles,
    paletteValues: new Set(
      Object.values(ARTIFACT_PALETTE).flatMap((mode) => Object.values(mode)).map((value) => value.toLowerCase()),
    ),
  };
  // 出力（画面・ログ・保存するファイル）に、API キーが混ざっていたら、伏せる（エラーの文言など）。
  // 8 文字未満の値は、ふつうの語を壊すので、伏せない（redactSecrets の決まり）。
  const redact = (text) => (mockFile ? text : redactSecrets(text, [apiKey]));

  let server = null;
  /** @type {Promise<{ context: import("playwright").BrowserContext, sw: any, id: string }> | null} */
  let launching = null;
  let workspace = null;
  let out;
  const results = [];
  let cleaning = null;
  // 後片付け（何度呼んでも、1 回だけ）。ブラウザ・サーバー・作業用のコピーとプロファイル（API キーを含む）を消す。
  // 計測の結果（out）は、消さない。起動の途中なら、起動が終わるのを待ってから閉じる（Windows では、動いている
  // Chromium が、プロファイルのファイルを掴んだままで、消せない）。
  const cleanup = () => {
    cleaning ??= (async () => {
      const launched = await launching?.catch(() => null);
      await launched?.context.close().catch(() => {});
      await server?.close().catch(() => {});
      workspace?.cleanup();
    })();
    return cleaning;
  };
  // 中断（Ctrl+C・SIGTERM・コンソールを閉じる）でも、後片付けをしてから終わる（finally は、シグナルでは走らない）。
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.once(signal, () => {
      console.error(`\n中断しました（${signal}）。作業用のプロファイルを消して、終了します。`);
      void cleanup().finally(() => {
        // 終えた分の結果は、残す
        if (out && results.length > 0) {
          try {
            fs.writeFileSync(path.join(out, "results.json"), redact(JSON.stringify(results, null, 2)));
            console.error(`終えた ${results.length} 回分の結果を保存しました: ${out}`);
          } catch {
            // 保存できなくても、終了する
          }
        }
        process.exit(code);
      });
    });
  }

  let extensionPath;
  try {
    if (urls.length === 0) {
      server = await startServer((_q, r) => {
        r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        r.end(ARTICLE);
      });
      urls.push(server.url("/"));
    }
    // ---- 拡張機能の検証用コピー（activeTab の付与を再現できないため、ホスト権限を足す。e2e/helpers/suite.mjs と共通）----
    // 足すのは、計測するページのホストだけ（<all_urls> は与えない。#23）。
    workspace = createWorkspace("measure-work");
    extensionPath = prepareExtension(workspace.dir, { hostPermissions: [...new Set(urls.map(hostPatternOf))] });
    out = createOutputDir("measure");
  } catch (error) {
    await cleanup();
    throw error;
  }

  try {
    // Playwright のシグナルの処理は、使わない（ブラウザを閉じて、すぐ終了してしまい、プロファイルが残る。上の cleanup が行う）。
    launching = launchExtension({
      extPath: extensionPath,
      profileDir: path.join(workspace.dir, "profile"),
      colorScheme: scheme,
      viewport: { width: SCREEN_WIDTH, height: SCREEN_HEIGHT },
      handleSignals: false,
    });
    const { context, sw, id } = await launching;
    const settings = args.model ? { settings: { model: args.model } } : {};
    await setStorage(sw, { apiKey, consent: consentValue(), ...settings });

    // サービスワーカーの中で、Gemini への通信と、コンテンツスクリプトへの送信を記録する（measureProbe.mjs）。
    await sw.evaluate(installProbe, mockText);
    const sendHooked = await sw.evaluate(() => self.__sendHooked);
    if (!sendHooked) console.warn("注意: 送信の記録ができないため、表示の方式と最初の表示までの時間は出しません。");

    const { send } = await openSender(context, id);

    for (const [urlIndex, url] of urls.entries()) {
      for (let run = 1; run <= runs; run += 1) {
        const filePrefix = outputFilePrefix(url, urlIndex);
        const page = await context.newPage();
        await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
        await page.goto(url, { waitUntil: "load" });
        await page.bringToFront();
        // リダイレクトで、別のオリジンへ移ったら、計測しない（START を送らない。#23）。
        if (!isSameOrigin(url, page.url())) {
          const skipped = {
            url,
            run,
            scheme,
            status: "skipped",
            reason: `リダイレクトで、別のオリジン（${new URL(page.url()).origin}）へ移ったため、計測しませんでした。移った先を計測するなら、その URL を指定してください。`,
          };
          results.push(skipped);
          console.log(redact(JSON.stringify(skipped, null, 2)));
          await page.close();
          continue;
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
        };
        fs.writeFileSync(path.join(out, `${filePrefix}-${run}.html`), redact(sse.text));

        // 図解の中身（viewer の中の DOM）。
        const viewer = findViewerFrame(page);
        if (started?.status === "done" && viewer) {
          // START の応答は、塗り替えと図表の描画の終わりを待たずに返る。撮る前に、両方の終わりを待つ（#114）。
          for (let i = 0; i < 150 && !(await overlayRevealed(page)); i += 1) await page.waitForTimeout(200);
          // 画面の外の図表は、スクロールして画面に入るまで描かれないので、文書の終わりまで送って、先頭に戻る。
          await scrollThroughDrawing(viewer);
          const waitDrawn = () =>
            viewer
              .waitForFunction(() => !document.documentElement.classList.contains("pv-armed") && window.scrollY === 0, null, {
                timeout: 30_000,
              })
              .then(() => true)
              .catch(() => false);
          await waitDrawn();
          // 1 画面の図解（#80）: ウィンドウを広げる前の、SCREEN_WIDTH×SCREEN_HEIGHT のままで、スクロールなしで収まったかを記録する。
          // 縮小（src/viewer/fit.ts）が当たるのを少し待ってから読み、その画面の画像（-screen.png）も保存する。
          await page.waitForTimeout(300);
          result.screen = await viewer.evaluate((screenClass) => {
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
          }, SCREEN_CLASS);
          result.screen.capturedComplete =
            (await overlayRevealed(page)) &&
            (await viewer.evaluate(() => !document.documentElement.classList.contains("pv-armed") && window.scrollY === 0));
          await page.screenshot({ path: path.join(out, `${filePrefix}-${run}-${scheme}-screen.png`) });
          // 全体の画像と中身は、ウィンドウを文書の高さまで広げてから。
          const height = await viewer.evaluate(() => document.documentElement.scrollHeight);
          await page.setViewportSize({ width: SCREEN_WIDTH, height: Math.min(Math.max(height, SCREEN_HEIGHT), 12000) });
          const settled = await waitDrawn();
          await page.waitForTimeout(300);
          result.drawSettled = settled;
          result.artifact = await viewer.evaluate(collectArtifactInPage);
          // 打ち切りの通知は、生成物の文書の中ではなく、オーバーレイの Shadow DOM（closed）の中。CDP で読む。
          const notice = await overlayElement(page, "notice");
          result.artifact.truncatedNotice = notice.found && !notice.hidden;
          result.artifact.svgTextPx = summarizeTextPx(result.artifact.svgTextPx);
          await page.screenshot({ path: path.join(out, `${filePrefix}-${run}-${scheme}.png`) });
        }
        results.push(result);
        console.log(redact(JSON.stringify(result, null, 2)));
        await page.close();
      }
    }
  } finally {
    await cleanup(); // 作業用のコピーとプロファイルを消す（計測の結果（out）は、消さない）
  }

  fs.writeFileSync(path.join(out, "results.json"), redact(JSON.stringify(results, null, 2)));
  console.log(`\n${results.length} 回の計測（保存先: ${out}）`);
  const ok = results.filter((r) => r.status === "done");
  if (ok.length) {
    const avg = (pick) => Math.round(ok.reduce((sum, r) => sum + (pick(r) ?? 0), 0) / ok.length);
    console.log(
      `完了 ${ok.length}/${results.length}、平均: 最初の表示 ${avg((r) => r.ms.firstDisplay)} ms・完了 ${avg((r) => r.ms.done)} ms・出力 ${avg((r) => r.outputChars)} 文字`,
    );
  }
  if (check) {
    const verdict = checkMeasureResults(results);
    console.log(`\n${verdict.lines.join("\n")}`);
    if (!verdict.ok) process.exitCode = 1;
  }
}

// `node scripts/measure.mjs` として実行されたときだけ、計測を始める（import しただけでは、何も動かさない）。
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
