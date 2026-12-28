// 処理のエラーと、状態の値の作り方（jobError.ts）。
import { describe, expect, it } from "vitest";
import { GeminiError } from "./gemini";
import { JobError, UNSUPPORTED_PAGE_MESSAGE, errorState, toErrorState } from "./jobError";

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

  it("文字列化できない例外でも UNKNOWN の状態を返す", () => {
    expect(toErrorState(Object.create(null))).toEqual({
      status: "error",
      code: "UNKNOWN",
      message: "予期しないエラーが発生しました: (表示できない値)",
    });
  });

  it("Error でない値が投げられても、落ちない", () => {
    expect(toErrorState(`文字列 ${key}`, [key])).toMatchObject({ status: "error", code: "UNKNOWN" });
    expect(JSON.stringify(toErrorState(`文字列 ${key}`, [key]))).not.toContain(key);
  });
});

describe("errorState", () => {
  it("エラーの状態は、コード・メッセージを持つ", () => {
    expect(errorState("EMPTY_PAGE", "本文がありません")).toEqual({
      status: "error",
      code: "EMPTY_PAGE",
      message: "本文がありません",
    });
  });

  it("実行できないページの文言は、1 か所で定める（#96）", () => {
    expect(UNSUPPORTED_PAGE_MESSAGE).toBe("このページでは PageViz を実行できません。");
  });

  it("JobError は、コードを保持し、toErrorState でそのコードの状態になる", () => {
    const error = new JobError("RENDER_FAILED", "表示に失敗");
    expect(error.code).toBe("RENDER_FAILED");
    expect(error.name).toBe("JobError");
    expect(toErrorState(error)).toEqual({ status: "error", code: "RENDER_FAILED", message: "表示に失敗" });
  });
});
