import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCREEN_CLASS, SCREEN_HEIGHT, SCREEN_MIN_SCALE, SCREEN_PALETTE, SCREEN_WIDTH, overlayGone } from "./shared.mjs";
import { finishDraw, isArmed, waitDrawSettled } from "./drawing.mjs";
import { hexToRgb, near } from "./pixels.mjs";
import { compose } from "./screenStage.mjs";
import { overlayBox } from "./shadow.mjs";

export async function runScreenChecks({ check, send, setResult, openArticle, viewerOf, pixel, shots }) {
  // ---------- K. 1 画面の図解（#80・#108）: 縮小しても通常フローの高さが残らず、縦スクロールと下部余白が出ない ----------
  {
    const SCREEN = fs.readFileSync(fileURLToPath(new URL("../fixtures/screen-artifact.html", import.meta.url)), "utf8");
    const readLayout = (viewer) =>
      viewer.evaluate((screenClass) => {
        const root = document.documentElement;
        const main = document.querySelector(`body > main.${screenClass}`);
        const rect = main.getBoundingClientRect();
        const scaleMatch = /scale\(([\d.]+)\)/.exec(main.style.transform);
        const table = document.getElementById("wide-table");
        return {
          clientWidth: root.clientWidth,
          clientHeight: root.clientHeight,
          scrollWidth: root.scrollWidth,
          scrollHeight: root.scrollHeight,
          position: main.style.position,
          top: main.style.top,
          left: main.style.left,
          transform: main.style.transform,
          scale: scaleMatch ? Number(scaleMatch[1]) : 1,
          mainBottom: rect.bottom,
          tableRight: table ? table.getBoundingClientRect().right : null,
        };
      }, SCREEN_CLASS);

    // (1) 低い画面でも縮めずに収まる（1280×650）→ 縮小が発動する画面（1280×450）→ 下限超過（1280×320）
    //     → 収まる画面へ復帰（1280×800）。
    // #202 の段組みは、図が枠の高さに合わせて縮むので、縮小が要るのは、以前（1280×650）より低い画面になった。
    const [SHRINK_HEIGHT, CLAMP_HEIGHT] = [450, 320];
    await setResult(SCREEN);
    const { page, tabId, errors } = await openArticle("reduce");
    await page.setViewportSize({ width: SCREEN_WIDTH, height: 650 });
    const started = await send({ type: "START", tabId });
    check("K: 1 画面の見本で START が done を返す", started.status === "done", JSON.stringify(started));
    const viewer = await viewerOf(page);
    await viewer?.waitForFunction((c) => document.querySelector(`body > main.${c}`)?.style.minHeight === "650px", SCREEN_CLASS, { timeout: 3000 }).catch(() => {});
    const low = await readLayout(viewer);
    check("K: 1280×650 では、縮めずにスクロールなしで収まる", low.scale === 1 && low.scrollHeight <= low.clientHeight + 1, JSON.stringify(low));
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SHRINK_HEIGHT });
    await viewer
      ?.waitForFunction((c) => /scale\(/.test(document.querySelector(`body > main.${c}`)?.style.transform ?? ""), SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const shrunk = await readLayout(viewer);
    check("K: 1280×450 では縮小（scale < 1）と絶対配置が適用される",
      shrunk.scale < 1 && shrunk.scale >= SCREEN_MIN_SCALE && shrunk.position === "absolute", JSON.stringify(shrunk));
    check("K: 縮小発動時に縦スクロール・下部余白が発生しない（scrollHeight <= clientHeight + 1）",
      shrunk.scrollHeight <= shrunk.clientHeight + 1, JSON.stringify(shrunk));

    // 下限超過（1280×320）: 倍率は下限で止まり、視覚下端まで縦スクロールできるが、縮小前の高さによる余計な下部余白は出ない
    await page.setViewportSize({ width: SCREEN_WIDTH, height: CLAMP_HEIGHT });
    await viewer
      ?.waitForFunction(
        ([c, min]) => {
          const m = /scale\(([\d.]+)\)/.exec(document.querySelector(`body > main.${c}`)?.style.transform ?? "");
          return m !== null && Math.abs(Number(m[1]) - min) < 0.001;
        },
        [SCREEN_CLASS, SCREEN_MIN_SCALE],
        { timeout: 3000 },
      )
      .catch(() => {});
    const clamped = await readLayout(viewer);
    check("K: 下限超過時は下限倍率で縦スクロールを保ち、縮小前の高さによる余計な下部余白が出ない",
      Math.abs(clamped.scale - SCREEN_MIN_SCALE) < 0.001
        && clamped.scrollHeight > clamped.clientHeight
        && clamped.scrollHeight <= Math.ceil(clamped.mainBottom) + 2,
      JSON.stringify(clamped));

    // 収まる画面（1280×800）へ広げると、縮小と絶対配置が外れて通常フローに戻る
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
    await viewer
      ?.waitForFunction((c) => document.querySelector(`body > main.${c}`)?.style.transform === "", SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const restored = await readLayout(viewer);
    check("K: 収まる画面へ広げると倍率 1 に戻り、絶対配置と transform が外れる",
      restored.scale === 1
        && restored.position === ""
        && restored.top === ""
        && restored.left === ""
        && restored.transform === ""
        && restored.scrollHeight <= restored.clientHeight + 1,
      JSON.stringify(restored));
    check("K: 例外が出ない", errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();

    // (2) 幅広の表を含む 1 画面の図解: 縮小しても横スクロールが維持され、縦の余白は出ない
    const WIDE_SCREEN = SCREEN.replace("<table>", '<table id="wide-table" style="width:1800px">');
    await setResult(WIDE_SCREEN);
    const wide = await openArticle("reduce");
    await wide.page.setViewportSize({ width: SCREEN_WIDTH, height: SHRINK_HEIGHT });
    await send({ type: "START", tabId: wide.tabId });
    const wideViewer = await viewerOf(wide.page);
    await wideViewer
      ?.waitForFunction((c) => /scale\(/.test(document.querySelector(`body > main.${c}`)?.style.transform ?? ""), SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const wideLayout = await readLayout(wideViewer);
    check("K: 幅広の表がある縮小画面でも、横スクロールが維持され縦スクロールは出ない",
      wideLayout.scale < 1
        && wideLayout.scrollHeight <= wideLayout.clientHeight + 1
        && wideLayout.scrollWidth > wideLayout.clientWidth
        && wideLayout.tableRight !== null
        && wideLayout.scrollWidth >= Math.floor(wideLayout.tableRight) - 2,
      JSON.stringify(wideLayout));
    await send({ type: "RESTORE", tabId: wide.tabId });
    await overlayGone(wide.page, 3000);
    await wide.page.close();
  }

  // ---------- L. 舞台の上の描画アニメーション（#202）: 色面は先に見え、主図の上にカーソルが出て、完成形に戻る ----------
  for (const main of ["flow", "table"]) {
    await setResult(compose(3, main, true));
    const { page, tabId, errors } = await openArticle("no-preference");
    await send({ type: "START", tabId });
    const viewer = await viewerOf(page);
    // 主図の枠の中にカーソルの先端がある瞬間に、すべてのアニメーションを止める。
    const held = await viewer
      ?.waitForFunction(() => {
        const box = document.querySelector("main>section:nth-of-type(2)")?.getBoundingClientRect();
        const layer = [...document.documentElement.children].find((el) => el.shadowRoot);
        if (!box || !layer) return false;
        const inside = [...layer.shadowRoot.querySelectorAll(".pv-cursor:not([display])")].some((cursor) => {
          const { e, f } = cursor.getScreenCTM();
          return e >= box.left && e <= box.right && f >= box.top && f <= box.bottom;
        });
        if (!inside) return false;
        document.getAnimations().forEach((animation) => animation.pause());
        return { outline: layer.shadowRoot.querySelector(".pv-table-outline")?.getAttribute("stroke") ?? null };
      }, null, { polling: "raf", timeout: 10_000 })
      .then((handle) => handle.jsonValue(), () => null);
    check(`L: [${main}] 色面の上の主図に、描画のカーソルが出る`, !!held, JSON.stringify(held));
    const stagePixel = await pixel(page, 3, 3);
    check(`L: [${main}] 描画の途中でも、色面は見えている`, near(stagePixel, hexToRgb(SCREEN_PALETTE.light.page["viz-stage"]), 3), `実測=${stagePixel}`);
    if (main === "table") {
      check("L: 色面の上の表の外枠カーソルは、色面の補足の色で描く", held?.outline === SCREEN_PALETTE.light.stage.muted, JSON.stringify(held));
    }
    await page.screenshot({ path: path.join(shots, `stage-drawing-${main}.png`) });
    if (viewer) {
      for (let i = 0; i < 40 && (await isArmed(viewer)); i++) {
        await finishDraw(viewer);
        await page.waitForTimeout(150);
      }
      await waitDrawSettled(viewer, 5000).catch(() => {});
    }
    const left = await viewer?.evaluate(() => document.querySelectorAll("main [class*='pv-']").length);
    check(`L: [${main}] 描き終えると、描画用の印が残らない`, !!viewer && !(await isArmed(viewer)) && left === 0, `残り=${left}`);
    check(`L: [${main}] 例外が出ない`, errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }

  // ---------- M. ページ右上の「元の表示に戻す」ボタンが、主図の長い見出しに重ならない（#202） ----------
  {
    const LONG = "プロセスの優先度とスケジューリング方式の違いが、応答時間と処理効率に与える影響の全体像と対策";
    await setResult(compose(3, "flow", true).replace(/<h2>[\s\S]*?<\/h2>/, `<h2>${LONG}</h2>`));
    const { page, tabId } = await openArticle("reduce");
    await send({ type: "START", tabId });
    const viewer = await viewerOf(page);
    // 800 は縮めない画面、450 は縮小（scale < 1）が働く画面
    for (const [height, shrinks] of [[SCREEN_HEIGHT, false], [450, true]]) {
      await page.setViewportSize({ width: SCREEN_WIDTH, height });
      await viewer
        ?.waitForFunction(
          ([c, scaled, h]) => {
            const main = document.querySelector(`body > main.${c}`);
            return scaled ? /scale\(/.test(main?.style.transform ?? "") : main?.style.minHeight === `${h}px` && main.style.transform === "";
          },
          [SCREEN_CLASS, shrinks, height],
          { timeout: 3000 },
        )
        .catch(() => {});
      const button = await overlayBox(page, "close");
      const lines = (await viewer?.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector("main>section:nth-of-type(2)>h2"));
        return [...range.getClientRects()].map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
      })) ?? [];
      const covered = lines.filter((l) => button && l.right > button.left && l.left < button.right && l.bottom > button.top && l.top < button.bottom);
      check(`M: 1280×${height} で、主図の長い見出しが「元の表示に戻す」ボタンに隠れない`,
        !!button && lines.length > 0 && covered.length === 0, JSON.stringify({ button, covered }));
    }
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }
}
