import { describe, expect, it } from "vitest";
import { ARTIFACT_COLOR_ROLES, ARTIFACT_PALETTE } from "../shared/constants";
import { ICONS, ICON_NAMES, iconSvg } from "../shared/icons";
import { KIT_CSS, KIT_STYLE_ID, prepareDocument } from "./kit";

// data: の URL（アイコンのマスク）を除いた CSS。色の検査は、この部分で行う。
const cssWithoutData = KIT_CSS.replace(/url\("data:[^"]*"\)/g, "url()");

describe("部品集の CSS: 色", () => {
  it("両モードの、限定パレットを含むすべての色の値を宣言している（ダークは prefers-color-scheme の中）", () => {
    const [light, dark] = cssWithoutData.split("@media (prefers-color-scheme: dark)");
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.light)) expect(light).toContain(`--${name}:${value}`);
    for (const [name, value] of Object.entries(ARTIFACT_PALETTE.dark)) expect(dark).toContain(`--${name}:${value}`);
  });

  it("色の値は、パレットの値だけ（ほかの色を書かない。色は変数で使う）", () => {
    const palette = new Set(
      [...Object.values(ARTIFACT_PALETTE.light), ...Object.values(ARTIFACT_PALETTE.dark)].map((v) => v.toLowerCase()),
    );
    const literals = cssWithoutData.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
    for (const value of literals) expect([value, palette.has(value.toLowerCase())]).toEqual([value, true]);
    expect(cssWithoutData).not.toMatch(/\b(?:rgba?|hsla?|oklch|lab|lch|color-mix)\(/i);
  });

  it("使っている変数は、パレットで宣言したものと、部品集の内部の変数（--viz-* と評価の --v）だけ", () => {
    const declared = new Set(Object.keys(ARTIFACT_PALETTE.light));
    for (const m of cssWithoutData.matchAll(/var\(--([\w-]+)/g)) {
      const name = m[1]!;
      expect([name, declared.has(name) || name.startsWith("viz-") || name === "v"]).toEqual([name, true]);
    }
  });

  it.each(ARTIFACT_COLOR_ROLES)("tone のクラス viz-%s が、その役割の色になる（SVG の text と tspan の両方）", (role) => {
    expect(KIT_CSS).toContain(`.viz-${role}{color:var(--${role})}`);
    expect(KIT_CSS).toContain(`.viz-node.viz-${role}{stroke:var(--${role})`);
    expect(KIT_CSS).toContain(`.viz-bar.viz-${role}{fill:var(--${role})}`);
    expect(KIT_CSS).toContain(`:is(text,tspan).viz-${role}{fill:var(--${role})}`);
  });

  it("色の上に置く文字（手順の番号・チェック・viz-on-color）は var(--bg)（text と tspan の両方に効く）", () => {
    expect(KIT_CSS).toMatch(/\.viz-steps>li::before\{[^}]*background:var\(--primary\);color:var\(--bg\)/);
    expect(KIT_CSS).toMatch(/\.viz-checklist>li::before\{[^}]*background:var\(--positive\);color:var\(--bg\)/);
    expect(KIT_CSS).toContain(":is(text,tspan).viz-on-color{fill:var(--bg)}");
  });

  it("長所と短所は、色だけでなく ✓・✕ の記号でも区別する", () => {
    expect(KIT_CSS).toContain('.viz-pros li::before{content:"✓"');
    expect(KIT_CSS).toContain('.viz-cons li::before{content:"✕"');
  });
});

describe("部品集の CSS: 構造と文字の階層", () => {
  it("body の指定だけを層の外に置き（Chrome の拡張機能ページの既定 body{font-size:75%} に勝つため）、ほかは @layer viz-kit に入れる", () => {
    const before = KIT_CSS.slice(0, KIT_CSS.indexOf("@layer viz-kit{"));
    expect(before).toMatch(/^body\{[^{}]*\}$/);
    expect(before).toContain("font:16px/1.6");
    expect(KIT_CSS.endsWith("}")).toBe(true);
    // 括弧が対応し、層の外に規則が漏れていない: 層の { から最後の } の手前まで、深さが 1 を下回らない
    const chars = cssWithoutData.slice(cssWithoutData.indexOf("@layer viz-kit{")).split(""); // 括弧の数を数えるだけなので、UTF-16 の単位でよい
    const open = chars.indexOf("{");
    let depth = 0;
    let minInside = Infinity;
    for (const [i, ch] of chars.entries()) {
      if (ch === "{") depth += 1;
      if (ch === "}") depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
      if (i >= open && i < chars.length - 1) minInside = Math.min(minInside, depth);
    }
    expect(depth).toBe(0);
    expect(minInside).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ["h1", /\bh1\{font-size:2rem;font-weight:800/],
    ["h2（左に主役の色の縦線）", /\bh2\{font-size:1\.5rem;[^}]*border-left:4px solid var\(--primary\)/],
    ["h3", /\bh3\{font-size:1\.15rem/],
    ["結論", /\.viz-lead\{font-size:1\.25rem;font-weight:700\}/],
    ["注記", /\.viz-note\{font-size:\.85rem;color:var\(--muted\)\}/],
    ["本文 16px", /body\{[^}]*font:16px\/1\.6/],
    ["表は本文と同じ 1rem", /\btable\{[^}]*font-size:1rem/],
    ["数値タイルの数値", /\.viz-tile>b\{[^}]*font-size:2\.25rem;font-weight:800/],
    ["本文の最大幅 960px", /\bmain\{max-width:960px/],
  ])("文字の階層: %s", (_name, pattern) => {
    expect(KIT_CSS).toMatch(pattern);
  });

  it("図（SVG）の文字の大きさは、本文とそろう（見出し 18・ラベル 15・注記 12。viewBox 720 を 720px で 1:1 に表示）", () => {
    expect(KIT_CSS).toMatch(/svg\.viz-fig\{[^}]*max-width:720px/);
    expect(KIT_CSS).toContain(".viz-title{fill:var(--text);font-size:18px;font-weight:700}");
    expect(KIT_CSS).toContain(".viz-label{fill:var(--text);font-size:15px}");
    expect(KIT_CSS).toContain(".viz-caption{fill:var(--muted);font-size:12px}");
  });

  it("全体への指定（* セレクタ）を持たない（生成物の box-sizing などを変えない）", () => {
    expect(cssWithoutData).not.toMatch(/(^|[{};,\s])\*/);
  });

  it("クラス名は viz- で始め、描画アニメーション（draw.ts）の pv- と重ならない", () => {
    const classes = new Set([...cssWithoutData.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!));
    for (const cls of classes) expect([cls, cls.startsWith("viz-")]).toEqual([cls, true]);
  });

  it("評価の点は、0〜5 に収める（範囲外の --v でも崩れない）", () => {
    expect(KIT_CSS).toContain("width:calc(min(max(var(--v,0),0),5)*14px)");
  });
});

describe("打ち切りの通知", () => {
  it("生成物の文書（部品集）の中には、持たない。通知は、オーバーレイの Shadow DOM が出す（生成物の CSS・スクリプトで、隠せないように）", () => {
    expect(KIT_CSS).not.toContain("viz-notice");
  });
});

describe("アイコン", () => {
  it("名前は、小文字と - だけ", () => {
    for (const name of ICON_NAMES) expect(name).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
  });

  it.each(ICON_NAMES)("%s: 正しい SVG で、許した図形だけを使い、色は黒（マスク用）だけ", (name) => {
    const doc = new DOMParser().parseFromString(iconSvg(name), "image/svg+xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    const children = Array.from(doc.documentElement.querySelectorAll("*"));
    expect(children.length).toBeGreaterThan(0);
    for (const el of children) {
      expect(["path", "circle", "rect", "ellipse", "line", "polyline", "polygon"]).toContain(el.localName);
      for (const attr of ["fill", "stroke"]) {
        const value = el.getAttribute(attr);
        if (value !== null) expect(["#000", "none"]).toContain(value);
      }
    }
    expect(ICONS[name]).not.toMatch(/href|url\(|<script|on\w+=/i);
  });

  it("どのアイコンにも、表示の規則がある。一覧にない名前は表示しない（塗りの四角にならない）", () => {
    expect(KIT_CSS).toMatch(/\.viz-icon\{display:none;/);
    for (const name of ICON_NAMES) expect(KIT_CSS).toContain(`.viz-icon[data-icon="${name}"]{display:inline-block;--viz-icon:url("data:image/svg+xml,`);
  });
});

describe("prepareDocument（生成物の先頭に、部品集を入れる）", () => {
  // 注入する先頭: DNS の先読みを止める meta（viewer/hints.ts）→ 部品集の <style>
  const injected = `<meta http-equiv="x-dns-prefetch-control" content="off"><style id="${KIT_STYLE_ID}">`;

  it("ページ内の DNS の先読みを止める meta を、部品集とともに入れる（効果は、実 Chromium では未検証）", () => {
    const out = prepareDocument("<html><head></head></html>");
    expect(out).toContain('<meta http-equiv="x-dns-prefetch-control" content="off">');
    expect(out.indexOf("x-dns-prefetch-control")).toBeLessThan(out.indexOf(KIT_STYLE_ID));
  });

  it("<base> は入れない（リンクは、利用者本人のクリックだけを、親が仲介して開く。生成物の <base> も、CSP の base-uri 'none' で無効）", () => {
    expect(prepareDocument("<html><head></head></html>")).not.toMatch(/<base\b/i);
  });

  it("<head> の直後に入れ、生成物の <style> より前に置く（生成物の CSS は層の外なので、どのみち優先される）", () => {
    const out = prepareDocument('<!doctype html><html><head><style>h1{color:red}</style></head><body></body></html>');
    expect(out.startsWith(`<!doctype html><html><head>${injected}`)).toBe(true);
    expect(out.indexOf(KIT_STYLE_ID)).toBeLessThan(out.indexOf("h1{color:red}"));
  });

  it("属性つきの <head> にも入れ、<header> には誤一致しない", () => {
    expect(prepareDocument('<html><head lang="ja"><title>t</title></head>').startsWith(`<html><head lang="ja">${injected}`)).toBe(true);
    const noHead = prepareDocument("<html><body><header>見出し</header></body></html>");
    expect(noHead.startsWith(`<html>${injected}`)).toBe(true);
    expect(noHead).toContain("<header>見出し</header>");
  });

  it("<head> も <html> もなければ、<!doctype> の直後に入れる（前に置くと互換モードになる）", () => {
    expect(prepareDocument("<!DOCTYPE html><p>x</p>").startsWith(`<!DOCTYPE html>${injected}`)).toBe(true);
  });

  it("何もなければ、先頭に入れる", () => {
    expect(prepareDocument("<p>x</p>").startsWith(injected)).toBe(true);
  });

  it("部品集は 1 回だけ入れる。逐次の表示で、後から届く単位に $ などが含まれても壊れない", () => {
    const out = prepareDocument("<html><head></head><body><p>$& $1 $$</p></body></html>");
    expect(out.split(`id="${KIT_STYLE_ID}"`)).toHaveLength(2);
    expect(out).toContain("<p>$& $1 $$</p>");
  });

  it("HTML コメント内の <head> や <html> に誤一致せず、<!doctype html> より後ろに入れて標準モードを保つ", () => {
    const withComment = prepareDocument("<!doctype html><!-- <head> dummy --><html><head><title>t</title></head><body></body></html>");
    expect(withComment.startsWith(`<!doctype html><!-- <head> dummy --><html><head>${injected}`)).toBe(true);
    expect(withComment.indexOf(KIT_STYLE_ID)).toBeLessThan(withComment.indexOf("<title>t</title>"));

    const noHeadWithComment = prepareDocument("<!doctype html><!-- <head> --><html><body><p>x</p></body></html>");
    expect(noHeadWithComment.startsWith(`<!doctype html><!-- <head> --><html>${injected}`)).toBe(true);
    expect(noHeadWithComment.indexOf(KIT_STYLE_ID)).toBeLessThan(noHeadWithComment.indexOf("<body>"));
  });
});
