import { describe, expect, it } from "vitest";
import { assertNever, isRecord } from "./guards";

describe("isRecord", () => {
  it("普通のオブジェクトだけ（null・配列・プリミティブは除く）", () => {
    for (const ok of [{}, { a: 1 }, Object.create(null) as object]) expect(isRecord(ok)).toBe(true);
    for (const bad of [null, undefined, [], [1], "x", 1, true, () => 1]) expect(isRecord(bad)).toBe(false);
  });
});

describe("isRecord（組み込みの差し替えへの備え。#96）", () => {
  it("読み込みの後に Array.isArray を差し替えても、判定が変わらない（viewer の parseViewerMessage も使う）", () => {
    const original = Array.isArray;
    try {
      Array.isArray = ((_: unknown): _ is unknown[] => true) as typeof Array.isArray;
      expect(isRecord({ type: "x" })).toBe(true);
      Array.isArray = ((_: unknown): _ is unknown[] => false) as typeof Array.isArray;
      expect(isRecord([])).toBe(false);
    } finally {
      Array.isArray = original;
    }
  });
});

describe("assertNever", () => {
  it("到達したら、値と文脈を含む例外を投げる", () => {
    expect(() => assertNever({ type: "X" } as never, "テスト")).toThrow(/テスト.*扱っていない値.*"type":"X"/);
  });

  it("循環参照や undefined でも、別の例外にならず、同じ形の例外を投げる", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => assertNever(loop as never)).toThrow(/扱っていない値/);
    expect(() => assertNever(undefined as never)).toThrow(/扱っていない値/);
  });

  it("循環参照があり文字列化もできない値でも、文脈を残す", () => {
    const loop: Record<string, unknown> = Object.create(null);
    loop.self = loop;
    expect(() => assertNever(loop as never, "テスト")).toThrow("テスト: 扱っていない値です（(表示できない値)）");
  });

  it("長い値は切り詰めて、メッセージを肥大させない", () => {
    try {
      assertNever("x".repeat(10_000) as never);
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message.length).toBeLessThan(200);
    }
  });
});
