// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as realConstants from "../src/shared/constants";
import { takeSseEvents } from "../src/background/sse";
import { loadTsModule, loadTsModules } from "./loadTs.mjs";

describe("loadTsModule", () => {
  it("src/ の定数を、そのまま（値が本体と同じ）読み込む", async () => {
    const loaded = await loadTsModule("src/shared/constants.ts");

    expect(loaded.CONSENT_VERSION).toBe(realConstants.CONSENT_VERSION);
    expect(loaded.REVEAL_MS).toBe(realConstants.REVEAL_MS);
    expect(loaded.VIEWER_PLAY_WAIT_MS).toBe(realConstants.VIEWER_PLAY_WAIT_MS);
    expect(loaded.ARTIFACT_PALETTE).toEqual(realConstants.ARTIFACT_PALETTE);
  }, 30_000);

  it("src/ の関数も、本体と同じ結果を返す（SSE の解釈を、スクリプトに書き写さなくてよい）", async () => {
    const loaded = await loadTsModule("src/background/sse.ts");
    const sample = 'data: {"a":1}\r\n\r\ndata: {"b"';

    expect(loaded.takeSseEvents(sample)).toEqual(takeSseEvents(sample));
  }, 30_000);

  it("一括ビルドに失敗しても、有効なファイルを再試行でき、成功した結果を共有する（#260）", async () => {
    const file = "src/shared/models.ts";
    await expect(loadTsModules([file, "src/shared/missing.ts"])).rejects.toThrow();

    const [first, concurrent] = await Promise.all([loadTsModule(file), loadTsModule(file)]);
    expect(concurrent).toBe(first);
    expect(await loadTsModule(file)).toBe(first);
  }, 30_000);

  it("同じファイルは、2 回目からビルドせず、同じモジュールを返す。複数のファイルを、まとめて読み込める（#124）", async () => {
    const first = await loadTsModule("src/shared/text.ts");
    const [again, guards] = await loadTsModules(["src/shared/text.ts", "src/shared/guards.ts"]);
    expect(again).toBe(first);
    expect(typeof guards.isRecord).toBe("function");
    expect(guards.isRecord([])).toBe(false);
    const [guardsAgain] = await loadTsModules(["./src/shared/guards.ts"]);
    expect(guardsAgain).toBe(guards);
  }, 30_000);
});
