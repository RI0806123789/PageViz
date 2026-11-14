// プライバシーチェックの検出器のテスト。
// 検査用の値は、リポジトリ自体の検査に引っかからないよう、文字列を分けて組み立てる。
import { describe, expect, it } from "vitest";
import { findIssues, mask } from "./privacy-check.mjs";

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
