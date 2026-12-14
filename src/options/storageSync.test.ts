import { describe, expect, it } from "vitest";
import { writeWithRollback } from "./storageSync";

describe("writeWithRollback", () => {
  it("書き込み中の自分の通知を識別でき、成功後も次の値を保持する", async () => {
    const ref = { current: "previous" };
    await writeWithRollback(ref, "next", async () => {
      expect(ref.current).toBe("next");
    });
    expect(ref.current).toBe("next");
  });

  it.each(["next", null])("失敗時は元の参照値へ戻し、同じ例外を返す（次の値=%s）", async (next) => {
    const ref: { current: string | null } = { current: "previous" };
    const error = new Error("write failed");
    await expect(writeWithRollback(ref, next, async () => { throw error; })).rejects.toBe(error);
    expect(ref.current).toBe("previous");
  });

  it("同期的な例外でも元に戻す", async () => {
    const ref = { current: "previous" };
    await expect(writeWithRollback(ref, "next", () => { throw new Error("sync failure"); })).rejects.toThrow("sync failure");
    expect(ref.current).toBe("previous");
  });

  it("書き込み中に受け取った別画面の変更を、失敗時の復元で消さない", async () => {
    const ref = { current: "previous" };
    await expect(writeWithRollback(ref, "next", async () => {
      ref.current = "external";
      throw new Error("write failed");
    })).rejects.toThrow("write failed");
    expect(ref.current).toBe("external");
  });
});
