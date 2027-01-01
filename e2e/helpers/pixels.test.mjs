// 画素の読み取り（pixels.mjs）の、転送とデコードの回数を確かめる。
// ブラウザ側の関数は、画像と Canvas を差し替えて、そのまま動かす。実際の画素は、E2E（theme など）が実 Chromium で確かめる。
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPixelReader } from "./pixels.mjs";

afterEach(() => vi.unstubAllGlobals());

// 画素の色が、[x, y, 0] になる画像
function fakeImage() {
  const decode = vi.fn(async () => {});
  vi.stubGlobal("Image", class {
    width = 8;
    height = 8;
    decode = decode;
  });
  vi.stubGlobal("OffscreenCanvas", class {
    getContext() {
      return {
        drawImage: () => {},
        getImageData: (x, y, width, height) => ({
          data: Array.from({ length: width * height }, (_, i) => [x + (i % width), y + Math.floor(i / width), 0, 255]).flat(),
        }),
      };
    }
  });
  return decode;
}

const evaluate = vi.fn((fn, arg) => fn(arg));
const context = { newPage: async () => ({ evaluate, close: async () => {} }) };

describe("createPixelReader", () => {
  it("regionsOf は、何か所読んでも、転送とデコードは 1 回で、範囲の順に画素を返す（#300）", async () => {
    const decode = fakeImage();
    evaluate.mockClear();
    const { regionsOf } = await createPixelReader(context);

    const regions = await regionsOf(Buffer.from("png"), [
      { x: 1, y: 2, width: 2, height: 2 },
      { x: 5, y: 0, width: 1, height: 1 },
    ]);

    expect(regions).toEqual([[[1, 2, 0], [2, 2, 0], [1, 3, 0], [2, 3, 0]], [[5, 0, 0]]]);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("regionOf は、1 つの範囲の画素を返す", async () => {
    fakeImage();
    const { regionOf } = await createPixelReader(context);

    expect(await regionOf(Buffer.from("png"), { x: 3, y: 4, width: 2, height: 1 })).toEqual([[3, 4, 0], [4, 4, 0]]);
  });
});
