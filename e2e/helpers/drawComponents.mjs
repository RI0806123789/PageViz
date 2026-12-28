import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { REVEAL_MS, overlayGone } from "./shared.mjs";
import { near } from "./pixels.mjs";
import { finishDraw, holdDrawOnStart, isArmed, waitDrawSettled } from "./drawing.mjs";

export async function runComponentsChecks({ context, check, send, setResult, pixel, openArticle, viewerOf, holdWipe, WHITE, BLUE }) {
  // ---------- F. 見本の図解（#16 の部品: 数値タイル・ガント図・記号つきの表・判断の菱形・点線）----------
  // e2e/fixtures/sample-artifact.html は、プロンプトの指示に従って手で書いた見本（実際の Gemini の出力ではない）。
  {
    const SAMPLE = fs.readFileSync(fileURLToPath(new URL("../fixtures/sample-artifact.html", import.meta.url)), "utf8");
    await setResult(SAMPLE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const result = await send({ type: "START", tabId });
    check("F: 見本の図解で、START が done を返す", result.status === "done", JSON.stringify(result));
    const viewer = await viewerOf(page);
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 8000 }).catch(() => {});
    // 値が 0 の棒（高さ 0）は、伸ばす長さがないため、棒として扱わない（drawPlan.ts の仕様）。
    const bars = await viewer.evaluate(() => {
      const rects = [...document.querySelectorAll("svg[aria-label='待ち時間の棒グラフ'] rect")];
      return { growing: rects.filter((r) => r.classList.contains("pv-grow-y")).length, withHeight: rects.filter((r) => r.getBBox().height > 0).length };
    });
    check("F: 棒グラフの、高さのある 4 本は、基線から伸びる棒として描く", bars.growing === 4 && bars.withHeight === 4, JSON.stringify(bars));
    // 画面の外の単位も描かれるよう、下へ送りながら、描画を終わらせる。
    for (let i = 0; i < 40 && (await isArmed(viewer)); i++) {
      await viewer.evaluate((step) => window.scrollTo(0, step * 400), i);
      await page.waitForTimeout(150);
      await finishDraw(viewer);
    }
    const after = await viewer.evaluate(() => ({
      armed: document.documentElement.classList.contains("pv-armed"),
      leftover: document.querySelectorAll("[class*='pv-']").length,
      hidden: [...document.querySelectorAll("svg *, table, tr, p, h1, h2, li, .viz-tile, .viz-pros, .viz-cons")].filter(
        (el) => getComputedStyle(el).opacity === "0",
      ).length,
      dash: getComputedStyle(document.querySelector(".viz-dash")).strokeDasharray,
    }));
    check("F: すべて描き終えたら、隠れた状態・描画用のクラスが残らない", !after.armed && after.leftover === 0, JSON.stringify(after));
    check("F: 描画の後、見えない要素が残らない", after.hidden === 0, `opacity 0 の要素=${after.hidden}`);
    check("F: 部品集の点線（ガント図の待ち時間・補助の矢印）が、描画の後に元へ戻る", /5px, 4px/.test(after.dash), `stroke-dasharray=${after.dash}`);
    check("F: ページにエラーがない", errors.length === 0, errors.join(" / "));

    // 部品集（#16 段階 2。src/viewer/kit.ts）: 見本は <style> を持たず、クラスだけで描かれる。
    const kit = await viewer.evaluate(() => {
      const style = (sel, pseudo) => getComputedStyle(document.querySelector(sel), pseudo);
      // 数値タイルの中のアイコンは、出さない（#206）
      const icons = [...document.querySelectorAll(".viz-icon")].filter((el) => !el.closest(".viz-tile"));
      const fig = document.querySelector("svg.viz-fig");
      return {
        injected: document.querySelectorAll("head > style#viz-kit").length,
        bodyFont: style("body").fontSize,
        tdFont: style("td").fontSize,
        h2Bar: style("h2").borderLeftWidth,
        icons: icons.length,
        tileIcons: [...document.querySelectorAll(".viz-tile .viz-icon")].map((el) => getComputedStyle(el).display),
        // バッジ（inline-flex）の中のアイコンは、flex の子なので display が block になる
        iconsShown: icons.filter((el) => {
          const s = getComputedStyle(el);
          return s.display !== "none" && (s.maskImage || s.webkitMaskImage).startsWith('url("data:image/svg+xml');
        }).length,
        step: style(".viz-steps > li", "::before").content,
        rating: style(".viz-rating", "::before").width,
        pros: style(".viz-pros li", "::before").content,
        cons: style(".viz-cons li", "::before").content,
        figWidth: Math.round(fig.getBoundingClientRect().width),
        label: style("svg.viz-fig .viz-label").fontSize,
        labelScreen: Math.round(parseFloat(style("svg.viz-fig .viz-label").fontSize) * document.querySelector("svg.viz-fig .viz-label").getScreenCTM().a),
      };
    });
    check("F: 部品集を <head> に 1 回だけ入れる", kit.injected === 1, JSON.stringify(kit));
    check("F: 本文は 16px で、表と同じ（拡張機能ページの既定 75% に負けない）", kit.bodyFont === "16px" && kit.tdFont === "16px", `${kit.bodyFont} / ${kit.tdFont}`);
    check("F: 節の見出しに、縦線（4px）が付く", kit.h2Bar === "4px", kit.h2Bar);
    check("F: アイコンが、すべてマスクの SVG で表示される", kit.icons > 0 && kit.iconsShown === kit.icons, `${kit.iconsShown}/${kit.icons}`);
    check("F: 数値タイルの中のアイコンは出さない（#206）", kit.tileIcons.length > 0 && kit.tileIcons.every((d) => d === "none"), kit.tileIcons.join(","));
    check("F: 手順に、番号（カウンター）が付く", /counter\(viz-step\)/.test(kit.step), kit.step);
    check("F: 評価の点（--v:2）が、2 個分だけ塗られる", kit.rating === "28px", kit.rating);
    check("F: 長所・短所に、✓・✕ の記号が付く（色だけで区別しない）", kit.pros === '"✓"' && kit.cons === '"✕"', `${kit.pros} / ${kit.cons}`);
    check("F: 図は 720px（viewBox 720 を 1:1）で、ラベルは画面上でも 15px", kit.figWidth === 720 && kit.label === "15px" && kit.labelScreen === 15, `${kit.figWidth}px / ${kit.label} / ${kit.labelScreen}px`);
    await send({ type: "RESTORE", tabId });
    await page.close();
  }

  // ---------- G. ドーナツグラフ・インライン破線・表の背景・.viz-steps の待機隠しと、#アンカー のページ内スクロール ----------
  {
    // 上半分（y=100, r=60 → 上端 (200,40) は塗られ、下端 (200,160) は円周の半分だけなので塗られない）のドーナツ円弧と、
    // 3 番目に出るインライン破線（x=60 が線の中央になるよう x=14 から開始）、表の背景、.viz-steps、およびページ内 #anchor リンク。
    const DONUT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;background:#fff}main{max-width:none;padding:0}section{margin:0}
    </style></head><body><main>
      <section>
        <svg id="donut" width="400" height="220" viewBox="0 0 400 220">
          <rect x="20" y="20" width="40" height="40" fill="#0b3d91"/>
          <circle id="arc" cx="200" cy="100" r="60" fill="none" stroke="#0b3d91" stroke-width="24"
            stroke-dasharray="188 377" transform="rotate(-180 200 100)"/>
          <line id="delayed-dash" x1="14" y1="200" x2="380" y2="200" stroke="#0b3d91" stroke-width="10" style="stroke-dasharray: 8 6"/>
        </svg>
        <table id="tbl"><tr><td>セル1</td><td>セル2</td></tr></table>
        <ol class="viz-steps" id="steps"><li><b>手順見出し</b>手順の説明文です</li></ol>
        <p><a id="jump" href="#bottom-sec">下へ移動</a></p>
        <div style="height:1800px"></div>
        <h2 id="bottom-sec">末尾の節</h2>
      </section>
    </main></body></html>`;

    await setResult(DONUT_PAGE);
    const { page, tabId, errors } = await openArticle("no-preference");
    const wipe = await holdWipe(page);
    await send({ type: "START", tabId });
    await wipe.pause();
    await wipe.seek(REVEAL_MS); // 塗り替え完了・VIEWER_PLAY 合図の前（白いキャンバス待機段階）
    const viewer = await viewerOf(page);

    const tableBox = await viewer.evaluate(() => {
      const r = document.getElementById("tbl").getBoundingClientRect();
      return { x: Math.round(r.x + 20), y: Math.round(r.y + r.height / 2) };
    });
    const stepBox = await viewer.evaluate(() => {
      const r = document.querySelector("#steps > li").getBoundingClientRect();
      return { badgeX: Math.round(r.x + 16), badgeY: Math.round(r.y + 16), textX: Math.round(r.x + 70), textY: Math.round(r.y + r.height - 10) };
    });
    check("G: 白いキャンバス段階: 表が露出しない",
      near(await pixel(page, tableBox.x, tableBox.y), WHITE, 3), `表=${await pixel(page, tableBox.x, tableBox.y)}`);
    check("G: 白いキャンバス段階: .viz-steps の番号丸も説明文も露出しない",
      near(await pixel(page, stepBox.badgeX, stepBox.badgeY), WHITE, 3) && near(await pixel(page, stepBox.textX, stepBox.textY), WHITE, 3),
      `丸=${await pixel(page, stepBox.badgeX, stepBox.badgeY)} 文=${await pixel(page, stepBox.textX, stepBox.textY)}`);

    // 合図を送って描画を開始し、1 つ目の要素（rect）の途中・3 つ目のインライン破線の開始遅延待ち中（t = 50ms）で止める
    await holdDrawOnStart(viewer);
    await wipe.resume();
    await viewer.waitForFunction(() => document.querySelector(".pv-on") !== null, null, { timeout: 5000 });
    const arcKind = await viewer.evaluate(() => {
      const all = document.getAnimations();
      all.forEach((a) => {
        a.pause();
        a.currentTime = 50; // 3 番目の要素（delayed-dash）はまだ遅延待ち中
      });
      const arc = document.getElementById("arc");
      return { sweep: arc.classList.contains("pv-sweep"), draw: arc.classList.contains("pv-draw") };
    });
    await page.waitForTimeout(150);
    check("G: ドーナツグラフの部分円弧は左から現れる", arcKind.sweep && !arcKind.draw, JSON.stringify(arcKind));
    check("G: 開始遅延待ち中のインライン破線はフライング表示されない",
      near(await pixel(page, 60, 200), WHITE, 3), `破線=${await pixel(page, 60, 200)}`);

    // ドーナツ円弧のアニメーション途中（delay + duration * 0.7）でも、空いている下側（200, 160）が 100% 円で塗られない
    await viewer.evaluate(() => {
      for (const a of document.getAnimations()) {
        const t = a.effect.getComputedTiming();
        a.currentTime = Number(t.delay) + Number(t.duration) * 0.7;
      }
    });
    await page.waitForTimeout(150);
    const arcTop = await pixel(page, 200, 40);
    check("G: アニメーション中にドーナツの上側が青く描かれる", near(arcTop, BLUE, 3), `上端=${arcTop}`);
    check("G: アニメーション中もドーナツの空隙側が 100% 円まで伸びて塗られない",
      near(await pixel(page, 200, 160), WHITE, 3), `下端=${await pixel(page, 200, 160)}`);

    await finishDraw(viewer);
    await waitDrawSettled(viewer, 5000).catch(() => {});
    const dash = await pixel(page, 60, 200);
    check("G: 描画後にインライン破線が青く描かれる", near(dash, BLUE, 3), `破線=${dash}`);

    // ページ内 #アンカー リンクのクリック: 新しい空タブが開かず、viewer 内で対象位置へスクロールする
    const pagesBefore = context.pages().length;
    await viewer.click("#jump");
    await page.waitForTimeout(300);
    const scrollY = await viewer.evaluate(() => window.scrollY);
    check("G: #anchor リンク押下で新しい空タブが開かず、同一文書内でスクロールする",
      context.pages().length === pagesBefore && scrollY > 500 && errors.length === 0,
      `pages=${context.pages().length}/${pagesBefore}, scrollY=${scrollY}`);

    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await wipe.detach();
    await page.close();
  }
}
