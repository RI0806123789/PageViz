// プライバシーチェック（読み取り専用）。push される内容に、個人情報・秘密情報が含まれていないかを調べる。
//   node scripts/privacy-check.mjs [--terms <ファイル>] [--base <ref> | --all]
//   （「--terms=<ファイル>」「--base=<ref>」の形も使える。知らないオプション・値の欠けたオプションは、エラーで終了する）
//
// 調べる範囲（push される内容すべて）:
//   1. 追跡ファイルの中身とパス名。中身は、push される HEAD の中身（git の blob）を調べる。作業ツリーが HEAD と違う
//      ファイル（未 commit の変更・add しただけのファイル）は、作業ツリーの中身も「[作業ツリー]」として調べる
//      （#107。以前は作業ツリーだけを読み、HEAD に残った値は、作業ツリーで消すと素通りした）。
//      文字コードは、先頭の BOM で判断する（UTF-16LE/BE・UTF-8）。BOM がなければ UTF-8 として厳密に読み、
//      読めなければ（化けさせずに）「読めなかったファイル」にする。
//   2. 履歴の、追加された行すべて（--base からの全 commit。--all・--base なしで分岐点が HEAD 自身のときは、
//      HEAD の全履歴。マージ commit の、親ごとの差分を含む。ファイルから消しても、履歴には残るため）と、
//      履歴に現れたファイル名（改名の前後を含む）。git がバイナリとみなす UTF-16 のファイル（README.md）は、
//      変更後の blob を読んで、変更前の blob にない行を、追加された行として調べる。
//   3. commit の作者・コミッター・メッセージ、ブランチ名、リモートの URL
//   4. 追跡されていないが、無視もされていないファイル名
//
// 汎用の検出（このファイルに個人情報は書かない）:
//   ユーザー名つきのパス / メールアドレス / 日本の電話番号 / API キー・トークン / 秘密鍵
// 個人の語（氏名・住所など）は、リポジトリの外のファイルから読み込む（--terms、または環境変数
// PRIVACY_TERMS_FILE）。1 行に 1 語。「#」で始まる行は無視する。大文字・小文字は区別しない。
//
// 見つけた値は、そのまま出さず、伏せて表示する。場所の表示（ファイルのパス）も、検出対象を含めば伏せる
// （履歴の場所は、commit のハッシュだけ。件名は出さない）。1 件でも見つかれば、終了コード 1。
// 読めなかったファイルがあれば、黙って飛ばさず、一覧して、終了コード 1（検査できていないことを、見逃さないため）。
// 部品は、検出（privacyPatterns.mjs）と、git の出力の解釈（privacyGit.mjs）に分けてある（#119）。
// ここは、引数・個人の語の読み込み・集計と、git を実行する main()。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { addedBlocks, historyRange, isNullBlob, namesFromNameStatus, parseCatFileBatch, parseHistoryLog, parseTree } from "./privacyGit.mjs";
import { LOCKFILE_NAMES, decodeText, isSkippedFile, redact, scanText } from "./privacyPatterns.mjs";

// テストと、ほかのスクリプトから、以前と同じ名前で使えるように、部品も公開する。
export * from "./privacyGit.mjs";
export * from "./privacyPatterns.mjs";

/**
 * 個人の語の一覧を読む。ファイルの指定がなければ空。指定があって、読めなければ、エラー
 * （存在しない・ディレクトリを渡した、を、「語が 0 個」として、素通りさせない）。
 * 文字コードは、BOM で判断する（Windows PowerShell 5 の `>` は、UTF-16LE で書くため）。
 */
export function loadTerms(file) {
  if (!file) return [];
  if (!fs.existsSync(file)) throw new Error("個人の語のファイルが見つかりません。");
  if (fs.statSync(file).isDirectory()) throw new Error("個人の語のファイルが、ディレクトリです。");
  let text;
  try {
    text = decodeText(fs.readFileSync(file));
  } catch (error) {
    throw new Error("個人の語のファイルを読めません。", { cause: error });
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

// ---- コマンドの部品（git や標準出力に触れない純粋な処理。privacy-check.test.mjs が確かめる） ----

const OPTIONS = new Set(["--terms", "--base"]);
// 値を取らないオプション。
const FLAGS = new Set(["--all"]);

/**
 * コマンドライン引数を読む。「--名前 値」と「--名前=値」の両方に対応する。
 * 知らないオプション・位置引数・値の欠け（末尾・次が別のオプション）・空の値は、エラーを投げる
 * （以前は、黙って、別の動作になっていた。例: `--base --terms x` で、"--terms" を、基準の ref とみなした）。
 * `--base` の値は「-」で始められない（`<値>..HEAD` を git log に渡すので、`-S` などは、git のオプションになる。#107）。
 * `--all`（HEAD の全履歴を調べる）は値を取らず、`--base` とは一緒に使えない。
 * @param {string[]} argv process.argv.slice(2)
 * @param {Record<string, string | undefined>} env 環境変数（PRIVACY_TERMS_FILE）
 * @returns {{ termsFile: string | undefined, base: string | undefined, all: boolean }}
 */
export function parseArgs(argv, env = {}) {
  const values = {};
  let all = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (FLAGS.has(arg)) {
      if (all) throw new Error("--all が重複しています。");
      all = true;
      continue;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if (FLAGS.has(name)) throw new Error(`${name} は、値を取りません。`);
    if (!OPTIONS.has(name)) {
      throw new Error(arg.startsWith("--") ? "知らないオプションです。" : "知らない引数です（--terms <ファイル>・--base <ref>・--all だけ使えます）。");
    }
    if (Object.hasOwn(values, name)) throw new Error(`${name} が重複しています。`);
    let value;
    if (eq >= 0) {
      value = arg.slice(eq + 1);
    } else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} の値がありません。`);
    if (value.trim() === "") throw new Error(`${name} の値が、空です。`);
    if (name === "--base" && value.startsWith("-")) throw new Error(`${name} の値は、「-」で始められません。`);
    values[name] = value;
  }
  if (all && values["--base"] !== undefined) throw new Error("--all と --base は、一緒に使えません。");
  return { termsFile: values["--terms"] ?? (env.PRIVACY_TERMS_FILE || undefined), base: values["--base"], all };
}

/**
 * 検出の集計。分類ごとの件数（多い順）と、場所の一覧（同じ場所・分類・値の重複を除き、先頭から limit 件）。
 * @param {{ where: string, category: string, value: string }[]} findings
 * @param {number} limit
 */
export function summarize(findings, limit = 60) {
  const counts = new Map();
  for (const f of findings) counts.set(f.category, (counts.get(f.category) ?? 0) + 1);
  const byCategory = [...counts].sort((a, b) => b[1] - a[1]);

  const seen = new Set();
  const locations = [];
  for (const f of findings) {
    const key = `${f.where}|${f.category}|${f.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (locations.length >= limit) break;
    locations.push(f);
  }
  return { total: findings.length, byCategory, locations };
}

// ---- コマンドとして実行したとき ----

// リンク先のファイルは開かず、Git に記録されるパスそのものを読む。
function readWorkingFile(repo, file) {
  let fullPath = repo;
  const parts = file.split("/");
  for (const part of parts.slice(0, -1)) {
    fullPath = path.join(fullPath, part);
    // 追跡中のディレクトリがリンクに置き換わった場合も、その先をたどらない。
    if (!fs.lstatSync(fullPath).isDirectory()) throw new Error("親がディレクトリではありません");
  }
  fullPath = path.join(fullPath, parts.at(-1));
  const stat = fs.lstatSync(fullPath);
  if (stat.isSymbolicLink()) return fs.readlinkSync(fullPath, { encoding: "buffer" });
  if (!stat.isFile()) throw new Error("通常ファイルではありません");
  return fs.readFileSync(fullPath);
}

function main() {
  const repo = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  // git の失敗は、黙らせず、標準エラーの内容を添えて、投げる（以前は、捨てていて、原因が見えなかった）。
  const run = (encoding, gitArgs, input) => {
    try {
      const settings = [
        "core.quotePath=false", "color.ui=false", "color.branch=false", "diff.noprefix=false", "diff.mnemonicPrefix=false",
        "log.showRoot=true", "i18n.logOutputEncoding=utf-8",
      ];
      const options = settings.flatMap((setting) => ["-c", setting]);
      return execFileSync("git", ["-C", repo, ...options, ...gitArgs], {
        encoding,
        input,
        maxBuffer: 256 * 1024 * 1024,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (error) {
      const stderr = String(error.stderr ?? "").trim();
      throw new Error(`git ${gitArgs.join(" ")} に失敗しました${stderr ? `: ${stderr}` : ""}`);
    }
  };
  const git = (...gitArgs) => run("utf8", gitArgs);
  const gitBytes = (...gitArgs) => run("buffer", gitArgs);

  let args;
  let terms;
  try {
    args = parseArgs(process.argv.slice(2), process.env);
    terms = loadTerms(args.termsFile);
    // --base は、実在する 1 つの commit を指すものだけ（範囲の指定 a..b・存在しない ref などは、引数のエラー。#107）。
    if (args.base !== undefined) {
      try {
        git("rev-parse", "--verify", "--quiet", "--end-of-options", `${args.base}^{commit}`);
      } catch {
        throw new Error("--base の値が、commit を指していません。");
      }
    }
  } catch (error) {
    console.error(`引数のエラー: ${redact(error.message, terms ?? [])}`);
    process.exitCode = 2;
    return;
  }

  const head = git("rev-parse", "HEAD").trim();
  const mergeBase = args.all || args.base
    ? null
    : (() => {
        try {
          return git("merge-base", "HEAD", "origin/main").trim();
        } catch {
          return null; // origin/main がなければ、履歴の先頭から
        }
      })();
  const range = historyRange({ all: args.all, base: args.base, mergeBase, head });

  const findings = [];
  const unreadable = [];
  const scan = (text, where) => findings.push(...scanText(text, where, terms));
  const scanNames = (names, where) => {
    for (const name of names) scan(name, where);
  };

  // 1. 追跡ファイル（パス名と、中身。文字コードは BOM で判断する）
  const headEntries = parseTree(git("ls-tree", "-r", "-z", "HEAD"));
  const indexEntries = git("ls-files", "--stage", "-z").split("\0").filter(Boolean).map((record) => {
    const tab = record.indexOf("\t");
    const [mode, oid] = record.slice(0, tab).split(" ");
    return { path: record.slice(tab + 1), mode, oid };
  });
  const files = [...new Set([...headEntries, ...indexEntries].map((entry) => entry.path))];
  scanNames(files, "[ファイル名]");
  const sameLineEndings = (text) => text.replace(/\r\n?/g, "\n");
  // 1-a. push される HEAD の中身
  const targets = headEntries.filter((entry) => !isSkippedFile(entry.path));
  const headBlobs = parseCatFileBatch(run("buffer", ["cat-file", "--batch"], Buffer.from(targets.map((entry) => `${entry.oid}\n`).join(""))));
  const committed = new Map(); // パス → HEAD の中身（読めなければ、text はない）
  for (const { path: file, oid } of targets) {
    const bytes = headBlobs.get(oid);
    committed.set(file, { bytes });
    try {
      if (!bytes) throw new Error("HEAD の中身を取得できません");
      const text = decodeText(bytes);
      committed.set(file, { bytes, text: sameLineEndings(text) });
      scan(text, `[ファイル] ${file}`);
    } catch (error) {
      unreadable.push(`${file}（${error.code ?? error.message}）`); // 黙って飛ばさず、あとで、一覧する
    }
  }
  // 1-b. 作業ツリーの中身（HEAD と同じもの・改行コードだけが違うものは、二重に調べない）
  const working = new Map();
  const indexFiles = new Set(indexEntries.filter(({ mode }) => mode !== "160000").map((entry) => entry.path));
  for (const file of indexFiles) {
    if (isSkippedFile(file)) continue;
    try {
      const bytes = readWorkingFile(repo, file);
      if (committed.get(file)?.bytes?.equals(bytes)) continue;
      const text = decodeText(bytes);
      if (sameLineEndings(text) === committed.get(file)?.text) continue;
      working.set(file, sameLineEndings(text));
      scan(text, `[作業ツリー] ${file}`);
    } catch (error) {
      if (error.code === "ENOENT") continue; // 作業ツリーで削除しただけ（HEAD の中身は、上で調べた）
      unreadable.push(`[作業ツリー] ${file}（${error.code ?? error.message}）`);
    }
  }
  // 1-c. add 後に作業ツリーだけ直した場合も、次の commit に入る内容を調べる。
  const headIds = new Map(targets.map((entry) => [entry.path, entry.oid]));
  const staged = indexEntries.filter(({ path, mode, oid }) =>
    mode !== "160000" && !isSkippedFile(path) && oid !== headIds.get(path));
  const requests = staged.map(({ oid }) => oid + "\n").join("");
  const stagedBlobs = parseCatFileBatch(run("buffer", ["cat-file", "--batch"], Buffer.from(requests)));
  for (const { path: file, oid } of staged) {
    try {
      const bytes = stagedBlobs.get(oid);
      if (!bytes) throw new Error("ステージの中身を取得できません");
      const text = sameLineEndings(decodeText(bytes));
      if (text !== committed.get(file)?.text && text !== working.get(file)) scan(text, `[ステージ] ${file}`);
    } catch (error) {
      unreadable.push(`[ステージ] ${file}（${error.code ?? error.message}）`);
    }
  }
  // 2. 履歴の、追加された行（マージ commit の、親ごとの差分を含む。ロックファイルは除く）と、現れたファイル名
  const history = parseHistoryLog(
    git("log", "-p", "-m", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "--full-index", "--format=@@COMMIT %h", ...range, "--", ".", ...LOCKFILE_NAMES.map((name) => `:(exclude,glob)**/${name}`)),
  );
  for (const { where, text } of history.added) scan(text, where);
  // git がバイナリとみなした変更（UTF-16 のファイルなど）は、変更後の blob を読み、変更前の blob にない行を調べる。
  const readBlob = (blob) => (isNullBlob(blob) ? "" : decodeText(gitBytes("cat-file", "blob", blob)));
  const seenBlobs = new Set();
  for (const { where, path: file, oldBlob, newBlob } of history.binaries) {
    const key = `${oldBlob}..${newBlob}`;
    if (isNullBlob(newBlob) || isSkippedFile(file) || seenBlobs.has(key)) continue;
    seenBlobs.add(key);
    let after;
    try {
      after = readBlob(newBlob);
    } catch (error) {
      unreadable.push(`${where} ${file}（${error.code ?? error.message}）`);
      continue;
    }
    let before = "";
    try {
      before = readBlob(oldBlob);
    } catch {
      // 変更前が読めなければ、変更後の全体を、追加とみなす（見逃しの側に倒さない）
    }
    for (const block of addedBlocks(before, after)) scan(block, where);
  }
  scanNames(namesFromNameStatus(git("log", "-m", "--format=", "--name-status", "-z", ...range)), "[履歴のファイル名]");
  // 3. メタデータ
  scan(git("log", "--format=%an <%ae> | %cn <%ce>", ...range), "[作者・コミッター]");
  scan(git("log", "--format=%B", ...range), "[コミットメッセージ]");
  scan(git("branch", "-a"), "[ブランチ名]");
  scan(git("remote", "-v"), "[リモート]");
  // 4. 未追跡のファイル名
  scanNames(git("ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean), "[未追跡のファイル名]");

  const count = git("rev-list", "--count", ...range).trim();
  const scope = range[0] === "HEAD" ? "HEAD の全履歴" : range[0];
  console.log(`対象: 追跡ファイル ${files.length} 個 / 履歴 ${scope}（commit ${count} 件）/ 登録した個人の語 ${terms.length} 個${args.termsFile ? "" : "（未指定）"}`);
  if (count === "0") console.log("注意: 履歴の commit が 0 件です（履歴の追加行・作者・コミットメッセージは、調べていません）。");
  if (unreadable.length > 0) {
    console.log(`\n読めなかったファイル: ${unreadable.length} 個（検査できていません）`);
    for (const entry of unreadable.slice(0, 20)) console.log(`  ${redact(entry, terms)}`);
    process.exitCode = 1;
  }
  if (findings.length === 0) {
    console.log(unreadable.length > 0 ? "検出: 0 件（ただし、読めなかったファイルがあります）。" : "検出: 0 件。問題は見つかりませんでした。");
    return;
  }
  const { total, byCategory, locations } = summarize(findings);
  console.log(`検出: ${total} 件`);
  for (const [category, n] of byCategory) console.log(`  ${category}: ${n} 件`);
  console.log("\n--- 場所（重複を除く。先頭 60 件。場所に含まれる検出対象も伏せる）---");
  for (const f of locations) console.log(`${redact(f.where, terms)}  ${f.category}  ${f.value}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
