// measure.mjs の --check（#34。CI で、見本（--mock）を流したときに使う）。
//
// 計測の結果のうち、図解の出来（モデルの出力しだいで変わるもの。図表の数・色の使い方など）ではなく、
// 拡張機能と計測の仕組みが壊れていないかを示す項目だけを調べる。見本を流したときは、毎回同じになるはずの項目。
// 以前は、計測が失敗しても（status が done でない、描画が終わらない、など）、終了コードが 0 のままで、
// CI に入れても「スクリプトが例外で止まらない」ことしか確かめられなかった。
//
// 表示の方式（逐次か一括か）は調べない。<section> のない HTML を流せば一括になるのが、正しい動作のため。

/**
 * 1 回分の計測の結果から、問題を探す。
 * @param {object} result measure.mjs の結果（results.json の 1 要素）
 * @returns {string[]} 問題の説明（空なら、問題なし）
 */
export function findMeasureProblems(result) {
  const problems = [];
  if (result?.status !== "done") {
    const code = result?.error?.code ? `、${result.error.code}` : "";
    problems.push(`生成が完了しませんでした（status: ${result?.status ?? "なし"}${code}）`);
  }
  // mode は、送信を記録できなかったときは null（表示の方式が分からないので、調べない）。
  if (result?.mode === "表示なし") problems.push("結果が表示されませんでした（RENDER の送信がありません）");
  if ((result?.sse?.unexpected ?? 0) > 0) problems.push(`想定外の形の応答のイベントが ${result.sse.unexpected} 件あります`);
  if (result?.status !== "done") return problems;

  const artifact = result.artifact;
  if (!artifact) {
    problems.push("表示用のページ（viewer）が見つからず、図解の中身を調べられませんでした");
    return problems;
  }
  if (result.drawSettled !== true) problems.push("描画が完了しませんでした（html.pv-armed が外れない）");
  // 塗り替え・描画の途中の画像は、白紙や描きかけになる（#114）。
  if (result.screen?.capturedComplete !== true) {
    problems.push("1 画面の画像（-screen.png）を、塗り替え・描画の完了前に撮りました");
  }
  if (artifact.kit?.injected !== true) problems.push("部品集（#viz-kit）が入っていません");
  if ((artifact.leftoverPvClasses ?? 0) > 0) problems.push(`描画用のクラス（pv-*）が ${artifact.leftoverPvClasses} 個の要素に残っています`);
  if ((artifact.hiddenAfterDraw ?? 0) > 0) problems.push(`描画の後も、隠れたまま（opacity: 0）の要素が ${artifact.hiddenAfterDraw} 個あります`);
  // 地に溶ける文字は、描画後の配色の補正（src/viewer/contrast.ts。#286）が直すので、残っていれば、仕組みの異常。
  if ((artifact.contrast?.low ?? 0) > 0) {
    const worst = (artifact.contrast.worst ?? []).map(({ name, ratio }) => `${name} ${ratio}`).join("、");
    problems.push(`地との比が 4.5:1 に届かない文字が ${artifact.contrast.low} 個あります（${worst}）`);
  }
  return problems;
}

/**
 * すべての計測の結果を調べ、表示用の行と、合否を返す。
 * @param {object[]} results
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function checkMeasureResults(results) {
  if (!Array.isArray(results) || results.length === 0) {
    return { ok: false, lines: ["検査: 不合格（計測の結果が 1 件もありません）"] };
  }
  const lines = [];
  let failed = 0;
  results.forEach((result, i) => {
    const problems = findMeasureProblems(result);
    if (problems.length === 0) return;
    failed += 1;
    lines.push(`  ${i + 1} 件目（${result?.url ?? "URL なし"}・${result?.scheme ?? "?"}・${result?.run ?? "?"} 回目）:`);
    for (const problem of problems) lines.push(`    - ${problem}`);
  });
  const ok = failed === 0;
  lines.unshift(ok ? `検査: 合格（${results.length} 件）` : `検査: 不合格（${failed}/${results.length} 件に問題）`);
  return { ok, lines };
}
