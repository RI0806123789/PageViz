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
  let cleaning = null;
  // 後片付け（何度呼んでも、1 回だけ）。ブラウザ・サーバー・作業用のコピーとプロファイル（API キーを含む）を消す。
  // 計測の結果（保存先のフォルダ）は、消さない。起動の途中なら、起動が終わるのを待ってから閉じる（Windows では、動いている
  // Chromium が、プロファイルのファイルを掴んだままで、消せない）。
  const cleanup = () => {
    cleaning ??= (async () => {
      const launched = await held.launching?.catch(() => null);
      await launched?.context.close().catch(() => {});
      await held.server?.close().catch(() => {});
      held.workspace?.cleanup();
    })();
    return cleaning;
  };
  // 中断（Ctrl+C・SIGTERM・コンソールを閉じる）でも、後片付けをしてから終わる（finally は、シグナルでは走らない）。
  for (const [signal, code] of INTERRUPTS) {
    process.once(signal, () => {
      console.error(`\n中断しました（${signal}）。作業用のプロファイルを消して、終了します。`);
      void cleanup().finally(() => {
        try {
          onInterrupted();
        } catch {
          // 保存できなくても、終了する
        }
        process.exit(code);
      });
    });
  }
  return { held, cleanup };
}
