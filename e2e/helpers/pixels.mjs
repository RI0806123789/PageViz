// 画面の画素の色を調べる。スクリーンショット（PNG）を、別ページの canvas（OffscreenCanvas）で読む。
// ページ自身では、画像を描き込めない（拡張機能のページや CSP のあるページがある）ので、
// 何も載っていない別のページを 1 枚用意して、そこで読む。

/** 2 つの色（[r, g, b]）が、許容の差（各成分）の中にあるか。アンチエイリアスなどの小さな誤差を許す。 */
export const near = (a, b, tolerance = 14) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

/** "#rrggbb" を [r, g, b] にする。 */
export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** @param context 読み取り用のページを 1 枚、この中に作る */
export async function createPixelReader(context) {
  const decoder = await context.newPage();

  /** PNG の 1 画素の色 [r, g, b] */
  const pixelAt = (png, x, y) =>
    decoder.evaluate(
      async ({ b64, x, y }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
      },
      { b64: png.toString("base64"), x, y },
    );

  /**
   * PNG の複数の長方形の範囲の、すべての画素の色（範囲の順に [[r, g, b], …] を返す）。
   * 何か所読んでも、画像の転送とデコードは 1 回だけ（#300）。
   */
  const regionsOf = (png, rects) =>
    decoder.evaluate(
      async ({ b64, rects }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return rects.map(({ x, y, width, height }) => {
          const d = ctx.getImageData(x, y, width, height).data;
          return Array.from({ length: width * height }, (_, i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
        });
      },
      { b64: png.toString("base64"), rects },
    );

  /** PNG の長方形の範囲の、すべての画素の色 [[r, g, b], …]（網点のように、1 画素では判定できない面を調べる） */
  const regionOf = async (png, rect) => (await regionsOf(png, [rect]))[0];

  /** PNG 全体の、すべての画素の色 [[r, g, b], …]（要素を撮った画像の、地と文字の色を調べる） */
  const pixelsOf = (png) =>
    decoder.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      return Array.from({ length: img.width * img.height }, (_, i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    }, png.toString("base64"));

  /** ページを撮って、1 画素の色 [r, g, b] */
  const pixel = async (page, x, y) => pixelAt(await page.screenshot(), x, y);

  /** PNG 全体の、最大の「色み」（R, G, B の最大値 − 最小値）。透明の画素は対象外。 */
  const maxChroma = (png) =>
    decoder.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let max = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) continue;
        max = Math.max(max, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]));
      }
      return max;
    }, png.toString("base64"));

  /**
   * PNG 全体の、色味のある画素を数える（#206。図解は、灰色の階調と、注目点の赤だけ）。
   * 地・補足の灰色は、わずかに青みがある（色みは 21 まで）ので、30 を超えるものだけを、色味とみなす。
   * 赤は、R が最大で、G と B がほぼ等しい色（地の色との中間の色を含む）。
   */
  const countTints = (png) =>
    decoder.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      const result = { total: d.length / 4, red: 0, other: 0, sample: null };
      for (let i = 0; i < d.length; i += 4) {
        const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma <= 30) continue;
        if (r === Math.max(r, g, b) && Math.abs(g - b) <= 12) result.red += 1;
        else {
          result.other += 1;
          result.sample ??= [r, g, b];
        }
      }
      return result;
    }, png.toString("base64"));

  /** 読み取り用のページを閉じる（以後は、読み取れない） */
  const close = () => decoder.close();

  return { pixel, pixelAt, pixelsOf, countTints, regionOf, regionsOf, maxChroma, close };
}
