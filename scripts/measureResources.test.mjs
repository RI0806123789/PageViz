// scripts/measureResources.mjs（計測が使う資源の後片付けと、中断のシグナル。#23・#268）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdMeasureResources } from "./measureResources.mjs";

/** 片付けた順を order に記録する、偽物の資源を held に入れる。 */
function fill(held, order) {
  held.launching = Promise.resolve({ context: { close: async () => void order.push("browser") } });
  held.server = { close: async () => void order.push("server") };
  held.workspace = { dir: "work", cleanup: () => void order.push("workspace") };
}

describe("holdMeasureResources", () => {
  let handlers;
  let mocks;
  /** process.exit が呼ばれると、終了コードで解決する。 */
  let exited;

  beforeEach(() => {
    handlers = new Map();
    exited = new Promise((resolve) => {
      mocks = [
        // 本物のシグナルの処理は、登録しない（テストのプロセスに残さない）
        vi.spyOn(process, "once").mockImplementation((signal, handler) => {
          handlers.set(signal, handler);
          return process;
        }),
        vi.spyOn(process, "exit").mockImplementation((code) => resolve(code)),
        vi.spyOn(console, "error").mockImplementation(() => undefined),
      ];
    });
  });
  afterEach(() => mocks.forEach((mock) => mock.mockRestore()));

  it("後片付けは、ブラウザ → サーバー → 作業用のフォルダの順に、何度呼んでも 1 回だけ", async () => {
    const order = [];
    const { held, cleanup } = holdMeasureResources({ onInterrupted: () => {} });
    fill(held, order);
    await Promise.all([cleanup(), cleanup()]);
    await cleanup();
    expect(order).toEqual(["browser", "server", "workspace"]);
  });

  it("資源がないとき・起動に失敗したとき・閉じられないときも、作業用のフォルダは消す", async () => {
    await holdMeasureResources({ onInterrupted: () => {} }).cleanup();

    const order = [];
    const failedLaunch = holdMeasureResources({ onInterrupted: () => {} });
    fill(failedLaunch.held, order);
    failedLaunch.held.launching = Promise.reject(new Error("起動の失敗"));
    await failedLaunch.cleanup();
    expect(order).toEqual(["server", "workspace"]);

    order.length = 0;
    const failedClose = holdMeasureResources({ onInterrupted: () => {} });
    fill(failedClose.held, order);
    failedClose.held.launching = Promise.resolve({ context: { close: () => Promise.reject(new Error("閉じられない")) } });
    failedClose.held.server = { close: () => Promise.reject(new Error("閉じられない")) };
    await failedClose.cleanup();
    expect(order).toEqual(["workspace"]);
  });

  it.each([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]])("%s: 後片付け → 結果の保存 → 終了コード %d の順", async (signal, code) => {
    const order = [];
    const { held } = holdMeasureResources({ onInterrupted: () => void order.push("save") });
    fill(held, order);
    handlers.get(signal)();
    expect(await exited).toBe(code);
    expect(order).toEqual(["browser", "server", "workspace", "save"]);
  });

  it("起動の途中の中断は、起動が終わるのを待って、閉じてから、作業用のフォルダを消す", async () => {
    const order = [];
    const { held } = holdMeasureResources({ onInterrupted: () => {} });
    fill(held, order);
    let launch;
    held.launching = new Promise((resolve) => {
      launch = resolve;
    });
    handlers.get("SIGINT")();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    launch({ context: { close: async () => void order.push("browser") } });
    expect(await exited).toBe(130);
    expect(order).toEqual(["browser", "server", "workspace"]);
  });

  it("結果の保存に失敗しても、終了する", async () => {
    holdMeasureResources({
      onInterrupted: () => {
        throw new Error("書き込めない");
      },
    });
    handlers.get("SIGTERM")();
    expect(await exited).toBe(143);
  });
});
