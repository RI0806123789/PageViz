// 通信の打ち切り（AbortController）と、種類つきのタイマー、外からの中止の信号を 1 つにまとめた部品。
// gemini.ts（応答の待ち時間が 3 種類）と models.ts（1 ページごとの待ち時間）が共有する。
//
// background 専用の JobCancelledError など、特定の実行コンテキストに依存するものは持ち込まない
// （src/shared/ は、サービスワーカー・ポップアップ・設定画面のどれからも読まれるため）。
// 利用側が、signal の状態と timedOut を見て、自分のエラーに変換する。

export interface FetchGuard<K extends string> {
  /** fetch に渡す信号。タイマーの時間切れ・外からの中止・dispose で打ち切られる。 */
  readonly signal: AbortSignal;
  /** 時間切れで打ち切られたとき、その種類。時間切れではない（まだ打ち切られていない・外からの中止）なら null。 */
  readonly timedOut: K | null;
  /** kind のタイマーを（再）開始する。同じ kind が動いていれば、止めて、ms から数え直す。 */
  setTimer(kind: K, ms: number): void;
  /** kind のタイマーを止める。動いていなければ何もしない。 */
  clearTimer(kind: K): void;
  /** すべてのタイマーと、外の信号への購読を片付け、通信を打ち切る（読み終えていれば何も起きない）。何度呼んでも安全。 */
  dispose(): void;
}

/**
 * @param external 外からの中止の信号（利用者の「中止」など）。打ち切られたら、この通信も打ち切る。
 */
export function createFetchGuard<K extends string>(external?: AbortSignal): FetchGuard<K> {
  const controller = new AbortController();
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  let timedOut: K | null = null;

  const onExternalAbort = (): void => controller.abort();
  if (external?.aborted) {
    controller.abort();
  } else {
    external?.addEventListener("abort", onExternalAbort, { once: true });
  }

  const clearTimer = (kind: K): void => {
    const timer = timers.get(kind);
    if (timer === undefined) return;
    clearTimeout(timer);
    timers.delete(kind);
  };

  return {
    signal: controller.signal,
    get timedOut(): K | null {
      return timedOut;
    },
    setTimer(kind, ms) {
      clearTimer(kind);
      timers.set(
        kind,
        setTimeout(() => {
          timers.delete(kind);
          // 最初に効いた時間切れを残す（打ち切りの後に、別のタイマーが続けて切れても、原因を取り違えない）。
          timedOut ??= kind;
          controller.abort();
        }, ms),
      );
    },
    clearTimer,
    dispose() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      external?.removeEventListener("abort", onExternalAbort);
      controller.abort();
    },
  };
}
