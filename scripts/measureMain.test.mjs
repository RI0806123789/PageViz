// @vitest-environment node
// scripts/measure.mjs を読み込んでも、計測は始まらない（main() のガード。#51）。
// 以前は、読み込んだだけで、引数の解釈・拡張機能の起動まで走り、関数を 1 つも単体テストできなかった。
// jsdom の URL は、fileURLToPath が受け付けない（e2e/helpers/suite.mjs が使う）ので、node の環境で動かす。
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOutputDir, createWorkspace, prepareExtension } from "../e2e/helpers/suite.mjs";
import { measureOnce, startMeasureBrowser } from "./measureRun.mjs";

vi.mock("../e2e/helpers/suite.mjs", async (importOriginal) => ({
  ...(await importOriginal()),
  DIST: path.resolve("public"),
  prepareExtension: vi.fn(),
  createOutputDir: vi.fn(),
}));
vi.mock("./loadTs.mjs", () => ({ loadTsModules: async () => [{}, {}] }));
vi.mock("./measureRun.mjs", () => ({ startMeasureBrowser: vi.fn(), measureOnce: vi.fn() }));

describe("measure.mjs の main() のガード", () => {
  it("import しただけでは、何も動かさず（終了も、出力もしない）、main を公開する", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit が呼ばれました");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const module = await import("./measure.mjs");
      expect(typeof module.main).toBe("function");
      expect(exit).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      error.mockRestore();
      log.mockRestore();
    }
  });

  // --check の不合格（終了コード 1）と、区別できるようにする（#271）
  it.each([
    ["知らないオプション", ["--unknown-option"], /引数が正しくありません/],
    ["重複したオプション", ["--runs=1", "--runs=2"], /--runs の指定が重複/],
    ["存在しない --mock のファイル", ["--mock=does-not-exist.html"], /--mock のファイルが見つかりません/],
  ])("main に、%sを渡すと、メッセージを出して、終了コード 2 で終わる（引数は厳格）", async (_name, argv, message) => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { main } = await import("./measure.mjs");
      await expect(main(argv)).rejects.toThrow("exit");
      expect(exit).toHaveBeenCalledWith(2);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(message));
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});

describe("計測の後片付けと中断（#223）", () => {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const counts = () => signals.map((signal) => process.listenerCount(signal));
  const argv = ["--mock=e2e/fixtures/sample-artifact.html", "https://example.com/"];
  let before;
  let exitCode;
  let output;
  let workDir;
  let close;

  beforeEach(() => {
    before = counts();
    exitCode = process.exitCode;
    output = createWorkspace("measure-test");
    createOutputDir.mockReturnValue(output.dir);
    prepareExtension.mockImplementation((dir) => {
      workDir = dir;
      return dir;
    });
    close = vi.fn(async () => {});
    startMeasureBrowser.mockImplementation(async (held) => {
      const context = { close, newPage: async () => ({ close: async () => {} }) };
      held.launching = Promise.resolve({ context });
      return held.launching;
    });
    measureOnce.mockResolvedValue({ status: "skipped" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = exitCode;
    output.cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("通常終了でも例外でもリスナーを残さない", async () => {
    const { main } = await import("./measure.mjs");
    await main(argv);
    expect(counts()).toEqual(before);
    measureOnce.mockRejectedValueOnce(new Error("計測失敗"));
    await expect(main(argv)).rejects.toThrow("計測失敗");
    expect(counts()).toEqual(before);
    expect(fs.existsSync(workDir)).toBe(false);
  });

  it("準備中に中断したらブラウザを起動せず作業用のフォルダを消す", async () => {
    const { main } = await import("./measure.mjs");
    createOutputDir.mockImplementationOnce(() => {
      process.emit("SIGTERM");
      return output.dir;
    });
    await main(argv);
    expect(startMeasureBrowser).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(143);
    expect(fs.existsSync(workDir)).toBe(false);
    expect(counts()).toEqual(before);
  });

  it("起動中の中断は起動を待ってブラウザを閉じ、計測を始めない", async () => {
    const { main } = await import("./measure.mjs");
    startMeasureBrowser.mockImplementationOnce(async (held) => {
      held.launching = Promise.resolve().then(() => ({ context: { close } }));
      process.emit("SIGHUP");
      return held.launching;
    });
    await main(argv);
    expect(close).toHaveBeenCalledTimes(1);
    expect(measureOnce).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(129);
    expect(fs.existsSync(workDir)).toBe(false);
    expect(counts()).toEqual(before);
  });

  it("ブラウザを閉じる間に再度中断しても、終了を待ってプロファイルを消し、結果を残す", async () => {
    const { main } = await import("./measure.mjs");
    const result = { status: "skipped" };
    measureOnce.mockImplementationOnce(async () => {
      fs.mkdirSync(path.join(workDir, "profile"));
      process.emit("SIGINT");
      return result;
    });
    let duringClose;
    close.mockImplementationOnce(async () => {
      await Promise.resolve();
      duringClose = counts();
      process.emit("SIGINT");
      process.emit("SIGHUP");
    });
    await main(["--runs=2", ...argv]);
    expect(duringClose).toEqual(before.map((count) => count + 1));
    expect(measureOnce).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(130);
    expect(fs.existsSync(workDir)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(output.dir, "results.json"), "utf8"))).toEqual([result]);
    expect(counts()).toEqual(before);
  });
});
