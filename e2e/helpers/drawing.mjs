// viewer の CSS アニメーションを共通の時刻で止め、同じフレームのカーソル位置を調べる。
export const cursorTips = (viewer) => viewer.locator(".pv-cursor:not([display])").evaluateAll((cursors) =>
  cursors.map((cursor) => {
    const { e, f } = cursor.getScreenCTM();
    return [e, f];
  }));

export const seekDrawStep = (viewer, selector, fraction) => viewer.evaluate(async ({ selector, fraction }) => {
  const step = document.querySelector(selector)?.getAnimations().find((a) => a.animationName?.startsWith("pv-"));
  if (!step) throw new Error(`描画アニメーションが見つかりません: ${selector}`);
  const { delay, duration } = step.effect.getComputedTiming();
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = delay + duration * fraction;
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}, { selector, fraction });

// 画面の外の図表は、スクロールして画面に入るまで描き始めない（全体の期限で片付けない）。
// 描画の完了（html.pv-armed が外れる）を待つ検査では、先に文書の終わりまで少しずつスクロールして、
// すべての単位を描き始めさせ、元の位置に戻す。document の組み込みは使わない（覆い隠す検査の文書でも動くように）。
export const scrollThroughDrawing = (viewer) => viewer.evaluate(async () => {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 150));
  const start = window.scrollY;
  window.scrollTo(0, 0);
  await wait();
  for (let i = 0; i < 200; i++) {
    const before = window.scrollY;
    window.scrollBy(0, Math.max(100, window.innerHeight / 2));
    await wait();
    if (window.scrollY === before) break;
  }
  window.scrollTo(0, start);
});

export const isArmed = (viewer) => viewer.evaluate(() => document.documentElement.classList.contains("pv-armed"));

export const waitDrawSettled = (viewer, timeout = 15_000) =>
  viewer.waitForFunction(() => !document.documentElement.classList.contains("pv-armed"), null, { timeout });

// 描画アニメーションが始まった瞬間に、すべて止める（animationstart は、始まった直後の更新で届く）。
// これがないと、塗り替えを再開して（VIEWER_PLAY が届いて）から、別プロセスの viewer を調べるまでの間に、
// 700ms の pv-draw（遅延 0）だけが先に終わり、全スイート実行時の負荷で、A が間欠的に失敗した（#50 の真因）。
export const holdDrawOnStart = (viewer) =>
  viewer.evaluate(() => {
    document.addEventListener(
      "animationstart",
      () => document.getAnimations().forEach((a) => a.pause()),
      true,
    );
  });
export const finishDraw = (viewer) => viewer.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
