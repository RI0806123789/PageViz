import { describe, expect, it } from "vitest";
import { describeApiError, parseApiError } from "./geminiError";

describe("parseApiError", () => {
  it("理由（details[].reason）・状態・メッセージを取り出す", () => {
    const info = parseApiError(400, {
      error: {
        message: "API key not valid.",
        status: "INVALID_ARGUMENT",
        details: [{ "@type": "x", reason: "API_KEY_INVALID" }, { message: "別の詳細" }],
      },
    });
    expect(info).toEqual({ status: 400, apiStatus: "INVALID_ARGUMENT", reason: "API_KEY_INVALID", message: "API key not valid." });
  });

  it("本文が空・想定外の形でも、例外にならない", () => {
    expect(parseApiError(500, undefined)).toEqual({ status: 500, apiStatus: undefined, reason: undefined, message: undefined });
    expect(parseApiError(500, null).status).toBe(500);
    expect(parseApiError(500, "文字列").status).toBe(500);
    expect(parseApiError(500, { error: { details: "配列でない" } }).reason).toBeUndefined();
  });

  it("空文字の reason は飛ばして、後続の有効な reason を拾う", () => {
    const info = parseApiError(400, {
      error: {
        details: [{ reason: "" }, { reason: "   " }, { reason: "API_KEY_INVALID" }],
      },
    });
    expect(info.reason).toBe("API_KEY_INVALID");
  });
});

describe("describeApiError", () => {
  it("API_KEY_INVALID だけを「キーが無効」とする（400 でも、理由がなければ別扱い）", () => {
    expect(describeApiError({ status: 400, reason: "API_KEY_INVALID" })).toContain("API キーが無効です");
    expect(describeApiError({ status: 400, message: "API key not valid. Please pass a valid API key." })).toContain("API キーが無効です");
    expect(describeApiError({ status: 400, message: "Invalid JSON payload" })).not.toContain("キーが無効");
  });

  it("有効期限切れのキーを、無効とは別に伝える", () => {
    expect(describeApiError({ status: 400, reason: "API_KEY_EXPIRED" })).toContain("有効期限が切れています");
  });

  it.each([
    [401, "認証に失敗しました"],
    [403, "この API キーでは利用できません"],
    [404, "モデルが見つかりません"],
    [429, "利用上限"],
    [500, "一時的に利用できません"],
    [503, "一時的に利用できません"],
    [418, "エラーを返しました"],
  ])("HTTP %i は、原因に合った文章にする", (status, expected) => {
    expect(describeApiError({ status })).toContain(expected);
  });

  it("技術的な詳細（HTTP ステータス・理由・Google のメッセージ）を添える", () => {
    const text = describeApiError({ status: 403, reason: "ACCESS_DENIED", message: "Permission denied on the service." });
    expect(text).toContain("（HTTP 403 ACCESS_DENIED: Permission denied on the service.）");
  });

  it("理由がなければ、状態（apiStatus）を添える", () => {
    expect(describeApiError({ status: 403, apiStatus: "PERMISSION_DENIED" })).toContain("HTTP 403 PERMISSION_DENIED");
  });

  it("メッセージに API キーが混ざっていたら伏せる", () => {
    const text = describeApiError({ status: 400, message: "bad key AIzaSECRET123 in request" }, ["AIzaSECRET123"]);
    expect(text).not.toContain("AIzaSECRET123");
    expect(text).toContain("***");
  });

  it("長すぎるメッセージは切り詰める（絵文字のサロゲートペアを途中で分断しない）", () => {
    const text = describeApiError({ status: 500, message: "x".repeat(1000) });
    expect(text.length).toBeLessThan(400);
    expect(text).toContain("…");

    // 159 文字の ASCII + 絵文字 "😀"（160 文字目が上位サロゲートになる境界）
    const emojiText = describeApiError({ status: 500, message: `${"a".repeat(159)}😀続き` });
    expect(emojiText).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(emojiText).toContain(`${"a".repeat(159)}…`);
  });
});
