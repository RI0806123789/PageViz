// 図表の描画アニメーションの「計画」。DOM に触れない純粋な計算だけを置く（単体テストの対象）。
// 実際のクラス付与・観測は draw.ts が行う。
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS } from "../shared/constants";

/** 1 つの要素の出方。pop = 現れる / draw = 線が引かれる / grow-y = 下から伸びる棒 / grow-x = 左から伸びる棒。 */
export type StepKind = "pop" | "draw" | "grow-y" | "grow-x";

/**
 * 出方ごとの、実際の CSS アニメーションの時間（ミリ秒）。drawStyle.ts が CSS を作るときに使う（ここが唯一の定義）。
 * 実際に見て決めた値（弾ませず、線は少しゆっくり）。
 */
export const STEP_DURATIONS_MS: Record<StepKind, number> = {
  pop: 420,
  draw: 700,
  "grow-y": 650,
  "grow-x": 650,
};

// 1 つの要素が出る（線が引かれる・箱が現れる・棒が伸びる）のにかかる時間の、計画上の目安。
// 出方ごとの実際の時間（STEP_DURATIONS_MS）の最短と最長の間に収める（drawPlan.test.ts が確かめる）。
export const STEP_DURATION_MS = 600;
/**
 * 期限を過ぎて始めた最後の単位も終わるまでの余裕。残りを片付ける保険のタイマー（settleDeadlineMs）で、
 * 最後の単位の要素が出終わるのを待つ分。
 */
export const SETTLE_MARGIN_MS = 600;

/** 描画の合図（または、逐次の表示の終わり）から、残りを片付けるまでの時間。 */
export function settleDeadlineMs(): number {
  return DRAW_TOTAL_MAX_MS + DRAW_UNIT_MAX_MS + SETTLE_MARGIN_MS;
}
// 図の中で、隣り合う要素が始まる間隔の上限。要素が多いと、1 つの図の上限に収まるよう詰める。
export const STEP_GAP_MS = 120;
// 文章などの 1 ブロックだけの単位で、次の単位が始まるまでの間隔。
export const BLOCK_GAP_MS = 80;
// 図の最後の要素が始まった後、次の単位が始まるまでの余白。
const UNIT_TAIL_MS = 200;

/** count 個の要素を順に出すときの、隣り合う要素の開始の間隔（ミリ秒）。 */
export function stepGap(count: number): number {
  if (count <= 1) return 0;
  const room = DRAW_UNIT_MAX_MS - STEP_DURATION_MS;
  return Math.max(0, Math.min(STEP_GAP_MS, room / (count - 1)));
}

export interface UnitSchedule {
  /** 描画の合図からの開始時刻。null なら、期限を過ぎているので、アニメーションせず即表示する。 */
  start: number | null;
  /** 単位の中の、隣り合う要素の開始の間隔。 */
  gap: number;
  /** 次の単位が始められる時刻（直列に並べるための目印）。 */
  next: number;
}

/**
 * 描画の期限（DRAW_TOTAL_MAX_MS）の数え方。
 *  - page: ページ全体を一度に書き込む場合。合図からの経過時間で数える（超えた分は、即表示）。
 *  - stream: 生成の途中から追記する場合。生成は長引きうるので、経過時間ではなく、描画の遅れ
 *            （次の単位が始められるまでの待ち）で数える。描画が追いつかないほど遅れたときだけ、即表示にする。
 */
export type ScheduleMode = "page" | "stream";

/**
 * 画面に入った単位（図・表・文章のブロック）の開始時刻を決める。
 * @param count  その単位の要素の数
 * @param now    描画の合図からの経過時間
 * @param cursor 前の単位が終わる（次が始められる）時刻
 */
export function scheduleUnit(count: number, now: number, cursor: number, mode: ScheduleMode = "page"): UnitSchedule {
  const start = Math.max(now, cursor);
  const overrun = mode === "stream" ? start - now : start;
  if (overrun >= DRAW_TOTAL_MAX_MS) return { start: null, gap: 0, next: cursor };
  const gap = stepGap(count);
  const span = count <= 1 ? BLOCK_GAP_MS : (count - 1) * gap + UNIT_TAIL_MS;
  return { start, gap, next: start + span };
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
