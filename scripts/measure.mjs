// 図解の生成を計測する（#15 の逐次の表示と、#16 の図解の質の検証用）。
// 拡張機能（dist/）を実 Chromium に読み込み、ページを開いて START を送り、次を記録する。
//   - 時間: 最初の表示（RENDER_START か RENDER）まで、完了（done）まで
//   - 表示の方式: 逐次（RENDER_START → RENDER_CHUNK → RENDER_END）か、一括（RENDER）か
//   - 応答: SSE の形（data: 行の JSON が candidates[0].content.parts[].text を持つか）、finishReason、出力の文字数
//   - 図解: <svg> の数と要素数、<table> の数と行数、<section> の数、SVG の文字の表示上の大きさ（px）と本文の文字
//   - 色: 限定パレットの変数（--primary など）と tone のクラス（viz-primary など）を使った回数、パレットにない色の値
//   - 部品集（#16 段階 2）: 生成物の <style> の文字数、部品ごとの使用数、一覧にないアイコン名、viz-fig のない SVG の数
//
// 事前に: npm run build と npx playwright install chromium
// 使い方:
//   node scripts/measure.mjs [--runs=1] [--model=<モデル>] [--scheme=light|dark] [--env-file=<パス>] <URL> [<URL> ...]
//     実際の Gemini を呼ぶ。API キーは .env の GEMINI_API_KEY（scripts/build.mjs と同じく、.env のファイルだけを読む）。
//     キーは表示しない（結果に混ざったら、伏せる）。生成物（HTML）・画面の画像・結果（JSON）は、名前の衝突しない
//     フォルダ（OS の一時フォルダ、または PAGEVIZ_OUT_DIR の下の pageviz-measure-<ランダム>）に保存する。
//   node scripts/measure.mjs --mock=<HTML ファイル> [--check] [<URL> ...]
//     Gemini を呼ばず、そのファイルを SSE で少しずつ返す（このスクリプト自体と、見本の描画の確認用。キーは不要）。
//     URL を省くと、検証用の記事のページを使う。
//   --check: 計測の後、仕組みが壊れていないか（完了した・表示された・描き終えた・描画用の印が残っていない など。
//     scripts/measureCheck.mjs）を調べ、問題があれば終了コード 1 にする（CI 用。図解の出来は調べない）。
// 引数は、厳格に解釈する（知らないオプション・値の欠け・http・https 以外の URL は、エラー。scripts/measureArgs.mjs）。
// 段階の前後を比べるには、比べたい版（main など）とこのブランチで、それぞれ npm run build してから実行する。
//
// 安全のための決まり（#23）:
//   - 拡張機能の検証用コピーに与えるホスト権限は、計測するページのホストと Gemini だけ（<all_urls> は与えない）。
//     ページが、リダイレクトや、読み込みの後のスクリプトで、別のホスト（ローカルの開発サーバー・社内の管理画面など）へ
//     移っても、拡張機能は、そのページを読めず、本文は Gemini へ送られない。リダイレクトで、別のオリジンに移ったときは、
//     START を送らない。
//   - 作業用のコピーとプロファイル（API キーを保存する）は、終わり・例外・中断（Ctrl+C・SIGTERM）のどれでも消す。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { overlayElement } from "../e2e/helpers/shadow.mjs";
import { DIST, createOutputDir, createWorkspace, launchExtension, prepareExtension, startServer } from "../e2e/helpers/suite.mjs";
import { readGeminiKey, resolveEnvPath } from "./env.mjs";
import { loadTsModule } from "./loadTs.mjs";
import { checkMeasureResults } from "./measureCheck.mjs";
import { hostPatternOf, isSameOrigin, parseMeasureArgs } from "./measureArgs.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

// ---- 引数 ----
let args;
try {
  args = parseMeasureArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const { runs, scheme, check } = args;
const urls = [...args.urls];
const mockFile = args.mock ? path.resolve(args.mock) : null;
if (mockFile && !fs.existsSync(mockFile)) {
  console.error(`--mock のファイルが見つかりません: ${mockFile}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(DIST, "manifest.json"))) {
  console.error("dist/ がありません。先に npm run build を実行してください。");
  process.exit(1);
}

// ---- API キー（実際の Gemini を呼ぶときだけ。値は表示しない。読み込みは scripts/env.mjs）----
let apiKey = "k";
if (!mockFile) {
  // 明示した --env-file が存在しないときは、エラー（キーなしとして、素通りさせない）。
  const envPath = resolveEnvPath(root, args.envFile ?? undefined);
  try {
    apiKey = readGeminiKey(envPath, { required: args.envFile !== null });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (!apiKey) {
    console.error(`API キーがありません（${path.basename(envPath)} の GEMINI_API_KEY）。--mock=<HTML> なら、キーなしで動作を確かめられます。`);
    process.exit(1);
  }
  if (urls.length === 0) {
    console.error("計測するページの URL を指定してください。");
    process.exit(1);
  }
}
const mockText = mockFile ? fs.readFileSync(mockFile, "utf8") : null;

// 出力（画面・ログ・保存するファイル）に、API キーが混ざっていたら、伏せる（エラーの文言など）。
// 8 文字未満の値は、ふつうの語を壊すので、伏せない（src/shared/geminiError.ts の redactSecrets と同じ考え方）。
const secretForms = mockFile || apiKey.length < 8 ? [] : [apiKey, encodeURIComponent(apiKey)];
const redact = (text) => secretForms.reduce((out, secret) => out.split(secret).join("<API_KEY>"), text);

// ---- src/ の実装（定数・SSE の解釈）。本物のモジュールを読み込む（正規表現での読み取りや、書き写しをしない）----
const {
  ARTIFACT_COLOR_ROLES: ROLES,
  ARTIFACT_PALETTE,
  CONSENT_VERSION: consentVersion,
} = await loadTsModule("src/shared/constants.ts");
const { takeSseEvents } = await loadTsModule("src/background/sse.ts");
// 限定パレットの色の値（両モード）。生成物の中の、これ以外の色の値を「パレットにない色」として数える。
const paletteValues = new Set(
  Object.values(ARTIFACT_PALETTE).flatMap((mode) => Object.values(mode)).map((value) => value.toLowerCase()),
);

// ---- 検証用の記事（--mock で URL を省いたとき）----
const ARTICLE = `<!doctype html><html lang="ja"><head><title>優先度スケジューリング</title></head><body><main>
<h1>優先度スケジューリング</h1><p>${"優先度の高いプロセスから CPU を割り当てる方式の説明です。".repeat(20)}</p></main></body></html>`;
let server = null;
/** @type {Promise<{ context: import("playwright").BrowserContext, sw: any, id: string }> | null} */
let launching = null;
let workspace = null;
let EXT;
let OUT;
const results = [];
let cleaning = null;
// 後片付け（何度呼んでも、1 回だけ）。ブラウザ・サーバー・作業用のコピーとプロファイル（API キーを含む）を消す。
// 計測の結果（OUT）は、消さない。起動の途中なら、起動が終わるのを待ってから閉じる（Windows では、動いている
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
      if (OUT && results.length > 0) {
        try {
          fs.writeFileSync(path.join(OUT, "results.json"), redact(JSON.stringify(results, null, 2)));
          console.error(`終えた ${results.length} 回分の結果を保存しました: ${OUT}`);
        } catch {
          // 保存できなくても、終了する
        }
      }
      process.exit(code);
    });
  });
}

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
  EXT = prepareExtension(workspace.dir, { hostPermissions: [...new Set(urls.map(hostPatternOf))] });
  OUT = createOutputDir("measure");
} catch (error) {
  await cleanup();
  throw error;
}

// 応答の本文（SSE または単一/配列 JSON）から、思考パート（thought: true）を除いたテキスト・finishReason・形の検査結果を取り出す。
// イベントの切り出しは、拡張機能本体（src/background/sse.ts）と同じ実装を使う。
function parseResponse(raw, contentType = "text/event-stream") {
  let text = "";
  let finishReason = null;
  let events = 0;
  let unexpected = 0;

  const consumeChunk = (json) => {
    const candidate = json?.candidates?.[0];
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts) && !candidate?.finishReason) unexpected += 1;
    for (const part of parts ?? []) {
      if (part && typeof part === "object" && part.thought !== true && typeof part.text === "string") {
        text += part.text;
      }
    }
    if (candidate?.finishReason) finishReason = candidate.finishReason;
  };

  if (!contentType.includes("text/event-stream")) {
    const trimmed = raw.trim();
    if (!trimmed) return { text, finishReason, events: 0, unexpected: 0 };
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        events += 1;
        consumeChunk(item);
      }
    } catch {
      events = 1;
      unexpected = 1;
    }
    return { text, finishReason, events, unexpected };
  }

  for (const data of takeSseEvents(`${raw}\n\n`, { flush: true }).events) {
    events += 1;
    try {
      consumeChunk(JSON.parse(data));
    } catch {
      unexpected += 1;
    }
  }
  return { text, finishReason, events, unexpected };
}

// 生成物の文字列から、色の使い方を数える（変数での使用と、部品集の tone のクラス viz-<役割> での使用）。
// 本文中の "#123" や "#cafe" を誤検出しないよう、<style>・style 属性・SVG/HTML の色属性の文脈に絞って調べる。
function colorUsage(html) {
  const vars = Object.fromEntries(ROLES.map((role) => [role, (html.match(new RegExp(`var\\(--${role}\\)`, "g")) ?? []).length]));
  const toneClasses = Object.fromEntries(ROLES.map((role) => [role, (html.match(new RegExp(`\\bviz-${role}\\b`, "g")) ?? []).length]));

  const styleSnippets = [];
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) styleSnippets.push(m[1]);
  for (const m of html.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) styleSnippets.push(m[1] ?? m[2] ?? "");
  for (const m of html.matchAll(/\b(?:fill|stroke|stop-color|flood-color|lighting-color|color|bgcolor)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    styleSnippets.push(m[1] ?? m[2] ?? m[3] ?? "");
  }

  const cleaned = styleSnippets
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/url\([^)]*\)/gi, " ");
  const literals = new Set();
  for (const m of cleaned.matchAll(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|(?:rgba?|hsla?|oklch|lab|lch|color-mix)\([^)]*\)/gi)) {
    const value = m[0].toLowerCase();
    if (!paletteValues.has(value)) literals.add(value);
  }
  return { vars, toneClasses, outsidePalette: [...literals] };
}

// 生成物の <style> の文字数（部品集で、モデルが書く CSS が短くなったかを見る。#16 段階 2）。
const styleChars = (html) => [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].reduce((sum, m) => sum + m[1].length, 0);

const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

try {
  // Playwright のシグナルの処理は、使わない（ブラウザを閉じて、すぐ終了してしまい、プロファイルが残る。上の cleanup が行う）。
  launching = launchExtension({
    extPath: EXT,
    profileDir: path.join(workspace.dir, "profile"),
    colorScheme: scheme,
    viewport: { width: 1280, height: 800 },
    handleSignals: false,
  });
  const { context, sw, id } = await launching;
  const settings = args.model ? { settings: { model: args.model } } : {};
  await sw.evaluate(
    (values) => chrome.storage.local.set(values),
    { apiKey, consent: { version: consentVersion, acceptedAt: Date.now() }, ...settings },
  );

  // サービスワーカーの中で、Gemini への通信と、コンテンツスクリプトへの送信を記録する。
  await sw.evaluate((mock) => {
    self.__log = [];
    self.__raw = "";
    self.__contentType = "text/event-stream";
    const mark = (ev, extra = {}) => self.__log.push({ ev, t: performance.now(), ...extra });
    self.__mark = mark;
    const realFetch = self.fetch.bind(self);
    self.fetch = async (url, init) => {
      const requestUrl = typeof url === "string" ? url : "href" in url ? url.href : url.url;
      if (!/:(stream)?generateContent/i.test(requestUrl)) return realFetch(url, init);
      mark("request", { url: requestUrl.replace(/key=[^&]+/i, "key=***") });
      let response;
      if (mock !== null) {
        // 見本を、約 600 文字ずつの SSE のイベントにして、少しずつ流す（u フラグ: サロゲートペア（絵文字など）を、途中で分けない。#50）。
        const encoder = new TextEncoder();
        const chunks = mock.match(/[\s\S]{1,600}/gu) ?? [];
        let next = 0;
        const stream = new ReadableStream({
          async pull(controller) {
            if (init?.signal?.aborted) return controller.error(new DOMException("aborted", "AbortError"));
            if (next >= chunks.length) return controller.close();
            await new Promise((r) => setTimeout(r, 40));
            const last = next === chunks.length - 1;
            const event = { candidates: [{ content: { parts: [{ text: chunks[next] }] }, ...(last ? { finishReason: "STOP" } : {}) }] };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`));
            next += 1;
          },
        });
        response = new Response(stream, { headers: { "content-type": "text/event-stream" } });
      } else {
        response = await realFetch(url, init);
      }
      self.__contentType = response.headers.get("content-type") ?? "";
      mark("response", { status: response.status });
      if (!response.body) return response;
      // tee() を使うと、本体側が読み終えて controller.abort() した瞬間に記録側のストリームが AbortError で途中切断されうる。
      // 1 本のラッパでチャンク通過時に同期記録し、終端で TextDecoder の残りをフラッシュしてから下流へ渡す。
      const source = response.body.getReader();
      const decoder = new TextDecoder();
      let first = true;
      const loggedBody = new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await source.read();
            if (done) {
              self.__raw += decoder.decode();
              mark("body-end");
              controller.close();
              return;
            }
            if (value && value.byteLength > 0) {
              if (first) {
                mark("first-byte");
                first = false;
              }
              self.__raw += decoder.decode(value, { stream: true });
            }
            controller.enqueue(value);
          } catch (error) {
            self.__raw += decoder.decode();
            mark("body-error", { message: String(error) });
            controller.error(error);
          }
        },
        cancel(reason) {
          return source.cancel(reason);
        },
      });
      return new Response(loggedBody, { status: response.status, statusText: response.statusText, headers: response.headers });
    };
    try {
      const realSend = chrome.tabs.sendMessage.bind(chrome.tabs);
      chrome.tabs.sendMessage = (tabId, message, ...rest) => {
        if (typeof message?.type === "string" && message.type.startsWith("RENDER")) mark(message.type);
        return realSend(tabId, message, ...rest);
      };
      self.__sendHooked = true;
    } catch {
      self.__sendHooked = false;
    }
  }, mockText);
  const sendHooked = await sw.evaluate(() => self.__sendHooked);
  if (!sendHooked) console.warn("注意: 送信の記録ができないため、表示の方式と最初の表示までの時間は出しません。");

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);

  for (const [urlIndex, url] of urls.entries()) {
    for (let run = 1; run <= runs; run += 1) {
      const parsedUrl = new URL(url);
      const rawLabel = `${parsedUrl.host}${parsedUrl.pathname}${parsedUrl.search}`
        .replace(/[^\w.-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60) || "page";
      const filePrefix = `${String(urlIndex + 1).padStart(2, "0")}-${rawLabel}`;
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(url, { waitUntil: "load" });
      await page.bringToFront();
      // リダイレクトで、別のオリジンへ移ったら、計測しない（START を送らない。#23）。
      if (!isSameOrigin(url, page.url())) {
        const skipped = { url, run, scheme, status: "skipped", reason: `リダイレクトで、別のオリジン（${new URL(page.url()).origin}）へ移ったため、計測しませんでした。移った先を計測するなら、その URL を指定してください。` };
        results.push(skipped);
        console.log(redact(JSON.stringify(skipped, null, 2)));
        await page.close();
        continue;
      }
      const tabId = await sw.evaluate(async (u) => {
        const tabs = await chrome.tabs.query({});
        return tabs.filter((t) => t.url === u || t.url?.startsWith(u)).pop()?.id;
      }, page.url());

      await sw.evaluate(() => {
        self.__log = [];
        self.__raw = "";
        self.__contentType = "text/event-stream";
        self.__mark("start");
      });
      const started = await sender.evaluate((t) => chrome.runtime.sendMessage({ type: "START", tabId: t }), tabId);
      await sw.evaluate(() => self.__mark("done"));
      const { log, raw, contentType } = await sw.evaluate(() => ({
        log: self.__log,
        raw: self.__raw,
        contentType: self.__contentType,
      }));
      const at = (ev) => log.find((e) => e.ev === ev)?.t;
      const t0 = at("start");
      const since = (ev) => (at(ev) == null ? null : Math.round(at(ev) - t0));
      const sse = parseResponse(raw, contentType);
      const rendered = log.filter((e) => e.ev.startsWith("RENDER")).map((e) => e.ev);
      const mode = rendered.includes("RENDER_START") ? "逐次" : rendered.includes("RENDER") ? "一括" : "表示なし";

      const result = {
        url,
        run,
        scheme,
        status: started?.status ?? null,
        error: started?.status === "error" ? started : undefined,
        mode: sendHooked ? mode : null,
        units: rendered.filter((e) => e === "RENDER_START" || e === "RENDER_CHUNK").length,
        ms: {
          firstByte: since("first-byte"),
          firstDisplay: sendHooked ? (since("RENDER_START") ?? since("RENDER")) : null,
          generateEnd: since("body-end"),
          done: since("done"),
        },
        sse: { events: sse.events, unexpected: sse.unexpected, finishReason: sse.finishReason },
        outputChars: sse.text.length,
        styleChars: styleChars(sse.text),
        colors: colorUsage(sse.text),
      };
      fs.writeFileSync(path.join(OUT, `${filePrefix}-${run}.html`), redact(sse.text));

      // 図解の中身（viewer の中の DOM）。画面の外の図も描かれるよう、ウィンドウを文書の高さまで広げてから待つ。
      const viewer = page.frames().find((f) => f.url().startsWith(`chrome-extension://${id}/viewer.html`));
      if (started?.status === "done" && viewer) {
        const height = await viewer.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width: 1280, height: Math.min(Math.max(height, 800), 12000) });
        const settled = await viewer
          .waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 30_000 })
          .then(() => true)
          .catch(() => false);
        await page.waitForTimeout(300);
        result.drawSettled = settled;
        result.artifact = await viewer.evaluate(() => {
          const svgs = [...document.querySelectorAll("svg")];
          const textPx = [];
          for (const svg of svgs) {
            for (const t of svg.querySelectorAll("text")) {
              const size = parseFloat(getComputedStyle(t).fontSize);
              const scale = t.getScreenCTM()?.a ?? 1;
              if (size && t.textContent.trim()) textPx.push(size * scale);
            }
          }
          const tables = [...document.querySelectorAll("table")];
          const fontPx = (selector) => {
            const el = document.querySelector(selector);
            return el ? parseFloat(getComputedStyle(el).fontSize) : null;
          };
          const hidden = [...document.querySelectorAll("svg *, table, p, li, h1, h2, h3")].filter(
            (el) => getComputedStyle(el).opacity === "0",
          ).length;
          return {
            sections: document.querySelectorAll("section").length,
            svgs: svgs.length,
            svgElements: svgs.map((s) => s.querySelectorAll("*").length),
            svgViewBoxWidths: svgs.map((s) => s.viewBox?.baseVal?.width || null),
            svgTextPx: textPx,
            tables: tables.length,
            tableRows: tables.map((t) => t.rows.length),
            fontPx: { body: fontPx("body"), td: fontPx("td"), h1: fontPx("h1"), h2: fontPx("h2") },
            // 部品集（#16 段階 2）の使い方。一覧にないアイコンは、表示されない（display: none）。
            kit: {
              injected: !!document.getElementById("viz-kit"),
              tiles: document.querySelectorAll(".viz-tile").length,
              badges: document.querySelectorAll(".viz-badge").length,
              ratings: document.querySelectorAll(".viz-rating").length,
              prosCons: document.querySelectorAll(".viz-pros-cons").length,
              steps: document.querySelectorAll(".viz-steps").length,
              checklists: document.querySelectorAll(".viz-checklist").length,
              icons: document.querySelectorAll(".viz-icon").length,
              unknownIcons: [...document.querySelectorAll(".viz-icon")]
                .filter((el) => getComputedStyle(el).display === "none")
                .map((el) => el.getAttribute("data-icon")),
              figures: document.querySelectorAll("svg.viz-fig").length,
              svgWithoutFig: svgs.filter((s) => !s.classList.contains("viz-fig") && !s.closest("svg:not(:scope)")).length,
            },
            leftoverPvClasses: document.querySelectorAll("[class*='pv-']").length,
            hiddenAfterDraw: hidden,
          };
        });
        // 打ち切りの通知は、生成物の文書の中ではなく、オーバーレイの Shadow DOM（closed）の中。CDP で読む。
        const notice = await overlayElement(page, "notice");
        result.artifact.truncatedNotice = notice.found && !notice.hidden;
        const px = result.artifact.svgTextPx;
        if (px.length === 0) {
          result.artifact.svgTextPx = { min: null, median: null, max: null, count: 0 };
        } else {
          const sortedPx = [...px].sort((a, b) => a - b);
          result.artifact.svgTextPx = {
            min: round(sortedPx[0]),
            median: round(median(sortedPx)),
            max: round(sortedPx[sortedPx.length - 1]),
            count: px.length,
          };
        }
        await page.screenshot({ path: path.join(OUT, `${filePrefix}-${run}-${scheme}.png`) });
      }
      results.push(result);
      console.log(redact(JSON.stringify(result, null, 2)));
      await page.close();
    }
  }
} finally {
  await cleanup(); // 作業用のコピーとプロファイルを消す（計測の結果（OUT）は、消さない）
}

fs.writeFileSync(path.join(OUT, "results.json"), redact(JSON.stringify(results, null, 2)));
console.log(`\n${results.length} 回の計測（保存先: ${OUT}）`);
const ok = results.filter((r) => r.status === "done");
if (ok.length) {
  const avg = (pick) => round(ok.reduce((s, r) => s + (pick(r) ?? 0), 0) / ok.length, 0);
  console.log(`完了 ${ok.length}/${results.length}、平均: 最初の表示 ${avg((r) => r.ms.firstDisplay)} ms・完了 ${avg((r) => r.ms.done)} ms・出力 ${avg((r) => r.outputChars)} 文字`);
}
if (check) {
  const verdict = checkMeasureResults(results);
  console.log(`\n${verdict.lines.join("\n")}`);
  if (!verdict.ok) process.exitCode = 1;
}
