// 逐次の表示（RENDER_START → RENDER_CHUNK（0 回以上）→ RENDER_END）の送信を、順序どおりに運ぶ。
//
// gemini.ts は、完結した単位が出来るたびに onUnit を呼ぶ。ここで、コンテンツスクリプトへの送信を、
// 前の送信が終わってから次を送る（直列。順序を守る）。生成の通信を止めないよう、送信の完了は待たず、
// 送信の失敗は、次の単位・終わりのときに投げて伝える。
//
// chrome.* に触れない（送信は deps.send で注入する）ので、単体テストできる（renderSession.test.ts）。
import type { ContentRequest } from "../shared/messages";
import { JobCancelledError } from "./cancel";

export interface RenderSessionDeps {
  /** 1 回の処理の識別子。古い処理の遅れた送信が、新しい処理の表示を壊さないために、すべての依頼に付ける。 */
  streamId: string;
  /**
   * コンテンツスクリプトへ依頼を送る。送れない・表示に失敗したときは投げる。
   * closed: 表示がすでに取り除かれている（利用者が閉じた・別の処理に置き換わった）。
   */
  send(request: ContentRequest): Promise<{ closed: boolean }>;
  /** 中止された（以降は、何も送らない）。 */
  isCancelled(): boolean;
  /** 最初の単位を送り始めた。重ねた表示が出ているかもしれない（失敗・中止のときに取り除く必要がある）。 */
  onStarted(): void;
}

// 関数のプロパティとして定義する（メソッドにすると、onUnit: session.onUnit のように切り離して渡したとき、this が外れうるため）。
export interface RenderSession {
  /** gemini.ts の onUnit に渡す。前の送信が失敗・中止していたら、ここで投げて、生成を打ち切る。 */
  readonly onUnit: (html: string, index: number) => void;
  /** 残りを送って、文書を閉じさせ、すべての送信が終わるのを待つ。失敗していたら投げる。 */
  readonly end: (html: string, truncated: boolean) => Promise<void>;
  /** 以降の未送信キューを抑止する（API エラーや途中切断のときも、残りの送信を止める）。 */
  readonly abort: () => void;
  /** 現在進行中の送信があれば、それが落ち着くまで待つ（例外は投げない）。 */
  readonly flush: () => Promise<void>;
}

export function createRenderSession(deps: RenderSessionDeps): RenderSession {
  const { streamId } = deps;
  // 送信の連鎖の中で更新される。オブジェクトに入れて読むので、TypeScript が、更新を見落として絞り込むことがない。
  const status: { failure?: { error: unknown }; stopped: boolean } = { stopped: false };
  let chain: Promise<void> = Promise.resolve();

  const throwIfFailed = (): void => {
    const { failure } = status;
    if (failure) throw failure.error;
  };

  const enqueue = (request: ContentRequest): void => {
    chain = chain.then(async () => {
      if (status.stopped || status.failure || deps.isCancelled()) return; // 停止・失敗・中止の後は、送らない
      deps.onStarted();
      try {
        const { closed } = await deps.send(request);
        // 表示がすでに取り除かれている。続きは送らず、中断する。
        if (closed) status.failure = { error: new JobCancelledError() };
      } catch (error) {
        status.failure = { error };
      }
    });
  };

  return {
    onUnit: (html, index) => {
      throwIfFailed();
      if (status.stopped || deps.isCancelled()) throw new JobCancelledError();
      enqueue(index === 0 ? { type: "RENDER_START", streamId, html } : { type: "RENDER_CHUNK", streamId, html });
    },
    end: async (html, truncated) => {
      throwIfFailed();
      if (status.stopped || deps.isCancelled()) throw new JobCancelledError();
      enqueue({ type: "RENDER_END", streamId, html, truncated });
      await chain;
      throwIfFailed();
    },
    abort: () => {
      status.stopped = true;
    },
    flush: async () => {
      await chain;
    },
  };
}
