// E2E の共通の土台。実 Chromium に拡張機能（dist/）を読み込み、結果を数え、終わったら必ず後片付けをする。
//
// 各スイートは runSuite の中に、検査の本体だけを書く。
//   await runSuite("cancel", { serve: handler }, async ({ context, sw, id, check, url }) => { ... });
//
// 後片付け（finally）で、ブラウザ・HTTP サーバー・一時ディレクトリ（Chromium のプロファイルを含む）を必ず片付ける。
// 以前は、各スクリプトが os.tmpdir() に作った作業用ディレクトリを消さず、実行のたびに残り続けていた。
import { chromium } from "playwright";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatSummary } from "./report.mjs";

// 検査する拡張機能のビルド。既定は、リポジトリの dist/。PAGEVIZ_DIST=<パス> で、別のビルド（変更前のものなど）を検査できる。
export const DIST = process.env.PAGEVIZ_DIST ?? fileURLToPath(new URL("../../dist", import.meta.url));

/** 一時ディレクトリを作る。cleanup で、中身ごと消す（Windows で Chromium が手放すのを、少し待つ）。 */
export function createWorkspace(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pageviz-${prefix}-`));
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (error) {
      console.warn(`注意: 一時ディレクトリを削除できませんでした（${dir}）: ${error?.message ?? error}`);
    }
  };
  return { dir, cleanup };
}

/**
 * 残す出力（画面の画像・計測の結果）のフォルダを作る（#23）。名前の衝突しないフォルダ（mkdtemp。POSIX では、
 * 本人だけが読み書きできる 0700）を、PAGEVIZ_OUT_DIR（CI が、失敗時に保存する）の下か、OS の一時フォルダに作る。
 * 以前は、一時フォルダの直下に、固定の名前（popup-idle.png・pageviz-measure/ など）で書いていて、
 * 2 つを同時に走らせると、上書きし合い、共有の一時フォルダでは、他の利用者に、先に作られえた。
 */
export function createOutputDir(prefix) {
  const root = process.env.PAGEVIZ_OUT_DIR?.trim();
  const base = root ? path.resolve(root) : os.tmpdir();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  return fs.mkdtempSync(path.join(base, `pageviz-${prefix}-`));
}

/**
 * 読み込む拡張機能のフォルダを用意する。
 * patchManifest が true なら、dist/ を作業用にコピーして、ホスト権限を足す（既定は、全ホスト <all_urls>。
 * activeTab の「ユーザー操作による付与」をテストでは再現できず、タブを URL で探して START を送るために必要。検証用のコピーだけ）。
 * hostPermissions で、足すマッチパターンを絞れる（計測は、計測するページのホストだけにする。#23）。
 * false なら、dist/ をそのまま読み込む（マニフェストを変えずに、本番どおりの権限で検査したいとき）。
 */
export function prepareExtension(workDir, { patchManifest = true, hostPermissions = ["<all_urls>"] } = {}) {
  if (!fs.existsSync(path.join(DIST, "manifest.json"))) {
    throw new Error("dist/ がありません。先に npm run build を実行してください。");
  }
  if (!patchManifest) return DIST;
  const ext = path.join(workDir, "ext");
  fs.cpSync(DIST, ext, { recursive: true });
  const manifestPath = path.join(ext, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), ...hostPermissions])];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return ext;
}

/**
 * 拡張機能を読み込んだ Chromium を起動し、サービスワーカーと拡張機能の ID を返す。
 * handleSignals を false にすると、Playwright の、シグナル（Ctrl+C など）の処理を使わない。Playwright は、既定で、
 * ブラウザを閉じて、その場で process.exit する。呼び出し側の後片付け（プロファイルの削除など）が、走らなくなる（#23）。
 */
export async function launchExtension({ extPath, profileDir, viewport, colorScheme, args = [], handleSignals = true }) {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: "chromium",
    headless: true,
    ...(viewport ? { viewport } : {}),
    ...(colorScheme ? { colorScheme } : {}),
    ...(handleSignals ? {} : { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }),
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, ...args],
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    // background.js のトップレベル評価（onMessage.addListener 登録）が完了するのを保証する。
    // これがないと、起動直後に開いた popup / options の初回メッセージが "Receiving end does not exist" で失敗しうる。
    await sw.evaluate(() => true);
    const id = new URL(sw.url()).host;
    return { context, sw, id };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

/**
 * HTTP サーバーを起動する。ポートは、空いているものを OS に選ばせる（ほかのプロセスと衝突しない）。
 * URL は、origin・url(パス) を使って組み立てる。
 */
export async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    url: (pathname = "/") => `${origin}${pathname}`,
    // 接続が残っていると close が終わらないので、先に切る。
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

/** 検査の結果を数えて、表示する。 */
export function createReporter() {
  let total = 0;
  let failed = 0;
  // check は、各スイートに切り離して渡す（this に頼らない）ので、メソッドではなく、関数のプロパティにする。
  return {
    check: (name, ok, detail = "") => {
      total += 1;
      if (!ok) failed += 1;
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
    },
    /** 要約を表示し、失敗があれば終了コードを 1 にする。失敗の件数を返す。 */
    finish: () => {
      console.log(`\n${formatSummary(total, failed)}`);
      process.exitCode = total === 0 || failed > 0 ? 1 : 0;
      return failed;
    },
  };
}

/**
 * スイートを 1 つ実行する。
 * @param {string} name 一時ディレクトリの名前などに使う
 * @param {object} options
 *   serve: HTTP サーバーのハンドラ（渡すと、サーバーを起動し、origin・url を body に渡す）
 *   patchManifest: dist/ のコピーに <all_urls> を足すか（既定 true。false なら dist/ をそのまま読み込む）
 *   launch: 起動の設定 { viewport, colorScheme, args }。false なら、自動では起動しない（body が launch() で起動する）
 * @param {(ctx: object) => Promise<void>} body
 *   ctx: { context, sw, id, check, work, shots, extPath, launch, origin, url }
 *   launch(options) は、追加で Chromium を起動する（終了時に自動で閉じる。ライト/ダークを切り替える検査などで使う）。
 *   shots は、画面の画像（デバッグ用）の保存先。PAGEVIZ_OUT_DIR を指定したときだけ、その下に残す（createOutputDir）。
 *   指定しなければ、作業用ディレクトリの中（終わりに消える）。
 */
export async function runSuite(name, options, body) {
  const { serve, patchManifest = true, launch = {} } = options;
  const reporter = createReporter();
  const workspace = createWorkspace(name);
  const launched = [];
  let server = null;
  try {
    const keepShots = !!process.env.PAGEVIZ_OUT_DIR?.trim();
    const shots = keepShots ? createOutputDir(name) : path.join(workspace.dir, "shots");
    fs.mkdirSync(shots, { recursive: true });
    if (keepShots) console.log(`画面の画像の保存先: ${shots}`);
    server = serve ? await startServer(serve) : null;
    const extPath = prepareExtension(workspace.dir, { patchManifest });
    const launchOne = (launchOptions = {}) => {
      const pending = launchExtension({
        extPath,
        profileDir: path.join(workspace.dir, `profile-${launched.length}`),
        ...launchOptions,
      });
      // 並行起動でもプロファイル番号を先に確保し、失敗時も起動途中のものを待つ。
      launched.push(pending);
      return pending;
    };
    const main = launch === false ? {} : await launchOne(launch);
    await body({
      ...main,
      check: reporter.check,
      work: workspace.dir,
      shots,
      extPath,
      launch: launchOne,
      origin: server?.origin,
      url: server?.url,
    });
  } catch (error) {
    reporter.check("スイートが例外で止まらずに最後まで実行される", false, error?.stack ?? String(error));
  } finally {
    for (const result of await Promise.allSettled(launched)) {
      if (result.status === "fulfilled") await result.value.context.close().catch(() => {});
    }
    await server?.close();
    workspace.cleanup();
    reporter.finish();
  }
}
