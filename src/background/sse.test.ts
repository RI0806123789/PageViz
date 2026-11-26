import { describe, expect, it } from "vitest";
import { takeSseEvents } from "./sse";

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

  it("CRLF の途中（CR で終わる）で切れても、次に続きが来れば、1 つの区切りとして読める", () => {
    const first = takeSseEvents("data: 1\r\n\r");
    expect(first.events).toEqual([]);
    const second = takeSseEvents(first.rest + "\ndata: 2\n\n");
    expect(second.events).toEqual(["1", "2"]);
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
