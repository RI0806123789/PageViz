// viewer の CSS アニメーションを共通の時刻で止め、同じフレームのカーソル位置を調べる。
export const cursorTips = (viewer) => viewer.locator(".pv-cursor:not([display])").evaluateAll((cursors) =>
  cursors.map((cursor) => {
    const { e, f } = cursor.getScreenCTM();
    return [e, f];
  }));

export const seekDrawStep = (viewer, selector, fraction) => viewer.evaluate(async ({ selector, fraction }) => {
  const step = document.querySelector(selector)?.getAnimations().find((a) => a.animationName?.startsWith("pv-"));
  if (!step) return false;
  const { delay, duration } = step.effect.getComputedTiming();
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = delay + duration * fraction;
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return true;
}, { selector, fraction });
