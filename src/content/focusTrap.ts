// 表示中のキーボードの操作対象を、オーバーレイに置く（#314）。
//
// 元のページは覆われて見えないので、フォーカスがそこに残ると、見えないリンクを順に通ることになる。表示が終わったら
// 閉じるボタンへ移し、閉じたら元の要素へ戻す。元のページの要素は書き換えない（inert などを付けない）。
//   - 図解の先頭からの Shadow+Tab: iframe の手前の見えない要素（.focus-edge）で受けて、閉じるボタンへ回す。
//   - 末尾（閉じるボタン）からの Tab: そのままブラウザーの操作欄へ抜ける（ブラウザーの操作は妨げない）。
//   - ブラウザーの操作欄から戻って、覆われたページの要素にフォーカスが来たら、図解へ移す。
// 限界: ページが <dialog>.showModal() を開いている間は、オーバーレイが inert なので、移せない。
import { activeElementOf, addListener, docBody, docRoot, docView, focusElement, isConnectedNode, ownerDocumentOf } from "./dom";

export interface FocusTrapOptions {
  host: HTMLElement;
  frame: HTMLIFrameElement;
  /** iframe の手前の、見えないフォーカス可能な要素 */
  edge: HTMLElement;
  closeButton: HTMLElement;
  /** 見張りの終わり */
  signal: AbortSignal;
  /** 表示中か（塗り替えの途中・引き戻し中は、false） */
  isActive: () => boolean;
}

/** フォーカスを閉じるボタンへ移し、表示中は、覆われたページへ抜けないようにする。 */
export function keepFocusInOverlay(options: FocusTrapOptions): void {
  const { host, frame, edge, closeButton, signal, isActive } = options;
  if (signal.aborted) return;
  const active = (): boolean => !signal.aborted && isActive();
  addListener(
    edge,
    "focus",
    () => {
      if (active()) focusElement(closeButton);
    },
    { signal },
  );
  // 移している間の focusin は無視する（ページ側も、フォーカスを囲い込んでいるときに、取り合いを繰り返さないため）
  let moving = false;
  // window の名前は、ページの名前つきの要素で覆い隠せるので、文書の window を、./dom の関数で取る
  const view = docView(document);
  if (view) addListener(
    view,
    "focusin",
    (event) => {
      // closed の Shadow DOM の中の要素は、外からは、ホストに見える
      if (moving || !active() || event.target === host) return;
      moving = true;
      try {
        focusElement(frame);
      } finally {
        moving = false;
      }
    },
    { capture: true, signal },
  );
  edge.hidden = false;
  focusElement(closeButton);
}

/**
 * オーバーレイを取り除いた後に、元の要素へフォーカスを戻す（スクロール位置は変えない）。
 * その間に、利用者がページの別の要素へ移していたら、何もしない。
 */
export function restoreFocus(doc: Document, previous: Element | null): void {
  const current = activeElementOf(doc);
  const body = docBody(doc);
  if (current !== null && current !== body && current !== docRoot(doc)) return;
  if (!previous || previous === body || !isConnectedNode(previous) || ownerDocumentOf(previous) !== doc) return;
  focusElement(previous);
}
