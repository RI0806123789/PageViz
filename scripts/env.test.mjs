import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envFileArgOf, readEnvFile, readGeminiKey, resolveEnvPath } from "./env.mjs";

describe("env.mjs", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-env-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("--env-file=<パス> を引数から探す。なければ undefined", () => {
    expect(envFileArgOf(["--dev", "--env-file=/x/.env"])).toBe("/x/.env");
    expect(envFileArgOf(["--dev"])).toBeUndefined();
  });

  it("書き方が正しくない指定（空白区切り・値なし・空のパス）は、エラー（キーなしとして、混入検査を素通りさせない）", () => {
    expect(() => envFileArgOf(["--env-file", "/x/.env"])).toThrow(/--env-file=<パス>/);
    expect(() => envFileArgOf(["--env-file"])).toThrow(/--env-file=<パス>/);
    expect(() => envFileArgOf(["--env-file="])).toThrow(/空/);
    expect(() => envFileArgOf(["--env-file=   "])).toThrow(/空/);
  });

  it("読み込み先は、--env-file があればそれ、なければ root の .env", () => {
    expect(resolveEnvPath(dir, undefined)).toBe(path.join(dir, ".env"));
    expect(resolveEnvPath(dir, "custom.env")).toBe(path.resolve("custom.env"));
  });

  it("ファイルがなければ、空。あれば、キーと値を読む（GEMINI_API_KEY は前後の空白を除く）", () => {
    const file = path.join(dir, ".env");
    expect(readEnvFile(file)).toEqual({});
    expect(readGeminiKey(file)).toBe("");

    fs.writeFileSync(file, "GEMINI_API_KEY=  dummy-value  \nOTHER=1\n");
    expect(readEnvFile(file)).toMatchObject({ OTHER: "1" });
    expect(readGeminiKey(file)).toBe("dummy-value");
  });

  it("UTF-8 の BOM つき（メモ帳などが付ける）でも、最初のキーを読める（BOM を残すと、キーの名前が崩れて、キーなしになる）", () => {
    const file = path.join(dir, ".env");
    fs.writeFileSync(file, "﻿GEMINI_API_KEY=bom-test-value\r\nOTHER=1\r\n");
    expect(readGeminiKey(file)).toBe("bom-test-value");
    expect(readEnvFile(file)).toMatchObject({ OTHER: "1" });
  });

  it("BOM つきの UTF-16LE・UTF-16BE（Windows PowerShell 5 の > の出力など）でも、キーを読める（黙って、キーなしにしない。#107）", () => {
    const file = path.join(dir, ".env");
    const le = Buffer.from("\uFEFFGEMINI_API_KEY=utf16-test-value\r\nOTHER=1\r\n", "utf16le");
    fs.writeFileSync(file, le);
    expect(readGeminiKey(file)).toBe("utf16-test-value");
    expect(readEnvFile(file)).toMatchObject({ OTHER: "1" });
    fs.writeFileSync(file, Buffer.from(le).swap16());
    expect(readGeminiKey(file)).toBe("utf16-test-value");
  });

  it("文字コードが分からないファイル（BOM のない UTF-16・不正な UTF-8）は、エラー（値は、エラー文に出さない）", () => {
    const file = path.join(dir, ".env");
    for (const bytes of [Buffer.from("GEMINI_API_KEY=utf16-test-value\n", "utf16le"), Buffer.from([0x41, 0x3d, 0xff, 0x0a])]) {
      fs.writeFileSync(file, bytes);
      expect(() => readGeminiKey(file)).toThrow(/読めません/);
      expect(() => readGeminiKey(file)).toThrow(expect.objectContaining({ message: expect.not.stringContaining("utf16-test-value") }));
    }
  });

  it("明示した（required）のに存在しない・ディレクトリは、エラー。明示しない既定の .env がなければ、空", () => {
    expect(() => readEnvFile(path.join(dir, "missing.env"), { required: true })).toThrow(/見つかりません/);
    expect(() => readGeminiKey(path.join(dir, "missing.env"), { required: true })).toThrow(/見つかりません/);
    expect(() => readEnvFile(dir)).toThrow(/ディレクトリ/);
    expect(readGeminiKey(path.join(dir, "missing.env"))).toBe("");
  });

  it("OS の環境変数の GEMINI_API_KEY は使わない（.env のファイルだけを読む）", () => {
    const previous = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "from-os-environment";
    try {
      expect(readGeminiKey(path.join(dir, "missing.env"))).toBe("");
    } finally {
      if (previous === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = previous;
    }
  });
});
