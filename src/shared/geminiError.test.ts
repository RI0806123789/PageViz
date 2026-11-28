import { describe, expect, it } from "vitest";
import { describeApiError, parseApiError, redactSecrets } from "./geminiError";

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

  describe("秘密の値（API キー）の伏せ字", () => {
    // 偽の値（Google API キーと同じ形・同じ長さ）。リポジトリのプライバシーチェックや、秘密情報のスキャナに、
    // 本物のキーと誤認されないよう、1 つの文字列リテラルとしては書かず、実行時に組み立てる。
    const KEY = ["AI", "zaSyExampleKey1234567890abcdefghijklmn"].join("");

    it("渡された値の前後に空白があっても、空白を除いた値で伏せる", () => {
      const text = describeApiError({ status: 400, message: `bad key ${KEY} in request` }, [`  ${KEY}\n`]);
      expect(text).not.toContain(KEY);
      expect(text).toContain("***");
    });

    it("URL にエンコードされた形（encodeURIComponent・encodeURI）も伏せる", () => {
      const key = "key with/slash+plus=and spaces 12345";
      const message = `url: ?key=${encodeURIComponent(key)} / ${encodeURI(key)}`;
      const text = describeApiError({ status: 400, message }, [key]);
      expect(text).not.toContain(encodeURIComponent(key));
      expect(text).not.toContain(encodeURI(key));
      expect(text.match(/\*\*\*/g)).toHaveLength(2);
    });

    it("大文字・小文字が違う形でも伏せる", () => {
      const text = describeApiError({ status: 400, message: `bad ${KEY.toUpperCase()} and ${KEY.toLowerCase()}` }, [KEY]);
      expect(text.toLowerCase()).not.toContain(KEY.toLowerCase());
      expect(text.match(/\*\*\*/g)).toHaveLength(2);
    });

    it("複数の値に、部分文字列の関係があっても、長い方から伏せるので、残骸が出ない", () => {
      const short = "SECRET-PREFIX-12345";
      const long = `${short}-and-the-rest-of-it`;
      // 短い方を先に置き換えると、「-and-the-rest-of-it」が残ってしまう
      for (const order of [[short, long], [long, short]]) {
        const text = describeApiError({ status: 400, message: `key=${long}` }, order);
        expect(text).not.toContain("and-the-rest");
        expect(text).not.toContain(short);
      }
    });

    it("理由（reason）・状態（apiStatus）にも、伏せ字を適用する", () => {
      const viaReason = describeApiError({ status: 400, reason: `INVALID_${KEY}` }, [KEY]);
      expect(viaReason).not.toContain(KEY);
      const viaStatus = describeApiError({ status: 400, apiStatus: `STATUS_${KEY}` }, [KEY]);
      expect(viaStatus).not.toContain(KEY);
    });

    it("切り詰めの境目にまたがるキーも、先に伏せるので、一部が残らない", () => {
      // 160 文字目の手前で、キーが始まる（切り詰めるとキーの前半が残る位置）
      const message = `${"a".repeat(150)}${KEY}`;
      const text = describeApiError({ status: 500, message }, [KEY]);
      expect(text).not.toContain(KEY.slice(0, 10));
    });

    it("短い値（ダミーのキー・断片）は伏せない。エラー文の、ふつうの語を壊さない", () => {
      const text = describeApiError({ status: 400, message: "bad request: k is not valid" }, ["k", "bad", "", "  "]);
      expect(text).toContain("bad request: k is not valid");
      expect(text).not.toContain("***");
    });

    it("redactSecrets: 秘密がなければ、そのまま返す。正規表現の特殊文字を含む値も、安全に扱う", () => {
      expect(redactSecrets("普通の文", [])).toBe("普通の文");
      const tricky = "a.b*c+d?e(f)[g]{h}|i^j$k\\l-12345";
      expect(redactSecrets(`x ${tricky} y`, [tricky])).toBe("x *** y");
      // 値の「.」が、任意の 1 文字として扱われない
      expect(redactSecrets("aXb*c+d?e(f)[g]{h}|i^j$k\\l-12345", [tricky])).toContain("aXb");
    });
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
