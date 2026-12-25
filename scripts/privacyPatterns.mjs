// プライバシーチェックの、検出の部品（#119。scripts/privacy-check.mjs から分けた）。
// パターンの検出・伏せ字・文字コードの判断（BOM）・中身を調べないファイルの判断。git にも、ファイルにも、標準出力にも
// 触れない純粋な関数だけを置く。配布用ビルドの混入検査（scripts/leakCheck.mjs）も、ここを使う（Git 向けの
// コマンドの scripts/privacy-check.mjs には、依存しない）。

// ---- 汎用の検出 ----

// プレースホルダや、公開の共通ディレクトリは、個人情報ではない。
// 記号を使った変数（<…>・%…%・$…・{…}）は、後ろに文章が続いていても、プレースホルダとみなす（名前の取り出しは、
// 空白を含めて、区切り記号の手前まで取るため）。語のもの（user・public など）は、名前の全体が、その語のときだけ。
// 「User Foo」「Default Account」のような、空白を含む名前は、プレースホルダではない。
const PLACEHOLDER_SYMBOLIC = /^(?:%[A-Za-z_]\w*%|\$(?:[A-Za-z_]\w*|\d)|\$?\{(?:env:)?[A-Za-z_]\w*\}|\$\{\d+\})(?=\s|$)/i;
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
// ドライブ名のない区切り（\ /）の連続は、1 つ目と 2 つ目からだけ一致を始める（直前の 2 文字がどちらも区切りの位置
// からは始めない）。どの位置からも始めると、区切りの長い連続で、二乗の時間になる（#107）。3 つ目より後ろから始まる
// 一致は、2 つ目から始まる一致と同じなので、検出は減らない。2 つ目を残すのは、直前の文字のために 1 つ目から
// 始められない形（「…/home/<名前>//home/<名前>」の後ろの側など）を、拾うため。
const USER_PATH = new RegExp(
  String.raw`(?<![\w.-])(?:[A-Za-z]:[\\/]+|(?<![\\/]{2})[\\/]+)` +
    String.raw`(?:(?:mnt|cygdrive)[\\/]+[A-Za-z][\\/]+|(?:Volumes|wsl\$|wsl\.localhost)[\\/]+${PATH_SEGMENT}[\\/]+|[A-Za-z][\\/]+)?` +
    String.raw`(?:Users|home)[\\/]+(\$\{env:[A-Za-z_]\w*\}(?=[\\/\s]|$)|[^\\/"'\x60<>:*?|)\]\r\n]+)`,
  "gi",
);
// 「@」以降を省略できる形にして、「@」のない連続も、1 回の一致として読み進める（省略した一致は、findIssues が捨てる）。
// 省略できないと、英数字の長い連続（base64・圧縮済みのコードなど）で、どの位置からも末尾まで試して、二乗の時間になる（#107）。
const EMAIL = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})?/g;
const JP_PHONE = /(?<![\d-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])/g;
const GOOGLE_API_KEY = /AIza[0-9A-Za-z_-]{35}|(?<![A-Za-z0-9])AQ\.[A-Za-z0-9_-]{20,}/g;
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
    if (m[1] !== undefined && !HARMLESS_EMAIL.test(m[0])) issues.push({ category: "メールアドレス", match: m[0] });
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
  for (const match of matches) out = out.replace(new RegExp(escapeRegExp(match), "gi"), () => mask(match));
  // 場所に空白違いの個人の語がある場合も、元の文字列を出さない。
  const compact = out.replace(/\s+/g, "").toLowerCase();
  for (const term of terms) {
    const key = term.replace(/\s+/g, "").toLowerCase();
    if (key && compact.includes(key)) return "***";
  }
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
  if (terms.length > 0) {
    const squashed = normalized.replace(/\s+/g, "").toLowerCase();
    for (const term of terms) {
      const key = term.replace(/\s+/g, "").toLowerCase();
      if (key && !foundTerms.has(term) && squashed.includes(key)) {
        findings.push({ where: `${where}:${normalized.includes("\n") ? "複数行" : "1"}`, category: "登録した個人の語", value: mask(term) });
      }
    }
  }
  return findings;
}

// 中身を調べない追跡ファイル: ロックファイル（どの階層でも）と、バイナリ（画像・フォント・文書・圧縮・wasm など）。
// ロックファイルの名前。中身の検査（isSkippedFile）と、履歴の git log の除外（privacy-check.mjs）の、両方がこれを使う（#119）。
export const LOCKFILE_NAMES = Object.freeze(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"]);
const escapeName = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LOCKFILE = new RegExp(`(?:^|[\\\\/])(?:${LOCKFILE_NAMES.map(escapeName).join("|")})$`, "i");
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|bmp|woff2?|ttf|otf|eot|pdf|wasm|zip|gz|tgz|7z|mp3|mp4|mov|webm)$/i;

/** 拡張子から、バイナリ（画像・フォント・文書・圧縮・wasm など）と分かるファイルか。 */
export function isBinaryFile(file) {
  return BINARY.test(file);
}

/** 中身を調べなくてよい追跡ファイルか（パス名は、別に調べる）。 */
export function isSkippedFile(file) {
  return LOCKFILE.test(file) || isBinaryFile(file);
}
