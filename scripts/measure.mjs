// 図解の生成を計測する（#15 の逐次の表示と、#16 の図解の質の検証用）。
// 拡張機能（dist/）を実 Chromium に読み込み、ページを開いて START を送り、次を記録する。
//   - 時間: 最初の表示（RENDER_START か RENDER）まで、完了（done）まで
//   - 表示の方式: 逐次（RENDER_START → RENDER_CHUNK → RENDER_END）か、一括（RENDER）か
//   - 応答: SSE の形（data: 行の JSON が candidates[0].content.parts[].text を持つか）、finishReason、出力の文字数
//   - 図解: <svg> の数と要素数、<table> の数と行数、<section> の数、SVG の文字の表示上の大きさ（px）と本文の文字
//   - 色: 注目点の赤の変数（--accent）とクラス（viz-accent）を使った回数、パレットにない色の値、指示に反した色の指定
//     （色の属性・style の色・地の色や白の文字）、描画後に地との比が 4.5:1 に届かない文字の数（#286）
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
// このファイルは、入力の解決（resolveInput）・全体の流れ（main）・集計の表示（reportResults）を持つ（#51・#268）。読み込んだだけでは何も動かず、
// `node scripts/measure.mjs` として実行されたときだけ、main を呼ぶ。部品は、役割ごとに分けてある:
//   - measureArgs.mjs   : 引数の解釈と、URL の検証
//   - measureResources.mjs: ブラウザ・サーバー・作業用のフォルダの後片付け（中断のシグナルを含む）
//   - measureRun.mjs    : Chromium の起動の準備と、1 回分の計測（measureOnce）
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
import { DIST, createOutputDir, createWorkspace, prepareExtension, startServer } from "../e2e/helpers/suite.mjs";
import { readGeminiKey, resolveEnvPath } from "./env.mjs";
import { loadTsModules } from "./loadTs.mjs";
import { formatAverage } from "./measureAnalyze.mjs";
import { hostPatternOf, parseMeasureArgs } from "./measureArgs.mjs";
import { checkMeasureResults } from "./measureCheck.mjs";
import { holdMeasureResources } from "./measureResources.mjs";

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
 * 引数・見本のファイル・API キーをそろえる。足りないもの・正しくないものがあれば、メッセージを出して終了する。
 * @param {string[]} argv
 */
function resolveInput(argv) {
  // ---- 引数 ----
  let args;
  try {
    args = parseMeasureArgs(argv);
  } catch (error) {
    return exitWith(error instanceof Error ? error.message : String(error));
  }
  const { runs, model, scheme, check, urls } = args;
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
  /** @type {string | null} 流す見本（実際の Gemini を呼ぶときは null） */
  const mockText = mockFile ? fs.readFileSync(mockFile, "utf8") : null;
  return { runs, model, scheme, check, urls: [...urls], apiKey, mockText };
}

/** 結果（JSON）を、保存先のフォルダに書く。 */
function saveResults(out, results, redact) {
  fs.writeFileSync(path.join(out, "results.json"), redact(JSON.stringify(results, null, 2)));
}

/** 結果を保存して、平均を表示する。check が true なら、仕組みの合否も調べる（不合格なら、終了コード 1）。 */
function reportResults({ out, results, redact, check }) {
  saveResults(out, results, redact);
  console.log(`\n${results.length} 回の計測（保存先: ${out}）`);
  const ok = results.filter((r) => r.status === "done");
  if (ok.length) {
    const firstDisplay = formatAverage(ok.map((r) => r.ms.firstDisplay), "ms");
    const done = formatAverage(ok.map((r) => r.ms.done), "ms");
    const output = formatAverage(ok.map((r) => r.outputChars), "文字");
    console.log(
      `完了 ${ok.length}/${results.length}、平均: 最初の表示 ${firstDisplay}・完了 ${done}・出力 ${output}`,
    );
  }
  if (check) {
    const verdict = checkMeasureResults(results);
    console.log(`\n${verdict.lines.join("\n")}`);
    if (!verdict.ok) process.exitCode = 1;
  }
}

/**
 * 計測を実行する。
 * @param {string[]} argv コマンドライン引数（node とスクリプトのパスを除く）
 */
export async function main(argv = process.argv.slice(2)) {
  const { runs, model, scheme, check, urls, apiKey, mockText } = resolveInput(argv);

  // src/ の実装（定数・SSE の解釈・API キーの伏せ字）は、本物のモジュールを読み込む（書き写さない）。
  // import しただけで計測が始まらないよう（measureMain.test.mjs）、main() の中で読み込む。
  const { measureOnce, startMeasureBrowser } = await import("./measureRun.mjs");
  // 2 つを、1 回の Vite のビルドで読み込む（loadTs.mjs。#124）
  const [{ flushSseEvents }, { redactSecrets }] = await loadTsModules(["src/background/sse.ts", "src/shared/geminiError.ts"]);
  // 出力（画面・ログ・保存するファイル）に、API キーが混ざっていたら、伏せる（エラーの文言など）。
  // 8 文字未満の値は、ふつうの語を壊すので、伏せない（redactSecrets の決まり）。
  const redact = (text) => (mockText !== null ? text : redactSecrets(text, [apiKey]));

  /** @type {string | undefined} 計測の結果の保存先（後片付けでは、消さない） */
  let out;
  const results = [];
  const { held, cleanup, isInterrupted } = holdMeasureResources({
    // 中断のときも、終えた分の結果は、残す
    onInterrupted: () => {
      if (!out || results.length === 0) return;
      saveResults(out, results, redact);
      console.error(`終えた ${results.length} 回分の結果を保存しました: ${out}`);
    },
  });

  try {
    if (urls.length === 0) {
      held.server = await startServer((_q, r) => {
        r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        r.end(ARTICLE);
      });
      if (isInterrupted()) return;
      urls.push(held.server.url("/"));
    }
    // ---- 拡張機能の検証用コピー（activeTab の付与を再現できないため、ホスト権限を足す。e2e/helpers/suite.mjs と共通）----
    // 足すのは、計測するページのホストだけ（<all_urls> は与えない。#23）。
    held.workspace = createWorkspace("measure-work");
    if (isInterrupted()) return;
    const extPath = prepareExtension(held.workspace.dir, { hostPermissions: [...new Set(urls.map(hostPatternOf))] });
    if (isInterrupted()) return;
    out = createOutputDir("measure");

    if (isInterrupted()) return;
    const { context, ...browser } = await startMeasureBrowser(held, { extPath, scheme, apiKey, model, mockText });
    for (const [urlIndex, url] of urls.entries()) {
      for (let run = 1; run <= runs; run += 1) {
        if (isInterrupted()) return;
        const page = await context.newPage();
        if (isInterrupted()) return;
        const result = await measureOnce(page, { url, urlIndex, run, scheme }, { ...browser, out, redact, flushSseEvents });
        results.push(result);
        console.log(redact(JSON.stringify(result, null, 2)));
        await page.close();
      }
    }
  } catch (error) {
    // 中断時は、ブラウザを閉じたことで進行中の操作が失敗することがある。
    if (!isInterrupted()) throw error;
  } finally {
    await cleanup();
  }
  if (isInterrupted()) return;

  reportResults({ out, results, redact, check });
}

// `node scripts/measure.mjs` として実行されたときだけ、計測を始める（import しただけでは、何も動かさない）。
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
