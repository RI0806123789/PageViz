// e2e/security.mjs の、画素で確かめる節（E・G）が共有する部品（#125。以前は、2 つの節に、同じものが複製されていた）。
import { near } from "./pixels.mjs";
import { overlayRevealed } from "./shadow.mjs";
import { openArticlePage, sleep } from "./shared.mjs";

/** 結果（生成物の背景）の色。 */
export const GREEN = [0, 160, 0];

/** 背景が GREEN の生成物。画素が緑なら、結果が見えている。 */
export const GREEN_HTML = `<!doctype html><html><head><title>t</title><style>html,body{margin:0;background:rgb(0,160,0)}</style></head><body><main><section><h1>結果</h1></section></main></body></html>`;

/** 塗り替えが終わるまで待つ（START の応答は、終わりを待たずに返る）。終わったら true、時間切れなら false。 */
async function waitForReveal(page, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!(await overlayRevealed(page))) {
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  return true;
}

/**
 * 記事を開き、START を送って、塗り替えが終わる（結果が全面に出る）まで待つ（#266。以前は、固定の 2.8 秒待ち）。
 * 塗り替えが終わらなければ、表示の前の状態を検査して通ってしまわないよう、失敗を 1 件記録する。
 * @param {object} env security.mjs のスイートの文脈（context, sw, check, url, send）
 * @param {string} path 記事のパス
 * @param {(page: object) => Promise<unknown>} [beforeStart] START の前に、ページに仕掛けること
 */
export async function openShownArticle(env, path = "/", beforeStart) {
  const { context, sw, check, url, send } = env;
  const { page, tabId } = await openArticlePage(context, sw, url(path));
  await beforeStart?.(page);
  const started = await send({ type: "START", tabId });
  if (!(await waitForReveal(page))) check(`${path} の塗り替えが終わり、結果が全面に出る`, false, JSON.stringify(started));
  return { page, tabId, started };
}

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
