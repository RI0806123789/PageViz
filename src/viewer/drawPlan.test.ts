import { describe, expect, it } from "vitest";
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS, EASE_CURVE } from "../shared/constants";
import {
  BLOCK_GAP_MS,
  SETTLE_MARGIN_MS,
  STEP_DURATIONS_MS,
  STEP_DURATION_MS,
  STEP_GAP_MS,
  findBars,
  scheduleUnit,
  settleDeadlineMs,
  stepGap,
} from "./drawPlan";
import { STYLE } from "./drawStyle";

describe("時間定数の一元化", () => {
  it("計画上の 1 要素の時間（STEP_DURATION_MS）は、実際の CSS アニメーションの最短と最長の間に収まる", () => {
    const durations = Object.values(STEP_DURATIONS_MS);
    expect(STEP_DURATION_MS).toBeGreaterThanOrEqual(Math.min(...durations));
    expect(STEP_DURATION_MS).toBeLessThanOrEqual(Math.max(...durations));
  });

  it("実際の CSS（drawStyle.ts の STYLE）は、出方ごとの時間と共有の緩急を、この定義から作っている", () => {
    for (const [kind, ms] of Object.entries(STEP_DURATIONS_MS)) {
      expect(STYLE).toContain(`.pv-on.pv-${kind} {`);
      expect(STYLE).toMatch(new RegExp(`\\.pv-on\\.pv-${kind} \\{[^}]*animation: pv-${kind} ${ms}ms var\\(--pv-ease\\)`));
    }
    expect(STYLE).toContain(`--pv-ease: ${EASE_CURVE};`);
    expect(STYLE).toContain(".pv-on.pv-draw { stroke-dasharray: var(--pv-len) !important;");
  });

  it("残りを片付ける期限は、描き始めの期限と、1 つの図の長さと、余裕の合計", () => {
    expect(settleDeadlineMs()).toBe(DRAW_TOTAL_MAX_MS + DRAW_UNIT_MAX_MS + SETTLE_MARGIN_MS);
  });
});

describe("stepGap", () => {
  it("要素が 1 つ以下なら間隔は 0", () => {
    expect(stepGap(0)).toBe(0);
    expect(stepGap(1)).toBe(0);
  });

  it("要素が少ないときは、上限の間隔を使う", () => {
    expect(stepGap(2)).toBe(STEP_GAP_MS);
    expect(stepGap(10)).toBe(STEP_GAP_MS);
  });

  it("要素が多いときは、1 つの図の上限に収まるよう詰める", () => {
    for (const count of [20, 60, 200]) {
      const lastStart = (count - 1) * stepGap(count);
      expect(lastStart + STEP_DURATION_MS).toBeLessThanOrEqual(DRAW_UNIT_MAX_MS + 1e-6);
    }
    expect(stepGap(200)).toBeGreaterThan(0);
  });
});

describe("scheduleUnit", () => {
  it("前の単位が終わるまで待ち、終わっていれば今すぐ始める", () => {
    expect(scheduleUnit(1, 0, 500).start).toBe(500);
    expect(scheduleUnit(1, 800, 500).start).toBe(800);
  });

  it("文章のブロックは、短い間隔で次へ進む", () => {
    expect(scheduleUnit(1, 0, 0).next).toBe(BLOCK_GAP_MS);
  });

  it("要素が多い図は、その分だけ次の単位の開始を遅らせる", () => {
    const small = scheduleUnit(3, 0, 0);
    const large = scheduleUnit(30, 0, 0);
    expect(large.next).toBeGreaterThan(small.next);
    expect(large.next).toBeLessThan(DRAW_UNIT_MAX_MS + 500);
  });

  it("全体の期限を過ぎたら、アニメーションせず即表示（start が null）にして、カーソルを進めない", () => {
    const late = scheduleUnit(5, DRAW_TOTAL_MAX_MS, 0);
    expect(late.start).toBeNull();
    expect(late.next).toBe(0);
    expect(scheduleUnit(5, 0, DRAW_TOTAL_MAX_MS + 1).start).toBeNull();
  });

  it("期限の直前なら、まだ描く", () => {
    expect(scheduleUnit(5, DRAW_TOTAL_MAX_MS - 1, 0).start).toBe(DRAW_TOTAL_MAX_MS - 1);
  });
});

describe("scheduleUnit（逐次）", () => {
  it("生成が長引いて、時間がだいぶ経ってから届いた単位も、その場で描く（経過時間で打ち切らない）", () => {
    expect(scheduleUnit(5, DRAW_TOTAL_MAX_MS * 3, 0, "stream").start).toBe(DRAW_TOTAL_MAX_MS * 3);
    // 一括（page）なら、同じ時刻は期限切れ
    expect(scheduleUnit(5, DRAW_TOTAL_MAX_MS * 3, 0, "page").start).toBeNull();
  });

  it("描画が、期限の長さを超えて遅れたときだけ、即表示にする", () => {
    const now = 20_000;
    expect(scheduleUnit(1, now, now + DRAW_TOTAL_MAX_MS - 1, "stream").start).toBe(now + DRAW_TOTAL_MAX_MS - 1);
    expect(scheduleUnit(1, now, now + DRAW_TOTAL_MAX_MS, "stream").start).toBeNull();
  });

  it("前の単位が終わるまで待つ（直列）のは、一括と同じ", () => {
    expect(scheduleUnit(1, 1000, 1500, "stream").start).toBe(1500);
    expect(scheduleUnit(1, 1000, 500, "stream").start).toBe(1000);
  });
});

describe("findBars", () => {
  const bar = (x: number, height: number, width = 40, bottom = 300) => ({ x, y: bottom - height, width, height });

  it("幅と下端がそろった 3 本以上は、下から伸びる棒", () => {
    const result = findBars([bar(10, 100), bar(70, 150), bar(130, 60)]);
    expect(result).toEqual(["up", "up", "up"]);
  });

  it("高さ 0 の箱は、同じ並びの数・長さの種類に数えない（箱 2 個 + 高さ 0 の 1 個は、棒にならない。#50）", () => {
    const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
    expect(findBars([box(10, 200, 40, 100), box(70, 200, 40, 100), box(130, 300, 40, 0)])).toEqual([null, null, null]);
    // 幅 0 の箱も同じ（左から伸びる向き）
    expect(findBars([box(50, 10, 100, 20), box(50, 40, 100, 20), box(50, 70, 0, 20)])).toEqual([null, null, null]);
    // 0 の箱を除いても 3 本以上あれば、棒のまま
    expect(findBars([bar(10, 100), bar(70, 150), bar(130, 60), box(190, 300, 40, 0)])).toEqual(["up", "up", "up", null]);
  });

  it("2 本だけでは棒とみなさない", () => {
    expect(findBars([bar(10, 100), bar(70, 150)])).toEqual([null, null]);
  });

  it("高さと左端がそろった 3 本以上は、左から伸びる棒", () => {
    const row = (y: number, width: number) => ({ x: 50, y, width, height: 20 });
    expect(findBars([row(10, 100), row(40, 220), row(70, 80)])).toEqual(["right", "right", "right"]);
  });

  it("背景の大きな箱は、棒の中に混ざっていても棒にならない", () => {
    const background = { x: 0, y: 0, width: 400, height: 320 };
    expect(findBars([background, bar(10, 100), bar(70, 150), bar(130, 60)])).toEqual([null, "up", "up", "up"]);
  });

  it("同じ大きさの箱が並んでいるだけ（フローチャートなど）は、棒にしない", () => {
    const box = (x: number) => ({ x, y: 100, width: 120, height: 50 });
    expect(findBars([box(0), box(200), box(400)])).toEqual([null, null, null]);
    // 縦に並べた同じ大きさの箱も同様
    const stacked = (y: number) => ({ x: 50, y, width: 120, height: 50 });
    expect(findBars([stacked(0), stacked(100), stacked(200)])).toEqual([null, null, null]);
  });

  it("大きさのない箱は棒にならない", () => {
    const empty = { x: 0, y: 0, width: 0, height: 0 };
    expect(findBars([empty, empty, empty])).toEqual([null, null, null]);
  });

  it("端数の誤差があっても、そろった棒として扱う", () => {
    const result = findBars([bar(10, 100, 40.2, 300.1), bar(70, 150, 39.8, 299.9), bar(130, 60, 40, 300)]);
    expect(result).toEqual(["up", "up", "up"]);
  });
});
