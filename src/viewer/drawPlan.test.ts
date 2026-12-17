import { describe, expect, it } from "vitest";
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS, EASE_CURVE } from "../shared/constants";
import {
  AUX_MAX_MS,
  LEAD_MIN_MS,
  STEP_DURATIONS_MS,
  type StepKind,
  type StepRole,
  findBars,
  isVisibleEnough,
  planSteps,
  scheduleUnit,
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
});

describe("planSteps", () => {
  it("表は外枠を描き終えた時点で、次の行を描き始める", () => {
    expect(planSteps([{ kind: "frame" }, { kind: "sweep" }])).toEqual([
      { delay: 0, duration: STEP_DURATIONS_MS.frame, traced: true },
      { delay: STEP_DURATIONS_MS.frame, duration: STEP_DURATIONS_MS.sweep, traced: true },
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

  it("上限に収まる図は、役割があっても、文書の順に 1 つずつつなぎ、文字も含めてすべてカーソルで追う（#79 の描き方のまま）", () => {
    const steps = planSteps([
      { kind: "draw", role: "lead" },
      { kind: "sweep", role: "shape" },
      { kind: "sweep", role: "aux" },
    ]);
    expect(steps).toEqual([
      { delay: 0, duration: STEP_DURATIONS_MS.draw, traced: true },
      { delay: STEP_DURATIONS_MS.draw, duration: STEP_DURATIONS_MS.sweep, traced: true },
      { delay: STEP_DURATIONS_MS.draw + STEP_DURATIONS_MS.sweep, duration: STEP_DURATIONS_MS.sweep, traced: true },
    ]);
  });
});

// 要素の多い折れ線グラフ（#82）: 見出し 1・目盛りの点線 5・軸 2・折れ線 1・点 6・値 6・横軸のラベル 6・縦軸のラベル 5（計 32）。
// 以前は、すべてを同じ比率で縮め（倍率 約 0.15）、折れ線が約 107ms で描き終わっていた。
const stepOf = (kind: StepKind, role: StepRole) => ({ kind, role });
const LINE_CHART = [
  stepOf("sweep", "aux"), // 見出し
  ...Array.from({ length: 5 }, () => stepOf("draw", "aux")), // 目盛りの点線（viz-grid）
  stepOf("draw", "shape"), // 横軸
  stepOf("draw", "shape"), // 縦軸
  stepOf("draw", "lead"), // 折れ線
  ...Array.from({ length: 6 }, () => stepOf("sweep", "aux")), // 点の印
  ...Array.from({ length: 17 }, () => stepOf("sweep", "aux")), // 値・横軸と縦軸のラベル
];
const LEAD = 8;
const endOf = (timing: { delay: number; duration: number }) => timing.delay + timing.duration;

describe("planSteps: 要素の多い図（#82）", () => {
  const timings = planSteps(LINE_CHART);

  it("見本は、縮めないと上限を大きく超える（この検査が、圧縮の場面を確かめていること）", () => {
    const total = LINE_CHART.reduce((sum, { kind }) => sum + STEP_DURATIONS_MS[kind], 0);
    expect(LINE_CHART).toHaveLength(32);
    expect(total).toBeGreaterThan(DRAW_UNIT_MAX_MS * 5);
  });

  it("主役の線（折れ線）は、最低の時間（LEAD_MIN_MS）以上をかけて描く", () => {
    expect(timings[LEAD]!.duration).toBeGreaterThanOrEqual(LEAD_MIN_MS);
    expect(timings[LEAD]!.traced).toBe(true);
  });

  it("全体は、1 つの図の上限に収まる", () => {
    expect(Math.max(...timings.map(endOf))).toBeLessThanOrEqual(DRAW_UNIT_MAX_MS + 1e-9);
  });

  it("カーソルで追うのは、軸と折れ線だけで、文書の順に 1 つずつつなぐ", () => {
    const traced = timings.flatMap((timing, i) => (timing.traced ? [{ ...timing, i }] : []));
    expect(traced.map(({ i }) => i)).toEqual([6, 7, LEAD]);
    expect(traced[0]!.delay).toBe(0);
    traced.slice(1).forEach((timing, i) => expect(timing.delay).toBeCloseTo(endOf(traced[i]!)));
  });

  it("見出しと目盛りは最初に、点・値・ラベルは、折れ線を引き終えてから、まとめて現れる", () => {
    timings.slice(0, 6).forEach((timing) => {
      expect(timing.traced).toBe(false);
      expect(timing.delay).toBeLessThan(AUX_MAX_MS);
    });
    timings.slice(LEAD + 1).forEach((timing) => {
      expect(timing.traced).toBe(false);
      expect(timing.delay).toBeGreaterThanOrEqual(endOf(timings[LEAD]!) - 1e-9);
      expect(timing.duration).toBeLessThanOrEqual(AUX_MAX_MS);
    });
  });

  it("主役の線が何本あっても、上限に収まり、それぞれの線は、ほかの形と同じ比率より短くならない", () => {
    const series = [
      stepOf("draw", "shape"),
      ...Array.from({ length: 4 }, () => stepOf("draw", "lead")),
      ...Array.from({ length: 30 }, () => stepOf("sweep", "aux")),
    ];
    const plan = planSteps(series);
    expect(Math.max(...plan.map(endOf))).toBeLessThanOrEqual(DRAW_UNIT_MAX_MS + 1e-9);
    plan.slice(1, 5).forEach((timing) => expect(timing.duration).toBeGreaterThanOrEqual(plan[0]!.duration - 1e-9));
  });

  it("線と形が交互に並ぶ図（箱と文字の組）では、文字は、その箱を描き終えた時点で現れる", () => {
    const flow = [
      stepOf("sweep", "shape"), stepOf("sweep", "aux"),
      stepOf("draw", "lead"),
      stepOf("sweep", "shape"), stepOf("sweep", "aux"),
      stepOf("draw", "lead"),
      stepOf("sweep", "shape"), stepOf("sweep", "aux"),
    ];
    const plan = planSteps(flow);
    expect(plan[1]!.delay).toBeCloseTo(endOf(plan[0]!));
    expect(plan[4]!.delay).toBeCloseTo(endOf(plan[3]!));
    expect(plan[7]!.delay).toBeCloseTo(endOf(plan[6]!));
    expect(plan[3]!.delay).toBeCloseTo(endOf(plan[2]!)); // 箱の後の文字を待たず、次の線へ進む
    expect(Math.max(...plan.map(endOf))).toBeLessThanOrEqual(DRAW_UNIT_MAX_MS + 1e-9);
  });

  it("途中の形の後ろの補助の要素が、後ろの形より長くても、全体は上限に収まり、順番は保つ", () => {
    // 線 19 本 → 文字 1 つ → 線 1 本。縮めないと、文字が上限を越えて出終わる（2280 ms から 420 ms）。
    const plan = planSteps([
      ...Array.from({ length: 19 }, () => stepOf("draw", "shape")),
      stepOf("sweep", "aux"),
      stepOf("draw", "shape"),
    ]);
    expect(Math.max(...plan.map(endOf))).toBeLessThanOrEqual(DRAW_UNIT_MAX_MS + 1e-9);
    const label = plan[19]!;
    expect(label.traced).toBe(false);
    expect(label.delay).toBeCloseTo(endOf(plan[18]!));
    expect(plan[20]!.delay).toBeCloseTo(endOf(plan[18]!));
  });

  it("補助の要素だけの図は、カーソルで追わず、すぐに少しずつずらして現れる", () => {
    const plan = planSteps(Array.from({ length: 8 }, () => stepOf("sweep", "aux")));
    expect(plan.every((timing) => !timing.traced)).toBe(true);
    expect(Math.max(...plan.map(endOf))).toBeLessThan(DRAW_UNIT_MAX_MS);
  });
});

describe("scheduleUnit", () => {
  it("前の単位が終わるまで待ち、終わっていれば今すぐ始める", () => {
    expect(scheduleUnit(0, 500)).toBe(500);
    expect(scheduleUnit(800, 500)).toBe(800);
  });

  it("合図から時間がたった後に画面に入った単位も、その場で描く（経過時間で打ち切らない）", () => {
    // 合図の 30 秒後にスクロールして画面に入った図（以前は、合図から 10 秒を過ぎると即表示だった）
    expect(scheduleUnit(DRAW_TOTAL_MAX_MS * 3, 0)).toBe(DRAW_TOTAL_MAX_MS * 3);
  });

  it("描画の待ちが、期限の長さを超えるときだけ、即表示にする", () => {
    const now = 20_000;
    expect(scheduleUnit(now, now + DRAW_TOTAL_MAX_MS - 1)).toBe(now + DRAW_TOTAL_MAX_MS - 1);
    expect(scheduleUnit(now, now + DRAW_TOTAL_MAX_MS)).toBeNull();
    expect(scheduleUnit(0, DRAW_TOTAL_MAX_MS + 1)).toBeNull();
  });
});

describe("isVisibleEnough", () => {
  const vh = 800;

  it("画面の外（上・下）は、描き始めない", () => {
    expect(isVisibleEnough(900, 1200, vh)).toBe(false);
    expect(isVisibleEnough(-500, -10, vh)).toBe(false);
  });

  it("下端から少しだけ入った図は、まだ描き始めない（ほとんどが画面の外で描き終わるため）", () => {
    // 高さ 400 の図が、20 px だけ見えている
    expect(isVisibleEnough(780, 1180, vh)).toBe(false);
  });

  it("図の高さの 1/4 が見えたら、描き始める", () => {
    expect(isVisibleEnough(700, 1100, vh)).toBe(true); // 100 px（= 400 × 0.25）見えている
    expect(isVisibleEnough(0, 400, vh)).toBe(true);
  });

  it("画面より背の高い図は、画面の高さの 1/4 が見えたら、描き始める", () => {
    // 高さ 3000 の図。図の 1/4（750 px）は画面にほぼ収まらないが、画面の 1/4（200 px）で判定する
    expect(isVisibleEnough(600, 3600, vh)).toBe(true);
    expect(isVisibleEnough(700, 3700, vh)).toBe(false);
    // 上にスクロールして、図の下のほうだけが見えている場合も同じ
    expect(isVisibleEnough(-2800, 200, vh)).toBe(true);
  });

  it("高さ 0 の要素は、画面の中にあれば描き始める", () => {
    expect(isVisibleEnough(0, 0, vh)).toBe(true);
    expect(isVisibleEnough(400, 400, vh)).toBe(true);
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
