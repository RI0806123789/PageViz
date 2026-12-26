// 図表の描画アニメーションの「計画」。DOM に触れない純粋な計算だけを置く（単体テストの対象）。
// 実際のクラス付与・観測は draw.ts が行う。
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS } from "../shared/constants";

export type StepKind = "pop" | "draw" | "grow-y" | "grow-x" | "sweep" | "swell" | "frame";

/**
 * 出方ごとの、実際の CSS アニメーションの時間（ミリ秒）。draw.ts が、段ごとに --pv-ms で設定する（ここが唯一の定義）。
 * 実際に見て決めた値（弾ませず、線は少しゆっくり）。
 */
export const STEP_DURATIONS_MS: Record<StepKind, number> = {
  pop: 420,
  draw: 700,
  "grow-y": 650,
  "grow-x": 650,
  sweep: 420,
  swell: 420,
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

/**
 * 図の中での要素の役割（#82）。図の要素が多く、1 つの図の上限（DRAW_UNIT_MAX_MS）に収まらないときだけ使う。
 *  - "lead"  … 主役の線（塗りのない折れ線・曲線。推移の線や、矢印の線）。カーソルで追い、最低の時間を確保する
 *  - "shape" … そのほかの形（軸などの直線・棒・箱・面）。カーソルで追う
 *  - "aux"   … 補助の要素（文字・目盛りの点線・点の印）。カーソルで追わず、直前の形を描き終えたところで、まとめて出す
 * 役割を持たない要素は "shape" とみなす。
 */
export type StepRole = "lead" | "shape" | "aux";

/** 主役の線（"lead"）に確保する、最低の描画時間。 */
export const LEAD_MIN_MS = 600;
/** 主役の線の最低時間に回してよい、カーソルで追う時間の割合の上限（ほかの形が残らないほど、線に取らない）。 */
const LEAD_SHARE_MAX = 0.6;
/** 補助の要素の、1 つあたりの時間の上限。 */
export const AUX_MAX_MS = 420;
/** まとめて出す補助の要素を、少しずつずらす間隔と、1 つのまとまりの中でずらす幅の上限。 */
export const AUX_STAGGER_MS = 30;
export const AUX_SPREAD_MAX_MS = 300;

export interface StepTiming {
  delay: number;
  duration: number;
  /** カーソルで追うか。追わない要素は、ほかの要素と並行して現れる。 */
  traced: boolean;
}

/**
 * 1 つの図表の要素の時間を決める。
 * 上限（DRAW_UNIT_MAX_MS）に収まる図表は、文書の順に 1 つずつつなぎ、すべてカーソルで追う（#79 からの描き方）。
 * 収まらない図表（要素の多い折れ線グラフなど）は、一律に縮めると主役の線が 0.1 秒ほどで終わってしまうため（#82）、
 *  - 補助の要素（"aux"）はカーソルで追わず、文書の順で直前にある形を描き終えた時点で、まとめて現れる
 *    （先頭の見出し・目盛りは最初に、線の後ろの点・値・軸のラベルは、線を引き終えてから）
 *  - 形（"lead" / "shape"）だけを、文書の順に 1 つずつカーソルで追う。主役の線には LEAD_MIN_MS を先に確保し、
 *    残りの時間を、ほかの形で同じ比率で分ける
 * 最後の要素が出終わるまでは、DRAW_UNIT_MAX_MS を超えない。
 */
export function planSteps(steps: readonly { kind: StepKind; role?: StepRole }[]): StepTiming[] {
  const natural = steps.map(({ kind }) => STEP_DURATIONS_MS[kind]);
  const total = natural.reduce((sum, ms) => sum + ms, 0);
  if (total <= DRAW_UNIT_MAX_MS) {
    let delay = 0;
    return natural.map((duration) => {
      const timing = { delay, duration, traced: true };
      delay += duration;
      return timing;
    });
  }

  const roles = steps.map(({ role }) => role ?? "shape");
  // 補助の要素を、文書の順で直前にある形（なければ -1 = 図の始まり）ごとのまとまりに分ける。
  const anchorOf: number[] = [];
  const positionOf: number[] = [];
  const groupSize = new Map<number, number>();
  let lastShape = -1;
  roles.forEach((role, i) => {
    if (role !== "aux") {
      lastShape = i;
      return;
    }
    anchorOf[i] = lastShape;
    positionOf[i] = groupSize.get(lastShape) ?? 0;
    groupSize.set(lastShape, (positionOf[i] as number) + 1);
  });
  const staggerOf = (anchor: number): number => {
    const size = groupSize.get(anchor) ?? 1;
    return size <= 1 ? 0 : Math.min(AUX_STAGGER_MS, AUX_SPREAD_MAX_MS / (size - 1));
  };
  const auxDuration = (i: number): number => Math.min(natural[i] as number, AUX_MAX_MS);

  // 最後の形の後ろに出る補助の要素の分だけ、形に使える時間を減らす（全体が上限に収まるように）。
  let trailing = 0;
  roles.forEach((role, i) => {
    if (role === "aux" && anchorOf[i] === lastShape) {
      trailing = Math.max(trailing, (positionOf[i] as number) * staggerOf(lastShape) + auxDuration(i));
    }
  });
  const budget = DRAW_UNIT_MAX_MS - trailing;

  // 形の時間: 主役の線に最低の時間を確保し、残りを、ほかの形で同じ比率で分ける。
  const shapes = roles.flatMap((role, i) => (role === "aux" ? [] : [i]));
  const leads = shapes.filter((i) => roles[i] === "lead");
  const shapeTotal = shapes.reduce((sum, i) => sum + (natural[i] as number), 0);
  const othersTotal = shapes.reduce((sum, i) => sum + (roles[i] === "lead" ? 0 : (natural[i] as number)), 0);
  const scale = shapeTotal > 0 ? Math.min(1, budget / shapeTotal) : 1;
  const leadFloor =
    leads.length > 0 ? Math.min(LEAD_MIN_MS, (budget * (othersTotal > 0 ? LEAD_SHARE_MAX : 1)) / leads.length) : 0;
  const durations = new Map<number, number>();
  let leadUsed = 0;
  for (const i of leads) {
    const ms = natural[i] as number;
    const duration = Math.min(ms, Math.max(ms * scale, leadFloor));
    durations.set(i, duration);
    leadUsed += duration;
  }
  const otherScale = othersTotal > 0 ? Math.min(1, Math.max(0, budget - leadUsed) / othersTotal) : 1;

  const timings: StepTiming[] = [];
  const shapeEnd = new Map<number, number>();
  let cursorAt = 0;
  roles.forEach((role, i) => {
    if (role === "aux") return;
    const duration = durations.get(i) ?? (natural[i] as number) * otherScale;
    timings[i] = { delay: cursorAt, duration, traced: true };
    cursorAt += duration;
    shapeEnd.set(i, cursorAt);
  });
  roles.forEach((role, i) => {
    if (role !== "aux") return;
    const anchor = anchorOf[i] as number;
    const start = anchor < 0 ? 0 : (shapeEnd.get(anchor) ?? 0);
    timings[i] = { delay: start + (positionOf[i] as number) * staggerOf(anchor), duration: auxDuration(i), traced: false };
  });
  // 途中の形の後ろに出る補助の要素は、その後ろの形が短いと、上限を越えて出終わることがある（最後の形の後ろの分は、
  // 上で差し引いた）。越えたときは、順番と重なり方を保ったまま、全体を同じ比率で縮めて上限に収める。
  const end = Math.max(...timings.map(({ delay, duration }) => delay + duration));
  if (end <= DRAW_UNIT_MAX_MS) return timings;
  const fit = DRAW_UNIT_MAX_MS / end;
  return timings.map(({ delay, duration, traced }) => ({ delay: delay * fit, duration: duration * fit, traced }));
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
