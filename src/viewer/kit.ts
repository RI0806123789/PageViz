// 図解の部品集（#16 段階 2）。viewer が、生成物の先頭に、固定の前置きとして書き込む CSS（DOCUMENT_PREAMBLE。#47）。
// モデルには、クラス名とアイコン名を書かせるだけにし、見た目をこちらで固定する（見た目を安定させ、出力を短くする）。
//
// - html・body 以外は @layer viz-kit の中に置く。層に入っていない CSS（生成物の <style>）が、順序によらず優先されるので、
//   モデルが同じ要素を書いた場合は、モデルの指定が勝つ（部品集が、生成物の意図を壊さない）。例外は UNLAYERED を参照。
// - 色は、ARTIFACT_PALETTE（モノクローム + 注目点の赤）の変数だけを使う。値は、ここでモードごとに宣言する
//   （モデルは宣言しなくてよい）。:root の宣言は !important にし、生成物の :root の指定に上書きされない（文字が地と
//   同じ色になるのを防ぐ。#286）。部品集で防げない指定（インラインの style・<style> の色）は、描画後に contrast.ts が直す。
// - JavaScript で DOM を書き換えない（CSS だけ）。逐次の追記・描画アニメーション（draw.ts）と干渉しないため。
//   アイコンは、data: の SVG を CSS のマスクにして、currentColor で塗る（サンドボックスの CSP は img-src data: を許す）。
// - クラス名は viz- で始める（draw.ts が付け外しする pv- と分ける）。
// - box-sizing などの全体への指定（* セレクタ）は入れない。content-box を前提に書かれた生成物の大きさが変わるため
//   （e2e/draw.mjs の A で、幅と余白を指定したカードの右端が縮むことを確かめた）。部品は、どちらでも崩れない作りにする。
import { ARTIFACT_MAX_WIDTH, ARTIFACT_PALETTE, DOT_PITCH_PX, FIGURE_WIDTH, SCREEN_CLASS, TEXT_PLATE_WIDTH_PX } from "../shared/constants";
import { ICON_NAMES, iconDataUrl } from "../shared/icons";

const declare = (values: Record<string, string>): string =>
  Object.entries(values)
    .map(([name, value]) => `--${name}:${value} !important`)
    .join(";");

// 網点（#206）。塗った図形に、点を並べたマスクを重ねる。色は、図形の fill・stroke（HTML は背景）のまま。
// SVG の <pattern> や canvas ではなく CSS のマスクにした理由: 生成物の DOM に手を加えずに済み、逐次の追記でも、書き込まれた
// 図形にそのまま効く。点の大きさが変数（--viz-r）なので、描画アニメーションで、点をふくらませられる（drawStyle.ts）。
// - 点は 45 度の格子に並べる: 一辺が --viz-cell（点の間隔）の √2 倍の正方形の角と中心に置く（同じ点の列を、半分ずらして 2 枚）。
// - 点の起点は図（view-box）で共通にし、隣り合う図形の点をそろえる。矢じりが切れないよう、no-clip にする。
// - マスクに対応しない環境では、ベタ塗りになる（内容は読める）。
const DOT = "radial-gradient(circle,black var(--viz-r),transparent calc(var(--viz-r) + var(--viz-cell)*.08))";
const TILE = "calc(var(--viz-cell)*1.41421)";
const HALF_TILE = "calc(var(--viz-cell)*.7071)";
const DOTS = `mask:${DOT} 0 0/${TILE} ${TILE} view-box no-clip,${DOT} ${HALF_TILE} ${HALF_TILE}/${TILE} ${TILE} view-box no-clip`;
// viz-tone-1（薄い）〜 viz-tone-5（つながって、ほぼ黒）の、点の半径 ÷ 点の間隔。
const TONES = [0.17, 0.25, 0.33, 0.42, 0.54];

// html・body は、層の外に置く。Chrome は拡張機能のページ（viewer.html を含む）に、既定のスタイル
// （body { font-size: 75% } など）を、層に入っていない作者のスタイルとして入れる。層の中の指定は、層の外の指定に
// 必ず負けるため、ここを層に入れると、本文が 12px（16px の 75%）になる（e2e で確かめた）。
// rem の基準も 16px にそろえる（#69）。body だけを固定すると、ブラウザの既定文字サイズが小さいとき、表・注記だけが縮む。
// 本文も同じ基準の 1rem にする。生成物が html・body を書けば、後に書かれた生成物の指定が勝つ。
const UNLAYERED = `html{font-size:16px}body{margin:0;background:var(--bg);color:var(--text);font:1rem/1.6 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}`;

const BASE = `
:root{${declare(ARTIFACT_PALETTE.light)};color-scheme:light dark;--viz-cell:${DOT_PITCH_PX}px}
@media (prefers-color-scheme: dark){:root{${declare(ARTIFACT_PALETTE.dark)}}}
main{max-width:${ARTIFACT_MAX_WIDTH}px;margin:0 auto;padding:32px 20px 48px}
section{margin:0 0 40px}
h1{font-size:2rem;font-weight:900;line-height:1.3;margin:0 0 8px}
h2{font-size:1.5rem;font-weight:800;line-height:1.4;margin:0 0 12px;padding-left:12px;border-left:4px solid var(--text)}
h3{font-size:1.15rem;font-weight:800;line-height:1.4;margin:16px 0 8px}
p{margin:0 0 12px}
b,strong{font-weight:900}
a{color:inherit}
ul,ol{margin:0 0 12px;padding-left:1.4em}
.viz-lead{font-size:1.25rem;line-height:1.7}
.viz-note{font-size:.85rem;color:var(--muted)}
table{width:100%;border-collapse:collapse;margin:8px 0 12px;font-size:1rem}
th,td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:700}
thead th{border-bottom:2px solid var(--text)}
.viz-num{text-align:right;font-variant-numeric:tabular-nums}
.viz-accent{color:var(--accent);font-weight:900}
tr.viz-accent{color:inherit}
tr.viz-accent>:is(td,th){font-weight:900;border-bottom:3px solid var(--accent)}
tr.viz-accent>:first-child{color:var(--accent)}
`;

const COMPONENTS = `
.viz-tiles{display:flex;flex-wrap:wrap;gap:12px 36px;margin:8px 0 12px}
.viz-tile{font-size:.9rem;font-weight:400;color:var(--text)}
.viz-tile>b{display:block;font-size:2.75rem;font-weight:900;line-height:1.1;letter-spacing:-.03em;white-space:nowrap;font-variant-numeric:tabular-nums}
.viz-tile>b small{font-size:1rem;font-weight:700;letter-spacing:0;margin-left:3px}
.viz-tile>.viz-icon[data-icon][class]{display:none}
.viz-tile.viz-accent>b{color:var(--accent)}

.viz-yes,.viz-no{display:inline-block;box-sizing:border-box;width:18px;height:18px;border-radius:50%;overflow:hidden;white-space:nowrap;text-indent:200%;vertical-align:-3px;color:var(--text)}
.viz-yes{--viz-cell:3.6px;--viz-r:1.5px;background:currentColor;${DOTS}}
.viz-no{border:1.5px solid currentColor}
:is(.viz-yes,.viz-no).viz-accent{color:var(--accent)}

.viz-badge{display:inline-flex;align-items:center;gap:4px;padding:0 8px;border:1.5px solid currentColor;font-size:.85rem;font-weight:700;line-height:1.6;white-space:nowrap;vertical-align:.1em}
.viz-badge>.viz-icon{width:1em;height:1em}

.viz-rating{display:inline-block;position:relative;width:70px;height:12px;vertical-align:-1px;color:var(--text);background:radial-gradient(circle at 6px 6px,transparent 3.25px,var(--muted) 3.75px,var(--muted) 5px,transparent 5.5px) 0 0/14px 12px repeat-x}
.viz-rating::before{content:"";position:absolute;left:0;top:0;bottom:0;width:calc(min(max(var(--v,0),0),5)*14px);background:radial-gradient(circle at 6px 6px,currentColor 5px,transparent 5.5px) 0 0/14px 12px repeat-x}
.viz-rating.viz-accent{color:var(--accent)}

.viz-pros-cons{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px 28px;margin:8px 0 12px}
.viz-pros,.viz-cons{border-top:2px solid var(--text);padding:8px 0 0}
.viz-pros>h3,.viz-cons>h3{margin:0 0 8px}
.viz-pros ul,.viz-cons ul{list-style:none;margin:0;padding:0}
.viz-pros li,.viz-cons li{position:relative;margin:4px 0;padding-left:1.6em}
.viz-pros li::before,.viz-cons li::before{position:absolute;left:0;font-weight:900}
.viz-pros li::before{content:"✓"}
.viz-cons li::before{content:"✕"}

.viz-checklist{list-style:none;margin:8px 0 12px;padding:0}
.viz-checklist>li{position:relative;margin:6px 0;padding-left:1.6em}
.viz-checklist>li::before{content:"✓";position:absolute;left:0;font-weight:900}

.viz-steps{list-style:none;counter-reset:viz-step;margin:8px 0 12px;padding:0}
.viz-steps>li{counter-increment:viz-step;position:relative;min-height:36px;padding:4px 0 16px 48px}
.viz-steps>li::before{content:counter(viz-step);position:absolute;left:0;top:0;width:32px;height:32px;border-radius:50%;background:var(--text);color:var(--bg);font-weight:900;line-height:32px;text-align:center}
.viz-steps>li.viz-accent{color:inherit;font-weight:inherit}
.viz-steps>li.viz-accent>b{color:var(--accent)}
.viz-steps>li.viz-accent::before{background:var(--accent)}
.viz-steps>li:not(:last-child)::after{content:"";position:absolute;left:15px;top:36px;bottom:4px;width:2px;background:var(--border)}
.viz-steps>li>b{display:block;font-size:1.05rem}
`;

// アイコン。一覧にない名前は表示しない（マスクがないと、塗りつぶしの四角になるため）。
const ICON_RULES = `
.viz-icon{display:none;flex:none;width:1.25em;height:1.25em;vertical-align:-.25em;background-color:currentColor;-webkit-mask:var(--viz-icon) center/contain no-repeat;mask:var(--viz-icon) center/contain no-repeat}
${ICON_NAMES.map((name) => `.viz-icon[data-icon="${name}"]{display:inline-block;--viz-icon:url("${iconDataUrl(name)}")}`).join("\n")}
`;

// 背景（背景色 + マスク・グラデーション）で描く部品は、強制配色（ハイコントラスト）と、背景なしの印刷で消える。
// 「あり」の丸が消えると、表のセルが空欄に見えるので、その場面でも描かせる（SVG の図形は、消えない）。
const ALWAYS_PAINTED = `
.viz-yes,.viz-rating,.viz-icon,.viz-steps{-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media (forced-colors:active){:is(.viz-yes,.viz-rating,.viz-icon)[class]{forced-color-adjust:none;--muted:CanvasText;color:CanvasText}}
`;

// 図（SVG）の部品。クラスなしの main では、viewBox の幅を FIGURE_WIDTH に固定し、最大幅も同じにする（文字が本文とそろう）。
// 塗りの濃さは、点の大きさ（viz-tone-1〜5 の --viz-k = 点の半径 ÷ 点の間隔）で表す。0.5 を超えると、点がつながる。
// - viz-node（箱）: 網点の太い枠。内側は地の色のままなので、中の文字の台を兼ねる。viz-fill を足すと、全面が網点になる。
// - viz-bar（棒・扇形・円・面）・viz-ring（太い円弧）・viz-arrow（流れの矢印）: 全体が網点。
// - viz-line（折れ線・軸）・viz-point（折れ線や散布図の点）は、細くて網点では読めないので、ベタのまま。
// - viz-dash を足した箱と矢印は、補助の関係・囲みを示す、細い点線になる（網点にしない）。
// - 文字は、地の色の太い縁取り（角丸の台）を敷いて、網点の上でも読めるようにする。クラスや viz-fig がない図の文字にも
//   敷く（#286。fill="none" の縁取り文字は、台が文字を消すので除く）。
// - クラスを書かない図形・文字の既定の塗りは --text にする（SVG の既定の黒は、ダークの地に溶ける。#286）。ルートの svg に
//   当てて継承させるので、fill 属性・<g> の指定は活きる（詳細度 0 の :where なので、ルートに付いたクラスにも負ける）。
// 矢じり（#viz-head・#viz-head-s）は、viewer が文書に置く（halftone.ts）。
const HALFTONE = ":is(.viz-node,.viz-bar,.viz-ring,.viz-arrow):not(.viz-dash)";
const FIGURE = `
svg.viz-fig{display:block;width:100%;max-width:${FIGURE_WIDTH}px;height:auto;margin:12px auto;color:var(--text);overflow:visible}
:where(svg:not([fill]):not(svg svg)){fill:var(--text)}
.viz-node{--viz-k:.25;fill:none;stroke:var(--text);stroke-width:calc(var(--viz-cell)*1.8)}
.viz-bar{--viz-k:.33;fill:var(--text);stroke:none}
.viz-ring{--viz-k:.33;fill:none;stroke:var(--text);stroke-width:36px}
.viz-arrow{--viz-k:.42;fill:none;stroke:var(--text);stroke-width:8px;marker-end:url(#viz-head)}
.viz-line{fill:none;stroke:var(--text);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.viz-point{fill:var(--text);stroke:var(--bg);stroke-width:1.5}
.viz-grid{fill:none;stroke:var(--border);stroke-width:1}
.viz-node.viz-fill{fill:var(--text);stroke:none}
.viz-dash{stroke-dasharray:5 4}
.viz-node.viz-dash{stroke:var(--muted);stroke-width:1.5}
.viz-arrow.viz-dash{stroke-width:1.75;marker-end:url(#viz-head-s)}
:is(.viz-node,.viz-ring,.viz-arrow,.viz-line).viz-accent{--viz-k:.42;stroke:var(--accent)}
:is(.viz-bar,.viz-point,.viz-node.viz-fill).viz-accent{--viz-k:.42;fill:var(--accent)}
.viz-node.viz-fill.viz-accent{stroke:none}
.viz-line.viz-accent{stroke-width:3.5}
${TONES.map((k, i) => `.viz-tone-${i + 1}{--viz-k:${k}}`).join("")}
${HALFTONE}{--viz-r:calc(var(--viz-cell)*var(--viz-k));${DOTS}}
svg text:not([fill="none"]){paint-order:stroke;stroke:var(--bg);stroke-width:${TEXT_PLATE_WIDTH_PX}px;stroke-linejoin:round}
.viz-title{fill:var(--text);font-size:18px;font-weight:800}
.viz-label{fill:var(--text);font-size:15px}
.viz-value{fill:var(--text);font-size:15px;font-weight:800}
.viz-caption{fill:var(--muted);font-size:12px}
.viz-mid{text-anchor:middle}
.viz-end{text-anchor:end}
:is(text,tspan).viz-accent{fill:var(--accent);font-weight:900}
`;

// 1 画面の図解（#80・#202・#206。<main class="viz-screen">）。図解の全体を、スクロールせずに、画面の縦横いっぱいに並べる。
// - main は 12 列の CSS グリッドで、上の行と下の行の比率は 1.3 : 1。上の行の左 4 列に 1 つ目の <section>（題名・結論・
//   数値）、右 8 列に 2 つ目の <section>（主図）を置き、余白だけで分ける。下の行の区画（3 つ目以降の <section>）は、上端の
//   太い罫線で区切る。背景の色面・カードの地・角丸・影は使わない（#206）。
// - 行と列は、<section> が 1 個でも 5 個（図表 4 個）でも変えない。逐次の表示で <section> が順に届いても、主図が
//   動かない。下の行の列の分け方だけを、数に応じて変える。図表が 5〜6 個届いたとき（指示は 3〜4 個）は、下を 2 行にする。
// - 段は fr（中身より小さくはしない）。中身が画面より高いと、main が画面より高くなり、viewer が全体を縮めて
//   収める（fit.ts。最終手段）。段や section の最小の高さを 0 にすると、はみ出した中身が、下の段に重なって読めなくなる。
// - 主図の見出しは右上を空ける（float）。縮小の下限（0.75 倍）でも、2 行目までがページ側の
//   AI 生成の注意書きと「元の表示に戻す」ボタン（overlayDom.ts の .controls）に重ならないようにする。
// - 題名の区画の数値タイルは、横幅を等分し、数値が入る限り 1 段に並べる（説明は、入らなければタイルの中で折り返す）。
//   タイルごと折り返すと、左の列が 80px 高くなり、字幅の広いフォント（Linux の DejaVu Sans・メイリオ）で、全体の縮小が
//   発動していた。
// - 図は、枠の残りの高さに合わせて縮む（flex。比率は viewBox のまま、preserveAspectRatio の既定で中央に収める）。
// - main の min-height:100vh は、仮の値。viewer（fit.ts）が、横のスクロールバーを除いた画面の高さ（px）で上書きする（#93）。
const S = `main.${SCREEN_CLASS}`;
const TITLE = `${S}>section:first-of-type`;
const MAIN = `${S}>section:nth-of-type(2)`;
const CARDS = `${S}>section:nth-of-type(n+3)`;
// <section> が count 個（図表が count - 1 個）のときだけ当てる。
const withSections = (count: number): string => `${S}:has(>section:nth-of-type(${count}):last-of-type)`;
// 図表が 5〜6 個のときの段組み
const CROWDED = [6, 7].map((count) => {
  const C = withSections(count);
  return `${C}{grid-template-rows:1.25fr 1fr minmax(200px,auto);gap:12px 32px}
${C} h1{font-size:2.1rem;margin-bottom:6px}`;
}).join("\n");

const SCREEN = `
${S}{box-sizing:border-box;max-width:none;width:100%;min-height:100vh;margin:0;padding:22px 28px 14px;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:1.3fr 1fr;grid-auto-rows:minmax(180px,auto);gap:16px 32px;font-family:"Noto Sans JP","Hiragino Sans","BIZ UDPGothic","Yu Gothic UI",system-ui,sans-serif}
${S}>section{display:flex;flex-direction:column;min-width:0;margin:0}
${TITLE}{grid-area:1/1/2/5}
${MAIN}{grid-area:1/5/2/13}
${CARDS}{grid-column:span 4;padding:8px 0 0;border-top:2px solid var(--text)}
${withSections(3)}>section:nth-of-type(3){grid-column:1/-1}
${withSections(4)}>section:nth-of-type(n+3),${withSections(6)}>section:nth-of-type(n+3),${withSections(7)}>section:nth-of-type(n+3):nth-of-type(-n+4){grid-column:span 6}
${CROWDED}
${S} h1{font-size:2.875rem;line-height:1.14;letter-spacing:-.03em;margin:0 0 12px;word-break:auto-phrase;overflow-wrap:anywhere;text-wrap:balance}
${S} h2{font-size:1.3rem;line-height:1.35;margin:0 0 6px;padding:0;border:0;word-break:auto-phrase}
${MAIN} h2::before{content:"";float:right;width:min(400px,100%);height:1.4em}
${S} h3{font-size:1rem;margin:8px 0 4px}
${S} p{margin:0 0 6px}
${S} .viz-lead{font-size:1.125rem;line-height:1.75;word-break:auto-phrase;text-wrap:pretty}
${S} table{flex:1;margin:2px 0 6px}
${S} :is(th,td){padding:4px 8px;line-height:1.4}
${S} :is(th,td):first-child{padding-left:0}
${S} th{font-size:.85rem}
${MAIN} :is(th,.viz-note){font-size:.9rem}
${S} td{vertical-align:middle}
${S} tr:last-child:not(.viz-accent)>td{border-bottom:0}
${S} .viz-tiles{gap:8px 28px;margin:4px 0 6px}
${TITLE}>.viz-tiles{margin:auto 0 10px;gap:8px 16px}
${TITLE}>.viz-tiles>.viz-tile{flex:1 1 0;min-width:min-content;font-size:.85rem;word-break:auto-phrase}
${S} svg.viz-fig{flex:1 1 0;min-height:120px;width:100%;height:auto;max-width:none;margin:4px 0}
${TITLE} svg.viz-fig{flex:none;max-height:40vh}
${CARDS} .viz-caption{font-size:15px}
${CARDS} .viz-label,${CARDS} .viz-value{font-size:16px}
`;

export const KIT_CSS = `${UNLAYERED}@layer viz-kit{@property --viz-r{syntax:"<length>";inherits:false;initial-value:0px}${BASE}${COMPONENTS}${ICON_RULES}${ALWAYS_PAINTED}${FIGURE}${SCREEN}}`;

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
