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

  it("main に、知らないオプションを渡すと、メッセージを出して、終了コード 1 で終わる（引数は厳格）", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { main } = await import("./measure.mjs");
      await expect(main(["--unknown-option"])).rejects.toThrow("exit");
      expect(exit).toHaveBeenCalledWith(1);
      expect(error).toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});
