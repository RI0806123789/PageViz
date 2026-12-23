// e2e/security.mjs の、画素で確かめる節（E・G）が共有する部品（#125。以前は、2 つの節に、同じものが複製されていた）。
import { near } from "./pixels.mjs";
import { sleep } from "./shared.mjs";

/** 結果（生成物の背景）の色。 */
export const GREEN = [0, 160, 0];

/** ページが重ねる、画面いっぱいの赤い画面のスタイル。 */
export const COVER =
  "position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:rgb(255,0,0)";

/**
 * 画素が、期待の色になるまで待つ（載せ直しと描画が、固定の待ち時間より遅れても、誤検出しない）。最後の画素を返す。
 * @param pixel createPixelReader の pixel（スイートで 1 つだけ作る）
 */
export const makeSettleOn = (pixel) => async (page, expected, timeout = 4000) => {
  const deadline = Date.now() + timeout;
  let last = await pixel(page, 640, 600);
  while (!near(last, expected) && Date.now() < deadline) {
    await sleep(150);
    last = await pixel(page, 640, 600);
  }
  return last;
};

/** ページが、画面いっぱいの赤い画面を、popover（Top Layer）に出す。 */
export const showPopoverCover = (page) =>
  page.evaluate((style) => {
    const el = document.createElement("div");
    el.id = "cover";
    el.setAttribute("popover", "manual");
    el.style.cssText = style;
    document.body.append(el);
    el.showPopover();
  }, COVER);

/** ページが、画面いっぱいの赤い画面を、modal dialog（Top Layer）に出す。 */
export const showDialogCover = (page) =>
  page.evaluate((style) => {
    const el = document.createElement("dialog");
    el.id = "cover";
    el.style.cssText = style;
    document.body.append(el);
    el.showModal();
  }, COVER);
