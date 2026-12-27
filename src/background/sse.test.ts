import { describe, expect, it } from "vitest";
import { SseEventBuffer, flushSseEvents, takeSseEvents } from "./sse";

describe("takeSseEvents", () => {
  it("空行で区切られたイベントから、data を取り出す", () => {
    expect(takeSseEvents('data: {"a":1}\n\ndata: {"a":2}\n\n')).toEqual({ events: ['{"a":1}', '{"a":2}'], rest: "" });
  });

  it("区切りがまだ届いていない最後のイベントは、残りとして返す（次の読み込みに足す）", () => {
    expect(takeSseEvents('data: 1\n\ndata: {"par')).toEqual({ events: ["1"], rest: 'data: {"par' });
  });

  it("改行は、CRLF・CR・LF のいずれでもよい", () => {
    expect(takeSseEvents("data: 1\r\n\r\ndata: 2\r\rdata: 3\n\n").events).toEqual(["1", "2", "3"]);
  });

  it("1 行目の CRLF の途中（単独 CR で終わる）で切れても、次に続きが来れば 1 行の改行として読める", () => {
    const first = takeSseEvents("data: 1\r");
    expect(first.events).toEqual([]);
    const second = takeSseEvents(first.rest + "\ndata: 2\r\n\r\n");
    expect(second.events).toEqual(["1\n2"]);
  });

  it("チャンク末尾が改行＋CR（\\r\\n\\r・\\r\\r・\\n\\r）なら区切り確定として即座に放出し、次チャンク先頭の \\n は読み飛ばす", () => {
    for (const tail of ["\r\n\r", "\r\r", "\n\r"]) {
      const first = takeSseEvents(`data: 1${tail}`);
      expect(first.events, JSON.stringify(tail)).toEqual(["1"]);
      const second = takeSseEvents(first.rest + "\ndata: 2\n\n");
      expect(second.events, JSON.stringify(tail)).toEqual(["2"]);
    }
  });

  it("ストリーム終端（flush: true）では、末尾が単独 CR で終わっていても最終イベントを取りこぼさない", () => {
    const raw = 'data: {"finishReason":"STOP"}\r';
    expect(takeSseEvents(`${raw}\n\n`, { flush: true }).events).toEqual(['{"finishReason":"STOP"}']);
  });

  it("先頭に UTF-8 BOM（\\uFEFF）が付いていても、1 行目の data: を正しく認識する", () => {
    expect(takeSseEvents('\uFEFFdata: {"a":1}\n\n')).toEqual({ events: ['{"a":1}'], rest: "" });
  });

  it("複数行の data は、改行でつなぐ", () => {
    expect(takeSseEvents("data: a\ndata: b\n\n").events).toEqual(["a\nb"]);
  });

  it("data の後の空白は、先頭の 1 つだけ取り除く（なくてもよい）", () => {
    expect(takeSseEvents("data:  x\n\ndata:y\n\n").events).toEqual([" x", "y"]);
  });

  it("コメント行・data のないイベント・ほかのフィールドは、使わない", () => {
    expect(takeSseEvents(": keep-alive\n\nevent: ping\n\nid: 3\ndata: ok\n\n").events).toEqual(["ok"]);
  });

  it("何もなければ、空を返す", () => {
    expect(takeSseEvents("")).toEqual({ events: [], rest: "" });
  });
});

describe("flushSseEvents（ストリームの終端。#95）", () => {
  it("区切りの空行がないまま終わった最後のイベントも、取り出す", () => {
    expect(flushSseEvents('data: {"a":1}')).toEqual({ events: ['{"a":1}'], incomplete: false });
  });

  it("BOM・単独の CR で終わっていても、takeSseEvents と同じに正規化して取り出す", () => {
    expect(flushSseEvents('\uFEFFdata: {"a":1}\r')).toEqual({ events: ['{"a":1}'], incomplete: false });
  });

  it("書きかけの行（イベントにならない）が残っていたら、incomplete", () => {
    expect(flushSseEvents("dat")).toEqual({ events: [], incomplete: true });
    expect(flushSseEvents("event: ping\r\nid: 3")).toEqual({ events: [], incomplete: true });
  });

  it("空・空行・コメントだけなら、incomplete ではない", () => {
    expect(flushSseEvents("")).toEqual({ events: [], incomplete: false });
    expect(flushSseEvents("\n\r\n")).toEqual({ events: [], incomplete: false });
    expect(flushSseEvents(": keep-alive\n")).toEqual({ events: [], incomplete: false });
  });
});

describe("SseEventBuffer（少しずつ届く文字列。#262）", () => {
  it("どこで切れて届いても、同じイベントを順に取り出す", () => {
    const raw = '\uFEFFdata: {"a":1}\r\n\r\n: keep-alive\n\ndata: 2\r\rdata: 3\n\ndata: 4';
    for (let size = 1; size <= raw.length; size += 1) {
      const buffer = new SseEventBuffer(1_000);
      const events: string[] = [];
      for (let i = 0; i < raw.length; i += size) {
        const result = buffer.push(raw.slice(i, i + size));
        expect(result.status).toBe("ok");
        events.push(...result.events);
      }
      const last = buffer.finish("");
      expect(last.status).toBe("ok");
      expect([size, [...events, ...last.events]]).toEqual([size, ['{"a":1}', "2", "3", "4"]]);
    }
  });

  it("終端に、書きかけの行だけが残ったら incomplete", () => {
    const buffer = new SseEventBuffer(1_000);
    expect(buffer.push("data: 1\n\nda")).toEqual({ events: ["1"], status: "ok" });
    expect(buffer.finish("t")).toEqual({ events: [], status: "incomplete" });
  });

  it("区切りと一緒に届いたイベントも個別に上限を確かめる", () => {
    const whole = `data: ${"x".repeat(50)}\n\n`;
    expect(new SseEventBuffer(10).push(whole)).toEqual({ events: [], status: "too-large" });
    expect(new SseEventBuffer(10).finish(whole).status).toBe("too-large");
    expect(new SseEventBuffer(10).push("data: 1234\n\ndata: 5678\n\n").events).toEqual(["1234", "5678"]);
    const split = new SseEventBuffer(10);
    expect(split.push("data: 1234").status).toBe("ok");
    expect(split.push("5\n\n").status).toBe("too-large");
    expect(new SseEventBuffer(10).push(`${whole}data: 12345`)).toEqual({ events: [], status: "too-large" });
    expect(new SseEventBuffer(10).push("data: 1234").status).toBe("ok"); // ちょうど上限
  });

  it("終端では、最後に届いた分も含めて、上限を確かめる", () => {
    const buffer = new SseEventBuffer(10);
    expect(buffer.push("data: 123").status).toBe("ok");
    expect(buffer.finish("45")).toEqual({ events: [], status: "too-large" });
  });

  it("100 万字を 100 字ずつ受け取っても、最後の区切りで取り出せる", () => {
    const buffer = new SseEventBuffer(1_000_000);
    const chunk = "x".repeat(100);
    buffer.push("data: " + chunk.slice(6));
    for (let i = 1; i < 10_000; i++) buffer.push(chunk);
    expect(buffer.push("\r\n\r\n").events[0]?.length).toBe(999_994);
  });
});
