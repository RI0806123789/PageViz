// #67: 起動前に storage API を差し替えた検証用コピーで、失敗・非対応・完了待ちを実 Chromium で確かめる。
import fs from "node:fs";
import path from "node:path";
import { consentValue, hasOverlay, openSender } from "./shared.mjs";

// background.js の先頭で実行する。外の変数に頼らない（toString で検証用コピーへ書く）。
function installProbe({ mode, area: target }) {
  const probe = self.__storageProbe = { calls: {}, restricted: {}, release: {}, done: {}, injections: [], fetches: 0, unhandled: 0 };
  self.addEventListener("unhandledrejection", () => { probe.unhandled += 1; });
  for (const name of ["local", "session"]) {
    const area = chrome.storage[name];
    const original = area.setAccessLevel.bind(area);
    probe.calls[name] = 0;
    if (mode === "missing" && name === target) {
      area.setAccessLevel = undefined;
      continue;
    }
    area.setAccessLevel = (options) => {
      probe.calls[name] += 1;
      if (name === target && mode === "throw") throw new Error("private-storage-error");
      if (name === target && mode === "reject") return Promise.reject(new Error("private-storage-error"));
      const wait = mode === "delay" ? new Promise((resolve) => { probe.release[name] = resolve; }) : Promise.resolve();
      return probe.done[name] = wait.then(async () => {
        await original(options);
        probe.restricted[name] = options.accessLevel;
      });
    };
  }
  const execute = chrome.scripting.executeScript.bind(chrome.scripting);
  chrome.scripting.executeScript = (...args) => {
    probe.injections.push({ ...probe.restricted });
    return execute(...args);
  };
  self.fetch = async () => {
    probe.fetches += 1;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "<h1>制限後の図解</h1>" }] }, finishReason: "STOP" }] }));
  };
}

export async function checkStorageAccess({ launch, extPath, work, check, url }) {
  for (const [mode, area] of [
    ["delay", "local"], ["delay", "session"],
    ["reject", "local"], ["reject", "session"],
    ["missing", "local"], ["missing", "session"], ["throw", "local"],
  ]) {
    const label = `storage.${area} / ${mode}`;
    const copy = path.join(work, `storage-${mode}-${area}`);
    fs.cpSync(extPath, copy, { recursive: true });
    const background = path.join(copy, "background.js");
    fs.writeFileSync(background, `"use strict";\n(${installProbe.toString()})(${JSON.stringify({ mode, area })});\n${fs.readFileSync(background, "utf8")}`);
    const { context, sw, id } = await launch({ extPath: copy });
    try {
      await sw.evaluate((consent) => chrome.storage.local.set({ apiKey: "dummy-key", consent }), consentValue());
      const page = await context.newPage();
      await page.goto(url(`/storage-${mode}-${area}`));
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, page.url());
      const { send } = await openSender(context, id);
      let result;
      if (mode === "delay") {
        const pending = send({ type: "START", tabId });
        // GET_STATE を往復させても、制限はまだ解放しない。
        await send({ type: "GET_STATE", tabId });
        check(`${label}: 制限前は注入しない`, await sw.evaluate(() => self.__storageProbe.injections.length === 0));
        await sw.evaluate(async (name) => {
          self.__storageProbe.release[name]();
          await self.__storageProbe.done[name];
        }, area);
        await send({ type: "GET_STATE", tabId });
        check(`${label}: 片方だけの成功では注入しない`, await sw.evaluate(() => self.__storageProbe.injections.length === 0));
        await sw.evaluate(async (name) => {
          self.__storageProbe.release[name]();
          await self.__storageProbe.done[name];
        }, area === "local" ? "session" : "local");
        result = await pending;
        const injections = await sw.evaluate(() => self.__storageProbe.injections);
        check(`${label}: 両方の成功後にだけ注入して完了する`, result.status === "done" && injections.length === 1 &&
          injections.every((value) => value.local === "TRUSTED_CONTEXTS" && value.session === "TRUSTED_CONTEXTS"), JSON.stringify(result));
      } else {
        result = await send({ type: "START", tabId });
        check(`${label}: 制限のエラーを返す`, result.status === "error" && result.code === "STORAGE_ACCESS_FAILED" &&
          result.message.includes(`storage.${area}`) && !result.message.includes("private-storage-error"), JSON.stringify(result));
        check(`${label}: 対処方法を案内する`, result.status === "error" && result.message.includes(mode === "missing" ? "Chrome を更新" : "再読み込み"));
        check(`${label}: エラーを状態にも保存する`, (await send({ type: "GET_STATE", tabId })).code === "STORAGE_ACCESS_FAILED");
        check(`${label}: 再実行でも制限の失敗を保持する`, (await send({ type: "START", tabId })).code === "STORAGE_ACCESS_FAILED");
        const probe = await sw.evaluate(() => ({ injections: self.__storageProbe.injections.length, fetches: self.__storageProbe.fetches }));
        check(`${label}: 注入も API 呼び出しもしない`, probe.injections === 0 && probe.fetches === 0, JSON.stringify(probe));
        check(`${label}: 元のページを変更しない`, !(await hasOverlay(page)) && await page.locator("h1").textContent() === "ブログの見出し");
      }
      const probe = await sw.evaluate(() => ({ calls: self.__storageProbe.calls, unhandled: self.__storageProbe.unhandled }));
      check(`${label}: 起動と生成で制限の結果を共有する`, ["local", "session"].every((name) =>
        probe.calls[name] === (mode === "missing" && name === area ? 0 : 1)), JSON.stringify(probe.calls));
      check(`${label}: 未処理の Promise 拒否がない`, probe.unhandled === 0);
    } finally {
      await context.close();
    }
  }
}
