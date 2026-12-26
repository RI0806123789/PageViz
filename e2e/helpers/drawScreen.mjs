import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { SCREEN_CLASS, SCREEN_HEIGHT, SCREEN_MIN_SCALE, SCREEN_WIDTH, overlayGone } from "./shared.mjs";

export async function runScreenChecks({ check, send, setResult, openArticle, viewerOf }) {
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

    // (1) 縮小が発動する画面（1280×650）→ 下限超過（1280×450）→ 収まる画面へ復帰（1280×800）
    await setResult(SCREEN);
    const { page, tabId, errors } = await openArticle("reduce");
    await page.setViewportSize({ width: SCREEN_WIDTH, height: 650 });
    const started = await send({ type: "START", tabId });
    check("K: 1 画面の見本で START が done を返す", started.status === "done", JSON.stringify(started));
    const viewer = await viewerOf(page);
    await viewer
      ?.waitForFunction((c) => /scale\(/.test(document.querySelector(`body > main.${c}`)?.style.transform ?? ""), SCREEN_CLASS, { timeout: 3000 })
      .catch(() => {});
    const shrunk = await readLayout(viewer);
    check("K: 1280×650 では縮小（scale < 1）と絶対配置が適用される",
      shrunk.scale < 1 && shrunk.scale >= SCREEN_MIN_SCALE && shrunk.position === "absolute", JSON.stringify(shrunk));
    check("K: 縮小発動時に縦スクロール・下部余白が発生しない（scrollHeight <= clientHeight + 1）",
      shrunk.scrollHeight <= shrunk.clientHeight + 1, JSON.stringify(shrunk));

    // 下限超過（1280×450）: 倍率は下限で止まり、視覚下端まで縦スクロールできるが、縮小前の高さによる余計な下部余白は出ない
    await page.setViewportSize({ width: SCREEN_WIDTH, height: 450 });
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
    await wide.page.setViewportSize({ width: SCREEN_WIDTH, height: 650 });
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
}
