import { describe, expect, it, vi } from "vitest";
import type { ContentRequest } from "../shared/messages";
import { JobCancelledError } from "./cancel";
import { createRenderSession } from "./renderSession";

// 送信を、テストの好きなタイミングで完了させられる偽の送信先。
function createHarness(options: { cancelled?: () => boolean } = {}) {
  const sent: ContentRequest[] = [];
  const gates: { resolve: (value: { closed: boolean }) => void; reject: (error: unknown) => void }[] = [];
  const onStarted = vi.fn();
  const session = createRenderSession({
    streamId: "s1",
    send: (request) => {
      sent.push(request);
      return new Promise((resolve, reject) => gates.push({ resolve, reject }));
    },
    isCancelled: options.cancelled ?? (() => false),
    onStarted,
  });
  /** i 番目の送信を完了させ、連鎖が進むのを待つ。 */
  const settle = async (index: number, closed = false): Promise<void> => {
    await vi.waitFor(() => expect(gates.length).toBeGreaterThan(index));
    gates[index]!.resolve({ closed });
    await Promise.resolve();
  };
  return { session, sent, gates, onStarted, settle };
}

describe("createRenderSession（逐次の表示の送信）", () => {
  it("最初の単位は RENDER_START、続きは RENDER_CHUNK、終わりは RENDER_END。すべてに streamId を付ける", async () => {
    const { session, sent, onStarted, settle } = createHarness();

    session.onUnit("<a>", 0);
    await settle(0);
    session.onUnit("<b>", 1);
    await settle(1);
    const ending = session.end("</main>", true);
    await settle(2);
    await ending;

    expect(sent).toEqual([
      { type: "RENDER_START", streamId: "s1", html: "<a>" },
      { type: "RENDER_CHUNK", streamId: "s1", html: "<b>" },
      { type: "RENDER_END", streamId: "s1", html: "</main>", truncated: true },
    ]);
    expect(onStarted).toHaveBeenCalled();
  });

  it("前の送信が終わるまで、次を送らない（順序を守る）。onUnit は、送信の完了を待たずに戻る", async () => {
    const { session, sent, gates, settle } = createHarness();

    session.onUnit("<a>", 0); // 戻り値はなく、同期的に戻る
    session.onUnit("<b>", 1);
    session.onUnit("<c>", 2);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(gates).toHaveLength(1); // 1 つ目が終わるまで、2 つ目は送られない

    await settle(0);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await settle(1);
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((r) => (r as { html: string }).html)).toEqual(["<a>", "<b>", "<c>"]);
  });

  it("送信が失敗したら、次の単位のときに、そのエラーを投げる（生成を打ち切らせる）", async () => {
    const { session, sent, gates } = createHarness();
    const failure = new Error("送れなかった");

    session.onUnit("<a>", 0);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates[0]!.reject(failure);
    await vi.waitFor(() => expect(() => session.onUnit("<b>", 1)).toThrow(failure));

    expect(sent).toHaveLength(1); // 失敗の後は、続きを送らない
  });

  it("送信が失敗していたら、end でも投げる", async () => {
    const { session, gates } = createHarness();
    const failure = new Error("送れなかった");

    session.onUnit("<a>", 0);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates[0]!.reject(failure);

    await expect(session.end("", false)).rejects.toBe(failure);
  });

  it("表示がすでに取り除かれている（closed）と、次の単位で JobCancelledError を投げ、続きを送らない", async () => {
    const { session, sent, settle } = createHarness();

    session.onUnit("<a>", 0);
    await settle(0, true);

    await vi.waitFor(() => expect(() => session.onUnit("<b>", 1)).toThrow(JobCancelledError));
    expect(sent).toHaveLength(1);
  });

  it("end の最後の送信で closed が返っても、JobCancelledError を投げる", async () => {
    const { session, settle } = createHarness();

    session.onUnit("<a>", 0);
    await settle(0);
    const ending = session.end("", false);
    await settle(1, true);

    await expect(ending).rejects.toBeInstanceOf(JobCancelledError);
  });

  it("中止されていたら、onUnit は JobCancelledError を投げ、送り始めたことにもしない", () => {
    const { session, sent, onStarted } = createHarness({ cancelled: () => true });

    expect(() => session.onUnit("<a>", 0)).toThrow(JobCancelledError);
    expect(sent).toHaveLength(0);
    expect(onStarted).not.toHaveBeenCalled();
  });

  it("送信の待ち行列に入った後で中止されたら、残りは送らない", async () => {
    let cancelled = false;
    const { session, sent, settle } = createHarness({ cancelled: () => cancelled });

    session.onUnit("<a>", 0);
    session.onUnit("<b>", 1);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    cancelled = true;
    await settle(0);
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toHaveLength(1); // 2 つ目は、中止の後なので送られない
  });

  it("abort() を呼ぶと、未送信キューが抑止され（onStarted も呼ばれず）、flush() で進行中の送信完了を待てる", async () => {
    const { session, sent, onStarted } = createHarness();

    // まだマイクロタスクが走る前に abort すると、1 件も送られない
    session.onUnit("<a>", 0);
    session.abort();
    await session.flush();
    expect(sent).toHaveLength(0);
    expect(onStarted).not.toHaveBeenCalled();

    // 1 つ目が送信中に abort されたら、2 つ目は抑止しつつ 1 つ目の完了を flush で待てる
    const second = createHarness();
    second.session.onUnit("<a>", 0);
    second.session.onUnit("<b>", 1);
    await vi.waitFor(() => expect(second.sent).toHaveLength(1));
    second.session.abort();
    let flushed = false;
    const flushing = second.session.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    await second.settle(0);
    await flushing;
    expect(flushed).toBe(true);
    expect(second.sent).toHaveLength(1);
  });
});
