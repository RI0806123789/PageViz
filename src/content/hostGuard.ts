// ホストの改変への備え（#46）。overlay.ts から分けた（#51）。
//
// ホスト（<div id="pageviz-root">）は、ページの Light DOM にあるので、ページのスクリプトから触れる:
//   host.style.setProperty("display", "none", "important")・host.inert = true・
//   host.hidden = true・class の追加 … 結果を隠す・操作できなくする（閉じるボタンも押せない）
//   host.remove()・別の要素への移動                                       … 結果を取り除く
// どれも、以前は見張っておらず、OVERLAY_CLOSED も送られないので、ポップアップは「図解を表示しています。」のまま、
// 画面だけを、ページの偽の画面に差し替えられた。
// 属性の変更は、元に戻し（Top Layer にも載せ直す）、文書からの取り外し・移動は、表示を終わりにして、OVERLAY_CLOSED を送る。
// 取り外された iframe は、読み込み直しになり、結果を失うので、元に戻せない（状態を正直にするほうを選ぶ）。
//
// 限界: ページが <html> に inert を付けると、ホストも操作できなくなる（inert は、Top Layer の要素にも、祖先から及ぶ）。
// 元のページの要素は書き換えない方針なので、これは、戻さない。
import { addListener, docRoot, isConnectedNode, parentElementOf } from "./dom";

/** ホストの属性を、持つべき値（id・style）に戻す。何かを戻したら true。 */
export function restoreHostAttributes(host: HTMLElement, hostAttributes: ReadonlyMap<string, string>): boolean {
  let changed = false;
  for (const name of host.getAttributeNames()) {
    if (!hostAttributes.has(name)) {
      host.removeAttribute(name);
      changed = true;
    }
  }
  for (const [name, value] of hostAttributes) {
    if (host.getAttribute(name) !== value) {
      host.setAttribute(name, value);
      changed = true;
    }
  }
  return changed;
}

export interface HostGuardOptions {
  host: HTMLElement;
  /** 結果を表示する iframe（同じ場所へ付け直されると、読み込み直しになり、結果が消える） */
  frame: HTMLIFrameElement;
  /** ホストが持つべき属性。ページが書き換えたら、これに戻す */
  hostAttributes: ReadonlyMap<string, string>;
  /** 見張りの終わり（abort されたら、観測を片付ける） */
  signal: AbortSignal;
  /** 見張る状態か（表示が現行で、引き戻し中でない）。false なら、何もしない。 */
  isActive: () => boolean;
  /** 結果を失った（取り外された・別の要素へ移された・iframe が読み込み直された）。表示を終わりにして、伝える。 */
  onLost: () => void;
  /** 属性を戻した。ホストを隠している間に、ページが自分の要素を重ねた場合に備えて、呼び出し側が、載せ直す。 */
  onAttributesRestored: () => void;
}

export function guardHost(options: HostGuardOptions): void {
  const { host, frame, hostAttributes, signal } = options;
  if (signal.aborted) return;

  const active = (): boolean => options.isActive() && !signal.aborted;

  const initialRoot = docRoot(document);
  const check = (records: MutationRecord[] = []): void => {
    if (!active()) return;
    const detached = records.some((record) => Array.from(record.removedNodes).some((node) => node === host || node === initialRoot));
    if (detached || !initialRoot || docRoot(document) !== initialRoot || !isConnectedNode(host) || parentElementOf(host) !== initialRoot) {
      options.onLost(); // 取り外された・別の要素へ移された
      return;
    }
    if (restoreHostAttributes(host, hostAttributes)) options.onAttributesRestored();
  };

  // 配置の変更に加え、iframe 自身の再読み込みでも結果の消失を検出する。
  let frameLoads = 0;
  addListener(
    frame,
    "load",
    () => {
      frameLoads += 1;
      if (frameLoads > 1 && active()) options.onLost();
    },
    { signal },
  );

  const attributes = new MutationObserver(check);
  attributes.observe(host, { attributes: true });
  // 取り外し: ホストの親（<html>）の子の変化と、文書の子の変化（<html> ごと差し替え）を見る。
  const placement = new MutationObserver(check);
  placement.observe(document, { childList: true });
  if (initialRoot) placement.observe(initialRoot, { childList: true });
  signal.addEventListener(
    "abort",
    () => {
      attributes.disconnect();
      placement.disconnect();
    },
    { once: true },
  );
  // 上の観測は、後からの変化しか知らせない。見張りを始める前に書き換えられていた分を、ここで戻す（#106）。
  check();
}
