// テスト用: Content-Length のない、大きな本体の HTTP 200 応答（#105）。
// 読まれた回数と、途中で打ち切られた（cancel された）かを記録する。
// 本体は maxChunks 回で終わるので、上限なしに読む実装でも、テストは固まらずに失敗する。
export function oversizedResponse(chunkChars: number, maxChunks: number, headers: Record<string, string> = {}) {
  const state = { pulls: 0, cancelled: false };
  const chunk = new TextEncoder().encode("a".repeat(chunkChars));
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulls === maxChunks) {
          controller.close();
          return;
        }
        state.pulls++;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    // 先読みさせない（読み手が求めた分だけを数える）
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { status: 200, headers }), state };
}
