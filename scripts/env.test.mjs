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
