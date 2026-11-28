// 図解の部品集（#16 段階 2）。viewer が、生成物の <head> の直後に注入する CSS。
// モデルには、クラス名とアイコン名を書かせるだけにし、見た目をこちらで固定する（見た目を安定させ、出力を短くする）。
//
// - body 以外は @layer viz-kit の中に置く。層に入っていない CSS（生成物の <style>）が、順序によらず優先されるので、
//   モデルが同じ要素を書いた場合は、モデルの指定が勝つ（部品集が、生成物の意図を壊さない）。body の例外は UNLAYERED を参照。
// - 色は、限定パレット（ARTIFACT_PALETTE）の変数だけを使う。値は、ここでモードごとに宣言する
//   （モデルは宣言しなくてよい。宣言した場合は、モデルの値が勝つ）。
// - JavaScript で DOM を書き換えない（CSS だけ）。逐次の追記・描画アニメーション（draw.ts）と干渉しないため。
//   アイコンは、data: の SVG を CSS のマスクにして、currentColor で塗る（サンドボックスの CSP は img-src data: を許す）。
// - クラス名は viz- で始める（draw.ts が付け外しする pv- と分ける）。
// - box-sizing などの全体への指定（* セレクタ）は入れない。content-box を前提に書かれた生成物の大きさが変わるため
//   （e2e/draw.mjs の A で、幅と余白を指定したカードの右端が縮むことを確かめた）。部品は、どちらでも崩れない作りにする。
import { ARTIFACT_COLOR_ROLES, ARTIFACT_MAX_WIDTH, ARTIFACT_PALETTE, FIGURE_WIDTH } from "../shared/constants";
import { ICON_NAMES, iconDataUrl } from "../shared/icons";

const declare = (values: Record<string, string>): string =>
  Object.entries(values)
    .map(([name, value]) => `--${name}:${value}`)
    .join(";");

// 色の役割ごとの規則を、すべての役割について作る。
const eachTone = (rule: (tone: string) => string): string => ARTIFACT_COLOR_ROLES.map(rule).join("\n");

// body だけは、層の外に置く。Chrome は拡張機能のページ（viewer.html を含む）に、既定のスタイル
// （body { font-size: 75% } など）を、層に入っていない作者のスタイルとして入れる。層の中の指定は、層の外の指定に
// 必ず負けるため、ここを層に入れると、本文が 12px（16px の 75%）になる（e2e で確かめた）。
// 部品集は生成物の <style> より前に入るので、生成物が body を書けば、後に書かれた生成物の指定が勝つ。
const UNLAYERED = `body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}`;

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
:is(td,th,li,span,b,strong).viz-primary,:is(td,th,li,span,b,strong).viz-accent,:is(td,th,li,span,b,strong).viz-caution,:is(td,th,li,span,b,strong).viz-positive{font-weight:700}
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

.viz-notice{max-width:${ARTIFACT_MAX_WIDTH}px;margin:32px auto;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--muted);font-size:.875rem;line-height:1.6;text-align:center}
`;

// アイコン。一覧にない名前は表示しない（マスクがないと、塗りつぶしの四角になるため）。
const ICON_RULES = `
.viz-icon{display:none;flex:none;width:1.25em;height:1.25em;vertical-align:-.25em;background-color:currentColor;-webkit-mask:var(--viz-icon) center/contain no-repeat;mask:var(--viz-icon) center/contain no-repeat}
${ICON_NAMES.map((name) => `.viz-icon[data-icon="${name}"]{display:inline-block;--viz-icon:url("${iconDataUrl(name)}")}`).join("\n")}
`;

// 図（SVG）の部品。viewBox の幅は FIGURE_WIDTH に固定させ、最大幅も同じにする（大きな画面で 1:1、文字が本文とそろう）。
const FIGURE = `
svg.viz-fig{display:block;width:100%;max-width:${FIGURE_WIDTH}px;height:auto;margin:12px auto;color:var(--muted);overflow:visible}
.viz-node{fill:var(--surface);stroke:var(--border);stroke-width:1.5}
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
${eachTone((t) => `.viz-bar.viz-${t}{fill:var(--${t})}`)}
${eachTone((t) => `.viz-line.viz-${t}{stroke:var(--${t})}`)}
${eachTone((t) => `text.viz-${t}{fill:var(--${t})}`)}
text.viz-on-color{fill:var(--bg)}
`;

export const KIT_CSS = `${UNLAYERED}@layer viz-kit{${BASE}${COMPONENTS}${ICON_RULES}${FIGURE}}`;

export const KIT_STYLE_ID = "viz-kit";

// 応答が長すぎて、途中で打ち切られたときに、画面の最後に示す。見た目は、上の .viz-notice（色は限定パレットの変数）。
// クラス名は、draw.ts が付け外しする pv- ではなく、部品集の viz- にする。
export const TRUNCATED_NOTICE = `<p class="viz-notice" role="status">ここで打ち切られました（応答が長すぎるか、生成に時間がかかりすぎたため、続きは表示できません）。</p>`;

// HTML コメント（<!-- ... -->）を飛ばして、対象の開始タグの終了位置を探す。
function findTagEndOutsideComments(html: string, tagPattern: string): number | null {
  const token = new RegExp(`<!--[\\s\\S]*?-->|(${tagPattern})`, "gi");
  for (let match = token.exec(html); match; match = token.exec(html)) {
    if (match[1] !== undefined) return match.index + match[0].length;
  }
  return null;
}

// 生成物の HTML の先頭（<head> の直後）に、リンクの開き方（新しいタブ）と部品集を入れる。
// <head> がなければ、<html> の直後、<!doctype> の直後の順に探す（doctype より前に書くと、互換モードになるため）。
// HTML コメント内の文字列（<!-- <head> --> 等）や <header> には誤一致させない。
export function prepareDocument(html: string): string {
  // <base target="_blank"> は、入れない（以前は、リンクを新しいタブで開くために入れていた）。ポップアップは、sandbox で許さず、
  // リンクは、利用者本人のクリックだけを、親が仲介して開く（viewer/index.ts）。base-uri 'none' で、生成物の <base> も無効。
  const inject = `<style id="${KIT_STYLE_ID}">${KIT_CSS}</style>`;
  const attr = `(?:\\s(?:[^>"']|"[^"]*"|'[^']*')*)?`;
  for (const pattern of [`<head${attr}>`, `<html${attr}>`, `<!doctype[^>]*>`]) {
    const offset = findTagEndOutsideComments(html, pattern);
    if (offset !== null) return `${html.slice(0, offset)}${inject}${html.slice(offset)}`;
  }
  return `${inject}${html}`;
}
