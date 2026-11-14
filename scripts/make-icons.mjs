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

const browser = await chromium.launch({ channel: "chromium", headless: true });
try {
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    // 背景は透明のまま、指定の大きさいっぱいに描く
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">` +
        svg.replace(/width="128" height="128"/, `width="${size}" height="${size}"`) +
        `</body></html>`,
    );
    await page.screenshot({ path: join(outDir, `icon-${size}.png`), omitBackground: true });
    await page.close();
    console.log(`作成: public/icons/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
