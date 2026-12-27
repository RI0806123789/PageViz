// プライバシーチェックの検出器のテスト。
// 検査用の値は、リポジトリ自体の検査に引っかからないよう、文字列を分けて組み立てる。
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  addedBlocks,
  addedLinesFromLog,
  decodeText,
  findIssues,
  historyRange,
  isBinaryFile,
  isNullBlob,
  isSkippedFile,
  loadTerms,
  mask,
  namesFromNameStatus,
  parseArgs,
  parseCatFileBatch,
  parseHistoryLog,
  parseTree,
  redact,
  scanText,
  summarize,
} from "./privacy-check.mjs";

const win = (name) => ["C:", "\\Users\\", name, "\\Documents\\app"].join("");
const unixHome = (name) => ["/home/", name, "/project"].join("");
const cats = (text, terms) => findIssues(text, terms).map((i) => i.category);

describe("ユーザー名つきのパス", () => {
  it("Windows・Git Bash・Linux・macOS の、実在しそうなユーザー名を検出する", () => {
    expect(cats(win("alice"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["/c/Users/", "alice", "/x"].join(""))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(unixHome("bob"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["/Users/", "carol", "/dev"].join(""))).toEqual(["ユーザー名つきのパス"]);
  });

  it("プレースホルダは、個人情報ではないので検出しない", () => {
    for (const name of ["<USER>", "%USERNAME%", "$USER", "$1", "${10}", "${env:USERNAME}", "{user}", "USER", "username", "Public", "Default"]) {
      expect(cats(win(name))).toEqual([]);
    }
  });

  it("ユーザー名の部分だけを問題にし、前後の文章で誤検出しない", () => {
    expect(cats("ユーザーのホームは Users フォルダにあります")).toEqual([]);
    expect(cats("src/users/list.ts と home/index.html")).toEqual([]);
  });
});

describe("メールアドレス", () => {
  it("個人のメールアドレスを検出する", () => {
    expect(cats(["taro", "@", "gmail.com"].join(""))).toEqual(["メールアドレス"]);
    expect(cats(["a.b+c", "@", "university.ac.jp"].join(""))).toEqual(["メールアドレス"]);
  });

  it("個人を特定しないアドレス（example / GitHub の noreply / 共同作成者の noreply）は検出しない", () => {
    expect(cats("user@example.com a@example.org")).toEqual([]);
    expect(cats("12345+someone@users.noreply.github.com")).toEqual([]);
    expect(cats("Co-Authored-By: Claude <noreply@anthropic.com>")).toEqual([]);
  });
});

describe("電話番号・秘密情報", () => {
  it("日本の電話番号らしき数字を検出する", () => {
    // 検査用の値は、リポジトリ自体の検査に引っかからないよう、文字列を分けて組み立てる。
    expect(cats(["連絡先: 090", "-1234", "-5678"].join(""))).toEqual(["電話番号らしき数字"]);
    expect(cats(["03", "-1234", "-5678"].join(""))).toEqual(["電話番号らしき数字"]);
  });

  it("日付や版番号などの数字は、電話番号とみなさない", () => {
    expect(cats("2026-11-14 と v1.2.3 と 0.1.0 と 1234-5678-9012")).toEqual([]);
  });

  it("下線直後のトークンを検出し、英数字直後は除く（#216）", () => {
    const tokens = ["ghp_" + "a".repeat(24), "sk-" + "a".repeat(24), "AK" + "IA" + "A".repeat(16)];
    for (const token of tokens) {
      expect(cats(`prefix_${token}_suffix`)).toEqual(["トークン類"]);
      expect(cats(`prefix9${token}`)).toEqual([]);
    }
  });

  it("Google API キー・トークン・秘密鍵を検出する", () => {
    expect(cats(["AIza", "Sy", "A".repeat(33)].join(""))).toEqual(["Google API キー"]);
    expect(cats(["ghp", "_", "a".repeat(30)].join(""))).toEqual(["トークン類"]);
    expect(cats(["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""))).toEqual(["秘密鍵"]);
  });

  it("ふつうの英文やコードを、秘密情報と誤検出しない", () => {
    expect(cats("const apiKey = await getApiKey(); // x-goog-api-key ヘッダー")).toEqual([]);
  });
});

describe("登録した個人の語（リポジトリの外のファイルから読み込む）", () => {
  it("登録した語が含まれていれば検出する", () => {
    expect(cats("宛先は 山田花子 です", ["山田花子"])).toEqual(["登録した個人の語"]);
  });

  it("登録がなければ、何も検出しない", () => {
    expect(cats("宛先は 山田花子 です", [])).toEqual([]);
  });
});

describe("mask", () => {
  it("値をそのまま出さず、先頭 2 文字と末尾 1 文字と長さだけを示す", () => {
    const masked = mask("secret-value-123");
    expect(masked).not.toContain("secret-value-123");
    expect(masked).toBe("se***3（16文字）");
  });

  it("短い値は、すべて伏せる", () => {
    expect(mask("abcd")).toBe("***");
  });
});

describe("parseArgs", () => {
  it("--terms と --base を読む", () => {
    expect(parseArgs(["--terms", "terms.txt", "--base", "origin/main"])).toEqual({ termsFile: "terms.txt", base: "origin/main", all: false });
  });

  it("--terms がなければ、環境変数 PRIVACY_TERMS_FILE を使う。--terms があれば、そちらが優先", () => {
    expect(parseArgs([], { PRIVACY_TERMS_FILE: "env.txt" })).toEqual({ termsFile: "env.txt", base: undefined, all: false });
    expect(parseArgs(["--terms", "arg.txt"], { PRIVACY_TERMS_FILE: "env.txt" }).termsFile).toBe("arg.txt");
  });

  it("「--名前=値」の形も読む", () => {
    expect(parseArgs(["--terms=terms.txt", "--base=origin/main"])).toEqual({ termsFile: "terms.txt", base: "origin/main", all: false });
    // 値に「=」を含んでもよい（最初の「=」で区切る）
    expect(parseArgs(["--base=a=b"]).base).toBe("a=b");
  });

  it("値がない（末尾・次が別のオプション）・空の値は、エラー（黙って別の動作にしない。別のオプションを値に取り違えない）", () => {
    expect(() => parseArgs(["--terms"])).toThrow(/--terms の値がありません/);
    expect(() => parseArgs(["--base", "--terms", "x"])).toThrow(/--base の値がありません/);
    expect(() => parseArgs(["--base="])).toThrow(/空/);
    expect(() => parseArgs(["--base", ""])).toThrow(/空/);
    expect(() => parseArgs(["--terms", "  "])).toThrow(/空/);
  });

  it("知らないオプションと、位置引数は、エラー", () => {
    expect(() => parseArgs(["--verbose"])).toThrow(/知らないオプション/);
    expect(() => parseArgs(["--terms", "a.txt", "extra"])).toThrow(/知らない引数/);
    expect(() => parseArgs(["--basee=x"])).toThrow(/知らないオプション/);
  });

  it("空の環境変数 PRIVACY_TERMS_FILE は、未指定として扱う", () => {
    expect(parseArgs([], { PRIVACY_TERMS_FILE: "" }).termsFile).toBeUndefined();
  });
});

describe("scanText", () => {
  it("新形式のキー、符号化された名前、単一行の空白違いを検出し置換記号も伏せる", () => {
    expect(cats("AQ." + "a".repeat(20))).toEqual(["Google API キー"]);
    expect(cats("FAQ." + "a".repeat(20))).toEqual([]);
    expect(cats(["/home/", encodeURIComponent("山田"), "/a"].join(""))).toEqual(["ユーザー名つきのパス"]);
    expect(scanText("山田 花子", "[x]", ["山田花子"])).toMatchObject([{ where: "[x]:1" }]);
    expect(redact("$&abcdef", ["$&abcdef"])).not.toContain("abcdef");
  });
  it("見つけた場所（行番号）と分類を返し、値はそのまま出さずに伏せる", () => {
    const secret = ["ghp", "_", "a".repeat(30)].join("");
    const findings = scanText(`1 行目\n鍵は ${secret} です\n3 行目`, "[ファイル] a.txt");

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ where: "[ファイル] a.txt:2", category: "トークン類" });
    expect(findings[0].value).toBe(mask(secret));
    expect(JSON.stringify(findings)).not.toContain(secret);
  });

  it("何もなければ、空の配列。登録した個人の語も検出する", () => {
    expect(scanText("問題のない文章\n二行目", "[x]")).toEqual([]);
    expect(scanText("宛先は 山田花子 です", "[x]", ["山田花子"])).toMatchObject([{ where: "[x]:1", category: "登録した個人の語" }]);
  });
});

describe("addedLinesFromLog（履歴の、追加された行だけを取り出す）", () => {
  it("追加された行（+）だけを、commit のハッシュの表示つきで返す（件名は、場所に出さない）。削除・文脈・ファイルの見出し（+++）は除く", () => {
    const log = [
      "@@COMMIT abc1234 件名その一",
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,2 @@",
      " 変わらない行",
      "-消した行",
      "+足した行",
      "@@COMMIT def5678 件名その二",
      "diff --git a/b.txt b/b.txt",
      "--- /dev/null",
      "+++ b/b.txt",
      "@@ -0,0 +1 @@",
      "+二つ目の commit で足した行",
      "",
    ].join("\n");

    expect(addedLinesFromLog(log)).toEqual([
      { where: "[履歴 abc1234]", text: "足した行" },
      { where: "[履歴 def5678]", text: "二つ目の commit で足した行" },
    ]);
  });

  it("追加された行がなければ、空", () => {
    expect(addedLinesFromLog("@@COMMIT abc1234 件名\n 文脈\n-削除\n")).toEqual([]);
    expect(addedLinesFromLog("")).toEqual([]);
  });
});

describe("summarize", () => {
  const finding = (where, category, value = "v") => ({ where, category, value });

  it("分類ごとの件数を、多い順に返す", () => {
    const { total, byCategory } = summarize([
      finding("a:1", "メールアドレス"),
      finding("a:2", "トークン類"),
      finding("a:3", "トークン類"),
      finding("a:4", "トークン類"),
    ]);
    expect(total).toBe(4);
    expect(byCategory).toEqual([
      ["トークン類", 3],
      ["メールアドレス", 1],
    ]);
  });

  it("場所の一覧は、同じ場所・分類・値の重複を除き、先頭から limit 件まで", () => {
    const findings = [finding("a:1", "X"), finding("a:1", "X"), finding("a:2", "X"), finding("a:3", "X")];
    expect(summarize(findings).locations.map((f) => f.where)).toEqual(["a:1", "a:2", "a:3"]);
    expect(summarize(findings, 2).locations.map((f) => f.where)).toEqual(["a:1", "a:2"]);
    expect(summarize(findings, 2).total).toBe(4); // 件数は、一覧の上限に影響されない
  });

  it("検出がなければ、すべて空", () => {
    expect(summarize([])).toEqual({ total: 0, byCategory: [], locations: [] });
  });
});

describe("loadTerms", () => {
  it("1 行 1 語。前後の空白・空行・「#」で始まる行は除く。ファイル指定がなければ空", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-terms-"));
    try {
      const file = path.join(dir, "terms.txt");
      fs.writeFileSync(file, "# 説明の行\n  語その一  \n\n語その二\r\n  # インデントしたコメント\n");
      expect(loadTerms(file)).toEqual(["語その一", "語その二"]);
      expect(loadTerms(undefined)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("指定されたファイルが、存在しない・ディレクトリのときは、エラー（「語が 0 個」として素通りさせない）。先頭の BOM は除く", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-terms-"));
    try {
      expect(() => loadTerms(path.join(dir, "missing.txt"))).toThrow(/見つかりません/);
      expect(() => loadTerms(dir)).toThrow(/ディレクトリ/);
      const file = path.join(dir, "bom.txt");
      fs.writeFileSync(file, "\uFEFF語その一\n");
      expect(loadTerms(file)).toEqual(["語その一"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("検出の抜け穴の修正", () => {
  const winPath = (name) => ["C:\\Users\\", name, "\\Documents"].join("");

  it("ドライブ・Users・home の大文字小文字を区別しない（小文字のドライブ名・大文字の HOME・全部大文字の USERS）", () => {
    expect(cats(["c:\\users\\", "alice", "\\x"].join(""))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["/HOME/", "bob", "/x"].join(""))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["/USERS/", "carol", "/x"].join(""))).toEqual(["ユーザー名つきのパス"]);
  });

  it("空白を含む名前は、先頭の語だけでプレースホルダとみなさない（User Foo・Default Account）。記号で始まる印は、文章が続いても、プレースホルダ", () => {
    expect(cats(winPath("User Foo"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(winPath("Default Account"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["C:\\Users\\", "<USER>", " を使う"].join(""))).toEqual([]);
    expect(cats(["/home/", "$USER", " の下"].join(""))).toEqual([]);
    // 語のプレースホルダは、名前の全体がその語のときだけ
    expect(cats(winPath("Public"))).toEqual([]);
    expect(cats(winPath("user"))).toEqual([]);
  });

  it("ハイフン・アンダースコアを含む sk- 系のキーと、GitHub・AWS のトークンを検出する", () => {
    const rest = "a1B2c3D4e5F6g7H8i9J0k1L2";
    expect(cats(["sk", "-proj-", rest].join(""))).toEqual(["トークン類"]);
    expect(cats(["sk", "-ant-api03_", rest].join(""))).toEqual(["トークン類"]);
    for (const prefix of ["ghu", "ghs", "ghr"]) expect(cats([prefix, "_", rest].join(""))).toEqual(["トークン類"]);
    expect(cats(["AK", "IA", "ABCDEFGHIJKLMNOP"].join(""))).toEqual(["トークン類"]);
  });

  it("暗号化された秘密鍵・PGP の秘密鍵・種類のない秘密鍵も検出する", () => {
    expect(cats(["-----BEGIN ", "ENCRYPTED PRIVATE KEY-----"].join(""))).toEqual(["秘密鍵"]);
    expect(cats(["-----BEGIN PGP ", "PRIVATE KEY BLOCK-----"].join(""))).toEqual(["秘密鍵"]);
    expect(cats(["-----BEGIN ", "PRIVATE KEY-----"].join(""))).toEqual(["秘密鍵"]);
    // 公開鍵は、秘密ではない
    expect(cats(["-----BEGIN ", "PUBLIC KEY-----"].join(""))).toEqual([]);
  });

  it("個人の語は、大文字・小文字を区別しない（表記揺れを見逃さない）", () => {
    expect(cats("宛先: Taro YAMADA", ["taro yamada"])).toEqual(["登録した個人の語"]);
  });
});

describe("scanText: 改行まわり", () => {
  it("CRLF でも、行番号がずれず、行末の \\r に邪魔されない", () => {
    const secret = ["gh", "p_", "a".repeat(30)].join("");
    const findings = scanText(`1 行目\r\n鍵 ${secret}\r\n3 行目\r\n`, "[x]");
    expect(findings).toHaveLength(1);
    expect(findings[0].where).toBe("[x]:2");
  });

  it("個人の語が、改行で折り返されていても、検出する（場所は「複数行」）。行内で見つかった語は、二重に数えない", () => {
    expect(scanText("宛先は山田\r\n花子です", "[x]", ["山田花子"])).toMatchObject([{ where: "[x]:複数行", category: "登録した個人の語" }]);
    expect(scanText("宛先は山田花子です\n二行目", "[x]", ["山田花子"])).toHaveLength(1);
    // 無関係な 2 行は、誤検出しない
    expect(scanText("山田\n鈴木花子", "[x]", ["山田花子"])).toEqual([]);
  });
});

describe("addedLinesFromLog: ハンクの構造で、追加行とヘッダを区別する", () => {
  it("内容が「++」で始まる追加行（差分では「+++…」）を、ヘッダと取り違えて飛ばさない", () => {
    const log = [
      "@@COMMIT abc1234 件名",
      "diff --git a/a.js b/a.js",
      "--- a/a.js",
      "+++ b/a.js",
      "@@ -1 +1,2 @@",
      " 変わらない",
      "+++counter;",
      "+++" + "x".repeat(3),
      "",
    ].join("\n");
    expect(addedLinesFromLog(log).map((l) => l.text)).toEqual(["++counter;\n++xxx"]);
  });

  it("マージ commit が、親ごとに出す差分（同じ形式）も、取り出す", () => {
    const log = [
      "@@COMMIT m000001 Merge",
      "diff --git a/c.txt b/c.txt",
      "index 111..222 100644",
      "--- a/c.txt",
      "+++ b/c.txt",
      "@@ -1 +1,2 @@",
      " 同じ",
      "+コンフリクトの解消で入った行",
      "@@COMMIT m000001 Merge",
      "diff --git a/c.txt b/c.txt",
      "--- a/c.txt",
      "+++ b/c.txt",
      "@@ -3 +3,2 @@",
      " 同じ",
      "+別の親から見た差分の行",
    ].join("\n");
    expect(addedLinesFromLog(log).map((l) => l.text)).toEqual(["コンフリクトの解消で入った行", "別の親から見た差分の行"]);
  });

  it("ヘッダ（--- と +++）・index・new file mode は、追加行に数えない", () => {
    const log = ["@@COMMIT a 件名", "diff --git a/x b/x", "new file mode 100644", "--- /dev/null", "+++ b/x", "@@ -0,0 +1 @@", "+本文"].join("\n");
    expect(addedLinesFromLog(log).map((l) => l.text)).toEqual(["本文"]);
  });
});

describe("namesFromNameStatus（履歴に現れたファイル名）", () => {
  it("追加・変更・削除の名前と、改名・コピーの前後の名前を、NUL 区切りのまま（非 ASCII も、そのまま）取り出す", () => {
    const output = ["A", "src/新しい資料.ts", "M", "a.txt", "D", "old.txt", "R100", "旧 名前.md", "新 名前.md", "C75", "x.txt", "y.txt", ""].join("\0");
    expect(namesFromNameStatus(output)).toEqual(["src/新しい資料.ts", "a.txt", "old.txt", "旧 名前.md", "新 名前.md", "x.txt", "y.txt"]);
  });

  it("空の出力は、空", () => {
    expect(namesFromNameStatus("")).toEqual([]);
  });
});

describe("isSkippedFile（中身を調べない追跡ファイル）", () => {
  it("ロックファイルは、どの階層でも、バイナリは、拡張子で、飛ばす。ふつうのファイルは、飛ばさない", () => {
    for (const file of ["package-lock.json", "web/package-lock.json", "yarn.lock", "a/b/pnpm-lock.yaml", "icons/icon-16.png", "x.WASM", "doc.pdf", "f.woff2"]) {
      expect([file, isSkippedFile(file)]).toEqual([file, true]);
    }
    for (const file of ["src/a.ts", "README.md", "package.json", "e2e/helpers/suite.mjs", "lock.txt"]) {
      expect([file, isSkippedFile(file)]).toEqual([file, false]);
    }
  });
});

// ---- #48 の抜け穴の修正 ----

const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const utf16be = (text) => {
  const le = Buffer.from(text, "utf16le");
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1];
    be[i + 1] = le[i];
  }
  return Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
};
// 検査用の値（文字列を分けて組み立てる）
const fakeName = () => ["架空", "太郎"].join("");
const fakeToken = () => ["gh", "p_", "b".repeat(30)].join("");
const fakeGoogleKey = () => ["AI", "zaSy", "C".repeat(33)].join("");

describe("decodeText（文字コードを BOM で判断して読む）", () => {
  it("BOM つき UTF-16LE の中の、パス・API キー・日本語の個人の語を、検出できる形で読む（README.md の形）", () => {
    const text = `${win("alice")}\nキー ${fakeGoogleKey()}\n宛先は ${fakeName()} です\n`;
    const decoded = decodeText(utf16le(text));
    expect(decoded).toBe(text);
    expect(scanText(decoded, "[ファイル] README.md", [fakeName()]).map((f) => [f.where, f.category])).toEqual([
      ["[ファイル] README.md:1", "ユーザー名つきのパス"],
      ["[ファイル] README.md:2", "Google API キー"],
      ["[ファイル] README.md:3", "登録した個人の語"],
    ]);
  });

  it("UTF-16BE・BOM つき UTF-8・BOM なし UTF-8 も読む（先頭の BOM は、文字列に残さない）", () => {
    expect(decodeText(utf16be("宛先 abc"))).toBe("宛先 abc");
    expect(decodeText(Buffer.from("\uFEFF宛先", "utf8"))).toBe("宛先");
    expect(decodeText(Buffer.from("宛先", "utf8"))).toBe("宛先");
    expect(decodeText(Buffer.alloc(0))).toBe("");
  });

  it("読めないもの（不正な UTF-8・BOM のない UTF-16・奇数長の UTF-16）は、化けた文字列を返さず、投げる", () => {
    expect(() => decodeText(Buffer.from([0x41, 0xff, 0x42]))).toThrow(/utf-8 として読めません/);
    expect(() => decodeText(Buffer.from("abc", "utf16le"))).toThrow(/NUL/);
    expect(() => decodeText(Buffer.from([0xff, 0xfe, 0x41]))).toThrow(/utf-16le として読めません/);
    expect(() => decodeText(Buffer.from([0xfe, 0xff, 0x00]))).toThrow(/utf-16be として読めません/);
  });

  it("個人の語のファイルが UTF-16LE（Windows PowerShell 5 の > の出力）でも読む", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-terms-"));
    try {
      const file = path.join(dir, "terms.txt");
      fs.writeFileSync(file, utf16le("# 説明\r\n語その一\r\n語その二\r\n"));
      expect(loadTerms(file)).toEqual(["語その一", "語その二"]);
      fs.writeFileSync(file, Buffer.from([0x41, 0xff]));
      expect(() => loadTerms(file)).toThrow(/読めません/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ユーザー名つきのパス: WSL・Cygwin・macOS の外付け・\\\\wsl$", () => {
  const join = (...parts) => parts.join("");
  it("途中に英字の前置きがあるパスも、検出する", () => {
    expect(cats(join("/mnt/c/", "Users/", "alice", "/x"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(join("/cygdrive/d/", "Users/", "alice", "/x"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(join("/Volumes/Macintosh HD/", "Users/", "alice", "/x"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(join("\\\\wsl$\\Ubuntu\\", "home\\", "alice", "\\x"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(join("\\\\wsl.localhost\\Ubuntu\\", "home\\", "alice", "\\x"))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(join("cd ", "/mnt/c/", "users/", "alice"))).toEqual(["ユーザー名つきのパス"]);
  });

  it("プレースホルダの名前・ふつうの相対パスは、検出しない", () => {
    expect(cats(join("/mnt/c/", "Users/", "<USER>", "/x"))).toEqual([]);
    expect(cats(join("/Volumes/<DISK>/", "Users/", "<USER>", "/x"))).toEqual([]);
    expect(cats("src/mnt/c/users/list.ts と app/Volumes/x/home/index.html")).toEqual([]);
  });
});

describe("redact（場所の表示の中の、検出対象を伏せる）", () => {
  it("パス・トークン・個人の語を伏せ、残りの文字はそのまま", () => {
    const where = `[ファイル] docs/${fakeName()}/${fakeToken()}.md`;
    const out = redact(where, [fakeName()]);
    expect(out).not.toContain(fakeName());
    expect(out).not.toContain(fakeToken());
    expect(out.startsWith("[ファイル] docs/")).toBe(true);
    expect(redact("[ファイル] src/a.ts")).toBe("[ファイル] src/a.ts");
  });

  it("同じ場所の通常表記と空白違いを両方伏せる", () => {
    const where = "[ステージ] 山田花子/山田 花子.txt";
    expect(redact(where, ["山田花子"])).toBe("***");
  });

  it("長い一致から伏せる（個人の語を含むユーザー名のパスで、語だけ伏せて、残りを出さない）", () => {
    const userPath = ["/home/", "taro", " smith"].join("");
    const out = redact(`[ファイル] ${userPath}/a`, ["taro"]);
    expect(out).not.toContain("smith");
    expect(out).not.toContain("taro");
  });
});

describe("parseHistoryLog（履歴の追加行のまとまりと、バイナリの変更）", () => {
  it("同じハンクの中で続く追加行を、改行でつないで返し、改行をまたぐ個人の語を見つけられる", () => {
    const log = [
      "@@COMMIT abc1234",
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1,3 @@",
      " 文脈",
      "+宛先は架空",
      "+太郎です",
      "-消した行",
      "+別のまとまり",
    ].join("\n");
    const { added } = parseHistoryLog(log);
    expect(added).toEqual([
      { where: "[履歴 abc1234]", text: "宛先は架空\n太郎です" },
      { where: "[履歴 abc1234]", text: "別のまとまり" },
    ]);
    expect(scanText(added[0].text, added[0].where, [fakeName()])).toMatchObject([{ where: "[履歴 abc1234]:複数行", category: "登録した個人の語" }]);
  });

  it("件名つきの見出しでも、場所はハッシュだけ（件名の中の値を、出力に出さない）", () => {
    const log = [`@@COMMIT abc1234 件名 ${fakeToken()}`, "diff --git a/a b/a", "--- a/a", "+++ b/a", "@@ -0,0 +1 @@", "+x"].join("\n");
    expect(parseHistoryLog(log).added).toEqual([{ where: "[履歴 abc1234]", text: "x" }]);
  });

  it("git がバイナリとみなした変更（UTF-16 の README.md など）を、変更前後の blob とパスつきで返す", () => {
    const a = "1".repeat(40);
    const b = "2".repeat(40);
    const log = [
      "@@COMMIT abc1234",
      "diff --git a/README.md b/README.md",
      `index ${a}..${b} 100644`,
      "Binary files a/README.md and b/README.md differ",
      "diff --git a/new b/doc.md b/new b/doc.md",
      "new file mode 100644",
      `index ${"0".repeat(40)}..${a}`,
      "Binary files /dev/null and b/new b/doc.md differ",
    ].join("\n");
    expect(parseHistoryLog(log)).toEqual({
      added: [],
      binaries: [
        { where: "[履歴 abc1234]", path: "README.md", oldBlob: a, newBlob: b },
        { where: "[履歴 abc1234]", path: "new b/doc.md", oldBlob: "0".repeat(40), newBlob: a },
      ],
    });
    expect(isNullBlob("0".repeat(40))).toBe(true);
    expect(isNullBlob(a)).toBe(false);
  });
});

describe("addedBlocks（UTF-16 のファイルの、履歴の追加行の代わり）", () => {
  it("変更前になかった行を、続いている行ごとにまとめる", () => {
    expect(addedBlocks("a\nb\nc", "a\n新1\n新2\nb\nc\n新3")).toEqual(["新1\n新2", "新3"]);
  });

  it("新しいファイル（変更前が空）は、全体が追加。同じ行の重複は、変更前にあった回数だけ、変わらない行とみなす", () => {
    expect(addedBlocks("", "x\ny")).toEqual(["x\ny"]);
    expect(addedBlocks("x", "x\nx")).toEqual(["x"]);
    expect(addedBlocks("a\r\nb", "a\nb")).toEqual([]);
  });
});

describe("historyRange（調べる履歴の範囲）", () => {
  const head = "h".repeat(40);
  it("分岐点が HEAD 自身・分岐点がないときは、0 件にせず、HEAD の全履歴（main の上・初回の push・手動実行）", () => {
    expect(historyRange({ mergeBase: head, head })).toEqual(["HEAD"]);
    expect(historyRange({ mergeBase: null, head })).toEqual(["HEAD"]);
  });

  it("分岐点が HEAD より前なら、そこから。--base は、そのまま。--all は、全履歴", () => {
    expect(historyRange({ mergeBase: "m1", head })).toEqual(["m1..HEAD"]);
    expect(historyRange({ base: "b1", mergeBase: "m1", head })).toEqual(["b1..HEAD"]);
    expect(historyRange({ all: true, mergeBase: "m1", head })).toEqual(["HEAD"]);
  });

  it("parseArgs: --all は値を取らず、--base とは一緒に使えない", () => {
    expect(parseArgs(["--all"])).toEqual({ termsFile: undefined, base: undefined, all: true });
    expect(parseArgs(["--all", "--terms", "t.txt"])).toEqual({ termsFile: "t.txt", base: undefined, all: true });
    expect(() => parseArgs(["--all", "--base", "x"])).toThrow(/一緒に使えません/);
    expect(() => parseArgs(["--all=yes"])).toThrow(/値を取りません/);
  });
});

describe("isBinaryFile", () => {
  it("拡張子から、バイナリと分かるものだけ（ロックファイルは含めない）", () => {
    expect(isBinaryFile("icons/a.png")).toBe(true);
    expect(isBinaryFile("package-lock.json")).toBe(false);
    expect(isBinaryFile(".env")).toBe(false);
  });
});

/**
 * 使い捨ての git リポジトリ（利用者の git の設定は読まない）を作る。run() は、コマンドとその部品（#119 で分けた）を
 * リポジトリの scripts/ に写して実行する（写したファイルは、commit しないので、中身は調べられない）。
 */
function createRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-privacy-repo-"));
  const dir = path.join(root, "repo");
  fs.mkdirSync(dir);
  const gitConfig = path.join(root, "gitconfig");
  fs.writeFileSync(gitConfig, "");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    PRIVACY_TERMS_FILE: "",
  };
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  const commit = (message = "c") => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  const run = (...args) => {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    for (const name of ["privacy-check.mjs", "privacyPatterns.mjs", "privacyGit.mjs"]) {
      fs.copyFileSync(path.join(process.cwd(), "scripts", name), path.join(dir, "scripts", name));
    }
    return spawnSync(process.execPath, [path.join(dir, "scripts", "privacy-check.mjs"), ...args], { env, encoding: "utf8" });
  };
  git("init", "-q");
  const remove = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, dir, git, write, commit, run, remove };
}

describe("コマンド全体（使い捨ての git リポジトリで実行する）", () => {
  it("重複指定は終了コード 2 にし、引数のエラーに個人の語のファイル名や入力値を出さない", () => {
    const repo = createRepo();
    try {
      for (const args of [["--all", "--all"], ["--terms=a", "--terms", "b"], ["--base", "a", "--base=b"]]) {
        expect(() => parseArgs(args)).toThrow(/重複/);
        const result = repo.run(...args);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain("重複");
      }
      const missing = path.join(repo.root, "fixture (1)", unixHome("dummy-user"));
      for (const args of [["--terms", missing], [missing], [`--all=${missing}`]]) {
        const result = repo.run(...args);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain("引数のエラー");
        expect(result.stderr).not.toContain("dummy-user");
      }
    } finally {
      repo.remove();
    }
  });

  it("git の表示設定にかかわらず、最初の commit の追加行と日本語の件名を調べる", () => {
    const repo = createRepo();
    try {
      repo.write("old.txt", fakeToken());
      repo.commit(fakeName());
      fs.rmSync(path.join(repo.dir, "old.txt"));
      repo.commit();
      repo.git("config", "log.showRoot", "false");
      repo.git("config", "i18n.logOutputEncoding", "CP932");
      const terms = path.join(repo.root, "terms.txt");
      fs.writeFileSync(terms, fakeName());
      const result = repo.run("--all", "--terms", terms);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toMatch(/^\[履歴 \w+\]:1  トークン類/m);
      expect(result.stdout).toMatch(/^\[コミットメッセージ\]:\d+  登録した個人の語/m);
    } finally {
      repo.remove();
    }
  });

  it.skipIf(process.platform === "win32")("壊れたリンクも実在するリンクも、リンク先のパスだけを検査する", () => {
    const repo = createRepo();
    try {
      const broken = path.join(repo.dir, "broken");
      fs.symlinkSync("old", broken);
      repo.write("existing", "元のファイル");
      repo.commit();
      fs.unlinkSync(broken);
      fs.unlinkSync(path.join(repo.dir, "existing"));
      // home の直前を英数字にすると、通常のサブディレクトリとして検出対象から外れる。
      const target = path.join(repo.root, "fixture (1)", unixHome("dummy-user"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, fakeToken());
      fs.symlinkSync(target, path.join(repo.dir, "existing"));
      fs.symlinkSync(target + ".missing", broken);
      const result = repo.run("--base", "HEAD");
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toContain("[作業ツリー] broken:1  ユーザー名つきのパス");
      expect(result.stdout).toContain("[作業ツリー] existing:1  ユーザー名つきのパス");
      expect(result.stdout).not.toContain("トークン類");
    } finally {
      repo.remove();
    }
  });

  it("サブモジュールのディレクトリを読めなかったファイルに数えない", () => {
    const repo = createRepo();
    try {
      repo.write("a.txt", "本文");
      repo.commit();
      repo.git("update-index", "--add", "--cacheinfo", "160000", repo.git("rev-parse", "HEAD"), "module");
      fs.mkdirSync(path.join(repo.dir, "module"));
      const result = repo.run("--all");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain("読めなかったファイル");
    } finally {
      repo.remove();
    }
  });

  // コミットの件名・ファイル名・UTF-16 の README.md・改行をまたぐ語を、履歴に入れて、実際に実行する。
  it("UTF-16 の README.md の履歴と、改行をまたぐ語を検出し、件名・ファイル名の中の値を、標準出力に出さない", () => {
    const repo = createRepo();
    try {
      // 1. ファイル名と件名に、個人の語とトークン
      // 中身にも検出があるので、場所の表示（[ファイル] <パス>）に、ファイル名の中の語が載る
      repo.write(`notes/${fakeName()}.txt`, `連絡 ${fakeToken()}\n`);
      repo.commit(`追加 ${fakeName()} ${fakeToken()}`);
      // 2. UTF-16LE の README.md に、改行をまたぐ語。3 で消す（履歴にだけ残る）
      repo.write("README.md", utf16le("# 題\n宛先は架空\n太郎 です\n"));
      repo.commit("README");
      const readmeCommit = repo.git("rev-parse", "--short", "HEAD");
      repo.write("README.md", utf16le("# 題\n"));
      // 3. UTF-8 のファイルにも、改行をまたぐ語。4 で消す
      repo.write("a.txt", "宛先は架空\n太郎です\n");
      repo.commit("a");
      const aCommit = repo.git("rev-parse", "--short", "HEAD");
      fs.rmSync(path.join(repo.dir, "a.txt"));
      repo.commit("b");

      const termsFile = path.join(repo.root, "terms.txt");
      fs.writeFileSync(termsFile, `${fakeName()}\n`);
      const result = repo.run("--terms", termsFile);

      const out = result.stdout;
      expect(result.status, result.stderr).toBe(1);
      // origin/main がない → HEAD の全履歴（4 件）
      expect(out).toContain("HEAD の全履歴（commit 4 件）");
      // 生の値（個人の語・トークン・件名）を出さない
      expect(out).not.toContain(fakeName());
      expect(out).not.toContain(fakeToken());
      expect(out).not.toContain("追加");
      // UTF-16 の README.md の履歴（改行をまたぐ語）と、UTF-8 の改行をまたぐ語
      expect(out).toMatch(new RegExp(`^\\[履歴 ${readmeCommit}\\]:複数行  登録した個人の語`, "m"));
      expect(out).toMatch(new RegExp(`^\\[履歴 ${aCommit}\\]:複数行  登録した個人の語`, "m"));
      // ファイル名・件名に含まれる値も、検出はする（伏せて）
      expect(out).toMatch(/^\[ファイル名\]:1 {2}登録した個人の語/m);
      expect(out).toMatch(/^\[コミットメッセージ\]:\d+ {2}トークン類/m);
      expect(out).toMatch(/^\[ファイル\] notes\/\S+\.txt:1 {2}トークン類/m);
    } finally {
      repo.remove();
    }
  }, 30_000); // git を何度も起動する。単独では 2 秒ほどだが、全体のテストの並列実行で負荷が高いと、既定の 5 秒を超えることがある
});

// ---- #107 の抜け穴の修正 ----

describe("追跡ファイルは、push される HEAD の中身を調べる（#107）", () => {
  it("作業ツリーで消した・削除した値も、HEAD に残っていれば検出する（commit していないだけの変更で、素通りさせない）", () => {
    const repo = createRepo();
    try {
      repo.write("edited.txt", `鍵 ${fakeToken()}\n`);
      repo.write("deleted.txt", `鍵 ${fakeToken()}\n`);
      repo.write("utf16.md", utf16le(`鍵 ${fakeToken()}\n`));
      repo.commit();
      repo.write("edited.txt", "消した\n");
      fs.rmSync(path.join(repo.dir, "deleted.txt"));
      repo.write("utf16.md", utf16le("消した\n"));

      // 履歴の範囲を空にして、ファイルの検査だけで見つかることを確かめる
      const result = repo.run("--base", "HEAD");

      expect(result.status, result.stderr).toBe(1);
      for (const name of ["edited.txt", "deleted.txt", "utf16.md"]) {
        expect(result.stdout).toContain(`[ファイル] ${name}:1  トークン類`);
      }
      // 作業ツリーで削除しただけのファイルは、「読めなかったファイル」ではない
      expect(result.stdout).not.toContain("読めなかったファイル");
      expect(result.stdout).not.toContain("[作業ツリー]");
    } finally {
      repo.remove();
    }
  }, 30_000);

  it("色と接頭辞の設定に依存せず履歴とステージだけに残る値を検出する", () => {
    const repo = createRepo();
    try {
      repo.git("config", "color.ui", "always");
      repo.git("config", "diff.noprefix", "true");
      repo.git("config", "diff.mnemonicPrefix", "true");
      repo.write("new b/image.png", Buffer.from([0, 255]));
      repo.write("a.txt", fakeToken());
      repo.commit();
      repo.git("branch", fakeToken());
      repo.write("a.txt", "clean");
      repo.commit();
      repo.write("a.txt", fakeToken());
      repo.git("add", "a.txt");
      repo.write("a.txt", "clean");
      const result = repo.run("--all");
      expect(result.stdout).toContain("[ブランチ名]");
      expect(result.stdout).not.toContain("UNDECODABLE");
      expect(result.stdout).toContain("[ステージ] a.txt");
      expect(result.stdout).toContain("[履歴 ");
      expect(result.stdout).not.toContain(fakeToken());
    } finally {
      repo.remove();
    }
  });

  it("commit していない作業ツリーの値も、「作業ツリー」として検出する（HEAD と同じ内容・改行コードだけの違いは、二重に数えない）", () => {
    const repo = createRepo();
    try {
      repo.write("edited.txt", "まだ何もない\n");
      repo.write("same.txt", `一行目\n鍵 ${fakeToken()}\n`);
      repo.write("crlf.txt", `一行目\n鍵 ${fakeToken()}\n`);
      repo.commit();
      repo.write("edited.txt", `鍵 ${fakeToken()}\n`);
      repo.write("crlf.txt", `一行目\r\n鍵 ${fakeToken()}\r\n`);
      repo.write("staged.txt", `鍵 ${fakeToken()}\n`);
      repo.git("add", "staged.txt");

      const result = repo.run("--base", "HEAD");

      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toContain("[作業ツリー] edited.txt:1  トークン類");
      expect(result.stdout).toContain("[作業ツリー] staged.txt:1  トークン類");
      expect(result.stdout).toContain("[ファイル] same.txt:2  トークン類");
      expect(result.stdout).toContain("[ファイル] crlf.txt:2  トークン類");
      expect(result.stdout).not.toContain("[作業ツリー] same.txt");
      expect(result.stdout).not.toContain("[作業ツリー] crlf.txt");
      expect(result.stdout).toContain("検出: 4 件");
    } finally {
      repo.remove();
    }
  }, 30_000);

  it("HEAD の中身が読めない文字コードなら、作業ツリーで直していても「読めなかったファイル」にする", () => {
    const repo = createRepo();
    try {
      repo.write("broken.txt", Buffer.from([0x41, 0xff, 0x42]));
      repo.commit();
      repo.write("broken.txt", "直した\n");

      const result = repo.run("--base", "HEAD");

      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toContain("読めなかったファイル: 1 個");
      expect(result.stdout).toContain("broken.txt（UNDECODABLE）");
    } finally {
      repo.remove();
    }
  }, 30_000);
});

describe("--base は、commit を指す値だけを受け付ける（#107）", () => {
  it("「-」で始まる値は、エラー（git log の追加のオプションとして解釈させない）", () => {
    expect(() => parseArgs(["--base=-S"])).toThrow(/「-」で始められません/);
    expect(() => parseArgs(["--base", "-G"])).toThrow(/「-」で始められません/);
  });

  it("コマンドは、「-」で始まる値・存在しない ref・commit でないものを、引数のエラー（終了コード 2）にして、検査を始めない", () => {
    const repo = createRepo();
    try {
      repo.write("a.txt", "x\n");
      repo.commit();
      for (const base of ["-S", "-Gx", "no-such-ref", "HEAD:a.txt", "HEAD..HEAD"]) {
        const result = repo.run(`--base=${base}`);
        expect([base, result.status]).toEqual([base, 2]);
        expect(result.stderr).toContain("引数のエラー");
        expect(result.stdout).toBe("");
      }
      expect(repo.run("--base", "HEAD").status).toBe(0);
    } finally {
      repo.remove();
    }
  }, 30_000);
});

describe("長い入力でも、線形の時間で終わる（#107）", () => {
  // 二乗の時間の正規表現では、この長さで 1 秒を超える。線形なら数 ms。
  it.each([
    ["スラッシュの連続", "/".repeat(60_000) + "x"],
    ["バックスラッシュの連続", "\\".repeat(60_000) + "x"],
    ["「@」のない英数字の連続（base64・圧縮済みのコードなど）", "a".repeat(60_000)],
  ])("%s", (_, text) => {
    const start = performance.now();
    expect(findIssues(text)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("直前の一致の続きや、区切りの連続の 2 つ目から始まる値は、これまでどおり検出する（線形化で、検出を減らさない）", () => {
    // 無害なアドレスの一致が終わった位置から、2 件目のアドレスが始まる
    expect(cats(["user@example.com", "-taro", "@", "gmail.com"].join(""))).toEqual(["メールアドレス"]);
    expect(cats(["/home/", "alice", "//home/", "bob"].join(""))).toEqual(["ユーザー名つきのパス", "ユーザー名つきのパス"]);
    expect(cats(["file:///", "home/", "alice"].join(""))).toEqual(["ユーザー名つきのパス"]);
    expect(cats(["file:///C:/", "Users/", "alice"].join(""))).toEqual(["ユーザー名つきのパス"]);
  });
});

describe("git の出力の解釈（HEAD の中身の読み取り）", () => {
  const a = "a".repeat(40);
  const b = "b".repeat(40);

  it("parseTree: git ls-tree -r -z の出力から、blob のパスと oid を取り出す（非 ASCII・空白・タブを含むパスも）。サブモジュールは除く", () => {
    const output = [`100644 blob ${a}\t新しい 資料.md`, `160000 commit ${b}\tvendor/sub`, `120000 blob ${b}\tdir/a\tb`, ""].join("\0");
    expect(parseTree(output)).toEqual([
      { path: "新しい 資料.md", oid: a },
      { path: "dir/a\tb", oid: b },
    ]);
    expect(parseTree("")).toEqual([]);
  });

  it("parseCatFileBatch: git cat-file --batch の出力を、大きさで区切って読む（中身の改行・NUL を区切りと取り違えない。missing は除く）", () => {
    const content = Buffer.from("一行目\n二行目\0\n", "utf8");
    const output = Buffer.concat([
      Buffer.from(`${a} blob ${content.length}\n`),
      content,
      Buffer.from(`\n${"c".repeat(40)} missing\n${b} blob 0\n\n`),
    ]);
    const blobs = parseCatFileBatch(output);
    expect([...blobs.keys()]).toEqual([a, b]);
    expect(blobs.get(a).equals(content)).toBe(true);
    expect(blobs.get(b).length).toBe(0);
  });
});

// #119: 部品の分け方（配布用ビルドの混入検査が、Git 向けのコマンドに依存しない）と、ロックファイルの定義の一本化
describe("privacy-check の部品の分け方（#119）", () => {
  it("leakCheck.mjs は、privacy-check.mjs ではなく、privacyPatterns.mjs から読む", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "scripts", "leakCheck.mjs"), "utf8");
    expect(source).toContain('from "./privacyPatterns.mjs"');
    expect(source).not.toContain('from "./privacy-check.mjs"');
  });

  it("ロックファイルは、LOCKFILE_NAMES の 4 種を、どの階層でも、中身を調べない。履歴の除外も、同じ一覧から作る", async () => {
    const { LOCKFILE_NAMES, isSkippedFile } = await import("./privacyPatterns.mjs");
    expect([...LOCKFILE_NAMES].sort()).toEqual(["npm-shrinkwrap.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);
    for (const name of LOCKFILE_NAMES) {
      expect(isSkippedFile(name)).toBe(true);
      expect(isSkippedFile(`a/b/${name}`)).toBe(true);
      expect(isSkippedFile(`a\\${name.toUpperCase()}`)).toBe(true);
      expect(isSkippedFile(`${name}.bak`)).toBe(false);
      expect(isSkippedFile(`x${name}`)).toBe(false);
    }
    const cli = fs.readFileSync(path.join(process.cwd(), "scripts", "privacy-check.mjs"), "utf8");
    expect(cli).toContain("LOCKFILE_NAMES.map((name) => `:(exclude,glob)**/${name}`)");
    expect(cli).not.toContain(":(exclude,glob)**/package-lock.json");
  });
});
