// @vitest-environment node
// scripts/measure.mjs を読み込んでも、計測は始まらない（main() のガード。#51）。
// 以前は、読み込んだだけで、引数の解釈・拡張機能の起動まで走り、関数を 1 つも単体テストできなかった。
// jsdom の URL は、fileURLToPath が受け付けない（e2e/helpers/suite.mjs が使う）ので、node の環境で動かす。
import { describe, expect, it, vi } from "vitest";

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
