// #69: 実際の viewer で、rem の基準と、色枠・塗りつぶしの文字を確かめる。theme スイートの両モードで使う。
import path from "node:path";
import { ARTIFACT_COLOR_ROLES, ARTIFACT_PALETTE, findViewerFrame, mockGemini, sendMessage } from "./shared.mjs";
import { hexToRgb, near } from "./pixels.mjs";
import { scrollThroughDrawing } from "./drawing.mjs";

const TONES = ["neutral", ...ARTIFACT_COLOR_ROLES];
const KINDS = ["outline", "grouped-outline", "filled", "bar"];
const artifact = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"></head><body><main><section>
<h1>文字サイズと箱の可読性</h1><h2>節の見出し</h2><h3>小見出し</h3>
<p id="body-text">本文は表と同じ大きさ。</p><p class="viz-note">注記は本文より少し小さく。</p>
<table><tr><th>項目</th><td>表の本文</td></tr></table>
<span id="font-control" style="font-size:initial;position:absolute;visibility:hidden">ブラウザの既定文字サイズ</span>
<svg class="viz-fig" viewBox="0 0 720 290" aria-label="色枠と塗りつぶしの文字">
${KINDS.map((kind, row) => TONES.map((tone, col) => {
  const id = `${kind}-${tone}`;
  const x = col * 144 + 4;
  const y = row * 70 + 8;
  const toneClass = tone === "neutral" ? "" : ` viz-${tone}`;
  const shape = `<rect id="${id}" class="${kind === "bar" ? "viz-bar" : "viz-node"}${kind === "filled" ? " viz-fill" : ""}${toneClass}" x="${x}" y="${y}" width="136" height="48" rx="8"/>`;
  // 色枠に viz-on-color を誤用した、報告と同じ組み合わせも含む。tspan にだけ付く場合も調べる。
  const label = `<text id="${id}-text" class="viz-label viz-on-color" x="${x + 12}" y="${y + 30}">文字</text><text class="viz-label" x="${x + 62}" y="${y + 30}"><tspan id="${id}-span" class="viz-on-color${toneClass}">注記</tspan></text>`;
  return kind === "outline" ? shape + label : `<g>${shape}${label}</g>`;
}).join("")).join("")}
</svg></section></main></body></html>`;

export async function verifyKitReadability({ context, sw, article, sender, tabId, scheme, check, shots, pixelAt }) {
  await mockGemini(sw, artifact);
  const result = await sendMessage(sender, { type: "START", tabId });
  check(`[${scheme}] 可読性: START が done を返す`, result.status === "done", JSON.stringify(result));
  const viewer = findViewerFrame(article);
  if (!viewer) throw new Error("可読性を検査する viewer がありません");
  await article.bringToFront();
  await scrollThroughDrawing(viewer); // 画面の外の図表は、画面に入るまで描かない
  await viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout: 15_000 });

  // viewer を含むターゲットに設定する。同じプロセスの親と CDP を共有する場合は、その親のセッションを使う。
  // 生成物の CSS で root を上書きする検査では、ブラウザの既定値の問題を再現できない。
  let target = viewer;
  let cdp;
  while (!cdp) {
    try {
      cdp = await context.newCDPSession(target.parentFrame() ? target : article);
    } catch (error) {
      if (!error.message.includes("does not have a separate CDP session") || !target.parentFrame()) throw error;
      target = target.parentFrame();
    }
  }
  try {
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 10 } });
    const fonts = await viewer.evaluate(() => Object.fromEntries(
      ["html", "body", "#body-text", "h1", "h2", "h3", ".viz-note", "th", "td", "#font-control", ".viz-label"].map(
        (selector) => [selector, parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)],
      ),
    ));
    check(`[${scheme}] 可読性: ブラウザの既定文字サイズを 10px にできている（対照）`, fonts["#font-control"] === 10, JSON.stringify(fonts));
    for (const [selector, expected] of Object.entries({ html: 16, body: 16, "#body-text": 16, h1: 32, h2: 24, h3: 18.4, ".viz-note": 13.6, th: 16, td: 16, ".viz-label": 15 })) {
      check(`[${scheme}] 可読性: 既定 10px でも ${selector} は ${expected}px`, Math.abs(fonts[selector] - expected) < 0.01, `${fonts[selector]}px`);
    }

    const styles = await viewer.evaluate((ids) => Object.fromEntries(ids.map((id) => {
      const shape = getComputedStyle(document.getElementById(id));
      return [id, {
        fill: shape.fill,
        stroke: shape.stroke,
        text: getComputedStyle(document.getElementById(`${id}-text`)).fill,
        span: getComputedStyle(document.getElementById(`${id}-span`)).fill,
      }];
    })), KINDS.flatMap((kind) => TONES.map((tone) => `${kind}-${tone}`)));
    const image = await viewer.locator("svg").screenshot({ path: path.join(shots, `${scheme}-箱と文字.png`) });
    const palette = ARTIFACT_PALETTE[scheme];
    const rgb = (hex) => `rgb(${hexToRgb(hex).join(", ")})`;
    for (const [row, kind] of KINDS.entries()) {
      for (const [col, tone] of TONES.entries()) {
        const id = `${kind}-${tone}`;
        const filled = kind === "filled" || kind === "bar";
        const fill = filled ? palette[tone === "neutral" ? "muted" : tone] : palette.surface;
        const text = filled ? palette.bg : palette.text;
        const actual = styles[id];
        const pixel = await pixelAt(image, col * 144 + 16, row * 70 + 20);
        check(`[${scheme}] 可読性: ${id} の地と文字（text・tspan）が読める組み合わせ`,
          actual.fill === rgb(fill) && actual.text === rgb(text) && actual.span === rgb(text) && near(pixel, hexToRgb(fill), 2),
          `${JSON.stringify(actual)} / 地の画素=${pixel}`);
        if (!filled) {
          const stroke = palette[tone === "neutral" ? "border" : tone];
          check(`[${scheme}] 可読性: ${id} の色枠は保つ`, actual.stroke === rgb(stroke), actual.stroke);
        }
      }
    }
  } finally {
    await cdp.detach();
  }
}
