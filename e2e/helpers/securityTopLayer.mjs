// e2e/security.mjs の E 節（最上位レイヤー）（#125 で、security.mjs から分けた）。
// ページが popover・modal dialog で、結果の上に自分の画面を重ねても、結果が上に出ることを、画素で確かめる（#38）。
import { COVER, GREEN, showDialogCover, showPopoverCover } from "./securityShared.mjs";
import { focusOverlayElement, overlayLayerState } from "./shadow.mjs";
import { mockGemini, sleep, tabIdOf } from "./shared.mjs";
import { near } from "./pixels.mjs";

/**
 * @param {object} env security.mjs のスイートの文脈（context, sw, check, url, origin, send, open, restore, pixel, settleOn）
 */
export async function runTopLayerChecks(env) {
  const { context, sw, check, url, origin, send, open, restore, pixel, settleOn } = env;

  // ---------- E. 最上位レイヤー（Top Layer）: ページが、結果の上に、自分の画面を重ねられない ----------
  // z-index が最大でも、popover・<dialog>.showModal() は、Top Layer に載るので、その下に潜る。オーバーレイは、
  // closed の Shadow DOM の中の層を popover="manual" で Top Layer に載せ、ページが後から足したら、載せ直して、上に戻る
  // （src/content/topLayer.ts）。
  // 画素で確かめる: 結果は緑（生成物の背景）、ページが重ねる画面は赤。
  {
    await mockGemini(sw, `<!doctype html><html><head><title>t</title><style>html,body{margin:0;background:rgb(0,160,0)}</style></head><body><main><section><h1>結果</h1></section></main></body></html>`);

    // E1: 結果が出ている間に、ページが popover を重ねる
    {
      const { page, tabId } = await open();
      await send({ type: "START", tabId });
      await sleep(2800); // 塗り替え（1.4 秒）と、描画が終わるのを待つ
      const before = await pixel(page, 640, 600);
      check("E: 結果が表示されている（背景の緑）", near(before, GREEN), JSON.stringify(before));
      const info = await overlayLayerState(page);
      const hostPopover = await page.evaluate(() => document.getElementById("pageviz-root")?.getAttribute("popover"));
      check("E: オーバーレイは、closed の Shadow DOM の中の層が Top Layer（popover）に載っていて、ホストは popover ではない", info.popover === "manual" && info.open === true && hostPopover === null, JSON.stringify({ ...info, hostPopover }));
      await showPopoverCover(page);
      await sleep(300);
      const covered = await settleOn(page, GREEN);
      check("E: ページが、後から popover で画面を重ねても、結果が上に出ている（載せ直す）", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await restore(page, tabId);
      await page.close();
    }

    // E2: 結果が出ている間に、ページが modal dialog を開く
    {
      const { page, tabId } = await open();
      await send({ type: "START", tabId });
      await sleep(2800);
      await showDialogCover(page);
      await sleep(300);
      const covered = await settleOn(page, GREEN);
      check("E: ページが、後から modal dialog を開いても、結果が上に出ている（見た目の上で。操作は、dialog が閉じるまで、できない）", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await page.close();
    }

    // E3: ページが modal dialog を開いている間に、結果を出す
    {
      const page = await context.newPage();
      await page.goto(url("/"));
      await page.bringToFront();
      await showDialogCover(page);
      const tabId = await tabIdOf(sw, `${origin}/*`);
      await send({ type: "START", tabId });
      await sleep(2800);
      const covered = await settleOn(page, GREEN);
      check("E: ページが modal dialog を開いたままでも、結果は、その上に出る", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await page.close();
    }

    // ---- #38: ページが、載せ直しを崩す ----
    // 結果を出してから、ページの main world で、攻撃を実行する。変更前のビルドでは、E4〜E7 で、ページの画面が上に残った。
    const shown = async () => {
      const { page, tabId } = await open();
      await send({ type: "START", tabId });
      await sleep(2800);
      return { page, tabId };
    };
    // 窓の capture で、載せ直しの合図（toggle・fullscreenchange）を、握りつぶす（ページのスクリプトは、コンテンツスクリプトより先に登録できる）
    const swallowSignals = (page) => page.evaluate(() => {
      for (const type of ["toggle", "beforetoggle", "fullscreenchange"]) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    });

    // E4: popover を、15ms おきに 55 回出し入れした後、最後に出す（以前の、通算 50 回の上限を使い切る）
    {
      const { page } = await shown();
      await page.evaluate(async (style) => {
        const el = document.createElement("div");
        el.setAttribute("popover", "manual");
        el.style.cssText = style;
        document.body.append(el);
        for (let i = 0; i < 55; i += 1) {
          el.showPopover();
          await new Promise((r) => setTimeout(r, 15));
          el.hidePopover();
          await new Promise((r) => setTimeout(r, 15));
        }
        el.showPopover();
      }, COVER);
      const covered = await settleOn(page, GREEN);
      check("E: ページが popover を 55 回出し入れしても（載せ直しの上限を使い切らせる）、最後に結果が上に出る", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await page.close();
    }

    // E5: 載せ直しの合図を握りつぶしてから、popover を出す
    {
      const { page } = await shown();
      await swallowSignals(page);
      await showPopoverCover(page);
      const covered = await settleOn(page, GREEN);
      check("E: ページが、window の capture で toggle を握りつぶしても、popover の上に、結果が出る", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await page.close();
    }

    // E6: 合図を握りつぶし、pointer-events: none の半透明の覆いを出す（elementFromPoint では、見逃す覆い）
    {
      const { page } = await shown();
      await swallowSignals(page);
      await page.evaluate((style) => {
        const el = document.createElement("div");
        el.setAttribute("popover", "manual");
        el.style.cssText = `${style};background:rgba(255,0,0,0.8);pointer-events:none`;
        document.body.append(el);
        el.showPopover();
      }, COVER);
      const covered = await settleOn(page, GREEN);
      check("E: pointer-events: none・半透明の覆いでも、結果が上に出る", near(covered, GREEN), `画素=${JSON.stringify(covered)}`);
      await page.close();
    }

    // E7: ページの closed Shadow DOM の中の popover（toggle は composed でないので、Shadow DOM の外へ伝わらない）
    {
      const { page } = await shown();
      await page.evaluate((style) => {
        const holder = document.createElement("div");
        document.body.append(holder);
        const root = holder.attachShadow({ mode: "closed" });
        const el = document.createElement("div");
        el.setAttribute("popover", "manual");
        el.style.cssText = style;
        root.append(el);
        el.showPopover();
      }, COVER);
      const covered = await settleOn(page, GREEN);
      check("E: ページの closed Shadow DOM の中の popover でも（合図が、文書に届かない）、結果が上に出る", near(covered, GREEN), `画素=${JSON.stringify(covered)}（赤ならページの画面が上）`);
      await page.close();
    }

    // E8: 閉じるボタンにフォーカスがあるときに、載せ直しても、フォーカスが外れない（キーボードの操作の途中で、外れない）。
    // 載せ直しは、hide と show を同じ処理の中で行うので、外れない（実測）。載せ直しの作りを変えたときの、回帰の検査。
    {
      const { page } = await shown();
      const focused = await focusOverlayElement(page, "close");
      const before = await page.evaluate(() => document.activeElement?.id ?? null);
      await swallowSignals(page);
      await showPopoverCover(page);
      const covered = await settleOn(page, GREEN);
      const after = await page.evaluate(() => document.activeElement?.id ?? null);
      check("E: 閉じるボタンにフォーカスがあるとき、載せ直しても、フォーカスは、オーバーレイの中に残る", focused && before === "pageviz-root" && near(covered, GREEN) && after === "pageviz-root", JSON.stringify({ focused, before, after, covered }));
      await page.close();
    }

    // E9: 載せ合い。ページが、こちらが上に出るたび（elementFromPoint がホストになる）に、自分の popover を載せ直し返す。
    // 完全には防げない（最後に載せた側が上）。こちらの載せ直しが、時間あたりの上限を守り、ページを固めないことを確かめる。
    {
      const { page } = await shown();
      await page.evaluate((style) => {
        const el = document.createElement("div");
        el.setAttribute("popover", "manual");
        el.style.cssText = style;
        document.body.append(el);
        window.__onTop = [];
        el.showPopover();
        // こちらの toggle は、Shadow DOM の外へ伝わらないので、画面の重なりを調べる
        setInterval(() => {
          if (document.elementFromPoint(640, 600)?.id !== "pageviz-root") return;
          window.__onTop.push(performance.now());
          el.hidePopover();
          el.showPopover();
        }, 5);
      }, COVER);
      await sleep(3000);
      const promotions = await page.evaluate(() => {
        const t = window.__onTop;
        const last = t.length ? t[t.length - 1] : 0;
        return { total: t.length, lastSecond: t.filter((x) => x > last - 1000).length };
      });
      const alive = await page.evaluate(() => 1 + 1).catch(() => 0);
      // 上限は、1 秒に 5 回（src/content/promotion.ts）。測る窓の端の分だけ、1 回の余裕を持たせる。
      check("E: 載せ合いになっても、こちらの載せ直しは、1 秒に 5 回まで（ページを固めない）", promotions.total > 0 && promotions.lastSecond <= 5 + 1 && alive === 2, JSON.stringify(promotions));
      await page.close();
    }
  }
}
