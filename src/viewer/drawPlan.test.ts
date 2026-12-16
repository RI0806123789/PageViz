import { describe, expect, it } from "vitest";
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS, EASE_CURVE } from "../shared/constants";
import {
  SETTLE_MARGIN_MS,
  STEP_DURATIONS_MS,
  findBars,
  planSteps,
  scheduleUnit,
  settleDeadlineMs,
} from "./drawPlan";
import { STYLE } from "./drawStyle";

describe("時間定数の一元化", () => {
  it("CSS のアニメーションは、要素ごとに計画した時間と遅延を使う", () => {
    for (const kind of Object.keys(STEP_DURATIONS_MS)) {
      expect(STYLE).toContain(`.pv-on.pv-${kind} {`);
      expect(STYLE).toMatch(new RegExp(`\\.pv-on\\.pv-${kind} \\{[^}]*animation: pv-${kind} var\\(--pv-ms\\)[^}]*var\\(--pv-d\\)`));
    }
    expect(STYLE).toContain(`--pv-ease: ${EASE_CURVE};`);
    expect(STYLE).toContain(".pv-on.pv-draw { stroke-dasharray: var(--pv-len) !important;");
  });

  it("残りを片付ける期限は、描き始めの期限と、1 つの図の長さと、余裕の合計", () => {
    expect(settleDeadlineMs()).toBe(DRAW_TOTAL_MAX_MS + DRAW_UNIT_MAX_MS + SETTLE_MARGIN_MS);
  });
});

describe("planSteps", () => {
  it("表は外枠を描き終えた時点で、次の行を描き始める", () => {
    expect(planSteps([{ kind: "frame" }, { kind: "sweep" }])).toEqual([
      { delay: 0, duration: STEP_DURATIONS_MS.frame },
      { delay: STEP_DURATIONS_MS.frame, duration: STEP_DURATIONS_MS.sweep },
    ]);
  });

  it("要素が多いときは、1 つの図の上限に収まるよう詰める", () => {
    for (const count of [20, 60, 200]) {
      const steps = planSteps(Array.from({ length: count }, () => ({ kind: "draw" as const })));
      steps.slice(1).forEach((step, i) => expect(step.delay).toBeCloseTo(steps[i]!.delay + steps[i]!.duration));
      const last = steps.at(-1)!;
      expect(last.delay + last.duration).toBeCloseTo(DRAW_UNIT_MAX_MS);
      expect(last.duration).toBeGreaterThan(0);
    }
  });
});

describe("scheduleUnit", () => {
  it("前の単位が終わるまで待ち、終わっていれば今すぐ始める", () => {
    expect(scheduleUnit(0, 500)).toBe(500);
    expect(scheduleUnit(800, 500)).toBe(800);
  });

  it("全体の期限を過ぎたら、開始時刻は null になる", () => {
    expect(scheduleUnit(DRAW_TOTAL_MAX_MS, 0)).toBeNull();
    expect(scheduleUnit(0, DRAW_TOTAL_MAX_MS + 1)).toBeNull();
  });

  it("期限の直前なら、まだ描く", () => {
    expect(scheduleUnit(DRAW_TOTAL_MAX_MS - 1, 0)).toBe(DRAW_TOTAL_MAX_MS - 1);
  });
});

describe("scheduleUnit（逐次）", () => {
  it("生成が長引いて、時間がだいぶ経ってから届いた単位も、その場で描く（経過時間で打ち切らない）", () => {
    expect(scheduleUnit(DRAW_TOTAL_MAX_MS * 3, 0, "stream")).toBe(DRAW_TOTAL_MAX_MS * 3);
    // 一括（page）なら、同じ時刻は期限切れ
    expect(scheduleUnit(DRAW_TOTAL_MAX_MS * 3, 0, "page")).toBeNull();
  });

  it("描画が、期限の長さを超えて遅れたときだけ、即表示にする", () => {
    const now = 20_000;
    expect(scheduleUnit(now, now + DRAW_TOTAL_MAX_MS - 1, "stream")).toBe(now + DRAW_TOTAL_MAX_MS - 1);
    expect(scheduleUnit(now, now + DRAW_TOTAL_MAX_MS, "stream")).toBeNull();
  });

  it("前の単位が終わるまで待つ（直列）のは、一括と同じ", () => {
    expect(scheduleUnit(1000, 1500, "stream")).toBe(1500);
    expect(scheduleUnit(1000, 500, "stream")).toBe(1000);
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
