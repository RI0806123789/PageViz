import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARTIFACT_PALETTE, DOT_PITCH_PX, REVEAL_MS, SCREEN_CLASS, SCREEN_HEIGHT, SCREEN_MIN_SCALE, SCREEN_WIDTH, overlayGone } from "./shared.mjs";
import { finishDraw, holdDrawOnStart, isArmed, seekDrawStep, waitDrawSettled } from "./drawing.mjs";
import { hexToRgb, near } from "./pixels.mjs";
import { LOW_HEIGHT, compose } from "./screenStage.mjs";
import { overlayBox } from "./shadow.mjs";

export async function runScreenChecks({ check, send, setResult, openArticle, viewerOf, holdWipe, regionOf, shots }) {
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

    // 指定した画面の高さに合わせて、倍率と最小の高さが計算し直されるのを待つ（倍率の有無だけを待つと、前の高さの倍率に反応する）。
    // 縮めているときの最小の高さは、画面の高さ ÷ 倍率（fit.ts）。
    const waitFitted = (viewer, height) =>
      viewer?.waitForFunction(([c, h]) => {
        const style = document.querySelector(`body > main.${c}`)?.style;
        const scale = Number(/scale\(([\d.]+)\)/.exec(style?.transform ?? "")?.[1] ?? 1);
        return Math.abs(parseFloat(style?.minHeight ?? "") * scale - h) < 1;
      }, [SCREEN_CLASS, height], { timeout: 3000 }).catch(() => {});

    // (1) 低い画面でも縮めずに収まる（1280×650）→ 縮小が発動する画面（1280×450）→ 下限超過（1280×320）
    //     → 収まる画面へ復帰（1280×800）。
    // 段組みは、図が枠の高さに合わせて縮むので、縮小が要るのは、以前（1280×650）より低い画面になった。
    const [SHRINK_HEIGHT, CLAMP_HEIGHT] = [450, 320];
    await setResult(SCREEN);
    const { page, tabId, errors } = await openArticle("reduce");
    await page.setViewportSize({ width: SCREEN_WIDTH, height: LOW_HEIGHT });
    const started = await send({ type: "START", tabId });
    check("K: 1 画面の見本で START が done を返す", started.status === "done", JSON.stringify(started));
    const viewer = await viewerOf(page);
    await waitFitted(viewer, LOW_HEIGHT);
    const low = await readLayout(viewer);
    check("K: 1280×650 では、縮めずにスクロールなしで収まる", low.scale === 1 && low.scrollHeight <= low.clientHeight + 1, JSON.stringify(low));
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SHRINK_HEIGHT });
    await waitFitted(viewer, SHRINK_HEIGHT);
    const shrunk = await readLayout(viewer);
    check("K: 1280×450 では縮小（scale < 1）と絶対配置が適用される",
      shrunk.scale < 1 && shrunk.scale >= SCREEN_MIN_SCALE && shrunk.position === "absolute", JSON.stringify(shrunk));
    check("K: 縮小発動時に縦スクロール・下部余白が発生しない（scrollHeight <= clientHeight + 1）",
      shrunk.scrollHeight <= shrunk.clientHeight + 1, JSON.stringify(shrunk));

    // 下限超過（1280×320）: 倍率は下限で止まり、視覚下端まで縦スクロールできるが、縮小前の高さによる余計な下部余白は出ない
    await page.setViewportSize({ width: SCREEN_WIDTH, height: CLAMP_HEIGHT });
    await waitFitted(viewer, CLAMP_HEIGHT);
    const clamped = await readLayout(viewer);
    check("K: 下限超過時は下限倍率で縦スクロールを保ち、縮小前の高さによる余計な下部余白が出ない",
      Math.abs(clamped.scale - SCREEN_MIN_SCALE) < 0.001
        && clamped.scrollHeight > clamped.clientHeight
        && clamped.scrollHeight <= Math.ceil(clamped.mainBottom) + 2,
      JSON.stringify(clamped));

    // 収まる画面（1280×800）へ広げると、縮小と絶対配置が外れて通常フローに戻る
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
    await waitFitted(viewer, SCREEN_HEIGHT);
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
    await waitFitted(wideViewer, SHRINK_HEIGHT);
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

    // (3) 同期計測では収まるが、load 時に画面より高くなる図解（#258）。
    await setResult(`<main class="${SCREEN_CLASS}">
      <svg class="viz-fig" viewBox="0 0 100 100" style="width:100px;height:100px"></svg>
      </main><script>window.addEventListener("load", () => {
        document.querySelector("main").style.height = "112vh";
      });</script>`);
    const late = await openArticle("reduce");
    await send({ type: "START", tabId: late.tabId });
    const lateViewer = await viewerOf(late.page);
    await lateViewer.waitForFunction(() => document.querySelector("main")?.style.transform, null, { timeout: 3000 }).catch(() => {});
    const loaded = await readLayout(lateViewer);
    const pitch = await lateViewer.evaluate(() => {
      const svg = document.querySelector("svg.viz-fig");
      return parseFloat(svg.style.getPropertyValue("--viz-cell")) * svg.getBoundingClientRect().width / 100;
    });
    check("K: load で高さが増えた図解を縮めて画面に収める",
      loaded.scale < 1 && loaded.scrollHeight <= loaded.clientHeight + 1, JSON.stringify(loaded));
    check("K: load 後の縮小に合わせて網点の間隔を戻す", Math.abs(pitch - DOT_PITCH_PX) < 0.01, String(pitch));
    await send({ type: "RESTORE", tabId: late.tabId });
    await late.page.close();
  }

  // ---------- L. 1 画面の描画アニメーション（#202・#206）: 主図の上にカーソルが出て、描き終えると、罫線・矢じりを含む完成形になる ----------
  for (const main of ["flow", "table"]) {
    await setResult(compose(3, main, true));
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS);
    const viewer = await viewerOf(page);
    await holdDrawOnStart(viewer);
    await wipe.resume();
    const target = main === "flow" ? ".viz-arrow" : "table";
    const selector = `main>section:nth-of-type(2) ${target}`;
    await viewer.waitForSelector(`${selector}.pv-on`, { state: "attached", timeout: 10_000 });
    await seekDrawStep(viewer, selector, 0.5);
    const held = await viewer.evaluate(() => {
      const box = document.querySelector("main>section:nth-of-type(2)").getBoundingClientRect();
      const layer = [...document.documentElement.children].find((el) => el.shadowRoot);
      if (!layer) return null;
      const inside = [...layer.shadowRoot.querySelectorAll(".pv-cursor:not([display])")].some((cursor) => {
        const { e, f } = cursor.getScreenCTM();
        return e >= box.left && e <= box.right && f >= box.top && f <= box.bottom;
      });
      if (!inside) return null;
      return { outline: layer.shadowRoot.querySelector(".pv-table-outline")?.getAttribute("stroke") ?? null };
    });
    check(`L: [${main}] 主図に、描画のカーソルが出る`, !!held, JSON.stringify(held));
    const palette = ARTIFACT_PALETTE.light;
    if (main === "table") {
      check("L: 表の外枠カーソルは、補足の色で描く", held?.outline === palette.muted, JSON.stringify(held));
    }
    await page.screenshot({ path: path.join(shots, `stage-drawing-${main}.png`) });
    for (let i = 0; i < 40 && (await isArmed(viewer)); i++) {
      await finishDraw(viewer);
      await page.waitForTimeout(150);
    }
    await waitDrawSettled(viewer, 5000);
    const left = await viewer.evaluate(() => document.querySelectorAll("[class*='pv-']").length);
    const cursors = await viewer.locator(".pv-cursor").count();
    check(`L: [${main}] 描き終えると、描画用の印が残らない`, left === 0 && cursors === 0, `残り=${left} カーソル=${cursors}`);
    const card = await viewer?.evaluate(() => {
      const { left, top } = document.querySelector("main>section:nth-of-type(3)").getBoundingClientRect();
      return { x: Math.round(left) + 100, y: Math.round(top) };
    });
    const rule = card ? await regionOf(await page.screenshot(), { x: card.x, y: card.y - 2, width: 1, height: 6 }) : [];
    check(`L: [${main}] 描き終えると、下の区画の上端の罫線が見える`, rule.some((px) => near(px, hexToRgb(palette.text), 40)), JSON.stringify(rule));
    if (main === "flow") {
      // 網点の矢印の矢じりが、描いた後に欠けない（#206。Chromium は、矢じりが戻っても、マスクの範囲を計算し直さない）。
      // 矢じりの根元のうち、線の太さより外側の所を読む。
      const barb = await viewer?.evaluate(() => {
        const arrow = document.querySelector(".viz-arrow:not(.viz-dash):not(.viz-accent)");
        const end = arrow.getPointAtLength(arrow.getTotalLength());
        const { a, d, e, f } = arrow.getScreenCTM();
        return { x: Math.round((end.x - 9) * a + e), y: Math.round((end.y - 9) * d + f), width: Math.round(6 * a), height: Math.round(4 * d) };
      });
      const pixels = barb ? await regionOf(await page.screenshot(), barb) : [];
      check("L: 描き終えても、網点の矢印の矢じりが欠けない", pixels.some((px) => near(px, hexToRgb(palette.text), 90)), JSON.stringify({ barb, 最も濃い画素: Math.min(...pixels.map((px) => px[0])) }));
    }
    check(`L: [${main}] 例外が出ない`, errors.length === 0, errors.join(" / "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await wipe.detach();
    await page.close();
  }

  // ---------- M. ページ右上の注意書きとボタンが、主図の長い見出しに重ならない（#202、#288） ----------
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
      const controls = await overlayBox(page, "controls");
      const lines = (await viewer?.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector("main>section:nth-of-type(2)>h2"));
        return [...range.getClientRects()].map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
      })) ?? [];
      const covered = lines.filter((l) => controls && l.right > controls.left && l.left < controls.right && l.bottom > controls.top && l.top < controls.bottom);
      check(`M: 1280×${height} で、主図の長い見出しが AI の注意書きやボタンに隠れない`,
        !!controls && lines.length > 0 && covered.length === 0, JSON.stringify({ controls, covered }));
    }
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }
}
