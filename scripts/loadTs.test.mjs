// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as realConstants from "../src/shared/constants";
import { takeSseEvents } from "../src/background/sse";
import { loadTsModule } from "./loadTs.mjs";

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
});
