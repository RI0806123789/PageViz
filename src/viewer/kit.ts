// 図解の部品集（#16 段階 2）。viewer が、生成物の先頭に、固定の前置きとして書き込む CSS（DOCUMENT_PREAMBLE。#47）。
// モデルには、クラス名とアイコン名を書かせるだけにし、見た目をこちらで固定する（見た目を安定させ、出力を短くする）。
//
// - html・body 以外は @layer viz-kit の中に置く。層に入っていない CSS（生成物の <style>）が、順序によらず優先されるので、
//   モデルが同じ要素を書いた場合は、モデルの指定が勝つ（部品集が、生成物の意図を壊さない）。例外は UNLAYERED を参照。
// - 色は、限定パレット（ARTIFACT_PALETTE）の変数だけを使う。値は、ここでモードごとに宣言する
//   （モデルは宣言しなくてよい。宣言した場合は、モデルの値が勝つ）。
// - JavaScript で DOM を書き換えない（CSS だけ）。逐次の追記・描画アニメーション（draw.ts）と干渉しないため。
//   アイコンは、data: の SVG を CSS のマスクにして、currentColor で塗る（サンドボックスの CSP は img-src data: を許す）。
// - クラス名は viz- で始める（draw.ts が付け外しする pv- と分ける）。
// - box-sizing などの全体への指定（* セレクタ）は入れない。content-box を前提に書かれた生成物の大きさが変わるため
//   （e2e/draw.mjs の A で、幅と余白を指定したカードの右端が縮むことを確かめた）。部品は、どちらでも崩れない作りにする。
import { ARTIFACT_COLOR_ROLES, ARTIFACT_MAX_WIDTH, ARTIFACT_PALETTE, FIGURE_WIDTH, SCREEN_CLASS, SCREEN_PALETTE } from "../shared/constants";
import { ICON_NAMES, iconDataUrl } from "../shared/icons";

const declare = (values: Record<string, string>): string =>
  Object.entries(values)
    .map(([name, value]) => `--${name}:${value}`)
    .join(";");

// 色の役割ごとの規則を、すべての役割について作る。
const eachTone = (rule: (tone: string) => string): string => ARTIFACT_COLOR_ROLES.map(rule).join("\n");

// html・body は、層の外に置く。Chrome は拡張機能のページ（viewer.html を含む）に、既定のスタイル
// （body { font-size: 75% } など）を、層に入っていない作者のスタイルとして入れる。層の中の指定は、層の外の指定に
// 必ず負けるため、ここを層に入れると、本文が 12px（16px の 75%）になる（e2e で確かめた）。
// rem の基準も 16px にそろえる（#69）。body だけを固定すると、ブラウザの既定文字サイズが小さいとき、表・注記だけが縮む。
// 本文も同じ基準の 1rem にする。生成物が html・body を書けば、後に書かれた生成物の指定が勝つ。
const UNLAYERED = `html{font-size:16px}body{margin:0;background:var(--bg);color:var(--text);font:1rem/1.6 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}`;

const BASE = `
:root{${declare(ARTIFACT_PALETTE.light)};color-scheme:light dark}
@media (prefers-color-scheme: dark){:root{${declare(ARTIFACT_PALETTE.dark)}}}
main{max-width:${ARTIFACT_MAX_WIDTH}px;margin:0 auto;padding:32px 20px 48px}
section{margin:0 0 40px}
h1{font-size:2rem;font-weight:800;line-height:1.3;margin:0 0 8px}
h2{font-size:1.5rem;font-weight:700;line-height:1.4;margin:0 0 12px;padding-left:12px;border-left:4px solid var(--primary)}
h3{font-size:1.15rem;font-weight:700;line-height:1.4;margin:16px 0 8px}
p{margin:0 0 12px}
ul,ol{margin:0 0 12px;padding-left:1.4em}
.viz-lead{font-size:1.25rem;font-weight:700}
.viz-note{font-size:.85rem;color:var(--muted)}
table{width:100%;border-collapse:collapse;background:var(--surface);margin:8px 0 12px;font-size:1rem}
th,td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600}
.viz-num{text-align:right;font-variant-numeric:tabular-nums}
${eachTone((t) => `.viz-${t}{color:var(--${t})}`)}
${ARTIFACT_COLOR_ROLES.map((t) => `:is(td,th,li,span,b,strong).viz-${t}`).join(",")}{font-weight:700}
`;

const COMPONENTS = `
.viz-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:8px 0 12px}
.viz-tile{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;color:var(--text);font-weight:400}
.viz-tile>b{display:block;font-size:2.25rem;font-weight:800;line-height:1.15;font-variant-numeric:tabular-nums}
.viz-tile>b small{font-size:1rem;font-weight:600;margin-left:4px}
.viz-tile>.viz-icon{width:1.5em;height:1.5em;margin-bottom:4px;color:var(--muted)}
${eachTone((t) => `.viz-tile.viz-${t}>b,.viz-tile.viz-${t}>.viz-icon{color:var(--${t})}`)}

.viz-badge{display:inline-flex;align-items:center;gap:4px;padding:0 8px;border:1.5px solid currentColor;border-radius:999px;color:var(--muted);font-size:.85rem;font-weight:700;line-height:1.6;white-space:nowrap;vertical-align:.1em}
${eachTone((t) => `.viz-badge.viz-${t}{color:var(--${t})}`)}
.viz-badge>.viz-icon{width:1em;height:1em}

.viz-rating{display:inline-block;position:relative;width:70px;height:12px;vertical-align:-1px;color:var(--primary);background:radial-gradient(circle at 6px 6px,transparent 3.25px,var(--muted) 3.75px,var(--muted) 5px,transparent 5.5px) 0 0/14px 12px repeat-x}
.viz-rating::before{content:"";position:absolute;left:0;top:0;bottom:0;width:calc(min(max(var(--v,0),0),5)*14px);background:radial-gradient(circle at 6px 6px,currentColor 5px,transparent 5.5px) 0 0/14px 12px repeat-x}
${eachTone((t) => `.viz-rating.viz-${t}{color:var(--${t})}`)}

.viz-pros-cons{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin:8px 0 12px}
.viz-pros,.viz-cons{background:var(--surface);border:1px solid var(--border);border-top:4px solid var(--positive);border-radius:8px;padding:12px 16px}
.viz-cons{border-top-color:var(--accent)}
.viz-pros>h3,.viz-cons>h3{margin:0 0 8px}
.viz-pros ul,.viz-cons ul{list-style:none;margin:0;padding:0}
.viz-pros li,.viz-cons li{position:relative;margin:4px 0;padding-left:1.6em}
.viz-pros li::before,.viz-cons li::before{position:absolute;left:0;font-weight:800}
.viz-pros li::before{content:"✓";color:var(--positive)}
.viz-cons li::before{content:"✕";color:var(--accent)}

.viz-checklist{list-style:none;margin:8px 0 12px;padding:0}
.viz-checklist>li{position:relative;margin:6px 0;padding-left:1.9em}
.viz-checklist>li::before{content:"✓";position:absolute;left:0;top:.15em;width:1.35em;height:1.35em;border-radius:4px;background:var(--positive);color:var(--bg);font-size:.85em;font-weight:800;line-height:1.35em;text-align:center}

.viz-steps{list-style:none;counter-reset:viz-step;margin:8px 0 12px;padding:0}
.viz-steps>li{counter-increment:viz-step;position:relative;min-height:36px;padding:4px 0 16px 48px}
.viz-steps>li::before{content:counter(viz-step);position:absolute;left:0;top:0;width:32px;height:32px;border-radius:50%;background:var(--primary);color:var(--bg);font-weight:800;line-height:32px;text-align:center}
.viz-steps>li:not(:last-child)::after{content:"";position:absolute;left:15px;top:36px;bottom:4px;width:2px;background:var(--border)}
.viz-steps>li>b{display:block;font-size:1.05rem}
`;

// アイコン。一覧にない名前は表示しない（マスクがないと、塗りつぶしの四角になるため）。
const ICON_RULES = `
.viz-icon{display:none;flex:none;width:1.25em;height:1.25em;vertical-align:-.25em;background-color:currentColor;-webkit-mask:var(--viz-icon) center/contain no-repeat;mask:var(--viz-icon) center/contain no-repeat}
${ICON_NAMES.map((name) => `.viz-icon[data-icon="${name}"]{display:inline-block;--viz-icon:url("${iconDataUrl(name)}")}`).join("\n")}
`;

// 図（SVG）の部品。viewBox の幅は FIGURE_WIDTH に固定させ、最大幅も同じにする（大きな画面で 1:1、文字が本文とそろう）。
// 箱の tone は色枠。viz-fill を足した箱と棒だけが塗りつぶしになる（#69）。
// 反転文字は、塗りつぶした図形と同じ g の中でだけ有効。それ以外の viz-on-color は本文色に戻し、灰色の箱でも読めるようにする。
const FIGURE = `
svg.viz-fig{display:block;width:100%;max-width:${FIGURE_WIDTH}px;height:auto;margin:12px auto;color:var(--muted);overflow:visible}
.viz-node{fill:var(--surface);stroke:var(--border);stroke-width:1.5}
.viz-node.viz-fill{fill:var(--muted)}
.viz-bar{fill:var(--muted);stroke:none}
.viz-line{fill:none;stroke:currentColor;stroke-width:1.5}
.viz-grid{fill:none;stroke:var(--border);stroke-width:1;stroke-dasharray:4 4}
.viz-dash{stroke-dasharray:4 3}
.viz-title{fill:var(--text);font-size:18px;font-weight:700}
.viz-label{fill:var(--text);font-size:15px}
.viz-value{fill:var(--text);font-size:15px;font-weight:700}
.viz-caption{fill:var(--muted);font-size:12px}
.viz-mid{text-anchor:middle}
.viz-end{text-anchor:end}
${eachTone((t) => `.viz-node.viz-${t}{stroke:var(--${t});stroke-width:2.5}`)}
${eachTone((t) => `.viz-node.viz-fill.viz-${t}{fill:var(--${t})}`)}
${eachTone((t) => `.viz-bar.viz-${t}{fill:var(--${t})}`)}
${eachTone((t) => `.viz-line.viz-${t}{stroke:var(--${t})}`)}
${eachTone((t) => `:is(text,tspan).viz-${t}{fill:var(--${t})}`)}
:is(text,tspan).viz-on-color{fill:var(--text)}
g:has(> .viz-node.viz-fill,> .viz-bar)>:is(text,tspan).viz-on-color,g:has(> .viz-node.viz-fill,> .viz-bar)>text :is(tspan).viz-on-color{fill:var(--bg)}
`;

// 1 画面の図解（#80・#202。<main class="viz-screen">）の「ひと続きの舞台」。図解の全体を、スクロールせずに、画面の
// 縦横いっぱいに並べる。
// - main は 12 列の CSS グリッドで、上の行と下の行の比率は 1.3 : 1。上の行の左 4 列に 1 つ目の <section>（題名・結論・
//   数値）、右 8 列に 2 つ目の <section>（主図）を置き、その背後に、画面の端まで続く色面（main::before）を敷く。
//   色面は下へ 72px 伸ばし、下の行のカード（3 つ目以降の <section>）が、色面の下端に重なって見える。
// - 行と列は、<section> が 1 個でも 5 個（図表 4 個）でも変えない。逐次の表示で <section> が順に届いても、主図が
//   動かない。下の行の列の分け方だけを、数に応じて変える。図表が 5〜6 個届いたとき（指示は 3〜4 個）は、下を 2 行にする。
// - 色は、SCREEN_PALETTE を、:root（地とカード）と、色面の上の 2 つの <section> に、同じ名前の変数で差し替える。
//   部品は変数だけを使うので、色面の上でも読める。クラスなしの main（従来の縦 1 列）には、何も当てない。
// - 段は fr（中身より小さくはしない）。中身が画面より高いと、main が画面より高くなり、viewer が全体を縮めて
//   収める（fit.ts。最終手段）。段や section の最小の高さを 0 にすると、はみ出した中身が、下の段に重なって読めなくなる。
// - 主図の見出しの 1 行目は、右端を空ける（float）。ページ側の「元の表示に戻す」ボタン（overlayDom.ts の .close）が、
//   右上に重なるため。縮小の下限（0.75 倍）でも空くように、170px にしてある。
// - 図は、枠の残りの高さに合わせて縮む（flex。比率は viewBox のまま、preserveAspectRatio の既定で中央に収める）。
// - main の min-height:100vh は、仮の値。viewer（fit.ts）が、横のスクロールバーを除いた画面の高さ（px）で上書きする（#93）。
const S = `main.${SCREEN_CLASS}`;
const TITLE = `${S}>section:first-of-type`;
const MAIN = `${S}>section:nth-of-type(2)`;
const CARDS = `${S}>section:nth-of-type(n+3)`;
// <section> が count 個（図表が count - 1 個）のときだけ当てる。
const withSections = (count: number): string => `${S}:has(>section:nth-of-type(${count}):last-of-type)`;
const screenColors = (mode: "light" | "dark"): string =>
  `:root:has(>body>${S}){${declare(SCREEN_PALETTE[mode].page)}}${TITLE},${MAIN}{${declare(SCREEN_PALETTE[mode].stage)}}`;
// 図表が 5〜6 個のときの段組み
const CROWDED = [6, 7].map((count) => {
  const C = withSections(count);
  return `${C}{grid-template-rows:1.25fr 1fr minmax(200px,auto);gap:12px}
${C}>section:first-of-type,${C}>section:nth-of-type(2){padding-top:8px}
${C}>section:nth-of-type(n+3){padding:12px 20px 8px}
${C} h1{font-size:1.7rem;margin-bottom:6px}`;
}).join("\n");

const SCREEN = `
${screenColors("light")}
@media (prefers-color-scheme: dark){${screenColors("dark")}}
${S}{box-sizing:border-box;max-width:none;width:100%;min-height:100vh;margin:0;padding:14px;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:1.3fr 1fr;grid-auto-rows:minmax(180px,auto);gap:16px 14px;font-family:"Segoe UI Variable Display","Segoe UI","BIZ UDPGothic","Yu Gothic UI",system-ui,sans-serif}
${S}::before{content:"";grid-area:1/1/2/-1;background:var(--viz-stage);margin:-14px -14px -72px}
${S}>section{display:flex;flex-direction:column;min-width:0;margin:0}
${TITLE}{grid-area:1/1/2/5;padding:20px 8px 10px 18px;color:var(--text)}
${MAIN}{grid-area:1/5/2/13;padding:16px 10px 6px 26px;color:var(--text)}
${CARDS}{grid-column:span 4;padding:14px 16px 12px;border-radius:24px;background:var(--surface)}
${withSections(3)}>section:nth-of-type(3){grid-column:1/-1}
${withSections(4)}>section:nth-of-type(n+3),${withSections(6)}>section:nth-of-type(n+3),${withSections(7)}>section:nth-of-type(n+3):nth-of-type(-n+4){grid-column:span 6}
${CROWDED}
${TITLE} a,${MAIN} a{color:var(--text)}
${S} h1{font-size:1.95rem;line-height:1.2;letter-spacing:-.02em;margin:0 0 10px;word-break:auto-phrase;text-wrap:balance}
${S} h2{font-size:1.1rem;margin:0 0 6px;padding:0;border:0}
${MAIN} h2{font-size:1.35rem}
${MAIN} h2::before{content:"";float:right;width:170px;height:1px}
${S} h3{font-size:1rem;margin:8px 0 4px}
${S} p{margin:0 0 6px}
${S} .viz-lead{font-size:1.02rem;font-weight:400;line-height:1.7;word-break:auto-phrase;text-wrap:pretty}
${MAIN} .viz-note{font-size:.9rem}
${S} table{flex:1;margin:4px 0 6px;background:none}
${S} :is(th,td){padding:3px 8px;line-height:1.4}
${S} th{font-size:.85rem}
${MAIN} th{font-size:.9rem}
${S} td{vertical-align:middle;border-bottom:0;border-top:1px solid var(--border)}
${S} td:first-child{font-weight:700}
${S} .viz-tiles{display:flex;flex-wrap:wrap;gap:10px 32px;margin:4px 0 6px}
${TITLE}>.viz-tiles{margin:auto 0 8px}
${S} .viz-tile{min-width:0;padding:0;border:0;border-radius:0;background:none;font-size:.85rem}
${S} .viz-tile>b{font-size:2.3rem;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
${TITLE} .viz-tile>b{color:var(--text)}
${S} .viz-tile>.viz-icon{display:none}
${S} svg.viz-fig{flex:1 1 0;min-height:120px;width:calc(100% + 16px);height:auto;max-width:none;margin:4px -8px}
${TITLE} svg.viz-fig{flex:none;max-height:40vh}
${CARDS} .viz-caption{font-size:15px}
${CARDS} .viz-label,${CARDS} .viz-value{font-size:16px}
${S} .viz-node:not(.viz-fill){fill:var(--viz-node);stroke:none;rx:14px}
${eachTone((t) => `${S} .viz-node.viz-${t}:not(.viz-fill){fill:var(--viz-tint-${t})}`)}
${S} .viz-node.viz-dash:not(.viz-fill){stroke:var(--border);stroke-width:1.5}
${ARTIFACT_COLOR_ROLES.filter((t) => t !== "primary").map((t) => `${MAIN} .viz-node.viz-${t}:not(.viz-fill){stroke:var(--${t});stroke-width:2.5}`).join("\n")}
${S} .viz-line{stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
${S} .viz-grid{stroke:var(--muted);opacity:.45}
${S} .viz-bar{rx:6px}
`;

export const KIT_CSS = `${UNLAYERED}@layer viz-kit{${BASE}${COMPONENTS}${ICON_RULES}${FIGURE}${SCREEN}}`;

export const KIT_STYLE_ID = "viz-kit";

// 生成物の先頭に置く、固定の前置き（#47）: doctype・<html>・<head> の開きと、リンクの開き方・部品集。
//
// 以前は、生成物の HTML の中から、<head>（なければ <html>、<!doctype>）の開始タグを、文字列として探し、その直後に入れていた。
// HTML のパーサーは、文字列の探索とは別の規則で読むので、次のように、入れたものが、要素にならなかった（JavaScript は不要）:
//   - <title><head></title>: <title> の中は RCDATA（文字だけ）。中の <head> の直後に入れた <meta> と <style> は、
//     タイトルの文字に吸収されて、消える。その後ろの、生成物の <meta http-equiv="x-dns-prefetch-control" content="on"> が、
//     先に、本物の要素になり、<a href> のホスト名の先読み（DNS の問い合わせ）が、有効になった。
//   - <textarea>・<style>・<script>・<noscript>・<xmp>・<plaintext> や、短縮コメント（<!-->・<!--->）、
//     <head> より前に置いた <meta> も、同じ。文字列の探索は、これらを正しく読み分けられない。
// 探して入れるのをやめ、**生成物より前に、固定の前置きを書く**。前置きは、パーサーが最初の状態（データ）で読むので、
// 生成物に、読み方を変えられない。生成物の <!doctype>・<html>・<head> は、前置きの後では、重複した開始タグとして、
// 無視される（<html> の属性は、足される）。本文の側の <meta http-equiv="x-dns-prefetch-control" content="on"> は、
// 前置きの「off」の後なので、有効にできない（Chromium は、いったん off にした後の on を無視する。**未検証**
// なので、前置きを先頭に置くことで、順序でも保つ）。
//
// 前置きがあるので、生成物に <!doctype> がなくても、標準モードで読まれる（以前は、先頭に生の文字が来ると、互換モードになった）。
// <base target="_blank"> は、入れない（以前は、リンクを新しいタブで開くために入れていた）。ポップアップは、sandbox で許さず、
// リンクは、利用者本人のクリックだけを、親が仲介して開く（viewer/index.ts）。base-uri 'none' で、生成物の <base> も無効。
// x-dns-prefetch-control: ページ内のリンクなどの、ホスト名の先読み（DNS の問い合わせ）を止める（viewer/hints.ts）。
export const DOCUMENT_PREAMBLE = `<!doctype html><html><head><meta http-equiv="x-dns-prefetch-control" content="off"><style id="${KIT_STYLE_ID}">${KIT_CSS}</style>`;

/** 生成物（HTML）を書き込む文字列にする: 固定の前置き + 生成物。探索をしないので、文字数に比例する時間で終わる。 */
export function prepareDocument(html: string): string {
  return DOCUMENT_PREAMBLE + html;
}
