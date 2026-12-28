// #202・#206: 1 画面の図解の段組みを、見本を組み替えた多数の組み合わせで確かめる（draw.mjs の K から使う）。
// CSS だけの段組みの検査なので、拡張機能を通さず、部品集を付けた文書をそのまま描く。viewer の縮小（fit.ts）を通さないため、
// 「縮めずに収まる」ことを調べられる。
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadTsModule } from "../../scripts/loadTs.mjs";
import { hexToRgb, near } from "./pixels.mjs";
import { ARTIFACT_PALETTE, SCREEN_HEIGHT, SCREEN_WIDTH } from "./shared.mjs";

const { prepareDocument } = await loadTsModule("src/viewer/kit.ts");
const FIXTURE = fs.readFileSync(fileURLToPath(new URL("../fixtures/screen-artifact.html", import.meta.url)), "utf8");

const HEAD = FIXTURE.slice(0, FIXTURE.indexOf("<section>"));
const [TITLE, FLOW, GANTT, BAR, TABLE] = FIXTURE.match(/<section>[\s\S]*?<\/section>/g);
// 5〜6 個の図表が届いた場合の、追加の 2 つ
const EXTRA = [
  `<section><h2>状態の移り変わり</h2><svg class="viz-fig" viewBox="0 0 480 160"><rect class="viz-node" x="16" y="48" width="130" height="52" rx="8"/><text class="viz-label viz-mid" x="81" y="79">実行可能</text><rect class="viz-node viz-tone-4" x="175" y="48" width="130" height="52" rx="8"/><text class="viz-label viz-mid" x="240" y="79">実行中</text><rect class="viz-node" x="334" y="48" width="130" height="52" rx="8"/><text class="viz-label viz-mid" x="399" y="79">終了</text><path class="viz-arrow" d="M151 74H163"/><path class="viz-arrow" d="M310 74H322"/><text class="viz-caption" x="16" y="144">中断されると実行可能に戻る</text></svg></section>`,
  `<section><h2>用語</h2><table><thead><tr><th>用語</th><th>意味</th></tr></thead><tbody><tr><td>飢餓</td><td>待たされ続ける</td></tr><tr><td>エージング</td><td>優先度を上げる</td></tr></tbody></table></section>`,
];
// draw.mjs の K で、縮めずに収まることを確かめる、低い画面の高さ
export const LOW_HEIGHT = 650;
// 字幅が DejaVu Sans に近い Verdana（Windows・macOS）と、DejaVu Sans（Linux）
const WIDE_FONT = `<style>main.viz-screen{font-family:Verdana,"DejaVu Sans",sans-serif}</style>`;
// 背景（背景色 + マスク・グラデーション）で描く部品
const FORCED = `<title>強制配色</title></head><body><main><p><span class="viz-yes">あり</span> <span class="viz-yes viz-accent">あり</span> <span class="viz-no">なし</span> <i class="viz-icon" data-icon="clock"></i> <span class="viz-rating" style="--v:4"></span></p></main></body></html>`;
const FIGURES = { flow: FLOW, bar: BAR, table: TABLE };

/** 図表を count 個、主図を main の種類にした見本を作る。 */
export function compose(count, main, tiles) {
  const figures = [FIGURES[main], ...[FLOW, GANTT, BAR, TABLE].filter((s) => s !== FIGURES[main]), ...EXTRA].slice(0, count);
  const title = tiles ? TITLE : TITLE.replace(/<div class="viz-tiles">[\s\S]*?<\/div>\s*(?=<p)/, "");
  return `${HEAD}${[title, ...figures].join("\n")}</main></body></html>`;
}

const measureInPage = () => {
  const box = (el) => el.getBoundingClientRect();
  const root = document.documentElement;
  const bad = [];
  for (const section of document.querySelectorAll("section")) {
    const outer = box(section);
    for (const el of section.querySelectorAll("h1,h2,p,table,svg,.viz-tile")) {
      const inner = box(el);
      if (inner.bottom > outer.bottom + 1 || inner.right > outer.right + 9 || outer.right > root.clientWidth + 1) {
        bad.push(`はみ出し ${(el.textContent || el.tagName).trim().slice(0, 12)}`);
      }
    }
  }
  const blocks = [...document.querySelectorAll("section:first-of-type>*,section:not(:first-of-type)")].map((el) => [el, box(el)]);
  blocks.forEach(([el, a], i) => blocks.slice(i + 1).forEach(([other, b]) => {
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
      bad.push(`重なり ${el.textContent.trim().slice(0, 8)}/${other.textContent.trim().slice(0, 8)}`);
    }
  }));
  // 図（SVG の文字・表のセルと注記）の、画面上の最小の文字の大きさ
  const minFont = (section) => {
    const fonts = [...section.querySelectorAll("svg text")].map((t) => {
      const ctm = t.getScreenCTM();
      return ctm ? parseFloat(getComputedStyle(t).fontSize) * Math.hypot(ctm.c, ctm.d) : 0;
    });
    for (const t of section.querySelectorAll("td,th,.viz-note")) {
      fonts.push(parseFloat(getComputedStyle(t).fontSize));
    }
    return fonts.length ? Math.min(...fonts) : 0;
  };
  const sections = [...document.querySelectorAll("section")];
  const rect = sections[1] ? box(sections[1]) : null;
  return {
    bad,
    fits: root.scrollHeight <= root.clientHeight + 1 && root.scrollWidth <= root.clientWidth,
    size: `${root.scrollWidth}x${root.scrollHeight}`,
    mainRect: rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(","),
    mainFont: sections[1] ? minFont(sections[1]) : 0,
    cardFont: sections.length > 2 ? Math.min(...sections.slice(2).map(minFont)) : 0,
  };
};

/**
 * @param {object} env draw.mjs のスイートの文脈（check, context と、createPixelReader の pixelAt, regionOf）
 */
export async function runStageChecks({ check, context, pixelAt, regionOf }) {
  const page = await context.newPage();
  await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
  const show = async (count, main, tiles) => {
    await page.setContent(prepareDocument(compose(count, main, tiles)));
    return page.evaluate(measureInPage);
  };

  // #249: 文字の欠落と、親の回転・文字自身の縦方向の縮小を検出できること。
  await page.setContent("<section></section><section></section><section></section>");
  const empty = await page.evaluate(measureInPage);
  check("K: 対象の文字がない主図・下段は 0px と判定する", empty.mainFont === 0 && empty.cardFont === 0,
    `主図 ${empty.mainFont}px・下段 ${empty.cardFont}px`);
  await page.setContent(`<section></section><section><svg><g transform="rotate(90)">
    <text font-size="20" transform="scale(1 .5)">文字</text></g></svg></section>`);
  const scaled = await page.evaluate(measureInPage);
  check("K: 回転した図の中で縦に半分に縮めた 20px の文字は 10px", Math.abs(scaled.mainFont - 10) < 0.01,
    `主図 ${scaled.mainFont}px`);

  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    const broken = [];
    const scrolled = [];
    const moved = [];
    const small = [];
    for (const main of Object.keys(FIGURES)) {
      for (const tiles of [true, false]) {
        const rects = [];
        for (let count = 1; count <= 6; count += 1) {
          const id = `図表${count}・${main}・数値${tiles ? "あり" : "なし"}`;
          const r = await show(count, main, tiles);
          if (r.bad.length > 0) broken.push(`${id}: ${r.bad.join("、")}`);
          if ((count === 3 || count === 4) && !r.fits) scrolled.push(`${id}: ${r.size}`);
          if (count <= 4) rects.push(r.mainRect);
          if (count === 4 && !(r.mainFont >= 14 && r.cardFont >= 10)) small.push(`${id}: 主図 ${r.mainFont.toFixed(1)}px・下段 ${r.cardFont.toFixed(1)}px`);
        }
        if (new Set(rects).size !== 1) moved.push(`${main}・数値${tiles ? "あり" : "なし"}: ${rects.join(" / ")}`);
      }
    }
    check(`K: [${scheme}] 段組み: 図表 1〜6 個の全組み合わせで、はみ出し・重なりがない`, broken.length === 0, broken.slice(0, 5).join(" | "));
    check(`K: [${scheme}] 段組み: 図表 3〜4 個は、1280×800 にスクロールなしで収まる`, scrolled.length === 0, scrolled.slice(0, 5).join(" | "));
    check(`K: [${scheme}] 段組み: 図表が 1 個から 4 個まで順に届いても、主図の位置と大きさが変わらない`, moved.length === 0, moved.slice(0, 3).join(" | "));
    check(`K: [${scheme}] 段組み: 図表 4 個のとき、主図の文字は 14px 以上・下段は 10px 以上`, small.length === 0, small.slice(0, 3).join(" | "));

    // 字幅の広いフォント（Linux の DejaVu Sans・メイリオなど）でも、数値タイルが 2 段に折り返さず、低い画面に収まる
    await page.setViewportSize({ width: SCREEN_WIDTH, height: LOW_HEIGHT });
    await page.setContent(prepareDocument(FIXTURE.replace("</head>", `${WIDE_FONT}</head>`)));
    const wide = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      tileRows: new Set([...document.querySelectorAll(".viz-tile")].map((el) => Math.round(el.getBoundingClientRect().top))).size,
    }));
    check(`K: [${scheme}] 段組み: 字幅の広いフォントでも、数値タイル 3 つが 1 段に並び、1280×${LOW_HEIGHT} に収まる`,
      wide.tileRows === 1 && wide.height <= LOW_HEIGHT + 1, JSON.stringify(wide));
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });

    // 強制配色（ハイコントラスト）では、背景色が地の色に置き換わる。背景で描く部品が、消えないこと
    await page.emulateMedia({ colorScheme: scheme, forcedColors: "active" });
    await page.setContent(prepareDocument(FORCED));
    const parts = await page.evaluate(() => {
      const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
      return { bg, boxes: [...document.querySelectorAll("p>*")].map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { name: el.className, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
      }) };
    });
    const forcedPng = await page.screenshot();
    for (const { name, ...clip } of parts.boxes) {
      const pixels = await regionOf(forcedPng, clip);
      const inked = pixels.filter((px) => !near(px, parts.bg, 40)).length;
      check(`K: [${scheme}] 強制配色: ${name} が、地に溶けずに見える`, inked >= pixels.length * 0.08, `地と違う画素=${inked}/${pixels.length}`);
    }
    await page.emulateMedia({ colorScheme: scheme, forcedColors: "none" });

    // 地（色面・カードの地がない）と、下の行の区画の上端の太い罫線の画素
    await show(4, "flow", true);
    const shot = await page.screenshot();
    const { bg, text } = ARTIFACT_PALETTE[scheme];
    const card = await page.evaluate(() => {
      const { left, top } = document.querySelector("main>section:nth-of-type(3)").getBoundingClientRect();
      return { x: Math.round(left), y: Math.round(top) };
    });
    for (const [name, x, y] of [
      ["左上の端", 3, 3],
      ["右上の端", SCREEN_WIDTH - 4, 3],
      ["下の端", 3, SCREEN_HEIGHT - 4],
      ["上の行と下の行の間", 60, card.y - 8],
      ["下の区画の中", card.x + 2, card.y + 5],
    ]) {
      const px = await pixelAt(shot, x, y);
      check(`K: [${scheme}] 段組み: ${name}は、地の色のまま（色面・カードの地がない）`, near(px, hexToRgb(bg), 2), `実測=${px}`);
    }
    const rule = await regionOf(shot, { x: card.x + 100, y: card.y - 2, width: 1, height: 6 });
    const thick = rule.filter((px) => near(px, hexToRgb(text), 40)).length;
    check(`K: [${scheme}] 段組み: 下の区画の上端に、文字の色の太い罫線（2px）がある`, thick >= 1 && thick <= 3, JSON.stringify(rule));
  }
  await page.close();
}
