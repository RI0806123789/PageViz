// プライバシーチェック（読み取り専用）。push される内容に、個人情報・秘密情報が含まれていないかを調べる。
//   node scripts/privacy-check.mjs [--terms <ファイル>] [--base <ref> | --all]
//   （「--terms=<ファイル>」「--base=<ref>」の形も使える。知らないオプション・値の欠けたオプションは、エラーで終了する）
//
// 調べる範囲（push される内容すべて）:
//   1. 追跡ファイルの中身（HEAD）と、ファイルのパス名。文字コードは、先頭の BOM で判断する（UTF-16LE/BE・UTF-8）。
//      BOM がなければ UTF-8 として厳密に読み、読めなければ（化けさせずに）「読めなかったファイル」にする。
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
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// ---- 汎用の検出 ----

// プレースホルダや、公開の共通ディレクトリは、個人情報ではない。
// 記号で始まるもの（<…>・%…%・$…・{…}）は、後ろに文章が続いていても、プレースホルダとみなす（名前の取り出しは、
// 空白を含めて、区切り記号の手前まで取るため）。語のもの（user・public など）は、名前の全体が、その語のときだけ。
// 「User Foo」「Default Account」のような、空白を含む名前は、プレースホルダではない。
const PLACEHOLDER_SYMBOLIC = /^(?:<|%|\$|\{)/;
const PLACEHOLDER_WORD = /^(?:user|username|your[-_ ]?name|you|name|me|public|default|all users|shared)$/i;
// メールアドレスのうち、個人を特定しないもの。
const HARMLESS_EMAIL = /^(?:[^@]+@(?:example\.(?:com|org|net)|users\.noreply\.github\.com)|noreply@(?:anthropic|github)\.com)$/i;

// ドライブ名・Users/home は、大文字小文字を区別しない（小文字のドライブ名や、大文字の HOME のパスも検出する）。
// ただし、パスの先頭から始まるものだけ（直前が、英数字・_・.・- でない）。相対パスの src/users/list.ts のような、
// ふつうのディレクトリ名（users・home）は、検出しない。
// 名前は、空白を含めて、区切り記号（\ / 引用符 など）の手前まで取る。
// Users/home の手前には、次の前置きも許す（途中の英字が、先頭の判定に弾かれて、見逃していたため。#48）:
//   Git Bash の /c/・WSL の /mnt/c/・Cygwin の /cygdrive/c/・macOS の外付けの /Volumes/<名前>/・
//   Windows から WSL を見る \\wsl$\<ディストリビューション>\ と \\wsl.localhost\<ディストリビューション>\
const PATH_SEGMENT = String.raw`[^\\/"'\x60<>:*?|\r\n]+`;
const USER_PATH = new RegExp(
  String.raw`(?<![\w.-])(?:[A-Za-z]:)?[\\/]+` +
    String.raw`(?:(?:mnt|cygdrive)[\\/]+[A-Za-z][\\/]+|(?:Volumes|wsl\$|wsl\.localhost)[\\/]+${PATH_SEGMENT}[\\/]+|[A-Za-z][\\/]+)?` +
    String.raw`(?:Users|home)[\\/]+([^\\/"'\x60<>:*?|)\]}\r\n]+)`,
  "gi",
);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JP_PHONE = /(?<![\d-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])/g;
const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}/g;
// GitHub のトークン（ghp_・gho_・ghu_・ghs_・ghr_・github_pat_）・Slack・OpenAI 系（sk-proj-…・sk-ant-… のように、
// ハイフン・アンダースコアを含む形も）・AWS のアクセスキー ID。
const TOKENS = /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{10,}|\bsk-[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b/g;
// RSA・EC・OPENSSH・DSA・ENCRYPTED・PGP（PRIVATE KEY BLOCK）など。
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;

/** ユーザー名つきのパスで取り出した名前が、プレースホルダ（個人情報ではない）か。 */
function isPlaceholderUser(name) {
  const trimmed = name.trim();
  return PLACEHOLDER_SYMBOLIC.test(trimmed) || PLACEHOLDER_WORD.test(trimmed);
}

/**
 * 1 つの文字列から、個人情報・秘密情報らしきものを探す。
 * @param {string} text
 * @param {string[]} terms リポジトリの外から読み込んだ、個人の語（大文字・小文字は区別しない）
 * @returns {{ category: string, match: string }[]}
 */
export function findIssues(text, terms = []) {
  const issues = [];
  for (const m of text.matchAll(USER_PATH)) {
    if (!isPlaceholderUser(m[1])) issues.push({ category: "ユーザー名つきのパス", match: m[0] });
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
  const lower = text.toLowerCase();
  for (const term of terms) {
    if (term && lower.includes(term.toLowerCase())) issues.push({ category: "登録した個人の語", match: term });
  }
  return issues;
}

/** 見つけた値を、そのまま出さずに伏せる。 */
export function mask(value) {
  return value.length <= 4 ? "***" : `${value.slice(0, 2)}***${value.slice(-1)}（${value.length}文字）`;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 文字列の中の、検出対象（汎用の検出と個人の語）を、すべて伏せた形にする。場所の表示（ファイルのパスなど）を、
 * そのまま出力しないために使う（#48。以前は、値だけを伏せ、場所は生のまま出していた）。
 * 長い一致から置き換える（個人の語を含むパスを、語だけ伏せて、残りを出さないため）。
 * @param {string} text
 * @param {string[]} terms
 */
export function redact(text, terms = []) {
  const matches = [...new Set(findIssues(text, terms).map((issue) => issue.match))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const match of matches) out = out.replace(new RegExp(escapeRegExp(match), "gi"), mask(match));
  return out;
}

/**
 * バイト列を、文字列に戻す。文字コードは、先頭の BOM で判断する（FF FE → UTF-16LE、FE FF → UTF-16BE、
 * EF BB BF または BOM なし → UTF-8）。読めなければ（不正なバイト列・NUL を含む）、化けた文字列を返さず、投げる
 * （#48。以前は UTF-8 に固定していて、UTF-16LE の README.md が、1 文字おきに NUL の挟まった文字列になり、
 * 検出が 1 件も当たらなかった）。BOM のない UTF-16 は、NUL を含むので、読めないものとして扱う。
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeText(bytes) {
  let encoding = "utf-8";
  let body = bytes;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf-16le";
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf-16be";
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    body = bytes.subarray(3);
  }
  if (encoding === "utf-16be" && body.length % 2 === 0) {
    // UTF-16BE は、バイトを入れ替えて UTF-16LE として読む（TextDecoder の対応の有無に頼らない）。
    // 奇数の長さは、入れ替えずに、下の厳密な読み取りで失敗させる。
    const swapped = new Uint8Array(body.length);
    for (let i = 0; i < body.length; i += 2) {
      swapped[i] = body[i + 1];
      swapped[i + 1] = body[i];
    }
    body = swapped;
  }
  let text;
  try {
    text = new TextDecoder(encoding === "utf-8" ? "utf-8" : "utf-16le", { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    throw Object.assign(new Error(`${encoding} として読めません`), { code: "UNDECODABLE" });
  }
  if (text.includes("\0")) {
    throw Object.assign(new Error("NUL を含みます（バイナリ、または BOM のない UTF-16）"), { code: "UNDECODABLE" });
  }
  return text;
}

/**
 * 個人の語の一覧を読む。ファイルの指定がなければ空。指定があって、読めなければ、エラー
 * （存在しない・ディレクトリを渡した、を、「語が 0 個」として、素通りさせない）。
 * 文字コードは、BOM で判断する（Windows PowerShell 5 の `>` は、UTF-16LE で書くため）。
 */
export function loadTerms(file) {
  if (!file) return [];
  if (!fs.existsSync(file)) throw new Error(`個人の語のファイルが見つかりません: ${file}`);
  if (fs.statSync(file).isDirectory()) throw new Error(`個人の語のファイルが、ディレクトリです: ${file}`);
  let text;
  try {
    text = decodeText(fs.readFileSync(file));
  } catch (error) {
    throw new Error(`個人の語のファイルを読めません（${error.message}）: ${file}`);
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
      all = true;
      continue;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if (FLAGS.has(name)) throw new Error(`${name} は、値を取りません: ${arg}`);
    if (!OPTIONS.has(name)) {
      throw new Error(arg.startsWith("--") ? `知らないオプションです: ${arg}` : `知らない引数です: ${arg}（--terms <ファイル>・--base <ref>・--all だけ使えます）`);
    }
    let value;
    if (eq >= 0) {
      value = arg.slice(eq + 1);
    } else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} の値がありません。`);
    if (value.trim() === "") throw new Error(`${name} の値が、空です。`);
    values[name] = value;
  }
  if (all && values["--base"] !== undefined) throw new Error("--all と --base は、一緒に使えません。");
  return { termsFile: values["--terms"] ?? (env.PRIVACY_TERMS_FILE || undefined), base: values["--base"], all };
}

/**
 * 調べる履歴の範囲（git log に渡す引数）を決める。
 * - `--all`: HEAD の全履歴。
 * - `--base <ref>`: `<ref>..HEAD`（利用者が決めた範囲なので、そのまま使う）。
 * - どちらもなし: origin/main との分岐点から。ただし、分岐点がない、または HEAD 自身のとき
 *   （main の上・初回の push・手動実行）は、`HEAD..HEAD` で 0 件にせず、HEAD の全履歴を調べる（#48）。
 * @param {{ all?: boolean, base?: string, mergeBase?: string | null, head: string }} input
 * @returns {string[]}
 */
export function historyRange({ all = false, base, mergeBase, head }) {
  if (all) return ["HEAD"];
  if (base) return [`${base}..HEAD`];
  if (!mergeBase || mergeBase === head) return ["HEAD"];
  return [`${mergeBase}..HEAD`];
}

/**
 * 1 つの文字列を行ごとに調べ、見つけたものを（値を伏せて）返す。where には、行番号（:1 から）が付く。
 * 改行は、CRLF も LF にそろえて調べる。個人の語は、改行をまたいだ形（折り返された「山田\n花子」など）も、
 * 空白を除いた全体で調べ、見つかれば、「:複数行」の場所で返す。
 * @param {string} text
 * @param {string} where 場所の表示（例: "[ファイル] src/a.ts"）
 * @param {string[]} terms
 * @returns {{ where: string, category: string, value: string }[]}
 */
export function scanText(text, where, terms = []) {
  const normalized = text.replace(/\r\n?/g, "\n");
  const findings = [];
  const foundTerms = new Set();
  normalized.split("\n").forEach((line, i) => {
    for (const issue of findIssues(line, terms)) {
      if (issue.category === "登録した個人の語") foundTerms.add(issue.match);
      findings.push({ where: `${where}:${i + 1}`, category: issue.category, value: mask(issue.match) });
    }
  });
  if (normalized.includes("\n")) {
    const squashed = normalized.replace(/\s+/g, "").toLowerCase();
    for (const term of terms) {
      const key = term.replace(/\s+/g, "").toLowerCase();
      if (key && !foundTerms.has(term) && squashed.includes(key)) {
        findings.push({ where: `${where}:複数行`, category: "登録した個人の語", value: mask(term) });
      }
    }
  }
  return findings;
}

const ZERO_BLOB = /^0+$/;

/**
 * `git log -p -m --full-index --format="@@COMMIT %h"` の出力を読む。
 * - added: 追加された行（履歴に残る行）。同じハンクの中で続く「+」の行は、改行でつないで 1 つにまとめる
 *   （改行をまたいで書かれた個人の語を、scanText が見つけられるように。#48。以前は 1 行ずつ渡していて、
 *   履歴では、改行をまたぐ語を一度も調べていなかった）。
 * - binaries: git がバイナリとみなした変更（「Binary files … differ」）。変更前後の blob（--full-index の
 *   index 行）と、変更後のパス。UTF-16 のファイルは、ここに入るので、blob を読んで、別に調べる。
 * 差分のヘッダ（--- a/… と +++ b/…）と、内容の行は、「@@ … @@」（ハンクの始まり）で区別する:
 * ハンクの中では、「+」で始まる行はすべて追加行（内容が「++」で始まる行は「+++…」になるが、ヘッダではない）。
 * 場所（where）は、commit のハッシュだけ（件名は、出力に出さない。#48）。
 * @param {string} log
 * @returns {{ added: { where: string, text: string }[], binaries: { where: string, path: string, oldBlob: string, newBlob: string }[] }}
 */
export function parseHistoryLog(log) {
  const added = [];
  const binaries = [];
  let commit = "";
  let inHunk = false;
  let block = null;
  let filePath = "";
  let blobs = null;
  const flush = () => {
    if (block) added.push({ where: `[履歴 ${commit}]`, text: block.join("\n") });
    block = null;
  };
  for (const line of log.split("\n")) {
    if (inHunk && line.startsWith("+")) {
      (block ??= []).push(line.slice(1));
      continue;
    }
    flush();
    if (line.startsWith("@@COMMIT ")) {
      // 件名などが続いていても、ハッシュだけを使う（場所の表示に、件名を出さない）。
      commit = line.slice(9).trim().split(/\s+/)[0] ?? "";
      inHunk = false;
    } else if (line.startsWith("diff ")) {
      inHunk = false;
      blobs = null;
      const m = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/.exec(line);
      filePath = m ? m[2] : "";
    } else if (line.startsWith("@@")) {
      inHunk = true;
    } else if (!inHunk && line.startsWith("index ")) {
      const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line);
      if (m) blobs = { oldBlob: m[1], newBlob: m[2] };
    } else if (!inHunk && line.startsWith("Binary files ") && blobs) {
      binaries.push({ where: `[履歴 ${commit}]`, path: filePath, ...blobs });
    }
  }
  flush();
  return { added, binaries };
}

/** 履歴の追加行だけ（parseHistoryLog の added）。 */
export function addedLinesFromLog(log) {
  return parseHistoryLog(log).added;
}

/** blob のハッシュが、「なし」（追加の前・削除の後）を表すか。 */
export function isNullBlob(blob) {
  return ZERO_BLOB.test(blob);
}

/**
 * 変更後の文章のうち、変更前になかった行を、続いている行ごとにまとめて返す（git がバイナリとみなした
 * UTF-16 のファイルの、履歴の追加行の代わり）。行の比較は、行の多重集合で行う（同じ行が、変更前に
 * 残っている回数だけ、「変わらない行」とみなす）。順序の入れ替えだけの行は、追加とみなさない
 * （内容は、変更前にもあったため）。
 * @param {string} before
 * @param {string} after
 * @returns {string[]}
 */
export function addedBlocks(before, after) {
  const remaining = new Map();
  for (const line of before.replace(/\r\n?/g, "\n").split("\n")) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  const blocks = [];
  let block = null;
  for (const line of after.replace(/\r\n?/g, "\n").split("\n")) {
    const left = remaining.get(line) ?? 0;
    if (left > 0) {
      remaining.set(line, left - 1);
      if (block) blocks.push(block.join("\n"));
      block = null;
    } else {
      (block ??= []).push(line);
    }
  }
  if (block) blocks.push(block.join("\n"));
  return blocks.filter((text) => text.trim() !== "");
}

/**
 * `git log --name-status -z` の出力から、ファイル名を取り出す（改名・コピーは、前後の両方）。
 * -z（NUL 区切り）なので、日本語などの非 ASCII の名前も、八進数に変換されず、そのまま読める。
 * @param {string} output
 * @returns {string[]}
 */
export function namesFromNameStatus(output) {
  const tokens = output.split("\0").filter((token) => token !== "");
  const names = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i]?.trim() ?? "";
    // 状態は、A・M・D・R100・C75 などの、英大文字 1 字（と、数字）。
    if (!/^[A-Z]\d{0,3}$/.test(status)) {
      i += 1;
      continue;
    }
    const paths = status.startsWith("R") || status.startsWith("C") ? 2 : 1;
    names.push(...tokens.slice(i + 1, i + 1 + paths));
    i += 1 + paths;
  }
  return names;
}

// 中身を調べない追跡ファイル: ロックファイル（どの階層でも）と、バイナリ（画像・フォント・文書・圧縮・wasm など）。
const LOCKFILE = /(?:^|[\\/])(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/i;
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|bmp|woff2?|ttf|otf|eot|pdf|wasm|zip|gz|tgz|7z|mp3|mp4|mov|webm)$/i;

/** 拡張子から、バイナリ（画像・フォント・文書・圧縮・wasm など）と分かるファイルか。 */
export function isBinaryFile(file) {
  return BINARY.test(file);
}

/** 中身を調べなくてよい追跡ファイルか（パス名は、別に調べる）。 */
export function isSkippedFile(file) {
  return LOCKFILE.test(file) || isBinaryFile(file);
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
  // git の失敗は、黙らせず、標準エラーの内容を添えて、投げる（以前は、捨てていて、原因が見えなかった）。
  const run = (encoding, gitArgs) => {
    try {
      return execFileSync("git", ["-C", repo, "-c", "core.quotePath=false", ...gitArgs], {
        encoding,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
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
  } catch (error) {
    console.error(`引数のエラー: ${error.message}`);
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
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  scanNames(files, "[ファイル名]");
  for (const file of files) {
    if (isSkippedFile(file)) continue;
    try {
      scan(decodeText(fs.readFileSync(path.join(repo, file))), `[ファイル] ${file}`);
    } catch (error) {
      unreadable.push(`${file}（${error.code ?? error.message}）`); // 黙って飛ばさず、あとで、一覧する
    }
  }
  // 2. 履歴の、追加された行（マージ commit の、親ごとの差分を含む。ロックファイルは除く）と、現れたファイル名
  const history = parseHistoryLog(
    git("log", "-p", "-m", "--no-color", "--full-index", "--format=@@COMMIT %h", ...range, "--", ".", ":(exclude,glob)**/package-lock.json"),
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
