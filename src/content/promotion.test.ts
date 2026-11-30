// 載せ直しの頻度の上限（promotion.ts。#38）。実際に、ページの載せ合いに負けないことは、e2e/security.mjs の E が確かめる。
import { describe, expect, it } from "vitest";
import { MAX_PROMOTIONS_PER_WINDOW, PROMOTION_WINDOW_MS, promotionDelay } from "./promotion";

describe("promotionDelay", () => {
  it("窓の中の回数が上限より少なければ、すぐ載せ直してよい", () => {
    const times: number[] = [];
    for (let i = 0; i < MAX_PROMOTIONS_PER_WINDOW; i += 1) {
      expect(promotionDelay(times, 1000 + i)).toBe(0);
      times.push(1000 + i);
    }
  });

  it("上限に達したら、いちばん古い載せ直しが窓の外に出るまで、待たせる（捨てない）", () => {
    const times = [1000, 1100, 1200, 1300, 1400];
    expect(promotionDelay(times, 1500)).toBe(PROMOTION_WINDOW_MS - 500);
    expect(times).toHaveLength(5);
  });

  it("窓の外に出た分は、取り除き、また載せ直せる（通算の上限で、止まらない）", () => {
    const times: number[] = [];
    let now = 0;
    let promoted = 0;
    // 10 秒間、15ms おきに、載せ直しを求め続ける（ページが popover を出し入れし続ける）
    while (now < 10_000) {
      if (promotionDelay(times, now) === 0) {
        times.push(now);
        promoted += 1;
      }
      now += 15;
    }
    // 通算 50 回では止まらず、時間あたりの上限の範囲で、続く
    expect(promoted).toBeGreaterThan(MAX_PROMOTIONS_PER_WINDOW * 9);
    expect(promoted).toBeLessThanOrEqual(MAX_PROMOTIONS_PER_WINDOW * 10 + MAX_PROMOTIONS_PER_WINDOW);
    // どの窓の中でも、上限を超えない
    for (const start of times) {
      expect(times.filter((t) => t >= start && t < start + PROMOTION_WINDOW_MS).length).toBeLessThanOrEqual(MAX_PROMOTIONS_PER_WINDOW);
    }
  });

  it("待つ時間は、1 ミリ秒以上（0 を返して、すぐに呼び直し続けない）", () => {
    const times = [0, 0, 0, 0, 0];
    expect(promotionDelay(times, PROMOTION_WINDOW_MS - 0.5)).toBe(1);
  });
});
