// 図表の描画アニメーションの「計画」。DOM に触れない純粋な計算だけを置く（単体テストの対象）。
// 実際のクラス付与・観測は draw.ts が行う。
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS } from "../shared/constants";

export type StepKind = "pop" | "draw" | "grow-y" | "grow-x" | "sweep" | "frame";

/**
 * 出方ごとの、実際の CSS アニメーションの時間（ミリ秒）。drawStyle.ts が CSS を作るときに使う（ここが唯一の定義）。
 * 実際に見て決めた値（弾ませず、線は少しゆっくり）。
 */
export const STEP_DURATIONS_MS: Record<StepKind, number> = {
  pop: 420,
  draw: 700,
  "grow-y": 650,
  "grow-x": 650,
  sweep: 420,
  frame: 540,
};

export const MAX_DRAW_CURSORS = 4;
// 文章など、カーソルを使わないブロックの開始間隔。
export const BLOCK_GAP_MS = 80;
/**
 * 単位ごとの保険のタイマーの余裕。描き始めた単位の予定の終わりから、この時間を過ぎても
 * アニメーションの終わり（animationend）が来なければ、その単位を完成形にする（タブが裏にあるなど）。
 */
export const SETTLE_MARGIN_MS = 600;

/**
 * 画面に入った単位を描き始めるのに必要な、見えている高さの割合。
 * 単位の高さのこの割合か、画面の高さのこの割合の、小さいほうが見えたら描き始める
 * （画面より背の高い図は、画面の高さで判定する）。
 */
export const VISIBLE_RATIO = 0.25;

/**
 * 単位が、描き始めてよいほど画面に入っているか。
 * @param top    単位の上端（画面の上端からの距離。getBoundingClientRect().top）
 * @param bottom 単位の下端
 * @param viewportHeight 画面の高さ（innerHeight）
 */
export function isVisibleEnough(top: number, bottom: number, viewportHeight: number): boolean {
  if (bottom < 0 || top > viewportHeight) return false;
  const visible = Math.min(bottom, viewportHeight) - Math.max(top, 0);
  const needed = Math.min((bottom - top) * VISIBLE_RATIO, viewportHeight * VISIBLE_RATIO);
  return visible >= needed;
}

/** 1 つの図表の要素を順につなぐ。上限を超える場合は各要素の所要時間を同じ比率で縮める。 */
export function planSteps(steps: readonly { kind: StepKind }[]): { delay: number; duration: number }[] {
  const total = steps.reduce((sum, step) => sum + STEP_DURATIONS_MS[step.kind], 0);
  const scale = Math.min(1, DRAW_UNIT_MAX_MS / total);
  let delay = 0;
  return steps.map(({ kind }) => {
    const duration = STEP_DURATIONS_MS[kind] * scale;
    const timing = { delay, duration };
    delay += duration;
    return timing;
  });
}

/**
 * 画面に入った単位（図・表・文章のブロック）の開始時刻を決める。
 * 合図からの経過時間ではなく、描画の待ち（次の単位が始められるまでの待ち）で期限を数える。
 * 合図から時間がたった後にスクロールして画面に入った単位や、生成が長引いた逐次の表示でも、
 * 待ちが短ければ描く。描画が追いつかないほど待ちが長い（DRAW_TOTAL_MAX_MS 以上）ときだけ、null（即表示）。
 * @param now    描画の合図からの経過時間
 * @param availableAt 前の単位が終わる（次が始められる）時刻
 */
export function scheduleUnit(now: number, availableAt: number): number | null {
  const start = Math.max(now, availableAt);
  return start - now >= DRAW_TOTAL_MAX_MS ? null : start;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BarDirection = "up" | "right";

const MIN_BARS = 3;

// 幅も高さも正の箱だけが、棒になりうる。
const isBarSized = (box: Box): boolean => box.width > 0 && box.height > 0;

/**
 * 棒グラフの棒を見つける。幅と下端がそろった 3 本以上は、下から伸びる棒（"up"）。
 * 高さと左端がそろった 3 本以上は、左から伸びる棒（"right"）。
 * ただし、伸びる方向の長さがすべて同じなら、値の違いを表す棒ではなく、並べた箱
 * （フローチャートの同じ大きさの箱など）とみなし、棒にしない。
 * 戻り値は boxes と同じ並びで、棒でなければ null。
 */
export function findBars(boxes: Box[]): (BarDirection | null)[] {
  // 同じ並び（key）に属する箱の数と、伸びる方向の長さの種類を数える。
  const group = (keyOf: (b: Box) => string, lengthOf: (b: Box) => number) => {
    const keys = boxes.map(keyOf);
    const counts = new Map<string, number>();
    const lengths = new Map<string, Set<number>>();
    boxes.forEach((box, i) => {
      // 幅か高さが 0 の箱は、棒ではないので、数えない（数えると、同じ高さの箱 2 個 + 高さ 0 の 1 個が、
      // 「長さ 2 種類・3 本」になり、棒グラフに化けた。#50）。
      if (!isBarSized(box)) return;
      const key = keys[i] as string;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      lengths.set(key, (lengths.get(key) ?? new Set<number>()).add(Math.round(lengthOf(box))));
    });
    return (i: number): boolean => {
      const key = keys[i] as string;
      return (counts.get(key) ?? 0) >= MIN_BARS && (lengths.get(key)?.size ?? 0) >= 2;
    };
  };
  const isUp = group((b) => `${Math.round(b.width)}:${Math.round(b.y + b.height)}`, (b) => b.height);
  const isRight = group((b) => `${Math.round(b.height)}:${Math.round(b.x)}`, (b) => b.width);

  return boxes.map((box, i) => {
    if (!isBarSized(box)) return null;
    if (isUp(i)) return "up";
    if (isRight(i)) return "right";
    return null;
  });
}
