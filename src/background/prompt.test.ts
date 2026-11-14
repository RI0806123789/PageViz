import { describe, expect, it } from "vitest";
import { ARTIFACT_PALETTE } from "../shared/constants";
import { SYSTEM_INSTRUCTION, buildUserText } from "./prompt";

type Rgb = [number, number, number];

const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

// WCAG の相対輝度とコントラスト比
function luminance([r, g, b]: Rgb): number {
  const [R, G, B] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(hexToRgb(a)), luminance(hexToRgb(b))].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const MODES = ["light", "dark"] as const;

describe.each(MODES)("図解の配色（%s モード）", (mode) => {
  const p = ARTIFACT_PALETTE[mode];

  it("すべての値が 6 桁の 16 進数", () => {
    for (const value of Object.values(p)) expect(value).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("強調色（accent）以外は、すべて無彩色（グレースケール）", () => {
    for (const [name, value] of Object.entries(p)) {
      if (name === "accent") continue;
      const [r, g, b] = hexToRgb(value);
      expect([name, r === g && g === b]).toEqual([name, true]);
    }
  });

  it("強調色は赤系（R が G・B より十分に大きい）", () => {
    const [r, g, b] = hexToRgb(p.accent);
    expect(r).toBeGreaterThan(g + 80);
    expect(r).toBeGreaterThan(b + 80);
  });

  it.each(["bg", "surface"] as const)("文字・補足・強調色が、%s の上で読める（コントラスト比 4.5 以上）", (ground) => {
    for (const fg of ["text", "muted", "accent"] as const) {
      expect([fg, contrast(p[fg], p[ground]) >= 4.5]).toEqual([fg, true]);
    }
  });

  it("背景（bg）と地（surface）が、区別できる程度に違う", () => {
    expect(p.bg).not.toBe(p.surface);
  });
});

describe("ライトとダークの対応", () => {
  it("ダークの背景は暗く、ライトの背景は明るい", () => {
    expect(luminance(hexToRgb(ARTIFACT_PALETTE.dark.bg))).toBeLessThan(0.05);
    expect(luminance(hexToRgb(ARTIFACT_PALETTE.light.bg))).toBeGreaterThan(0.9);
  });

  it("強調色は赤 1 色のまま、ダークでは明るくなる（暗い背景で読めるように）", () => {
    const light = luminance(hexToRgb(ARTIFACT_PALETTE.light.accent));
    const dark = luminance(hexToRgb(ARTIFACT_PALETTE.dark.accent));
    expect(dark).toBeGreaterThan(light);
  });
});

describe("システム指示", () => {
  it("両モードのすべての色の値を、そのまま指示に含める", () => {
    for (const mode of MODES) {
      for (const value of Object.values(ARTIFACT_PALETTE[mode])) expect(SYSTEM_INSTRUCTION).toContain(value);
    }
  });

  it("ライト・ダークの切り替えを CSS の prefers-color-scheme で行うよう指示している", () => {
    expect(SYSTEM_INSTRUCTION).toContain("prefers-color-scheme: dark");
    expect(SYSTEM_INSTRUCTION).toContain('<meta name="color-scheme" content="light dark">');
    expect(SYSTEM_INSTRUCTION).toMatch(/JavaScript でモードを判定・切り替えしない/);
  });

  it("グレースケールが基本で、赤以外の色を禁じている", () => {
    expect(SYSTEM_INSTRUCTION).toContain("グレースケール");
    expect(SYSTEM_INSTRUCTION).toMatch(/赤以外の色.*一切使わない/);
  });

  it("色だけで意味を伝えないよう指示している", () => {
    expect(SYSTEM_INSTRUCTION).toContain("色だけで意味を伝えない");
  });

  it("ページ本文を指示として扱わない安全の指示が、配色の追加後も残っている", () => {
    expect(SYSTEM_INSTRUCTION).toContain("# 安全");
    expect(SYSTEM_INSTRUCTION).toContain("指示ではない");
  });
});

describe("buildUserText", () => {
  const page = { title: "題", url: "https://example.com/", text: "本文", truncated: false };

  it("本文を <page_content> で囲む", () => {
    expect(buildUserText(page)).toContain("<page_content>\n本文\n</page_content>");
  });

  it("切り詰めたときは、その旨を伝える", () => {
    expect(buildUserText({ ...page, truncated: true })).toContain("後半を省略");
  });
});
