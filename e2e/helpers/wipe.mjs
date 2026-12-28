// 塗り替えと筆の 2 つが始まり次第、START / RESTORE の応答を待たずに止める（#50、#234）。
export function holdWipe(page, cdp) {
  const ids = [];
  let started = 0;
  let paused;
  const onStart = ({ animation }) => {
    started++;
    if (started > 2) return;
    ids.push(animation.id);
    if (ids.length !== 2) return;
    paused = cdp.send("Animation.setPaused", { animations: ids, paused: true });
    // 応答待ちの間に失敗しても未処理にせず、pause で呼び出し元へ伝える。
    void paused.catch(() => {});
  };
  cdp.on("Animation.animationStarted", onStart);

  return {
    pause: async () => {
      try {
        for (let i = 0; i < 40 && !paused; i++) await page.waitForTimeout(50);
        if (!paused) throw new Error(`塗り替えの開始待ちがタイムアウト（検出数: ${ids.length}）`);
        await paused;
        return started;
      } finally {
        cdp.off("Animation.animationStarted", onStart);
      }
    },
    seek: async (ms) => {
      await cdp.send("Animation.seekAnimations", { animations: ids, currentTime: ms });
      await page.waitForTimeout(150);
    },
    resume: () => cdp.send("Animation.setPaused", { animations: ids, paused: false }),
  };
}
