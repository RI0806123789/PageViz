// E2E の全スイートを順に走らせ、最後に結果の表を出す。
//   node e2e/run-all.mjs [スイート名 ...] [--retry=<回数>] [--timeout=<秒>] [--list]
//
// 以前は、package.json の e2e が、スイートを && でつないでいた。1 本が失敗すると、後続が走らず、
// どれが通るのかが分からなかった。ここでは、失敗しても最後まで走らせ、全体の結果を 1 つの表にする。
// どれか 1 つでも失敗（異常終了・タイムアウトを含む）すれば、終了コードは 1。
//
// 事前に: npm run build && npx playwright install chromium
//
// --retry=<回数>: 失敗したスイートを、その回数まで、もう一度走らせる（既定 0）。ui・theme は、待機の
//   タイムアウトで間欠的に失敗することがある（CLAUDE.md の「既知の不安定さ」）。再実行で通ったときは、
//   表に「何回目で」と示すので、不安定さを隠すことはない。
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { formatSeconds, parseSummary, renderTable } from "./helpers/report.mjs";

// 実行の順。単体の確認が軽いものから、重いものへ。
const SUITES = ["extension", "ui", "animation", "draw", "stream", "cancel", "security", "hints", "theme"];

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const names = args.filter((a) => !a.startsWith("--"));
const retries = Math.max(0, Number(flag("retry") ?? 0) || 0);
const timeoutMs = Math.max(1, Number(flag("timeout") ?? 300) || 300) * 1000;

if (args.includes("--list")) {
  console.log(SUITES.join("\n"));
  process.exit(0);
}
const unknown = names.filter((n) => !SUITES.includes(n));
if (unknown.length > 0) {
  console.error(`知らないスイート: ${unknown.join(", ")}（使えるもの: ${SUITES.join(", ")}）`);
  process.exit(2);
}
const selected = names.length > 0 ? SUITES.filter((s) => names.includes(s)) : SUITES;

// 子プロセスと、その子孫（Playwright が起動した Chromium など）を、まとめて終わらせる。
// child.kill() は、スイートの node だけを止め、Chromium が残る（その間、パイプも開いたままで、close が届かない。#50）。
function killTree(child) {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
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
    const child = spawn(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32", // 子孫ごと終わらせられるよう、別のプロセスグループにする
    });
    let output = "";
    let timedOut = false;
    const onData = (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      const summary = parseSummary(output);
      const ok = code === 0 && summary !== null && summary.failed === 0;
      const status = ok ? "成功" : timedOut ? "タイムアウト" : summary === null ? "異常終了" : "失敗";
      resolve({ status, total: summary?.total ?? null, failed: summary?.failed ?? null, ms: Date.now() - started });
    });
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
