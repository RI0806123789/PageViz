// 処理のエラーと、状態の値の作り方（jobError.ts）。
import { describe, expect, it } from "vitest";
import { GeminiError } from "./gemini";
import { JobError, errorState, idleState, toErrorState } from "./jobError";

describe("toErrorState（API キーの伏せ字）", () => {
  // 偽のキー（8 文字以上。短い値は、ふつうの語を壊すので、伏せない）
  const key = "dummy-api-key-12345";

  it("予期しない例外のメッセージに、API キーが混ざっていても、状態（storage.session に保存・ポップアップに表示）には残さない", () => {
    const state = toErrorState(new Error(`fetch failed: https://example.com/?key=${key}`), [key]);

    expect(state).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(state)).not.toContain(key);
  });

  it("API 由来のエラー（GeminiError）のメッセージも、二重に通す", () => {
    const state = toErrorState(new GeminiError("API_ERROR", `HTTP 400: bad ${key}`), [key]);

    expect(state).toMatchObject({ status: "error", code: "API_ERROR" });
    expect(JSON.stringify(state)).not.toContain(key);
  });

  it("キーがなければ（前提確認の前に失敗したとき）、メッセージはそのまま", () => {
    expect(toErrorState(new Error("boom"))).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(toErrorState(new Error("boom")))).toContain("boom");
  });

  it("Error でない値が投げられても、落ちない", () => {
    expect(toErrorState(`文字列 ${key}`, [key])).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(toErrorState(`文字列 ${key}`, [key]))).not.toContain(key);
  });
});

describe("errorState・idleState", () => {
  it("エラーの状態は、コード・メッセージを持つ", () => {
    expect(errorState("EMPTY_PAGE", "本文がありません")).toEqual({
      status: "error",
      code: "EMPTY_PAGE",
      message: "本文がありません",
    });
  });

  it("待機の状態は、呼ぶたびに新しい値（受け取った側が変更しても、ほかに影響しない）", () => {
    const first = idleState();
    expect(first).toEqual({ status: "idle" });
    expect(idleState()).not.toBe(first);
  });

  it("JobError は、コードを保持し、toErrorState でそのコードの状態になる", () => {
    const error = new JobError("RENDER_FAILED", "表示に失敗");
    expect(error.code).toBe("RENDER_FAILED");
    expect(error.name).toBe("JobError");
    expect(toErrorState(error)).toEqual({ status: "error", code: "RENDER_FAILED", message: "表示に失敗" });
  });
});
