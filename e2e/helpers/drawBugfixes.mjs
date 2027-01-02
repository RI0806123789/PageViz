// E2E: 表示に関する不具合の回帰検査（draw.mjs から使う）。N: 高さを広げた後の描画（#324）、O: 長い題名の重なり（#325）、
// P: 表示中のフォーカス（#314）。
import { SCREEN_CLASS, SCREEN_HEIGHT, SCREEN_WIDTH, overlayGone } from "./shared.mjs";
import { compose } from "./screenStage.mjs";

const TALL = `<div style="height:475px">導入</div>
<svg width="700" height="1800" viewBox="0 0 700 1800">
  <rect id="test" x="25" y="10" width="360" height="280" fill="red"/>
  <text x="10" y="20">得点の推移</text>
  <rect x="15" y="900" width="150" height="150"/>
</svg>`;

export async function runBugfixChecks({ check, send, setResult, openArticle, viewerOf }) {
  // ---------- N. 高さだけを広げて描画の開始条件を満たしたら、スクロールしなくても描き始める（#324） ----------
  {
    await setResult(TALL);
    const { page, tabId } = await openArticle("no-preference");
    await page.setViewportSize({ width: 1100, height: 500 });
    await send({ type: "START", tabId });
    const viewer = await viewerOf(page);
    await page.waitForTimeout(2500); // 塗り替えと描画の合図が終わるまで
    const waiting = () => viewer.evaluate(() => {
      const rect = document.getElementById("test");
      return rect.classList.contains("pv-sweep") && !rect.classList.contains("pv-on");
    });
    check("N: 下端に少しだけ見えている図は、描画を待っている", !!viewer && (await waiting()));
    await page.setViewportSize({ width: 1100, height: 850 });
    const started = await viewer
      ?.waitForFunction(() => {
        const rect = document.getElementById("test");
        return !rect.classList.contains("pv-sweep") || rect.classList.contains("pv-on");
      }, null, { timeout: 3000 })
      .then(() => true, () => false);
    check("N: 高さを広げると、スクロールしなくても描画が始まる", started === true);
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }

  // ---------- O. 空白も wbr もない長い英単語の題名が、隣の見出しに重ならない（#325） ----------
  {
    await setResult(compose(2, "flow", false).replace(/<h1>[\s\S]*?<\/h1>/, "<h1>Internationalization</h1>"));
    const { page, tabId } = await openArticle("reduce");
    await page.setViewportSize({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
    await send({ type: "START", tabId });
    const viewer = await viewerOf(page);
    await viewer?.waitForFunction((c) => !!document.querySelector(`body > main.${c}`)?.style.minHeight, SCREEN_CLASS, { timeout: 3000 }).catch(() => {});
    const found = await viewer?.evaluate(() => {
      const rectsOf = (selector) => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(selector));
        return [...range.getClientRects()].map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
      };
      return { title: rectsOf("main>section:nth-of-type(1)>h1"), heading: rectsOf("main>section:nth-of-type(2)>h2") };
    });
    const overlaps = (found?.title ?? []).some((a) => found.heading.some((b) =>
      Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)));
    check("O: 長い英単語の題名と、隣の見出しの文字が重ならない",
      !!found && found.title.length > 0 && found.heading.length > 0 && !overlaps, JSON.stringify(found));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }

  // ---------- P. 表示中は、覆われた記事のリンクへフォーカスが移らず、閉じたら元の要素へ戻る（#314） ----------
  for (const motion of ["no-preference", "reduce"]) {
    await setResult("<main><section><h1>題</h1><p>本文</p></section></main>");
    const { page, tabId } = await openArticle(motion);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("afterbegin", ["first", "second", "third"].map((id) => `<a href="#${id}" id="${id}">${id}</a> `).join(""));
      document.getElementById("first").focus();
      window.scrollTo(0, 300);
    });
    const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
    const movedToOverlay = () => page
      .waitForFunction(() => document.activeElement?.id === "pageviz-root", null, { timeout: 5000 })
      .then(() => true, () => false);

    await send({ type: "START", tabId });
    check(`P(${motion}): 表示が終わったら、フォーカスがオーバーレイに移る`, await movedToOverlay(), await active());
    // 最初は閉じるボタンにあるので、Enter で閉じて、元の要素に戻る
    await page.keyboard.press("Enter");
    check(`P(${motion}): 閉じるボタンにフォーカスがあり、Enter で閉じられる`, await overlayGone(page, 5000));
    const restored = await page.evaluate(() => ({ id: document.activeElement?.id, y: window.scrollY }));
    check(`P(${motion}): 閉じたら、元の要素へ戻し、スクロール位置は変えない`, restored.id === "first" && restored.y === 300, JSON.stringify(restored));

    await send({ type: "START", tabId });
    await movedToOverlay();
    const visited = [];
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press(key);
        await page.waitForTimeout(50);
        visited.push(await active());
      }
    }
    check(`P(${motion}): Tab と Shift+Tab で、覆われた記事のリンクに移らない`,
      !visited.some((id) => ["first", "second", "third"].includes(id)), visited.join(" "));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 5000);
    await page.close();
  }
}
