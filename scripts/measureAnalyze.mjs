// measure.mjs の、純粋な集計（#51）。ブラウザ・ファイル・git に触れず、入力から出力を決めるだけなので、
// 単体テストできる（measureAnalyze.test.mjs）。実際の Chromium を動かす部分は measure.mjs が受け持つ。

/**
 * 応答の本文（SSE、または単一・配列の JSON）から、思考パート（thought: true）を除いたテキスト・finishReason・
 * 形の検査結果を取り出す。
 * @param {string} raw 応答の本文
 * @param {string} contentType 応答の content-type（text/event-stream でなければ、JSON として読む）
 * @param {(rest: string) => { events: string[] }} flushSseEvents src/background/sse.ts の flushSseEvents（終端まで届いた本文を、イベントに分ける。#95・#124）
 *   SSE のイベントの切り出し。拡張機能本体（src/background/sse.ts）と同じ実装を渡す（書き写さない）。
 */
export function parseResponse(raw, contentType, flushSseEvents) {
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

  if (!contentType.toLowerCase().includes("text/event-stream")) {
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

  for (const data of flushSseEvents(raw).events) {
    events += 1;
    try {
      consumeChunk(JSON.parse(data));
    } catch {
      unexpected += 1;
    }
  }
  return { text, finishReason, events, unexpected };
}

/**
 * 生成物の文字列から、色の使い方を数える（変数での使用と、部品集の tone のクラス viz-<役割> での使用）。
 * 本文中の "#123" や "#cafe" を誤検出しないよう、<style>・style 属性・SVG/HTML の色属性の文脈に絞って調べる。
 * @param {string} html
 * @param {{ roles: string[], paletteValues: Set<string> }} palette 色の役割の名前と、パレットの色の値（小文字）
 */
export function colorUsage(html, { roles, paletteValues }) {
  const vars = Object.fromEntries(
    roles.map((role) => [role, (html.match(new RegExp(`var\\(\\s*--${role}\\s*[,)]`, "g")) ?? []).length]),
  );
  const toneClasses = Object.fromEntries(roles.map((role) => [role, (html.match(new RegExp(`\\bviz-${role}\\b`, "g")) ?? []).length]));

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
  for (const m of cleaned.matchAll(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|(?:rgba?|hsla?|oklch|lab|lch|color-mix)\((?:[^()]|\([^()]*\))*\)/gi)) {
    const value = m[0].toLowerCase();
    if (!paletteValues.has(value)) literals.add(value);
  }
  return { vars, toneClasses, outsidePalette: [...literals] };
}

// 色の指定の値か（none・currentColor・継承・url() は、色の指定ではない）
const isColorValue = (value) => !/^\s*(?:none|currentcolor|inherit|context-fill|context-stroke|url\()/i.test(value);
// 地の色・白（文字に使うと、ライトの地に溶ける）
const isReversedColor = (value) => /^\s*(?:var\(\s*--bg\s*[,)]|#fff(?:fff)?\b|white\b)/i.test(value);

/**
 * 指示に反した色の指定（#286）を数える: 色の属性（fill・stroke・color）・style 属性の色の指定・地の色や白の文字の指定
 * （color と、<text>・<tspan> の fill）。報告するだけで、--check の合否には使わない（描画後の配色の補正が直すため）。
 */
export function forbiddenColorSpecs(html) {
  let attributes = 0;
  let inline = 0;
  let reversed = 0;
  for (const [, tag, rest] of html.matchAll(/<([a-z][a-z0-9-]*)\b([^<>]*)>/gi)) {
    const isText = /^t(?:ext|span)$/i.test(tag);
    const paintsText = (property) => property === "color" || (property === "fill" && isText);
    for (const m of rest.matchAll(/(?:^|\s)(fill|stroke|color|style)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const name = m[1].toLowerCase();
      const value = m[2] ?? m[3] ?? m[4] ?? "";
      if (name !== "style") {
        if (!isColorValue(value)) continue;
        attributes += 1;
        if (paintsText(name) && isReversedColor(value)) reversed += 1;
        continue;
      }
      for (const d of value.matchAll(/(?:^|;)\s*(color|fill|stroke)\s*:\s*([^;]*)/gi)) {
        if (!isColorValue(d[2])) continue;
        inline += 1;
        if (paintsText(d[1].toLowerCase()) && isReversedColor(d[2])) reversed += 1;
      }
    }
  }
  for (const [, css] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const d of css.matchAll(/(?:^|[;{\s])color\s*:\s*([^;}]*)/gi)) if (isReversedColor(d[1])) reversed += 1;
  }
  return { attributes, inline, reversed };
}

/** 生成物の <style> の文字数（部品集で、モデルが書く CSS が短くなったかを見る。#16 段階 2）。 */
export const styleChars = (html) =>
  [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].reduce((sum, m) => sum + m[1].length, 0);

export function formatAverage(values, unit) {
  const valid = values.filter(Number.isFinite);
  if (valid.length === 0) return "-";
  const sum = valid.reduce((total, value) => total + value, 0);
  return `${Math.round(sum / valid.length)} ${unit}`;
}

export const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const round = (value, digits = 1) => (value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/** SVG の文字の表示上の大きさ（px の一覧）を、最小・中央値・最大・個数にまとめる。 */
export function summarizeTextPx(px) {
  if (px.length === 0) return { min: null, median: null, max: null, count: 0 };
  const sorted = [...px].sort((a, b) => a - b);
  return { min: round(sorted[0]), median: round(median(sorted)), max: round(sorted[sorted.length - 1]), count: px.length };
}

/**
 * 文字の色と、後ろに重なる色（collectTextColorsInPage）から、地との比が WCAG AA に届かない文字を数える（#286）。
 * グラデーションの上の文字は、確かめない（unverified）。
 * @param {{ name: string, fg: number[], layers: number[][], gradient: boolean }[]} samples
 * @param {typeof import("../src/shared/contrast.ts")} math コントラスト比の計算（src/shared/contrast.ts。書き写さない）
 */
export function summarizeContrast(samples, { WCAG_AA, composite, contrastOf }) {
  const low = [];
  let unverified = 0;
  for (const { name, fg, layers, gradient } of samples) {
    if (gradient) {
      unverified += 1;
      continue;
    }
    const bg = layers.reduce((under, [r, g, b, a]) => composite([r, g, b], a, under), [255, 255, 255]);
    const ratio = contrastOf(composite([fg[0], fg[1], fg[2]], fg[3], bg), bg);
    if (ratio < WCAG_AA) low.push({ name, ratio: round(ratio, 2) });
  }
  low.sort((a, b) => a.ratio - b.ratio);
  return { checked: samples.length - unverified, unverified, low: low.length, worst: low.slice(0, 5) };
}

/**
 * viewer の中の、直接の文字を持つ要素ごとの、文字の色と、後ろに重なる色（下から）（#286）。page.evaluate に渡すので、
 * 外の変数に頼らない。色の解釈は、canvas に任せる（oklch() などの形も読める）。比の計算は、summarizeContrast。
 * 配色の補正（src/viewer/contrast.ts）とは別の実装にして、補正の結果を、外から確かめる。
 */
export function collectTextColorsInPage() {
  const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = "rgba(0, 0, 0, 0)";
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const SVG = "http://www.w3.org/2000/svg";
  const skip = "script,style,title,desc,metadata,noscript,template,option,defs,marker,clipPath,mask,pattern,symbol,.viz-yes,.viz-no";
  // いちばん下の地（--bg）。部品集の body の背景も、この色。
  const base = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#ffffff";
  const samples = [];
  for (const el of [document.body, ...document.body.querySelectorAll("*")]) {
    if (![...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()) || el.closest(skip)) continue;
    const svg = el.namespaceURI === SVG;
    if (svg && !el.closest("text")) continue;
    const style = getComputedStyle(el);
    const value = (name) => style.getPropertyValue(name);
    let paint = svg ? value("fill") : value("-webkit-text-fill-color") || value("color");
    if (svg && paint === "none") paint = value("stroke");
    if (!paint || paint === "none") continue;
    const fg = rgba(paint);
    if (svg) fg[3] *= parseFloat(value("fill-opacity") || "1");
    if (fg[3] < 0.01) continue;
    let layers = [];
    let gradient = false;
    const onPlate = svg && value("paint-order").startsWith("stroke") && value("stroke") !== "none" && parseFloat(value("stroke-width")) >= 3;
    const plate = onPlate ? rgba(value("stroke")) : null;
    if (plate && plate[3] >= 0.9) {
      layers = [plate];
    } else {
      for (let node = el; node; node = node.parentElement) {
        if (node.namespaceURI === SVG && node.localName !== "svg") continue;
        const background = getComputedStyle(node);
        if (background.backgroundImage && background.backgroundImage !== "none") gradient = true;
        const color = rgba(background.backgroundColor || "transparent");
        if (color[3] > 0) layers.unshift(color);
        if (color[3] >= 1) break;
      }
      layers.unshift(rgba(base));
    }
    const classes = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    const name = `${el.localName}${el.id ? `#${el.id}` : ""}${classes.map((c) => `.${c}`).join("")}`;
    samples.push({ name, fg, layers, gradient });
  }
  return samples;
}

/**
 * サービスワーカーの記録（measureProbe.mjs が残す、時刻つきの出来事）から、表示の方式・単位数・時間を求める。
 * @param {{ ev: string, t: number }[]} log
 * @param {boolean} sendHooked 送信の記録ができたか（できなければ、表示の方式と最初の表示までの時間は、分からない）
 */
export function summarizeLog(log, sendHooked) {
  const at = (ev) => log.find((entry) => entry.ev === ev)?.t;
  const t0 = at("start");
  const since = (ev) => {
    const time = at(ev);
    return t0 == null || time == null ? null : Math.round(time - t0);
  };
  const rendered = log.filter((entry) => entry.ev.startsWith("RENDER")).map((entry) => entry.ev);
  const mode = rendered.includes("RENDER_START") ? "逐次" : rendered.includes("RENDER") ? "一括" : "表示なし";
  return {
    mode: sendHooked ? mode : null,
    units: rendered.filter((ev) => ev === "RENDER_START" || ev === "RENDER_CHUNK").length,
    ms: {
      firstByte: since("first-byte"),
      firstDisplay: sendHooked ? (since("RENDER_START") ?? since("RENDER")) : null,
      generateEnd: since("body-end"),
      done: since("done"),
    },
  };
}

/** 保存するファイルの名前の前半（URL の連番つき。同じ URL を続けて計測しても、衝突しない）。 */
export function outputFilePrefix(url, urlIndex) {
  const parsed = new URL(url);
  const label =
    `${parsed.host}${parsed.pathname}${parsed.search}`
      .replace(/[^\w.-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "page";
  return `${String(urlIndex + 1).padStart(2, "0")}-${label}`;
}

/**
 * 図解の中身を、viewer（生成物を表示する文書）の中で集める。page.evaluate に渡して、ブラウザの中で動かす。
 * 外の変数に頼らない（関数の文字列が、そのまま、ブラウザへ送られるため）。
 */
export function collectArtifactInPage() {
  // viewer が <body> の外に置く、矢じりの定義（halftone.ts）は、数えない。
  const svgs = [...document.querySelectorAll("body svg")];
  const textPx = [];
  for (const svg of svgs) {
    for (const t of svg.querySelectorAll("text")) {
      const size = parseFloat(getComputedStyle(t).fontSize);
      const ctm = t.getScreenCTM?.();
      const scale = ctm ? Math.hypot(ctm.c, ctm.d) : 1;
      if (size && (t.textContent ?? "").trim()) textPx.push(size * scale);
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
}
