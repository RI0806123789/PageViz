import { describe, expect, it } from "vitest";
import { checkMeasureResults, findMeasureProblems } from "./measureCheck.mjs";

// 見本（--mock）を流して、正常に描き終えたときの結果の形（measure.mjs が出すもののうち、検査に使う部分）。
const good = () => ({
  url: "http://127.0.0.1:1234/",
  run: 1,
  scheme: "light",
  status: "done",
  mode: "逐次",
  sse: { events: 40, unexpected: 0, finishReason: "STOP" },
  drawSettled: true,
  screen: { capturedComplete: true },
  artifact: { kit: { injected: true }, leftoverPvClasses: 0, hiddenAfterDraw: 0 },
});

describe("findMeasureProblems", () => {
  it("正常に描き終えた結果には、問題がない", () => {
    expect(findMeasureProblems(good())).toEqual([]);
  });

  it("一括の表示も、正しい動作として扱う（<section> のない HTML を流した場合）", () => {
    expect(findMeasureProblems({ ...good(), mode: "一括" })).toEqual([]);
  });

  it("送信を記録できなかったとき（mode が null）は、表示の方式を調べない", () => {
    expect(findMeasureProblems({ ...good(), mode: null })).toEqual([]);
  });

  it("生成がエラーで終わったら、エラーのコードを添えて、問題にする（中身は調べない）", () => {
    const problems = findMeasureProblems({
      ...good(),
      status: "error",
      error: { status: "error", code: "API_ERROR", message: "x" },
      mode: "表示なし",
      artifact: undefined,
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("API_ERROR");
    expect(problems[1]).toContain("表示されませんでした");
  });

  it("状態がない（START の応答がない）ときも、問題にする", () => {
    expect(findMeasureProblems({ ...good(), status: null })[0]).toContain("status: なし");
  });

  it("想定外の形の応答のイベントがあれば、問題にする", () => {
    expect(findMeasureProblems({ ...good(), sse: { events: 3, unexpected: 2 } })).toEqual([
      "想定外の形の応答のイベントが 2 件あります",
    ]);
  });

  it("完了したのに、viewer の中身を調べられなかったら、問題にする", () => {
    const problems = findMeasureProblems({ ...good(), artifact: undefined });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("viewer");
  });

  it("描画が終わらない・部品集がない・描画用のクラスや隠れた要素が残る、をそれぞれ問題にする", () => {
    const problems = findMeasureProblems({
      ...good(),
      drawSettled: false,
      artifact: { kit: { injected: false }, leftoverPvClasses: 3, hiddenAfterDraw: 5 },
    });
    expect(problems).toHaveLength(4);
    expect(problems.join("\n")).toMatch(/pv-armed[\s\S]*viz-kit[\s\S]*3 個[\s\S]*5 個/);
  });

  it("1 画面の画像を、塗り替え・描画の完了前に撮っていたら、問題にする（#114）", () => {
    for (const screen of [{ capturedComplete: false }, {}, undefined]) {
      const problems = findMeasureProblems({ ...good(), screen });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("-screen.png");
    }
  });

  it("地との比が 4.5:1 に届かない文字があれば、問題にする（#286）", () => {
    const contrast = { checked: 10, unverified: 1, low: 2, worst: [{ name: "p#a", ratio: 1 }, { name: "text", ratio: 1.2 }] };
    expect(findMeasureProblems({ ...good(), artifact: { ...good().artifact, contrast } })).toEqual([
      "地との比が 4.5:1 に届かない文字が 2 個あります（p#a 1、text 1.2）",
    ]);
    const fine = { checked: 10, unverified: 0, low: 0, worst: [] };
    expect(findMeasureProblems({ ...good(), artifact: { ...good().artifact, contrast: fine } })).toEqual([]);
  });

  it("想定外の形の結果（null・空のオブジェクト）でも、例外を投げずに、問題として返す", () => {
    expect(findMeasureProblems(null).length).toBeGreaterThan(0);
    expect(findMeasureProblems({}).length).toBeGreaterThan(0);
  });
});

describe("checkMeasureResults", () => {
  it("すべて問題がなければ合格", () => {
    expect(checkMeasureResults([good(), good()])).toEqual({ ok: true, lines: ["検査: 合格（2 件）"] });
  });

  it("1 件でも問題があれば不合格で、どの計測の、何が問題かを示す", () => {
    const { ok, lines } = checkMeasureResults([good(), { ...good(), run: 2, drawSettled: false }]);
    expect(ok).toBe(false);
    expect(lines[0]).toBe("検査: 不合格（1/2 件に問題）");
    expect(lines[1]).toContain("2 件目");
    expect(lines[1]).toContain("2 回目");
    expect(lines[2]).toContain("pv-armed");
  });

  it("結果が 1 件もなければ、合格にしない（何も確かめていないため）", () => {
    expect(checkMeasureResults([]).ok).toBe(false);
    expect(checkMeasureResults(undefined).ok).toBe(false);
  });
});
