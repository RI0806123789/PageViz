import { describe, expect, it } from "vitest";
import { DRAW_TOTAL_MAX_MS, DRAW_UNIT_MAX_MS, EASE_CURVE } from "../shared/constants";
import { STEP_DURATIONS_MS, findBars, isVisibleEnough, planSteps, scheduleUnit } from "./drawPlan";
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
