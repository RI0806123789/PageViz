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
//     キーは表示しない。生成物（HTML）・画面の画像・結果（JSON）は、OS の一時フォルダの pageviz-measure に保存する。
//   node scripts/measure.mjs --mock=<HTML ファイル> [<URL> ...]
//     Gemini を呼ばず、そのファイルを SSE で少しずつ返す（このスクリプト自体と、見本の描画の確認用。キーは不要）。
//     URL を省くと、検証用の記事のページを使う。
// 段階の前後を比べるには、比べたい版（main など）とこのブランチで、それぞれ npm run build してから実行する。
import { chromium } from "playwright";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const DIST = path.join(root, "dist");

// ---- 引数 ----
const options = {};
const urls = [];
for (const arg of process.argv.slice(2)) {
  const m = arg.match(/^--([^=]+)(?:=(.*))?$/);
  if (m) options[m[1]] = m[2] ?? "true";
  else urls.push(arg);
}
const runs = Math.max(1, Number(options.runs ?? 1) || 1);
const scheme = options.scheme === "dark" ? "dark" : "light";
const mockFile = options.mock ? path.resolve(options.mock) : null;

if (!fs.existsSync(path.join(DIST, "manifest.json"))) {
  console.error("dist/ がありません。先に npm run build を実行してください。");
  process.exit(1);
}

// ---- API キー（実際の Gemini を呼ぶときだけ。値は表示しない）----
let apiKey = "k";
if (!mockFile) {
  const envPath = options["env-file"] ? path.resolve(options["env-file"]) : path.join(root, ".env");
  const fileEnv = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, "utf8")) : {};
  apiKey = (fileEnv.GEMINI_API_KEY ?? "").trim();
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

// ---- パレット（src/shared/constants.ts の ARTIFACT_PALETTE と、同意の版）----
const constantsSource = fs.readFileSync(path.join(root, "src/shared/constants.ts"), "utf8");
const consentVersion = Number(constantsSource.match(/CONSENT_VERSION = (\d+)/)?.[1] ?? 1);
const paletteValues = new Set([...constantsSource.matchAll(/"(#[0-9a-f]{6})"/gi)].map((m) => m[1].toLowerCase()));
const ROLES = ["primary", "accent", "caution", "positive"];

// ---- 検証用の記事（--mock で URL を省いたとき）----
const ARTICLE = `<!doctype html><html lang="ja"><head><title>優先度スケジューリング</title></head><body><main>
<h1>優先度スケジューリング</h1><p>${"優先度の高いプロセスから CPU を割り当てる方式の説明です。".repeat(20)}</p></main></body></html>`;
let server = null;
if (urls.length === 0) {
  server = http.createServer((_q, r) => {
    r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    r.end(ARTICLE);
  });
  await new Promise((resolve) => server.listen(5198, resolve));
  urls.push("http://localhost:5198/");
}

// ---- 拡張機能の検証用コピー（activeTab の付与を再現できないため、全ホスト権限を足す）----
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-measure-ext-"));
const EXT = path.join(work, "ext");
fs.cpSync(DIST, EXT, { recursive: true });
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"];
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const OUT = path.join(os.tmpdir(), "pageviz-measure", new Date().toISOString().replace(/[:.]/g, "-"));
fs.mkdirSync(OUT, { recursive: true });

// SSE の本文から、テキスト・finishReason・形の検査結果を取り出す。
function parseSse(raw) {
  let text = "";
  let finishReason = null;
  let events = 0;
  let unexpected = 0;
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    events += 1;
    try {
      const json = JSON.parse(data);
      const candidate = json?.candidates?.[0];
      const parts = candidate?.content?.parts;
      if (!Array.isArray(parts) && !candidate?.finishReason) unexpected += 1;
      for (const part of parts ?? []) if (typeof part?.text === "string") text += part.text;
      if (candidate?.finishReason) finishReason = candidate.finishReason;
    } catch {
      unexpected += 1;
    }
  }
  return { text, finishReason, events, unexpected };
}

// 生成物の文字列から、色の使い方を数える（変数での使用と、部品集の tone のクラス viz-<役割> での使用）。
function colorUsage(html) {
  const vars = Object.fromEntries(ROLES.map((role) => [role, (html.match(new RegExp(`var\\(--${role}\\)`, "g")) ?? []).length]));
  const toneClasses = Object.fromEntries(ROLES.map((role) => [role, (html.match(new RegExp(`\\bviz-${role}\\b`, "g")) ?? []).length]));
  const literals = new Set();
  // url(#id)・href="#id"・数値の文字参照（&#10003;）は、色ではないので除く。
  for (const m of html.matchAll(/(?<![&\w]|url\(|href=["'])#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|lab|lch)\([^)]*\)/gi)) {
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

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: "chromium",
  headless: true,
  colorScheme: scheme,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

const results = [];
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  const settings = options.model ? { settings: { model: options.model } } : {};
  await sw.evaluate(
    (values) => chrome.storage.local.set(values),
    { apiKey, consent: { version: consentVersion, acceptedAt: Date.now() }, ...settings },
  );

  // サービスワーカーの中で、Gemini への通信と、コンテンツスクリプトへの送信を記録する。
  await sw.evaluate((mock) => {
    self.__log = [];
    self.__raw = "";
    const mark = (ev, extra = {}) => self.__log.push({ ev, t: performance.now(), ...extra });
    self.__mark = mark;
    const realFetch = self.fetch.bind(self);
    self.fetch = async (url, init) => {
      if (!/:(stream)?generateContent/i.test(String(url))) return realFetch(url, init);
      mark("request", { url: String(url).replace(/key=[^&]+/i, "key=***") });
      let response;
      if (mock !== null) {
        // 見本を、約 600 文字ずつの SSE のイベントにして、少しずつ流す。
        const encoder = new TextEncoder();
        const chunks = mock.match(/[\s\S]{1,600}/g) ?? [];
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
      mark("response", { status: response.status });
      if (!response.body) return response;
      // 本文を 2 つに分け、片方を拡張機能に、もう片方を記録に使う。
      const [forApp, forLog] = response.body.tee();
      (async () => {
        const reader = forLog.getReader();
        const decoder = new TextDecoder();
        let first = true;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (first) mark("first-byte");
            first = false;
            self.__raw += decoder.decode(value, { stream: true });
          }
          mark("body-end");
        } catch (error) {
          mark("body-error", { message: String(error) });
        }
      })();
      return new Response(forApp, { status: response.status, statusText: response.statusText, headers: response.headers });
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

  for (const url of urls) {
    for (let run = 1; run <= runs; run += 1) {
      const label = `${new URL(url).host}${new URL(url).pathname}`.replace(/[^\w.-]+/g, "_").slice(0, 60);
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(url, { waitUntil: "load" });
      await page.bringToFront();
      const tabId = await sw.evaluate(async (u) => {
        const tabs = await chrome.tabs.query({});
        return tabs.filter((t) => t.url === u || t.url?.startsWith(u)).pop()?.id;
      }, page.url());

      await sw.evaluate(() => {
        self.__log = [];
        self.__raw = "";
        self.__mark("start");
      });
      const started = await sender.evaluate((t) => chrome.runtime.sendMessage({ type: "START", tabId: t }), tabId);
      await sw.evaluate(() => self.__mark("done"));
      await page.waitForTimeout(300); // 記録の読み込み（tee の片方）が終わるのを待つ
      const log = await sw.evaluate(() => self.__log);
      const raw = await sw.evaluate(() => self.__raw);
      const at = (ev) => log.find((e) => e.ev === ev)?.t;
      const t0 = at("start");
      const since = (ev) => (at(ev) == null ? null : Math.round(at(ev) - t0));
      const sse = parseSse(raw);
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
      fs.writeFileSync(path.join(OUT, `${label}-${run}.html`), sse.text);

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
            truncatedNotice: !!document.querySelector(".pv-notice"),
            leftoverPvClasses: document.querySelectorAll("[class*='pv-']:not(.pv-notice)").length,
            hiddenAfterDraw: hidden,
          };
        });
        const px = result.artifact.svgTextPx;
        result.artifact.svgTextPx = { min: round(Math.min(...px)), median: round(median(px)), max: round(Math.max(...px)), count: px.length };
        await page.screenshot({ path: path.join(OUT, `${label}-${run}-${scheme}.png`) });
      }
      results.push(result);
      console.log(JSON.stringify(result, null, 2));
      await page.close();
    }
  }
} finally {
  await context.close();
  server?.close();
}

fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`\n${results.length} 回の計測（保存先: ${OUT}）`);
const ok = results.filter((r) => r.status === "done");
if (ok.length) {
  const avg = (pick) => round(ok.reduce((s, r) => s + (pick(r) ?? 0), 0) / ok.length, 0);
  console.log(`完了 ${ok.length}/${results.length}、平均: 最初の表示 ${avg((r) => r.ms.firstDisplay)} ms・完了 ${avg((r) => r.ms.done)} ms・出力 ${avg((r) => r.outputChars)} 文字`);
}
