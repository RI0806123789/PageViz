// E2E の結果の書式（純粋な関数。ブラウザにも、プロセスにも触れない）。
// スイート（suite.mjs の createReporter）が出す要約と、全スイートを走らせる run-all.mjs が読む要約を、
// 同じ場所で定義して、食い違わないようにする（report.test.mjs が、書式と読み取りの対応を確かめる）。

/** スイートの最後の要約の 1 行。 */
const EMPTY_SUMMARY = "検査なし（0 件）";
export function formatSummary(total, failed) {
  if (total === 0) return EMPTY_SUMMARY;
  return failed > 0 ? `${failed} 件失敗（${total} 件中）` : `すべて成功（${total} 件）`;
}

/**
 * スイートの出力から、要約を読み取る。見つからなければ null（途中で落ちた・タイムアウトしたなど）。
 * @returns {{ total: number, failed: number } | null}
 */
export function parseSummary(text) {
  for (const line of text.split(/\r?\n/).reverse()) {
    if (line === EMPTY_SUMMARY) return { total: 0, failed: 0 };
    const failedMatch = /^(\d+) 件失敗（(\d+) 件中）$/.exec(line);
    if (failedMatch) return { total: Number(failedMatch[2]), failed: Number(failedMatch[1]) };
    const okMatch = /^すべて成功（(\d+) 件）$/.exec(line);
    if (okMatch) return { total: Number(okMatch[1]), failed: 0 };
  }
  return null;
}

/** ミリ秒を「12.3 秒」のように。 */
export const formatSeconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;

/**
 * 全スイートの結果の表。
 * @param {{ name: string, status: "成功" | "失敗" | "異常終了" | "タイムアウト", total: number | null, failed: number | null, ms: number, attempts: number }[]} rows
 */
export function renderTable(rows) {
  const width = Math.max(...rows.map((row) => row.name.length), 4);
  const lines = rows.map((row) => {
    const counts = row.total === null ? "-" : `${row.total - (row.failed ?? 0)}/${row.total}`;
    const retried = row.attempts > 1 ? `（${row.attempts} 回目で）` : "";
    return `${row.status === "成功" ? "PASS" : "FAIL"}  ${row.name.padEnd(width)}  ${row.status}${retried}  ${counts.padStart(7)}  ${formatSeconds(row.ms)}`;
  });
  return lines.join("\n");
}
