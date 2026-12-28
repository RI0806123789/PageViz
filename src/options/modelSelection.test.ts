// 設定画面のモデル選択の判断（modelSelection.ts）。画面（Options.tsx）の実際の操作は、E2E（e2e/ui.mjs）が確かめる。
import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "../shared/constants";
import type { ModelInfo } from "../shared/models";
import {
  buildModelOptions,
  chooseModelForListing,
  decideModelToSave,
  describeModelHint,
  failureNotice,
  summarizeModelList,
} from "./modelSelection";

const model = (id: string): ModelInfo => ({ id, label: id });
const LIST = [model("gemini-flash-latest"), model("gemini-3-flash"), model("gemini-3-pro")];

describe("failureNotice", () => {
  it("文字列化できない例外でも接頭辞を含む通知を返す", () => {
    expect(failureNotice("失敗", Object.create(null))).toEqual({
      kind: "error",
      text: "失敗: (表示できない値)",
    });
  });

  it("予期しない例外でも入力中と保存済みのキーを伏せる", () => {
    const keys = ["test-key/new", "test-key/old"];
    const error = new Error(keys[0] + " " + encodeURIComponent(keys[1]!));
    expect(failureNotice("失敗", error, keys).text).toBe("失敗: *** ***");
  });

  it("接頭辞に、例外のメッセージを添えた、エラーの通知にする", () => {
    expect(failureNotice("設定の保存に失敗しました", new Error("quota"))).toEqual({
      kind: "error",
      text: "設定の保存に失敗しました: quota",
    });
  });

  it("Error でない値も、文字列にして添える", () => {
    expect(failureNotice("x", "文字列の例外").text).toBe("x: 文字列の例外");
    expect(failureNotice("x", 42).text).toBe("x: 42");
  });
});

describe("summarizeModelList（取得した一覧の、選択と通知）", () => {
  it("使えるモデルが 0 個なら、警告。選択は、保存済みのまま（なければ空）。勝手に差し替えない", () => {
    expect(summarizeModelList([], "gemini-old", false)).toMatchObject({ selected: "gemini-old", notice: { kind: "warn" } });
    expect(summarizeModelList([], null, false).selected).toBe("");
  });

  it("認証のとき（authenticated）だけ、文頭に「認証しました」を添える", () => {
    expect(summarizeModelList([], null, true).notice.text).toMatch(/^認証しましたが、/);
    expect(summarizeModelList([], null, false).notice.text).toMatch(/^この API キー/);
    expect(summarizeModelList(LIST, null, true).notice.text).toBe("認証しました。使えるモデルは 3 個です。");
    expect(summarizeModelList(LIST, null, false).notice.text).toBe("使えるモデルは 3 個です。");
  });

  it("保存済みのモデルが一覧にあれば、それを選ぶ（ok）", () => {
    expect(summarizeModelList(LIST, "gemini-3-pro", false)).toEqual({
      selected: "gemini-3-pro",
      notice: { kind: "ok", text: "使えるモデルは 3 個です。" },
    });
  });

  it("保存済みのモデルが一覧になければ、選択を変えず、警告する（利用者が選び直す。勝手に差し替えない）", () => {
    const result = summarizeModelList(LIST, "gemini-gone", true);
    expect(result.selected).toBe("gemini-gone");
    expect(result.notice.kind).toBe("warn");
    expect(result.notice.text).toContain("「gemini-gone」");
  });

  it("まだ何も選んでいなければ、既定のモデルが一覧にあればそれ、なければ安定版の flash を選ぶ", () => {
    expect(summarizeModelList(LIST, null, false).selected).toBe(DEFAULT_MODEL);
    expect(summarizeModelList([model("gemini-3-pro"), model("gemini-3-flash")], null, false).selected).toBe("gemini-3-flash");
  });
});

describe("chooseModelForListing（認証で優先するモデル）", () => {
  it("選び直していない（初期値のまま）なら、保存済みのモデル（なければ null）", () => {
    expect(chooseModelForListing(DEFAULT_MODEL, null)).toBeNull();
    expect(chooseModelForListing("gemini-3-pro", "gemini-3-pro")).toBe("gemini-3-pro");
  });

  it("利用者が、プルダウンで選び直していれば、その選択を優先する（#50）", () => {
    expect(chooseModelForListing("gemini-3-flash", "gemini-3-pro")).toBe("gemini-3-flash");
    expect(chooseModelForListing("gemini-3-flash", null)).toBe("gemini-3-flash");
  });

  it("選択が空なら、保存済みのモデル", () => {
    expect(chooseModelForListing("", "gemini-3-pro")).toBe("gemini-3-pro");
    expect(chooseModelForListing("", null)).toBeNull();
  });
});

describe("decideModelToSave（保存するモデル）", () => {
  it("一覧が空なら、保存できない（別のキーで認証する）", () => {
    const decision = decideModelToSave([], "gemini-3-pro");
    expect(decision).toMatchObject({ ok: false, notice: { kind: "warn" } });
  });

  it("一覧にあるモデルを選んでいれば、そのモデルを保存する", () => {
    expect(decideModelToSave(LIST, "gemini-3-pro")).toEqual({ ok: true, model: "gemini-3-pro" });
  });

  it("選択の前後の空白は、取り除く", () => {
    expect(decideModelToSave(LIST, "  gemini-3-pro  ")).toEqual({ ok: true, model: "gemini-3-pro" });
  });

  it("一覧にないモデルは、保存しない（このキーで使えないと分かっている）。差し替えもしない", () => {
    const decision = decideModelToSave(LIST, "gemini-gone");
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.notice.kind).toBe("warn");
      expect(decision.notice.text).toContain("「gemini-gone」");
    }
  });

  it("選択が空で、一覧が分かっていれば、一覧から既定を選ぶ", () => {
    expect(decideModelToSave(LIST, "")).toEqual({ ok: true, model: DEFAULT_MODEL });
    expect(decideModelToSave(LIST, "   ")).toEqual({ ok: true, model: DEFAULT_MODEL });
  });

  it("一覧が分からないとき（キーがない・取得に失敗）は、選んでいるモデルを、そのまま保存する。空なら既定", () => {
    expect(decideModelToSave(null, "gemini-custom")).toEqual({ ok: true, model: "gemini-custom" });
    expect(decideModelToSave(null, "")).toEqual({ ok: true, model: DEFAULT_MODEL });
  });
});

describe("buildModelOptions（プルダウンの選択肢）", () => {
  it("未認証・失敗（null）なら、選んでいる・保存済み・既定のモデルを、「未確認」として 1 つだけ出す", () => {
    expect(buildModelOptions(null, "gemini-a", "gemini-b")).toEqual([{ id: "gemini-a", label: "gemini-a（未確認）" }]);
    expect(buildModelOptions(null, "", "gemini-b")).toEqual([{ id: "gemini-b", label: "gemini-b（未確認）" }]);
    expect(buildModelOptions(null, "", null)).toEqual([{ id: DEFAULT_MODEL, label: `${DEFAULT_MODEL}（未確認）` }]);
  });

  it("一覧が空なら、選んでいるモデルを「利用可能なモデルなし」として残す。選んでいなければ、その旨", () => {
    expect(buildModelOptions([], "gemini-a", null)).toEqual([{ id: "gemini-a", label: "gemini-a（利用可能なモデルなし）" }]);
    expect(buildModelOptions([], "", null)).toEqual([{ id: "", label: "利用可能なモデルがありません" }]);
  });

  it("一覧があれば、そのまま出す（元の配列を変更しない）", () => {
    const options = buildModelOptions(LIST, "gemini-3-pro", null);
    expect(options).toEqual(LIST);
    expect(options).not.toBe(LIST);
  });

  it("選んでいるモデルが一覧になければ、「一覧にありません」を先頭に添える", () => {
    const options = buildModelOptions(LIST, "gemini-gone", "gemini-gone");
    expect(options[0]).toEqual({ id: "gemini-gone", label: "gemini-gone（一覧にありません）" });
    expect(options.slice(1)).toEqual(LIST);
    expect(LIST).toHaveLength(3); // 元の一覧は、変わらない
  });

  it("何も選んでいなければ（空）、余計な選択肢を足さない", () => {
    expect(buildModelOptions(LIST, "", null)).toEqual(LIST);
  });
});

describe("describeModelHint", () => {
  it("一覧の状態（未認証・空・あり）ごとの案内を出す", () => {
    expect(describeModelHint(null)).toContain("認証すると");
    expect(describeModelHint([])).toContain("見つかりませんでした");
    expect(describeModelHint(LIST)).toContain("flash");
  });
});

it("未保存の手動選択は選択中と表示し、自動選択は引き継がない", () => {
  expect(chooseModelForListing("old", null, false)).toBeNull();
  expect(summarizeModelList([{ id: "new", label: "New" }], "old", true, true).notice.text).toContain("選択中");
});
