// 図表の描画アニメーション（viewer の中で動く）。
// 生成された HTML の見た目はそのままに、図・グラフ・表・文章のブロックを「描画前の状態」にして待ち、
// 合図（VIEWER_PLAY）が来たら、画面に入ったものから順に出していく。
//   線・矢印 = 引かれる / 箱・文字・表の行 = 左から現れる / 棒 = 基線から伸びる
// 動きは viewer が決める。図と表には、描画の先端を追うカーソルを重ねる。
//
// 役割の分担:
//  - drawCollect.ts … 文書を走査して、描画の単位と、その中で順に出す要素を見つける（DOM を読むだけ）
//  - drawStyle.ts   … CSS と、要素への印の付け外し
//  - drawPlan.ts    … 開始時刻・棒の判定・時間定数（DOM に触れない計算。単体テストの対象）
//  - このファイル   … 観測（IntersectionObserver）・タイマー・状態（合図の前後、片付け）
//
// 守ること（失敗しても、必ず完成形が見える）:
//  - 隠すのは、このスクリプトが動いた後に、クラスを付けて行う（CSS だけで最初から隠さない）。
//  - 合図が来ない・途中で例外、のいずれでも、保険のタイマーが、隠した状態をすべて解いて完成形にする。
//  - 描き始めた単位は、アニメーションの終わり（animationend）が来なくても（タブが裏にあるなど）、
//    単位ごとの保険のタイマーで、予定の終わりの少し後に完成形にする。
//  - 描画の待ち（前の単位が終わるまでの待ち）が DRAW_TOTAL_MAX_MS を超える単位は、即表示する。
//  - 全体の期限は設けない。画面の外の単位は、いつスクロールして画面に入っても、その時点から描く
//    （合図から時間がたった後でも、カーソルつきで描く）。
//
// 逐次の表示（streaming）では、文書が書きかけのまま、完結した単位ごとに追記される。そのたびに extend() で、
// 追加された部分だけを対象に、描画前の状態を作る（すでに対象にした要素は、描画の後でも、やり直さない）。
// 終わり（finish）までは、描画が済んでも、片付けない（後から単位が届くため）。
import { VIEWER_PLAY_WAIT_MS } from "../shared/constants";
import { type CollectContext, type Step, collectChildren, stepRole } from "./drawCollect";
import { createDrawCursors } from "./drawCursors";
import { BLOCK_GAP_MS, MAX_DRAW_CURSORS, SETTLE_MARGIN_MS, isVisibleEnough, planSteps, scheduleUnit } from "./drawPlan";
import { STYLE, clearStep, markStep, startStep } from "./drawStyle";
import {
  addClass,
  addListener,
  clientHeightOf,
  createElementIn,
  localNameOf,
  docBody,
  docHead,
  docRoot,
  eventTargetOf,
  hasClass,
  isElement,
  removeClasses,
  rectOf,
  removeListener,
} from "./natives";

interface Unit {
  index: number;
  root: Element;
  steps: Step[];
}

export interface Drawing {
  /** 描画を始める（塗り替えが終わった合図）。 */
  play(): void;
  /** 逐次の表示で、文書に追記した後に呼ぶ。追加された部分を、描画の対象にする。 */
  extend(): void;
  /**
   * 画面の大きさが変わった後に呼ぶ。画面に一部だけ入って待っている図表が、描き始めてよい量まで見えたか確かめ直す
   * （観測は、図表に対する割合の段階をまたがないと知らせないので、背の高い図は、高さを広げても始まらなかった。#324）。
   */
  recheck(): void;
  /** 逐次の表示が終わった（これ以上、追記されない）。描画が済んだら、片付ける。 */
  finish(): void;
  /** 隠した状態をすべて解いて完成形にし、タイマーなどを片付ける。何度呼んでも安全。 */
  settle(): void;
}

// 暴走を避ける上限（生成物は約 1.5 万字（OUTPUT_BUDGET_CHARS）なので、通常はここに届かない）
const MAX_UNITS = 2_000;
const MAX_STEPS = 4_000;

/**
 * 描画前の状態を作る。生成された HTML を書き込んだ直後に呼ぶ。
 * 失敗したら（例外・対象なし）、何も変えずに null を返す。
 */
export function startDrawing(doc: Document, options: { streaming?: boolean } = {}): Drawing | null {
  // doc.body などは、直接読まない。生成物が、名前つきの要素（<img name="body"> など）で、覆い隠せるため
  // （DOM Clobbering。natives.ts）。doc.defaultView も同じなので、この文書の window を、直接使う
  // （viewer では、doc は、この window の document）。
  const maybeView = typeof window === "undefined" ? null : window;
  const maybeBody = docBody(doc);
  if (!maybeView || !maybeBody) return null;
  // 非 null と確かめた後の値を取り直す（下の関数宣言の中でも、絞り込みが効くように）。
  const view = maybeView;
  const body = maybeBody;
  const root = docRoot(doc);

  const streaming = options.streaming === true;
  const live = new Set<Element>(); // まだ隠した状態（クラスつき）の要素
  const units: Unit[] = [];
  const unitOfRoot = new Map<Element, Unit>();
  const pending: Unit[] = []; // 追加されたが、まだ観測を始めていない単位
  let stepCount = 0;
  let played = false;
  let settled = false;
  let ended = !streaming; // これ以上、追記されない（一括の表示では、最初から true）
  let playStart = 0;
  const cursorAvailableAt = Array<number>(MAX_DRAW_CURSORS).fill(0);
  let blockAvailableAt = 0;
  const cursors = createDrawCursors(doc, view, (el) => live.has(el));
  let observer: IntersectionObserver | null = null;
  const nearby = new Set<Unit>(); // 画面に一部でも入っているが、まだ描き始めていない単位
  let watchingScroll = false;
  let waitTimer: number | undefined;
  const unitTimers = new Set<number>(); // 描き始めた単位ごとの保険のタイマー
  let styleEl: HTMLStyleElement | null = null;

  // ---------- 対象の収集（描画前の状態を作る） ----------

  const context: CollectContext = {
    computed: (el) => view.getComputedStyle(el),
    known: new Set<Element>(),
    complete: new WeakSet<Element>(),
    addUnit(unitRoot, steps) {
      context.known.add(unitRoot);
      if (steps.length === 0 || units.length >= MAX_UNITS || stepCount + steps.length > MAX_STEPS) return;
      const unit: Unit = { index: units.length, root: unitRoot, steps };
      units.push(unit);
      unitOfRoot.set(unitRoot, unit);
      stepCount += steps.length;
      steps.forEach((step) => {
        live.add(step.el);
        markStep(step);
      });
      pending.push(unit);
    },
  };

  // ---------- 片付け ----------

  // 1 つの要素を、作者の指定どおりの見た目に戻す。すべて戻ったら、全体を片付ける。
  function release(el: Element): void {
    if (!live.delete(el)) return;
    clearStep(el);
    if (live.size === 0 && ended) settle();
  }

  // 隠した状態をすべて解いて、完成形にする。どの段が失敗しても、次の段に進む（途中で止まって、隠れたまま残さない）。
  // 先に、全体の隠し（html.pv-armed）を外す。CSS の隠す指定は、すべて html.pv-armed の下にあるので、
  // これだけで、要素ごとの印が残っていても、完成形が見える。
  function settle(): void {
    if (settled) return;
    settled = true;
    attempt(() => removeClasses(root, ["pv-armed"]));
    attempt(() => live.forEach(clearStep));
    live.clear();
    attempt(cursors.clear);
    attempt(() => view.clearTimeout(waitTimer));
    attempt(() => unitTimers.forEach((id) => view.clearTimeout(id)));
    unitTimers.clear();
    nearby.clear();
    attempt(() => observer?.disconnect());
    attempt(() => removeListener(doc, "scroll", onViewportChange, true));
    attempt(() => removeListener(doc, "animationend", onAnimationEnd, true));
    attempt(() => removeListener(doc, "animationcancel", onAnimationEnd, true));
    attempt(() => styleEl?.remove());
  }

  // 失敗しても、続ける（片付けの 1 段が、他の段を止めないように）。
  function attempt(action: () => void): void {
    try {
      action();
    } catch {
      // 無視する
    }
  }

  // 描画の途中（追記・合図・観測・タイマー）で例外が起きたら、アニメーションをやめて、完成形にする。
  // 例外を外へ出さない（描画のせいで、表示の処理や、後続の追記が、止まらないように）。
  function guarded(action: () => void): void {
    try {
      action();
    } catch {
      settle();
    }
  }

  function onAnimationEnd(event: Event): void {
    guarded(() => {
      // 擬似要素のアニメーションや、生成物独自の CSS アニメーション（pv-* 以外）で早期解除しない。
      if ("pseudoElement" in event && (event as AnimationEvent).pseudoElement !== "") return;
      if (
        "animationName" in event &&
        typeof (event as AnimationEvent).animationName === "string" &&
        !(event as AnimationEvent).animationName.startsWith("pv-")
      ) {
        return;
      }
      const target = eventTargetOf(event);
      if (isElement(target) && hasClass(target, "pv-on")) release(target);
    });
  }

  // ---------- 描画（合図の後） ----------

  function startUnit(unit: Unit): void {
    const now = view.performance.now() - playStart;
    const tag = localNameOf(unit.root);
    const usesCursor = tag === "svg" || tag === "table";
    const slot = cursorAvailableAt.indexOf(Math.min(...cursorAvailableAt));
    const available = usesCursor ? (cursorAvailableAt[slot] ?? 0) : blockAvailableAt;
    // 合図からの経過時間ではなく、描画の待ち（前の単位が終わるまで）で判定する。
    // 合図から時間がたった後に、スクロールして画面に入った単位も、待ちが短ければ描く。
    const start = scheduleUnit(now, available);
    if (start === null) {
      // 待ちが長すぎる分は、アニメーションせず、すぐ完成形にする。
      unit.steps.forEach((step) => release(step.el));
      return;
    }
    const wait = start - now;
    // 要素の多い図では、文字・目盛り・点の印はカーソルで追わず、まとめて出す（#82。drawPlan.planSteps）。
    const timings = planSteps(unit.steps.map((step) => ({ kind: step.kind, role: stepRole(step, tag === "svg") })));
    let endAt = start;
    for (const [i, { delay, duration }] of timings.entries()) {
      startStep(unit.steps[i]!.el, wait + delay, duration);
      // 並行して現れる要素があるので、最後に出終わる時刻を取る（配列の最後とは限らない）。
      endAt = Math.max(endAt, start + delay + duration);
    }
    if (usesCursor) {
      cursorAvailableAt[slot] = endAt;
      const traced = unit.steps.filter((_, i) => timings[i]?.traced === true);
      if (traced.length > 0) cursors.track(traced);
    } else {
      blockAvailableAt = start + BLOCK_GAP_MS;
    }
    // 保険: アニメーションの終わり（animationend）が来なくても、予定の終わりの少し後に、この単位を完成形にする。
    const timer = view.setTimeout(
      () =>
        guarded(() => {
          unitTimers.delete(timer);
          unit.steps.forEach((step) => release(step.el));
        }),
      endAt - now + SETTLE_MARGIN_MS,
    );
    unitTimers.add(timer);
  }

  // 画面に十分に入った単位から描く（1 px 入っただけで描き始めると、ほとんどが画面の外で終わるため）。
  // 同時に入ったものは、文書の並び順で担当を決める。
  function startVisible(): void {
    if (nearby.size === 0) return;
    const viewportHeight = clientHeightOf(root);
    [...nearby]
      .filter((unit) => {
        // 画面の高さが測れない（0）ときは、観測が「入った」と言ったものを、そのまま描く（隠れたまま残さない）。
        if (viewportHeight <= 0) return true;
        const rect = rectOf(unit.root);
        return isVisibleEnough(rect.top, rect.bottom, viewportHeight);
      })
      .sort((a, b) => a.index - b.index)
      .forEach((unit) => {
        nearby.delete(unit);
        observer?.unobserve(unit.root);
        startUnit(unit);
      });
  }

  function onViewportChange(): void {
    guarded(startVisible);
  }

  // 画面に入った単位から描く。画面の外の図を先に描き終えない（長い記事向け）。
  // 画面に一部でも入った単位を観測で拾い、十分に見えたかは、観測のたびと、スクロールのたびに確かめる
  // （画面より背の高い図は、見えている割合が大きくならないため、割合だけでは判定できない）。
  function observePending(): void {
    const batch = pending.splice(0);
    if (typeof view.IntersectionObserver !== "function") {
      batch.forEach(startUnit);
      return;
    }
    if (!watchingScroll) {
      watchingScroll = true;
      // 画面の大きさの変化は、観測の割合の段階（threshold）と、viewer/index.ts の resize からの recheck で拾う（ここで
      // window にリスナーを付けない。window の組み込みは、名前つきの要素で覆い隠せるため）。
      addListener(doc, "scroll", onViewportChange, true);
    }
    observer ??= new view.IntersectionObserver(
      (entries) =>
        guarded(() => {
          entries.forEach((entry) => {
            const unit = unitOfRoot.get(entry.target);
            if (unit === undefined) return;
            if (entry.isIntersecting) nearby.add(unit);
            else nearby.delete(unit);
          });
          startVisible();
        }),
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    batch.forEach((unit) => observer?.observe(unit.root));
  }

  // 以下の 3 つは、外（viewer/index.ts）から呼ばれる。途中で例外が起きても、外へ出さず、完成形にする。
  function play(): void {
    guarded(() => {
      if (played || settled) return;
      played = true;
      view.clearTimeout(waitTimer);
      playStart = view.performance.now();
      observePending();
    });
  }

  function extend(): void {
    guarded(() => {
      if (settled) return;
      collectChildren(body, context);
      if (played) observePending(); // 合図の後に届いた単位は、すぐ観測する（合図の前なら、合図まで待つ）
    });
  }

  function finish(): void {
    guarded(() => {
      if (settled || ended) return;
      ended = true;
      if (live.size === 0) settle();
    });
  }

  function recheck(): void {
    if (!settled) guarded(startVisible);
  }

  // ---------- 準備 ----------
  try {
    collectChildren(body, context);
    // 一括の表示で、対象がなければ、何もしない。逐次の表示は、後から単位が届くので、対象がなくても始める。
    if (units.length === 0 && !streaming) {
      live.forEach(clearStep);
      return null;
    }
    styleEl = createElementIn(doc, "style");
    styleEl.textContent = STYLE;
    (docHead(doc) ?? root).append(styleEl);
    addListener(doc, "animationend", onAnimationEnd, true);
    addListener(doc, "animationcancel", onAnimationEnd, true);
    addClass(root, "pv-armed");
    // 保険: 合図が来なければ（タブが裏にあるなど）、自分で完成形にする。
    waitTimer = view.setTimeout(settle, VIEWER_PLAY_WAIT_MS);
  } catch {
    settle();
    return null;
  }

  return { play, settle, extend, finish, recheck };
}
