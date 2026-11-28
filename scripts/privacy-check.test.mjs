// プライバシーチェックの検出器のテスト。
// 検査用の値は、リポジトリ自体の検査に引っかからないよう、文字列を分けて組み立てる。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addedLinesFromLog, findIssues, loadTerms, mask, parseArgs, scanText, summarize } from "./privacy-check.mjs";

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
    for (const name of ["<USER>", "%USERNAME%", "$USER", "{user}", "USER", "username", "Public", "Default"]) {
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
    expect(parseArgs(["--terms", "terms.txt", "--base", "origin/main"])).toEqual({ termsFile: "terms.txt", base: "origin/main" });
  });

  it("--terms がなければ、環境変数 PRIVACY_TERMS_FILE を使う。--terms があれば、そちらが優先", () => {
    expect(parseArgs([], { PRIVACY_TERMS_FILE: "env.txt" })).toEqual({ termsFile: "env.txt", base: undefined });
    expect(parseArgs(["--terms", "arg.txt"], { PRIVACY_TERMS_FILE: "env.txt" }).termsFile).toBe("arg.txt");
  });

  it("値がない（末尾・次が別のオプション）ときは、未指定として扱い、別のオプションを値に取り違えない", () => {
    expect(parseArgs(["--terms"])).toEqual({ termsFile: undefined, base: undefined });
    expect(parseArgs(["--terms", "--base", "main"])).toEqual({ termsFile: undefined, base: "main" });
  });
});

describe("scanText", () => {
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
  it("追加された行（+）だけを、commit の表示つきで返す。削除・文脈・ファイルの見出し（+++）は除く", () => {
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
      "+++ b/b.txt",
      "+二つ目の commit で足した行",
      "",
    ].join("\n");

    expect(addedLinesFromLog(log)).toEqual([
      { where: "[履歴 abc1234 件名その一]", text: "足した行" },
      { where: "[履歴 def5678 件名その二]", text: "二つ目の commit で足した行" },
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
});
