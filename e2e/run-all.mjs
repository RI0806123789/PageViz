// E2E の全スイートを順に走らせ、最後に結果の表を出す。
//   node e2e/run-all.mjs [スイート名 ...] [--retry=<回数>] [--timeout=<秒>] [--list]
//
// 以前は、package.json の e2e が、スイートを && でつないでいた。1 本が失敗すると、後続が走らず、
// どれが通るのかが分からなかった。ここでは、失敗しても最後まで走らせ、全体の結果を 1 つの表にする。
// どれか 1 つでも失敗（異常終了・タイムアウトを含む）すれば、終了コードは 1。
//
// 事前に: npm run build && npx playwright install chromium
//
// --retry=<回数>: 失敗したスイートを、その回数まで、もう一度走らせる（既定 0。上限は runArgs.mjs の MAX_RETRIES）。
//   待機のタイムアウトで、間欠的に失敗することがある（CLAUDE.md の「サービスワーカーの初期化待機」・CI の「未検証」）。
//   再実行で通ったときは、表に「何回目で」と示すので、不安定さを隠すことはない。
// 引数は厳格に解釈する（helpers/runArgs.mjs）。知らないオプション・重複・整数でない値・知らないスイート名は、
//   黙って無視せず、終了コード 2 で止める。
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { formatSeconds, parseSummary, renderTable } from "./helpers/report.mjs";
import { parseRunArgs } from "./helpers/runArgs.mjs";
import { createWorkspace } from "./helpers/suite.mjs";

// 実行の順。単体の確認が軽いものから、重いものへ。
const SUITES = ["extension", "ui", "animation", "draw", "stream", "cancel", "security", "hints", "theme"];

let options;
try {
  options = parseRunArgs(process.argv.slice(2), SUITES);
} catch (error) {
  // 打ち間違いは、黙って受け入れず、止める（終了コード 2。他のスイートを走らせない）
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}
const { retries, timeoutMs, selected } = options;
if (options.list) {
  console.log(SUITES.join("\n"));
  process.exit(0);
}

// 子プロセスと、その子孫（Playwright が起動した Chromium など）を、まとめて終わらせる。
// child.kill() は、スイートの node だけを止め、Chromium が残る（その間、パイプも開いたままで、close が届かない。#50）。
function killTree(child) {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") {
      const result = spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      if (result.status !== 0) child.kill("SIGKILL");
    } else {
      process.kill(-child.pid, "SIGKILL"); // detached で起動したので、子が、プロセスグループの先頭
    }
  } catch {
    child.kill("SIGKILL");
  }
}

/** 1 つのスイートを、別のプロセスとして走らせる。出力は、そのまま画面に流し、要約を読み取るために、ためておく。 */
function runOnce(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    // 中断でスイートの finally が走らなくても、親から一時ファイルを片付けられるようにする。
    const workspace = createWorkspace("runner");
    const child = spawn(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))], {
      env: { ...process.env, TMPDIR: workspace.dir, TEMP: workspace.dir, TMP: workspace.dir },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32", // 子孫ごと終わらせられるよう、別のプロセスグループにする
    });
    let output = "";
    let timedOut = false;
    const onData = (text) => {
      output += text;
      process.stdout.write(text);
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", onData);
    let timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    let interrupted = 0;
    const interrupt = (signal) => {
      if (interrupted) return;
      interrupted = signal === "SIGINT" ? 130 : 143;
      clearTimeout(timer);
      if (process.platform === "win32") {
        killTree(child);
      } else {
        // Chromium は別のプロセスグループにいるため、先に Playwright に閉じる機会を与える。
        child.kill(signal);
        timer = setTimeout(() => killTree(child), 2000);
      }
    };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    let finished = false;
    const finish = (code, error) => {
      if (finished) return;
      finished = true;
      if (error) console.error(`${name} の起動に失敗しました`, error.message);
      clearTimeout(timer);
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      if (interrupted && process.platform !== "win32") killTree(child);
      workspace.cleanup();
      if (interrupted) process.exit(interrupted);
      const summary = parseSummary(output);
      const ok = !timedOut && code === 0 && summary !== null && summary.total > 0 && summary.failed === 0;
      const status = ok ? "成功" : timedOut ? "タイムアウト" : summary === null ? "異常終了" : "失敗";
      resolve({ status, total: summary?.total ?? null, failed: summary?.failed ?? null, ms: Date.now() - started });
    };
    child.once("error", (error) => finish(null, error));
    child.once("close", (code) => finish(code));
  });
}

const rows = [];
for (const name of selected) {
  console.log(`\n========== ${name} ==========`);
  let result = await runOnce(name);
  let attempts = 1;
  while (result.status !== "成功" && attempts <= retries) {
    console.log(`\n---------- ${name}: 失敗したので、もう一度走らせます（${attempts}/${retries}）----------`);
    attempts += 1;
    result = await runOnce(name);
  }
  rows.push({ name, attempts, ...result });
}

console.log(`\n========== 結果 ==========\n${renderTable(rows)}`);
const failedRows = rows.filter((row) => row.status !== "成功");
const total = rows.reduce((sum, row) => sum + (row.total ?? 0), 0);
console.log(
  failedRows.length === 0
    ? `\n全 ${rows.length} スイート成功（検査 ${total} 件、${formatSeconds(rows.reduce((sum, row) => sum + row.ms, 0))}）`
    : `\n${failedRows.length}/${rows.length} スイートが失敗: ${failedRows.map((row) => row.name).join(", ")}`,
);
process.exitCode = failedRows.length === 0 ? 0 : 1;
