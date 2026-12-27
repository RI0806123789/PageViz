import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSecretFileName, leakKindsOf, readAsText, scanBuildOutput } from "./leakCheck.mjs";

// 偽の値。このリポジトリのプライバシーチェックに、本物と誤認されないよう、文字列を分けて組み立てる。
const googleKey = () => ["AI", "zaSy", "A".repeat(33)].join("");
const devKey = "dev-key-value-123456";

describe("leakKindsOf", () => {
  it("新しい auth key の形も検出する", () => {
    expect(leakKindsOf("AQ." + "a".repeat(30), [])).toEqual(["Google API キーの形"]);
    expect(leakKindsOf("FAQ." + "a".repeat(30), [])).toEqual([]);
  });
  it("開発者のキーの値そのものを検出する", () => {
    expect(leakKindsOf(`const k = "${devKey}";`, [devKey])).toEqual(["キーの値"]);
  });

  it("前後の空白を除いたキーの URL エンコード形も検出する（#224）", () => {
    const key = [devKey, "/+ %"].join("");
    for (const encode of [encodeURIComponent, encodeURI]) {
      expect(leakKindsOf(`?key=${encode(key)}`, [` ${key} `])).toEqual(["キーの値"]);
    }
    expect(leakKindsOf(encodeURIComponent("++++"), ["++++"])).toEqual([]);
  });

  it("孤立サロゲートを含むキーは生の値だけを調べ、後続の検査も続ける", () => {
    const invalid = devKey + "\ud800";
    expect(leakKindsOf(invalid, [invalid])).toEqual(["キーの値"]);
    expect(leakKindsOf(devKey, [invalid, devKey])).toEqual(["キーの値"]);
  });

  it("アンダースコアはトークンの区切りとして扱い、英数字に続く形は除く（#216）", () => {
    const aws = ["AK", "IA", "A".repeat(16)].join("");
    const prefixes = ["gh" + "p_", "github_" + "pat_", "xox" + "b-", "s" + "k-"];
    for (const token of [...prefixes.map((prefix) => prefix + "a".repeat(24)), aws]) {
      expect(leakKindsOf(`backup_${token}_old`, [])).toEqual(["トークン類の形"]);
      expect(leakKindsOf(`a${token} 1${token}`, [])).toEqual([]);
    }
    expect(leakKindsOf(`${aws}a ${aws}1`, [])).toEqual([]);
  });

  it("値が分からなくても、Google API キー・トークン・秘密鍵の形を検出する（別のキーが書き込まれていた場合）", () => {
    expect(leakKindsOf(`x = "${googleKey()}"`, [])).toEqual(["Google API キーの形"]);
    expect(leakKindsOf(["gh", "p_", "a".repeat(30)].join(""), [])).toEqual(["トークン類の形"]);
    expect(leakKindsOf(["-----BEGIN ", "PRIVATE KEY-----"].join(""), [])).toEqual(["秘密鍵の形"]);
  });

  it("両方に当たれば、両方を返す。値そのものは、返さない", () => {
    const kinds = leakKindsOf(`${devKey} ${googleKey()}`, [devKey]);
    expect(kinds).toEqual(["キーの値", "Google API キーの形"]);
    expect(JSON.stringify(kinds)).not.toContain(devKey);
  });

  it("8 文字未満のダミーの値は、使わない（識別子・ふつうの文字列に、偶然一致して、ビルドを誤って失敗させない）", () => {
    expect(leakKindsOf('chrome.storage.get("apiKey"); const k = "k";', ["k", "apiKey", "key"])).toEqual([]);
    expect(leakKindsOf("普通のコード", ["", "   "])).toEqual([]);
  });

  it("ふつうのコードや、メールアドレスなどは、混入とは判断しない（秘密情報の形だけを見る）", () => {
    expect(leakKindsOf("const a = 1; // user@example.com", [])).toEqual([]);
  });
});

describe("isSecretFileName", () => {
  it("秘密情報を置くファイルの名前（.env・.pem・.key・id_rsa など）を、どの階層でも見分ける。公開鍵・ふつうの成果物は、含めない", () => {
    for (const file of [".env", ".env.local", "assets/.env.production", "test.pem", "a/b/server.key", "id_rsa", "keys/id_ed25519", "c.p12", "d.pfx"]) {
      expect([file, isSecretFileName(file)]).toEqual([file, true]);
    }
    for (const file of ["background.js", "manifest.json", "id_rsa.pub", "keyboard.js", "monkey.svg", "env.js"]) {
      expect([file, isSecretFileName(file)]).toEqual([file, false]);
    }
  });
});

describe("scanBuildOutput", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-dist-"));
    fs.mkdirSync(path.join(dir, "assets"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("成果物の中の、混入のあるファイルを、相対パスと種類で返す（サブディレクトリも）。バイナリは、読まない", () => {
    fs.writeFileSync(path.join(dir, "background.js"), `fetch("x", { headers: { k: "${devKey}" } })`);
    fs.writeFileSync(path.join(dir, "assets", "chunk.js"), `const k = "${googleKey()}";`);
    fs.writeFileSync(path.join(dir, "clean.js"), "console.log(1);");
    // バイナリ（PNG に見せかけた、キーを含むファイル）は、読まない
    fs.writeFileSync(path.join(dir, "icon.png"), devKey);

    const leaks = scanBuildOutput(dir, [devKey]).sort((a, b) => a.file.localeCompare(b.file));

    expect(leaks).toEqual([
      { file: path.join("assets", "chunk.js"), kinds: ["Google API キーの形"] },
      { file: "background.js", kinds: ["キーの値"] },
    ]);
  });

  it("ディレクトリへのリンクは、リンク先を読まずに検出する（#224）", () => {
    const file = path.join("assets", "parent");
    fs.symlinkSync(dir, path.join(dir, file), "junction");
    expect(scanBuildOutput(dir, [])).toEqual([{ file, kinds: ["シンボリックリンク"] }]);
  });

  it.skipIf(process.platform === "win32")("リンク先が存在しないファイルも検出する（#224）", () => {
    fs.symlinkSync("missing", path.join(dir, "link"));
    expect(scanBuildOutput(dir, [])).toEqual([{ file: "link", kinds: ["シンボリックリンク"] }]);
  });

  it("混入がなければ、空", () => {
    fs.writeFileSync(path.join(dir, "background.js"), "console.log('ok');");
    expect(scanBuildOutput(dir, [devKey])).toEqual([]);
  });
});

describe("拡張子の許可リストで素通りさせない（#48）", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-dist-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const privateKey = () => ["-----BEGIN ", "RSA PRIVATE KEY-----\nMIIB\n-----END ", "RSA PRIVATE KEY-----\n"].join("");

  it("dist/.env と dist/test.pem を、名前と中身の両方で検出する。拡張子のないファイル・.md の中身も読む", () => {
    fs.writeFileSync(path.join(dir, ".env"), `GEMINI_API_KEY=${devKey}\n`);
    fs.writeFileSync(path.join(dir, "test.pem"), privateKey());
    fs.writeFileSync(path.join(dir, "NOTES"), `key: ${googleKey()}`);
    fs.writeFileSync(path.join(dir, "readme.md"), `token ${["gh", "p_", "c".repeat(30)].join("")}`);
    fs.writeFileSync(path.join(dir, "clean.js"), "console.log(1);");

    const leaks = scanBuildOutput(dir, [devKey]).sort((a, b) => a.file.localeCompare(b.file));

    expect(leaks).toEqual([
      { file: ".env", kinds: ["秘密情報のファイル名", "キーの値"] },
      { file: "NOTES", kinds: ["Google API キーの形"] },
      { file: "readme.md", kinds: ["トークン類の形"] },
      { file: "test.pem", kinds: ["秘密情報のファイル名", "秘密鍵の形"] },
    ]);
  });

  it("中身が空・形に当たらない秘密情報のファイル（.key）も、名前で検出する", () => {
    fs.writeFileSync(path.join(dir, "server.key"), "");
    expect(scanBuildOutput(dir, [devKey])).toEqual([{ file: "server.key", kinds: ["秘密情報のファイル名"] }]);
  });

  it("BOM つき UTF-16LE のファイルの中のキーも、検出する", () => {
    fs.writeFileSync(path.join(dir, "data.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`x ${googleKey()}`, "utf16le")]));
    expect(scanBuildOutput(dir, [])).toEqual([{ file: "data.txt", kinds: ["Google API キーの形"] }]);
  });

  it("テキストとして読めないファイルも、Latin-1 として読み、ASCII のキーを見つける", () => {
    const file = path.join(dir, "blob.bin");
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0x00, 0xff, 0x10]), Buffer.from(devKey), Buffer.from([0x00])]));
    expect(readAsText(file)).toContain(devKey);
    expect(scanBuildOutput(dir, [devKey])).toEqual([{ file: "blob.bin", kinds: ["キーの値"] }]);
  });
});
