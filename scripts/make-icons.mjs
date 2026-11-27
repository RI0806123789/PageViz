// assets/icon.svg から、拡張機能のアイコン（public/icons/icon-*.png）を作る。
// 事前に: npx playwright install chromium
// 使い方: npm run icons
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const svg = readFileSync(join(root, "assets", "icon.svg"), "utf8");
const outDir = join(root, "public", "icons");
mkdirSync(outDir, { recursive: true });

// ルートの <svg> タグの width / height 属性だけを置換する（属性順や空白に依存せず、子要素の属性は変えない）。
function resizeSvgRoot(source, size) {
  const match = /<svg\b[^>]*>/i.exec(source);
  if (!match) {
    throw new Error("assets/icon.svg にルートの <svg> タグが見つかりません。");
  }
  const stripped = match[0]
    .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  const updated = stripped.replace(/^<svg\b/i, `<svg width="${size}" height="${size}"`);
  if (!updated.includes(`width="${size}"`) || !updated.includes(`height="${size}"`)) {
    throw new Error(`SVG ルート属性の置換に失敗しました（size=${size}）。`);
  }
  return `${source.slice(0, match.index)}${updated}${source.slice(match.index + match[0].length)}`;
}

const browser = await chromium.launch({ channel: "chromium", headless: true });
try {
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    // 背景は透明のまま、指定の大きさいっぱいに描く
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${resizeSvgRoot(svg, size)}</body></html>`,
    );
    const box = await page.locator("svg").boundingBox();
    if (!box || Math.round(box.width) !== size || Math.round(box.height) !== size) {
      throw new Error(`描画された SVG の大きさが一致しません（期待: ${size}x${size}, 実測: ${box?.width}x${box?.height}）。`);
    }
    await page.screenshot({ path: join(outDir, `icon-${size}.png`), omitBackground: true });
    await page.close();
    console.log(`作成: public/icons/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
