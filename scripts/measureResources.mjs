// 計測（measure.mjs）が使う資源（ブラウザ・サーバー・作業用のコピーとプロファイル）の、後片付け（#23・#268）。
// プロファイルには API キーを保存するので、終わり・例外・中断（Ctrl+C・SIGTERM）のどれでも消す。
// Chromium にも、ファイルにも、直接は触れない（measureResources.test.mjs が確かめる）。

/** 中断として扱うシグナルと、そのときの終了コード（128 + シグナルの番号）。 */
const INTERRUPTS = [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]];

/**
 * 資源の入れ物を作り、中断（シグナル）でも後片付けをしてから終わるようにする。
 * 呼び出し側は、資源を作ったら、すぐに held へ入れる（起動の途中で中断されても、片付けられるように、
 * 起動は、終わるのを待つ前の Promise を入れる）。通常の終わりと例外では、finally で cleanup を呼ぶ。
 * @param {{ onInterrupted: () => void }} options
 *   onInterrupted: 中断のときに、後片付けの後、終了する前に呼ぶ（終えた分の結果の保存に使う）
 */
export function holdMeasureResources({ onInterrupted }) {
  const held = {
    /** @type {{ close: () => Promise<void> } | null} */
    server: null,
    /** @type {Promise<{ context: import("playwright").BrowserContext, sw: any, id: string }> | null} */
    launching: null,
    /** @type {{ dir: string, cleanup: () => void } | null} */
    workspace: null,
  };
  let closing;
  // 中断時は進行中の計測を止める。起動中なら起動を待ち、finally と同じ終了処理を共有する。
  function closeBrowser() {
    if (!held.launching) return;
    closing ??= held.launching.then(({ context }) => context.close()).catch(() => {});
    return closing;
  }

  let interrupted = 0;
  const handlers = new Map();
  for (const [signal, code] of INTERRUPTS) {
    const interrupt = () => {
      if (interrupted) return;
      interrupted = code;
      console.error(`\n中断しました（${signal}）。作業用のプロファイルを消して、終了します。`);
      void closeBrowser();
    };
    handlers.set(signal, interrupt);
    process.on(signal, interrupt);
  }

  // 資源を作る途中の中断でも、呼び出し側が held に格納してから片付ける。
  async function finish() {
    try {
      await closeBrowser();
      await held.server?.close().catch(() => {});
      held.workspace?.cleanup();
      if (interrupted) {
        try {
          onInterrupted();
        } catch {
          // 結果の保存に失敗しても中断の終了コードを保つ。
        }
        process.exitCode = interrupted;
      }
    } finally {
      for (const [signal, handler] of handlers) process.off(signal, handler);
    }
  }
  let cleaning;
  const cleanup = () => (cleaning ??= finish());
  return { held, cleanup, isInterrupted: () => interrupted !== 0 };
}
