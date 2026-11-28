// プライバシーチェック（読み取り専用）。push される内容に、個人情報・秘密情報が含まれていないかを調べる。
//   node scripts/privacy-check.mjs [--terms <ファイル>] [--base <ref>]
//
// 調べる範囲（push される内容すべて）:
//   1. 追跡ファイルの中身（HEAD）
//   2. 履歴の、追加された行すべて（--base からの全 commit。ファイルから消しても、履歴には残るため）
//   3. commit の作者・コミッター・メッセージ、ブランチ名、リモートの URL
//   4. 追跡されていないが、無視もされていないファイル名
//
// 汎用の検出（このファイルに個人情報は書かない）:
//   ユーザー名つきのパス / メールアドレス / 日本の電話番号 / API キー・トークン / 秘密鍵
// 個人の語（氏名・住所など）は、リポジトリの外のファイルから読み込む（--terms、または環境変数
// PRIVACY_TERMS_FILE）。1 行に 1 語。「#」で始まる行は無視する。
//
// 見つけた値は、そのまま出さず、伏せて表示する。1 件でも見つかれば、終了コード 1。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// ---- 汎用の検出 ----

// プレースホルダや、公開の共通ディレクトリは、個人情報ではない。
// （名前の取り出しで、閉じ括弧「}」の手前で切れるため、「{」で始まるものは、すべてプレースホルダとみなす）
const PLACEHOLDER_USER = /^(?:<.*|%.*%|\$.*|\{.*|user|username|your[-_ ]?name|you|name|me|public|default|all users|shared)$/i;
// メールアドレスのうち、個人を特定しないもの。
const HARMLESS_EMAIL = /^(?:[^@]+@(?:example\.(?:com|org|net)|users\.noreply\.github\.com)|noreply@(?:anthropic|github)\.com)$/i;

const USER_PATH = /(?:[A-Za-z]:)?[\\/]+(?:[A-Za-z][\\/]+)?(?:Users|home)[\\/]+([^\\/\s"'`<>:*?|)\]}]+)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JP_PHONE = /(?<![\d-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])/g;
const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}/g;
const TOKENS = /\b(?:ghp_|gho_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{10,}|\bsk-[A-Za-z0-9]{20,}/g;
const PRIVATE_KEY = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----/g;

/**
 * 1 つの文字列から、個人情報・秘密情報らしきものを探す。
 * @param {string} text
 * @param {string[]} terms リポジトリの外から読み込んだ、個人の語
 * @returns {{ category: string, match: string }[]}
 */
export function findIssues(text, terms = []) {
  const issues = [];
  for (const m of text.matchAll(USER_PATH)) {
    if (!PLACEHOLDER_USER.test(m[1])) issues.push({ category: "ユーザー名つきのパス", match: m[0] });
  }
  for (const m of text.matchAll(EMAIL)) {
    if (!HARMLESS_EMAIL.test(m[0])) issues.push({ category: "メールアドレス", match: m[0] });
  }
  for (const [category, re] of [
    ["電話番号らしき数字", JP_PHONE],
    ["Google API キー", GOOGLE_API_KEY],
    ["トークン類", TOKENS],
    ["秘密鍵", PRIVATE_KEY],
  ]) {
    for (const m of text.matchAll(re)) issues.push({ category, match: m[0] });
  }
  for (const term of terms) {
    if (term && text.includes(term)) issues.push({ category: "登録した個人の語", match: term });
  }
  return issues;
}

/** 見つけた値を、そのまま出さずに伏せる。 */
export function mask(value) {
  return value.length <= 4 ? "***" : `${value.slice(0, 2)}***${value.slice(-1)}（${value.length}文字）`;
}

export function loadTerms(file) {
  if (!file) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

// ---- コマンドの部品（git や標準出力に触れない純粋な処理。privacy-check.test.mjs が確かめる） ----

/**
 * コマンドライン引数を読む。
 * @param {string[]} argv process.argv.slice(2)
 * @param {Record<string, string | undefined>} env 環境変数（PRIVACY_TERMS_FILE）
 * @returns {{ termsFile: string | undefined, base: string | undefined }}
 */
export function parseArgs(argv, env = {}) {
  // 「--名前 値」の値を取る。値がない（末尾、または次が別のオプション）ときは undefined。
  const option = (name) => {
    const i = argv.indexOf(name);
    const value = i >= 0 ? argv[i + 1] : undefined;
    return value === undefined || value.startsWith("--") ? undefined : value;
  };
  return { termsFile: option("--terms") ?? env.PRIVACY_TERMS_FILE, base: option("--base") };
}

/**
 * 1 つの文字列を行ごとに調べ、見つけたものを（値を伏せて）返す。where には、行番号（:1 から）が付く。
 * @param {string} text
 * @param {string} where 場所の表示（例: "[ファイル] src/a.ts"）
 * @param {string[]} terms
 * @returns {{ where: string, category: string, value: string }[]}
 */
export function scanText(text, where, terms = []) {
  const findings = [];
  text.split("\n").forEach((line, i) => {
    for (const issue of findIssues(line, terms)) {
      findings.push({ where: `${where}:${i + 1}`, category: issue.category, value: mask(issue.match) });
    }
  });
  return findings;
}

/**
 * `git log -p --format="@@COMMIT %h %s"` の出力から、追加された行（履歴に残る行）を取り出す。
 * ファイルの見出し（+++）と、削除・文脈の行は除く。
 * @param {string} log
 * @returns {{ where: string, text: string }[]}
 */
export function addedLinesFromLog(log) {
  const added = [];
  let commit = "";
  for (const line of log.split("\n")) {
    if (line.startsWith("@@COMMIT ")) commit = line.slice(9, 40);
    else if (line.startsWith("+") && !line.startsWith("+++")) added.push({ where: `[履歴 ${commit}]`, text: line.slice(1) });
  }
  return added;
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

function main() {
  const repo = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const git = (...gitArgs) => execFileSync("git", ["-C", repo, ...gitArgs], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });

  const args = parseArgs(process.argv.slice(2), process.env);
  const termsFile = args.termsFile;
  const terms = loadTerms(termsFile);
  const base =
    args.base ??
    (() => {
      try {
        return git("merge-base", "HEAD", "origin/main").trim();
      } catch {
        return null; // origin/main がなければ、履歴の先頭から
      }
    })();
  const range = base ? [`${base}..HEAD`] : ["HEAD"];

  const findings = [];
  const scan = (text, where) => findings.push(...scanText(text, where, terms));

  // 1. 追跡ファイル
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  for (const file of files) {
    if (/\.(png|jpe?g|gif|ico|woff2?|ttf)$/i.test(file) || file === "package-lock.json") continue;
    try {
      scan(fs.readFileSync(path.join(repo, file), "utf8"), `[ファイル] ${file}`);
    } catch {
      /* 読めないものは飛ばす */
    }
  }
  // 2. 履歴の、追加された行
  for (const { where, text } of addedLinesFromLog(git("log", "-p", "--no-color", "--format=@@COMMIT %h %s", ...range))) {
    scan(text, where);
  }
  // 3. メタデータ
  scan(git("log", "--format=%an <%ae> | %cn <%ce>", ...range), "[作者・コミッター]");
  scan(git("log", "--format=%B", ...range), "[コミットメッセージ]");
  scan(git("branch", "-a"), "[ブランチ名]");
  scan(git("remote", "-v"), "[リモート]");
  // 4. 未追跡のファイル名
  scan(git("ls-files", "--others", "--exclude-standard"), "[未追跡のファイル名]");

  const count = git("rev-list", "--count", ...range).trim();
  console.log(`対象: 追跡ファイル ${files.length} 個 / 履歴 ${range[0]}（commit ${count} 件）/ 登録した個人の語 ${terms.length} 個${termsFile ? "" : "（未指定）"}`);
  if (findings.length === 0) {
    console.log("検出: 0 件。問題は見つかりませんでした。");
    return;
  }
  const { total, byCategory, locations } = summarize(findings);
  console.log(`検出: ${total} 件`);
  for (const [category, n] of byCategory) console.log(`  ${category}: ${n} 件`);
  console.log("\n--- 場所（重複を除く。先頭 60 件）---");
  for (const f of locations) console.log(`${f.where}  ${f.category}  ${f.value}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
