// フックの単体テストの道具（#126）。jsdom の上で、React（react-dom/client）にフックを描画させ、最新の戻り値を読む。
// テストの道具を新しく入れずに済むよう、React の act だけを使う。テストからだけ読み込むこと。
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";

// act の中で更新を流すことを、React に知らせる（知らせないと、警告が出る）
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export interface RenderedHook<T> {
  /** 最新の描画での、フックの戻り値。 */
  readonly current: () => T;
  readonly unmount: () => void;
}

export function renderHookForTest<T>(useHook: () => T): RenderedHook<T> {
  let latest: { value: T } | null = null;
  function Probe(): null {
    latest = { value: useHook() };
    return null;
  }
  const container = document.createElement("div");
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(createElement(Probe));
  });
  return {
    current: () => {
      if (!latest) throw new Error("まだ描画されていません。");
      return latest.value;
    },
    unmount: () => act(() => root.unmount()),
  };
}

/** マイクロタスクを流して、待っている Promise の続き（と、それによる描画）を済ませる。 */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
