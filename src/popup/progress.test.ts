import { describe, expect, it } from "vitest";
import type { LoadingStage } from "../shared/messages";
import { STAGES, estimateProgress, stageIndex } from "./progress";

const order: LoadingStage[] = STAGES.map((info) => info.stage);

describe("estimateProgress", () => {
  it("開始直後は 0%", () => {
    expect(estimateProgress("prepare", 0)).toBe(0);
  });

  it("負の経過時間（時計のずれ）でも 0 未満にならない", () => {
    expect(estimateProgress("prepare", -5_000)).toBe(0);
  });

  it("同じ段階の中では、序盤は時間とともに増え、その後も後戻りしない", () => {
    for (const stage of order) {
      let previous = -1;
      for (const elapsed of [0, 100, 300, 600]) {
        const value = estimateProgress(stage, elapsed);
        expect(value).toBeGreaterThan(previous);
        previous = value;
      }
      for (const elapsed of [5_000, 20_000, 60_000, 600_000]) {
        const value = estimateProgress(stage, elapsed);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
  });

  it("どれだけ時間が経っても 100% に届かない（100% は完了時のみ）", () => {
    for (const stage of order) {
      for (const elapsed of [60_000, 10 * 60_000, 24 * 60 * 60_000]) {
        expect(estimateProgress(stage, elapsed)).toBeLessThan(100);
      }
    }
    // 最後の段階（表示）が長引いても、リングは満杯に見えない
    expect(estimateProgress("render", 24 * 60 * 60_000)).toBeLessThan(99.9);
  });

  it("段階が進んでも、後戻りしない（前の段階の最大値 ≤ 次の段階の最小値）", () => {
    for (let i = 0; i < order.length - 1; i++) {
      const finishOfCurrent = estimateProgress(order[i]!, 10 * 60_000);
      const startOfNext = estimateProgress(order[i + 1]!, 0);
      expect(startOfNext).toBeGreaterThanOrEqual(finishOfCurrent - 1e-6);
    }
  });

  it("生成の段階が最も長く（範囲が広く）、進みも遅い", () => {
    const generateAt10s = estimateProgress("generate", 10_000) - estimateProgress("generate", 0);
    const extractAt10s = estimateProgress("extract", 10_000) - estimateProgress("extract", 0);
    expect(generateAt10s).toBeGreaterThan(extractAt10s);
    // 生成の 3 秒後は、まだ生成段階の半分にも届かない
    expect(estimateProgress("generate", 3_000)).toBeLessThan(25 + 65 / 2);
  });
});

describe("stageIndex", () => {
  it("段階の並びと一致する", () => {
    expect(order.map(stageIndex)).toEqual([0, 1, 2, 3]);
  });
});
