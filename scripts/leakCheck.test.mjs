import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isTextAsset, leakKindsOf, scanBuildOutput } from "./leakCheck.mjs";

// 偽の値。このリポジトリのプライバシーチェックに、本物と誤認されないよう、文字列を分けて組み立てる。
const googleKey = () => ["AI", "zaSy", "A".repeat(33)].join("");
const devKey = "dev-key-value-123456";

describe("leakKindsOf", () => {
  it("開発者のキーの値そのものを検出する", () => {
    expect(leakKindsOf(`const k = "${devKey}";`, [devKey])).toEqual(["キーの値"]);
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

describe("isTextAsset", () => {
  it("テキストの成果物だけを、読む（画像・フォントなどのバイナリは、読まない）", () => {
    for (const file of ["background.js", "popup.html", "manifest.json", "assets/index.css", "icons/a.svg", "x.js.map"]) {
      expect([file, isTextAsset(file)]).toEqual([file, true]);
    }
    for (const file of ["icons/icon-16.png", "font.woff2", "a.wasm", "photo.jpg"]) {
      expect([file, isTextAsset(file)]).toEqual([file, false]);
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

  it("混入がなければ、空", () => {
    fs.writeFileSync(path.join(dir, "background.js"), "console.log('ok');");
    expect(scanBuildOutput(dir, [devKey])).toEqual([]);
  });
});
