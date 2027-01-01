// #286: 生成物が、指示に反して、地に溶ける色の文字を書いても、viewer が描画後に読める配色へ直すこと。
// theme スイートの両モードで使う。確かめ方は、計算済みの値ではなく、要素を撮った画素（地の色と、文字の色の比）。
// あわせて、読める文字の指定は変えないことと、配色の切り替えの後・画面の幅を変えた後（#304）も読めることを確かめる。
import path from "node:path";
import { loadTsModule } from "../../scripts/loadTs.mjs";
import { ARTIFACT_PALETTE, findViewerFrame, mockGemini, sendMessage } from "./shared.mjs";
import { scrollThroughDrawing, waitDrawSettled } from "./drawing.mjs";

const { WCAG_AA, contrastOf } = await loadTsModule("src/shared/contrast.ts");

// 画面の幅で背景が変わる文字（#h-width。#304）の、切り替わる幅と、検査する狭い幅
const NARROW_MAX = 800;
const NARROW_WIDTH = 640;
// 大きさが変わってから、viewer が文字の色を確かめ直すまでの余裕（viewer は、変化が止まるのを待つ。src/viewer/index.ts）
const RESIZE_WAIT_MS = 1000;

// 指示に反した色の指定。ライトでは白、ダークでは黒の文字が、地に溶ける。<style> の上書き・未定義の変数・継承・
// 読み込み後の書き換えも含む。2 つの <section> に分けて、逐次の表示の開始（START）と追記（CHUNK）の両方を通す。
const artifact = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>
:root{--text:#fff;--bg:#000}
.ovr{fill:#fff}
.w{color:#fff !important}
.dkh{color:#000}
.dk{fill:#000}
#h-width{font:32px sans-serif;color:black;background:white}
@media (max-width:${NARROW_MAX}px){#h-width{background:black}}
</style></head><body><main><section>
<h1>配色の補正の検査</h1>
<p id="h-white" style="color:#fff">■■■ 白い文字</p>
<p id="h-black" style="color:#000">■■■ 黒い文字</p>
<p id="h-var-bg" style="color:var(--bg)">■■■ 地の色の文字</p>
<p id="h-class" class="w">■■■ クラスで白</p>
<p id="h-dkclass" class="dkh">■■■ クラスで黒</p>
<p><span id="h-chip" style="background:var(--missing);color:#fff">■■■ 未定義の変数の地</span></p>
<div style="background:#fff"><p id="h-card">■■■ 白いカードの中</p></div>
<table><tr><td id="h-cell" style="color:white">■■■ 表の白い文字</td></tr></table>
<p id="h-ok" class="viz-accent">■■■ 読める赤</p>
<p id="h-late">■■■ 読み込み後に白くする</p>
<p id="h-width">■■■ 幅で地が変わる</p>
<p><span id="h-yes" class="viz-yes">あり</span></p>
</section><section>
<svg class="viz-fig" viewBox="0 0 480 300" role="img" aria-label="配色の補正の検査">
<rect class="viz-node viz-accent" x="8" y="8" width="200" height="60" rx="8"/>
<text id="s-accent-attr" class="viz-mid" x="108" y="45" fill="#fff">■■■</text>
<rect class="viz-node viz-accent" x="224" y="8" width="200" height="60" rx="8"/>
<text id="s-accent-style" class="viz-value viz-mid" x="324" y="45" style="fill:var(--bg)">■■■</text>
<text id="s-override" class="viz-label ovr" x="8" y="100">■■■ 上書き</text>
<g fill="#fff"><text id="s-group" x="8" y="130">■■■ まとめ指定</text></g>
<text class="viz-label" x="8" y="160"><tspan id="s-tspan" fill="#fff">■■■ 一部分</tspan></text>
<text id="s-plain" x="8" y="190">■■■ 指定なし</text>
<text id="s-black-attr" x="8" y="220" fill="#000">■■■ 黒の属性</text>
<text id="s-black-style" class="viz-label" x="8" y="250" style="fill:#000">■■■ 黒の指定</text>
<text id="s-black-class" class="viz-label dk" x="8" y="280">■■■ 黒のクラス</text>
<text id="s-ok" class="viz-label viz-accent" x="240" y="100">■■■ 読める赤</text>
</svg></section></main>
<script>addEventListener("load", () => { document.getElementById("h-late").style.color = "#fff"; });</script>
</body></html>`;

// 文字を撮って確かめる要素（すべて、どちらのモードでも読めること）
const TEXTS = ["h-white", "h-black", "h-var-bg", "h-class", "h-dkclass", "h-chip", "h-card", "h-cell", "h-ok", "h-late", "h-width",
  "s-accent-attr", "s-accent-style", "s-override", "s-group", "s-tspan", "s-plain", "s-black-attr", "s-black-style",
  "s-black-class", "s-ok"];
// はじめから読めるので、指定を変えないもの
const UNTOUCHED = {
  light: ["h-black", "h-dkclass", "h-card", "h-ok", "h-yes", "h-width", "s-plain", "s-black-attr", "s-black-style", "s-black-class", "s-ok"],
  dark: ["h-white", "h-class", "h-chip", "h-cell", "h-ok", "h-yes", "h-width", "s-accent-attr", "s-override", "s-group", "s-tspan", "s-plain", "s-ok"],
};

/** 撮った画像の、いちばん多い色（地か、塗りつぶしの文字）と、ほかの画素との、いちばん大きいコントラスト比。 */
function strongestContrast(pixels) {
  const counts = new Map();
  for (const px of pixels) counts.set(px.join(), (counts.get(px.join()) ?? 0) + 1);
  const mode = [...counts.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0].split(",").map(Number);
  return pixels.reduce((max, px) => Math.max(max, contrastOf(mode, px)), 1);
}

async function checkReadable({ viewer, scheme, label, check, pixelsOf }) {
  const results = [];
  for (const id of TEXTS) {
    const ratio = strongestContrast(await pixelsOf(await viewer.locator(`#${id}`).screenshot()));
    results.push([id, ratio]);
  }
  const unreadable = results.filter(([, ratio]) => ratio < WCAG_AA).map(([id, ratio]) => `${id}=${ratio.toFixed(2)}`);
  check(`[${scheme}] 配色の補正: ${label}、すべての文字が 4.5:1 以上で描かれる`, unreadable.length === 0, unreadable.join(" "));
}

async function checkUntouched({ viewer, scheme, label, check }) {
  const changed = await viewer.evaluate((ids) => ids.filter((id) => (document.getElementById(id).getAttribute("style") ?? "").includes("!important")), UNTOUCHED[scheme]);
  check(`[${scheme}] 配色の補正: ${label}`, changed.length === 0, changed.join(" "));
}

export async function verifyContrastGuard({ sw, article, sender, tabId, scheme, check, shots, pixelsOf }) {
  await mockGemini(sw, artifact);
  const result = await sendMessage(sender, { type: "START", tabId });
  check(`[${scheme}] 配色の補正: START が done を返す`, result.status === "done", JSON.stringify(result));
  await article.bringToFront();
  await article.waitForTimeout(1600);
  const viewer = findViewerFrame(article);
  if (!viewer) throw new Error("配色の補正を検査する viewer がありません");
  await scrollThroughDrawing(viewer); // 画面の外の図表は、画面に入るまで描かない
  await waitDrawSettled(viewer);

  await article.screenshot({ path: path.join(shots, `${scheme}-配色の補正.png`) });
  const root = await viewer.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--text").trim());
  check(`[${scheme}] 配色の補正: 生成物の :root の指定は、部品集の変数に勝てない`, root === ARTIFACT_PALETTE[scheme].text, root);
  await checkReadable({ viewer, scheme, label: "表示の直後", check, pixelsOf });

  await checkUntouched({ viewer, scheme, label: "はじめから読める文字の指定は、変えない", check });

  // 画面の幅の往復（同じ図解を開いたまま。#304）。狭めた後も、広げた後も読めて、元の幅では、補正が残らないこと。
  const wide = article.viewportSize();
  const resizeTo = async (width) => {
    await article.setViewportSize({ width, height: wide.height });
    await viewer.waitForFunction(([max, narrow]) => matchMedia(`(max-width: ${max}px)`).matches === narrow, [NARROW_MAX, width <= NARROW_MAX], { timeout: 5000 });
    await article.waitForTimeout(RESIZE_WAIT_MS);
  };
  try {
    await resizeTo(NARROW_WIDTH);
    await checkReadable({ viewer, scheme, label: `開いたまま幅を ${NARROW_WIDTH}px に狭めた後も`, check, pixelsOf });
  } finally {
    await resizeTo(wide.width);
  }
  await checkReadable({ viewer, scheme, label: "元の幅に広げた後も", check, pixelsOf });
  await checkUntouched({ viewer, scheme, label: "元の幅に広げると、はじめから読める文字に、補正が残らない", check });

  // 配色の切り替え（表示したまま）。切り替え後のモードで、もう一度、すべて読めること。
  const other = scheme === "light" ? "dark" : "light";
  await article.emulateMedia({ colorScheme: other });
  try {
    await viewer.waitForFunction((dark) => matchMedia("(prefers-color-scheme: dark)").matches === dark, other === "dark", { timeout: 5000 });
    await viewer.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkReadable({ viewer, scheme, label: `${other} への切り替えの後も`, check, pixelsOf });
  } finally {
    await article.emulateMedia({ colorScheme: scheme });
  }
}
