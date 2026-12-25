// E2E: 「上から下へ塗り替える」切り替えアニメーションの検証。
// 事前に: npm run build && npx playwright install chromium
// 実時間に頼らず、CDP の Animation ドメインで時刻を固定してから、画面のピクセルの色を調べる。
//   元のページ = 橙（#ffe4b5）、AI の結果 = 濃い青（#0b3d91）
import path from "node:path";
import { CONCEAL_MS, DESKTOP_LAUNCH, REVEAL_MS, hasOverlay, mockGemini, openSender, overlayGone, seedStorage, serveHtml, tabIdOf, tallArticle } from "./helpers/shared.mjs";
import { createPixelReader, near } from "./helpers/pixels.mjs";
import { runSuite } from "./helpers/suite.mjs";

const ORIGINAL = [255, 228, 181];
const ARTIFACT = [11, 61, 145];

const ARTICLE = tallArticle();
const MOCK_HTML = `<!doctype html><html><head><style>html,body{margin:0;height:100%;background:#0b3d91;color:#fff}</style></head><body><h1>結果</h1></body></html>`;

await runSuite("anim", { serve: serveHtml(ARTICLE), launch: DESKTOP_LAUNCH }, async ({ context, sw, id, check, url, origin, shots }) => {
  await seedStorage(sw);
  await mockGemini(sw, MOCK_HTML);

  const { send } = await openSender(context, id);

  // 指定位置の画素の色を取り出す（スクリーンショットを別ページの canvas で読む）
  const { pixel } = await createPixelReader(context);

  const openArticle = async (reducedMotion) => {
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion });
    await page.goto(url("/"));
    const tabId = await tabIdOf(sw, `${origin}/*`);
    await page.bringToFront();
    return { page, tabId };
  };

  // ---------- A. アニメーションあり ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    const ids = [];
    cdp.on("Animation.animationStarted", (e) => ids.push(e.animation.id));

    const result = await send({ type: "START", tabId });
    check("START が done を返す", result.status === "done", JSON.stringify(result));
    for (let i = 0; i < 40 && ids.length < 2; i++) await page.waitForTimeout(50);
    check("2 つのアニメーション（結果の表示と筆）が始まる", ids.length === 2, `検出数: ${ids.length}`);

    await cdp.send("Animation.setPaused", { animations: ids, paused: true });
    const at = async (ms) => {
      await cdp.send("Animation.seekAnimations", { animations: ids, currentTime: ms });
      await page.waitForTimeout(150);
    };
    const top = (p) => pixel(p, 640, 100); // 上寄り
    const bottom = (p) => pixel(p, 640, 700); // 下寄り

    await at(0);
    check("開始直後: 元のページがそのまま見える（白い画面が先にかぶさらない）",
      near(await top(page), ORIGINAL) && near(await bottom(page), ORIGINAL),
      `上=${await top(page)} 下=${await bottom(page)}`);

    await at(REVEAL_MS * 0.5);
    const midTop = await top(page);
    const midBottom = await bottom(page);
    check("途中: 上は結果、下はまだ元のページ（上から下へ塗り替わっている）",
      near(midTop, ARTIFACT) && near(midBottom, ORIGINAL), `上=${midTop} 下=${midBottom}`);
    await page.screenshot({ path: path.join(shots, "anim-mid.png") });

    await at(REVEAL_MS * 0.25);
    const earlyMid = await pixel(page, 640, 400);
    check("序盤: 画面の中ほどはまだ元のページ（下へ進むほど後で塗り替わる）", near(earlyMid, ORIGINAL), `中央=${earlyMid}`);

    await at(REVEAL_MS);
    await page.waitForTimeout(300);
    check("完了: 上下とも結果になる", near(await top(page), ARTIFACT) && near(await bottom(page), ARTIFACT),
      `上=${await top(page)} 下=${await bottom(page)}`);
    check("完了後もオーバーレイは残っている", await hasOverlay(page));

    // ---- 解除: 表示の逆向き（結果を下から上へ引き戻し、元のページが下から現れる）----
    ids.length = 0;
    await send({ type: "RESTORE", tabId });
    for (let i = 0; i < 40 && ids.length < 2; i++) await page.waitForTimeout(50);
    check("解除で 2 つのアニメーション（引き戻しと筆）が始まる", ids.length === 2, `検出数: ${ids.length}`);

    await cdp.send("Animation.setPaused", { animations: ids, paused: true });
    await at(0);
    check("解除の開始直後: 全面が結果のまま", near(await top(page), ARTIFACT) && near(await bottom(page), ARTIFACT),
      `上=${await top(page)} 下=${await bottom(page)}`);

    await at(CONCEAL_MS * 0.5);
    const closeTop = await top(page);
    const closeBottom = await bottom(page);
    check("解除の途中: 上はまだ結果、下は元のページが現れている（下から上へ引き戻される）",
      near(closeTop, ARTIFACT) && near(closeBottom, ORIGINAL), `上=${closeTop} 下=${closeBottom}`);
    await page.screenshot({ path: path.join(shots, "anim-conceal-mid.png") });

    await at(CONCEAL_MS * 0.25);
    const closeEarly = await pixel(page, 640, 400);
    check("解除の序盤: 画面の中ほどはまだ結果（上ほど長く残る）", near(closeEarly, ARTIFACT), `中央=${closeEarly}`);

    // 終わる直前まで進めてから再生を再開し、最後に取り除かれることを確かめる
    await at(CONCEAL_MS - 60);
    await cdp.send("Animation.setPaused", { animations: ids, paused: false });
    const gone = await overlayGone(page, 3000);
    check("解除の完了: オーバーレイが取り除かれる", gone);
    check("解除の完了: 元のページに戻る", near(await top(page), ORIGINAL) && near(await bottom(page), ORIGINAL),
      `上=${await top(page)} 下=${await bottom(page)}`);
    check("解除の完了: スクロール固定が解除される", (await page.evaluate(() => document.documentElement.style.overflow)) === "");
    await page.close();
  }

  // ---------- B. 「視覚効果を減らす」設定 ----------
  {
    const { page, tabId } = await openArticle("reduce");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let started = 0;
    cdp.on("Animation.animationStarted", () => (started += 1));

    await send({ type: "START", tabId });
    await page.waitForTimeout(400);
    check("視覚効果を減らす設定: アニメーションを使わない", started === 0, `検出数: ${started}`);
    check("視覚効果を減らす設定: すぐ全面に結果が出る",
      near(await pixel(page, 640, 100), ARTIFACT) && near(await pixel(page, 640, 700), ARTIFACT));
    await page.close();
  }

  // ---------- C. 表示アニメーションの途中で「元の表示に戻す」 ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let started = 0;
    cdp.on("Animation.animationStarted", () => (started += 1));

    await send({ type: "START", tabId });
    await page.waitForTimeout(500); // 表示アニメーションの途中（1400ms のうち 500ms）
    const before = started;
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(300);
    check("途中の解除は、新しいアニメーションを作らず、その位置から逆再生する", before === 2 && started === before, `開始済み: ${before} 件、新規: ${started - before} 件`);

    const gone = await overlayGone(page, REVEAL_MS + 1000);
    check("途中で解除しても、最後に取り除かれる（残骸が出ない）", gone);
    check("途中で解除しても、元のページに戻る", near(await pixel(page, 640, 400), ORIGINAL) && near(await pixel(page, 640, 100), ORIGINAL));
    check("途中で解除しても、スクロール固定が解除される", (await page.evaluate(() => document.documentElement.style.overflow)) === "");
    await page.close();
  }

  // ---------- D. 「視覚効果を減らす」設定での解除 ----------
  {
    const { page, tabId } = await openArticle("reduce");
    await send({ type: "START", tabId });
    await page.waitForTimeout(300);
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(150);
    check("視覚効果を減らす設定: 解除もすぐに元のページへ戻る",
      !(await hasOverlay(page)) && near(await pixel(page, 640, 400), ORIGINAL));
    await page.close();
  }

  // ---------- E. 解除の途中で、もう一度「ページを図解する」 ----------
  {
    const { page, tabId } = await openArticle("no-preference");
    await send({ type: "START", tabId });
    await page.waitForTimeout(REVEAL_MS + 200);
    await send({ type: "RESTORE", tabId });
    await page.waitForTimeout(250); // 解除アニメーションの途中
    const again = await send({ type: "START", tabId });
    check("解除の途中で再実行しても done になる", again.status === "done", JSON.stringify(again));
    await page.waitForTimeout(REVEAL_MS + 500);
    const hosts = await page.evaluate(() => document.querySelectorAll("#pageviz-root").length);
    check("解除の途中で再実行しても、オーバーレイは 1 つだけ（二重に残らない）", hosts === 1, `個数: ${hosts}`);
    check("再実行の結果が全面に表示される", near(await pixel(page, 640, 100), ARTIFACT) && near(await pixel(page, 640, 700), ARTIFACT));
    await send({ type: "RESTORE", tabId });
    await overlayGone(page, 3000);
    await page.close();
  }
});
