// measure.mjs が、拡張機能のサービスワーカーの中に仕掛ける、計測用の記録（#51）。
// sw.evaluate に渡して、サービスワーカーの中で動かす。外の変数に頼らない（関数の文字列が、そのまま送られるため）。
// 拡張機能の本体は、変えない。
//   - fetch を包み、Gemini への通信（generateContent・streamGenerateContent）の時刻と本文を、self.__log・self.__raw に残す。
//     mock が null でなければ、実際には通信せず、その HTML を、約 600 文字ずつの SSE のイベントにして、少しずつ流す。
//   - chrome.tabs.sendMessage を包み、RENDER* の送信の時刻を、self.__log に残す（self.__sendHooked に、包めたかを残す）。

/**
 * @param {string | null} mock 流す HTML（実際の Gemini を呼ぶときは null）
 */
export function installProbe(mock) {
  self.__log = [];
  self.__raw = "";
  self.__contentType = "text/event-stream";
  const mark = (ev, extra = {}) => self.__log.push({ ev, t: performance.now(), ...extra });
  self.__mark = mark;
  const realFetch = self.fetch.bind(self);
  self.fetch = async (url, init) => {
    const requestUrl = typeof url === "string" ? url : "href" in url ? url.href : url.url;
    if (!/:(stream)?generateContent/i.test(requestUrl)) return realFetch(url, init);
    mark("request", { url: requestUrl.replace(/key=[^&]+/i, "key=***") });
    let response;
    if (mock !== null) {
      // 見本を、約 600 文字ずつの SSE のイベントにして、少しずつ流す（u フラグ: サロゲートペア（絵文字など）を、途中で分けない。#50）。
      const encoder = new TextEncoder();
      const chunks = mock.match(/[\s\S]{1,600}/gu) ?? [];
      let next = 0;
      const stream = new ReadableStream({
        async pull(controller) {
          if (init?.signal?.aborted) return controller.error(new DOMException("aborted", "AbortError"));
          if (next >= chunks.length) return controller.close();
          await new Promise((r) => setTimeout(r, 40));
          const last = next === chunks.length - 1;
          const event = { candidates: [{ content: { parts: [{ text: chunks[next] }] }, ...(last ? { finishReason: "STOP" } : {}) }] };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\r\n\r\n`));
          next += 1;
        },
      });
      response = new Response(stream, { headers: { "content-type": "text/event-stream" } });
    } else {
      response = await realFetch(url, init);
    }
    self.__contentType = response.headers.get("content-type") ?? "";
    mark("response", { status: response.status });
    if (!response.body) return response;
    // tee() を使うと、本体側が読み終えて controller.abort() した瞬間に記録側のストリームが AbortError で途中切断されうる。
    // 1 本のラッパでチャンク通過時に同期記録し、終端で TextDecoder の残りをフラッシュしてから下流へ渡す。
    const source = response.body.getReader();
    const decoder = new TextDecoder();
    let first = true;
    const loggedBody = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await source.read();
          if (done) {
            self.__raw += decoder.decode();
            mark("body-end");
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            if (first) {
              mark("first-byte");
              first = false;
            }
            self.__raw += decoder.decode(value, { stream: true });
          }
          controller.enqueue(value);
        } catch (error) {
          self.__raw += decoder.decode();
          mark("body-error", { message: String(error) });
          controller.error(error);
        }
      },
      cancel(reason) {
        return source.cancel(reason);
      },
    });
    return new Response(loggedBody, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  try {
    const realSend = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = (tabId, message, ...rest) => {
      if (typeof message?.type === "string" && message.type.startsWith("RENDER")) mark(message.type);
      return realSend(tabId, message, ...rest);
    };
    self.__sendHooked = true;
  } catch {
    self.__sendHooked = false;
  }
}

/** 1 回の計測の前に、記録を空にして、開始の印を付ける（sw.evaluate に渡す）。 */
export function resetProbe() {
  self.__log = [];
  self.__raw = "";
  self.__contentType = "text/event-stream";
  self.__mark("start");
}

/** 記録を読み出す（sw.evaluate に渡す）。 */
export function readProbe() {
  return { log: self.__log, raw: self.__raw, contentType: self.__contentType };
}
