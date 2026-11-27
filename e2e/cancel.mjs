// E2E: 生成中の「中止」。Gemini への通信の打ち切り、元のページが無変更であること、
// そして、中止の後に止まっていた処理が、状態や表示を壊さない（競合しない）ことを検証する。
// 事前に: npm run build && npx playwright install chromium
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-cancel-"));
const EXT = path.join(work, "ext");
fs.cpSync(DIST, EXT, { recursive: true });
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"]; // activeTab の付与を再現できないため、検証用コピーのみ
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const ARTICLE = `<!doctype html><html lang="ja"><head><title>t</title><style>html,body{margin:0;background:#ffe4b5}</style></head><body>
<main><h1 id="h">見出し</h1><p>${"これは検証用の本文です。".repeat(30)}</p></main></body></html>`;
const MOCK_HTML = `<!doctype html><html><head><style>html,body{margin:0;height:100%;background:#0b3d91}</style></head><body><h1>結果</h1></body></html>`;

const server = http.createServer((_q, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(ARTICLE);
});
await new Promise((r) => server.listen(5195, r));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  await sw.evaluate(() => chrome.storage.local.set({ apiKey: "k", consent: { version: 1, acceptedAt: 1 } }));

  // Gemini API の呼び出しを、サービスワーカー内で差し替える。
  //   hang         : 通信を続け、abort されたら AbortError で拒否する（実際の fetch と同じ）
  //   slow-ignore  : abort を無視し、1.5 秒後に成功する（打ち切れない処理が、遅れて終わる場合）
  //   fast         : すぐに成功する
  await sw.evaluate((html) => {
    const ok = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason: "STOP" }] }));
    self.__mode = "hang";
    self.__seq = null; // 呼び出しごとの動作（["slow-ignore", "fast"] など）
    self.__calls = 0;
    self.__aborted = 0;
    self.fetch = (_url, init) => {
      self.__calls += 1;
      const mode = (self.__seq && self.__seq[self.__calls - 1]) || self.__mode;
      if (mode === "fast") return Promise.resolve(ok());
      if (mode === "slow-ignore") return new Promise((resolve) => setTimeout(() => resolve(ok()), 1500));
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          self.__aborted += 1;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    };
  }, MOCK_HTML);
  const configure = (mode, seq = null) => sw.evaluate(([m, s]) => { self.__mode = m; self.__seq = s; self.__calls = 0; self.__aborted = 0; }, [mode, seq]);
  const counters = () => sw.evaluate(() => ({ calls: self.__calls, aborted: self.__aborted }));

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => sender.evaluate((m) => chrome.runtime.sendMessage(m), msg);

  const open = async () => {
    const page = await context.newPage();
    await page.goto("http://localhost:5195/");
    await page.bringToFront();
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://localhost:5195/*" })).pop()?.id);
    return { page, tabId };
  };
  const waitForStage = async (tabId, stage, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const s = await send({ type: "GET_STATE", tabId });
      if (s.status === "loading" && s.stage === stage) return true;
      await sleep(30);
    }
    return false;
  };
  const hasOverlay = (page) => page.evaluate(() => !!document.getElementById("pageviz-root"));
  const h1Text = (page) => page.evaluate(() => document.getElementById("h")?.textContent);

  // ---------- A. 通信中に中止 ----------
  {
    const { page, tabId } = await open();
    await configure("hang");
    const started = send({ type: "START", tabId });
    check("生成の段階まで進む", await waitForStage(tabId, "generate"));

    const result = await send({ type: "CANCEL", tabId });
    check("CANCEL が idle を返す", result.status === "idle", JSON.stringify(result));
    const finished = await Promise.race([started, sleep(3000).then(() => "timeout")]);
    check("実行中だった START も、idle で終わる（エラーにならない）", finished?.status === "idle", JSON.stringify(finished));

    const c = await counters();
    check("Gemini への通信が実際に打ち切られた（abort された）", c.calls === 1 && c.aborted === 1, JSON.stringify(c));

    await sleep(1200);
    const after = await send({ type: "GET_STATE", tabId });
    check("中止の後、状態は idle のまま（エラーや完了で上書きされない）", after.status === "idle", JSON.stringify(after));
    check("元のページに、重ねた表示が出ていない", !(await hasOverlay(page)));
    check("元のページは無変更", (await h1Text(page)) === "見出し");
    await page.close();
  }

  // ---------- B. 打ち切れない処理が、中止の後に遅れて終わる ----------
  {
    const { page, tabId } = await open();
    await configure("slow-ignore");
    const started = send({ type: "START", tabId });
    check("[遅れて終わる処理] 生成の段階まで進む", await waitForStage(tabId, "generate"));
    await sleep(300);
    await send({ type: "CANCEL", tabId });

    await sleep(2300); // 遅れた応答（1.5 秒）が届いた後
    const finished = await Promise.race([started, sleep(1000).then(() => "timeout")]);
    check("[遅れて終わる処理] START は idle で終わる", finished?.status === "idle", JSON.stringify(finished));
    const after = await send({ type: "GET_STATE", tabId });
    check("[遅れて終わる処理] 遅れて成功しても、状態は idle のまま（完了で上書きされない）", after.status === "idle", JSON.stringify(after));
    check("[遅れて終わる処理] 遅れて成功しても、表示は重ならない", !(await hasOverlay(page)));
    await page.close();
  }

  // ---------- C. 中止の直後に、もう一度始める（古い処理が、新しい処理を壊さない）----------
  {
    const { page, tabId } = await open();
    await configure("fast", ["slow-ignore", "fast"]); // 1 回目: 遅れて終わる / 2 回目: すぐ終わる
    const first = send({ type: "START", tabId });
    check("[再実行] 1 回目: 生成の段階まで進む", await waitForStage(tabId, "generate"));
    await send({ type: "CANCEL", tabId });

    const second = await send({ type: "START", tabId });
    check("[再実行] 中止の直後の 2 回目は、done になる", second.status === "done", JSON.stringify(second));
    check("[再実行] 2 回目の結果が表示される", await hasOverlay(page));

    await sleep(2000); // 1 回目の遅れた応答（1.5 秒）が届き、古い処理が終わった後
    const firstResult = await Promise.race([first, sleep(1000).then(() => "timeout")]);
    check("[再実行] 古い処理は idle で終わる", firstResult?.status === "idle", JSON.stringify(firstResult));
    const after = await send({ type: "GET_STATE", tabId });
    check("[再実行] 古い処理が、新しい処理の「完了」を壊さない", after.status === "done", JSON.stringify(after));
    check("[再実行] 古い処理が、新しい処理の表示を取り除かない", await hasOverlay(page));

    await send({ type: "RESTORE", tabId });
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).catch(() => {});
    await page.close();
  }

  // ---------- D. 中止しても、次の実行が普通にできる ----------
  {
    const { page, tabId } = await open();
    await configure("hang");
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await send({ type: "CANCEL", tabId });
    await started;

    await configure("fast");
    const again = await send({ type: "START", tabId });
    check("中止の後に、あらためて実行すると done になる", again.status === "done", JSON.stringify(again));
    check("あらためて実行した結果が表示される", await hasOverlay(page));
    await send({ type: "RESTORE", tabId });
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).catch(() => {});
    await page.close();
  }

  // ---------- E. 実行中でないときの中止は、無害 ----------
  {
    const { page, tabId } = await open();
    const idle = await send({ type: "CANCEL", tabId });
    check("実行中でないときの中止は、idle を返すだけで無害", idle.status === "idle", JSON.stringify(idle));
    check("実行中でないときの中止で、ページに何も起きない", !(await hasOverlay(page)) && (await h1Text(page)) === "見出し");
    await page.close();
  }

  // ---------- F. 生成中にページが移動する / タブが閉じられる（古い処理が残って、新しい処理を妨げない）----------
  {
    const { page, tabId } = await open();
    await configure("hang");
    const started = send({ type: "START", tabId });
    check("[遷移] 生成の段階まで進む", await waitForStage(tabId, "generate"));

    await page.goto("http://localhost:5195/next"); // 通信中にページが移動する
    const finished = await Promise.race([started, sleep(3000).then(() => "timeout")]);
    check("[遷移] 実行中だった START は idle で終わる（詰まらない）", finished?.status === "idle", JSON.stringify(finished));
    const c = await counters();
    check("[遷移] Gemini への通信が打ち切られた", c.calls === 1 && c.aborted === 1, JSON.stringify(c));

    await configure("fast");
    const again = await send({ type: "START", tabId });
    check("[遷移] 移動した先のページで、すぐに実行できる（done になる）", again.status === "done", JSON.stringify(again));
    check("[遷移] 移動した先のページに結果が表示される", await hasOverlay(page));
    await send({ type: "RESTORE", tabId });
    await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).catch(() => {});
    await page.close();
  }
  {
    const { page, tabId } = await open();
    await configure("hang");
    const started = send({ type: "START", tabId });
    await waitForStage(tabId, "generate");
    await page.close(); // 通信中にタブが閉じられる
    const finished = await Promise.race([started, sleep(3000).then(() => "timeout")]);
    check("[タブを閉じる] 実行中だった START は idle で終わり、通信も打ち切られる", finished?.status === "idle" && (await counters()).aborted === 1, JSON.stringify(finished));
    const orphan = await sw.evaluate(async (k) => (await chrome.storage.session.get(k))[k], `job:${tabId}`);
    check("[タブを閉じる] storage.session に閉じたタブの孤立状態が残らない", orphan === undefined, JSON.stringify(orphan));
  }

  // ---------- G. SPA 遷移（history.pushState）で状態とオーバーレイがリセットされ、ハッシュ変化では残る ----------
  {
    const { page, tabId } = await open();
    await configure("fast");
    const first = await send({ type: "START", tabId });
    check("[SPA 遷移] 初回実行が done になる", first.status === "done", JSON.stringify(first));
    check("[SPA 遷移] オーバーレイが表示される", await hasOverlay(page));

    // 同一ページの #hash 変化では、状態もオーバーレイも残る
    await page.evaluate(() => history.pushState({}, "", "/#sec1"));
    await sleep(300);
    check("[SPA 遷移] 同一ページのハッシュ変化では done と表示を維持する",
      (await send({ type: "GET_STATE", tabId })).status === "done" && (await hasOverlay(page)));

    // 別パスへの SPA 遷移では、状態が idle に戻り、残っていたオーバーレイも除去される
    await page.evaluate(() => history.pushState({}, "", "/spa-next"));
    const gone = await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).then(() => true, () => false);
    check("[SPA 遷移] 別パスへの pushState で旧ページのオーバーレイが除去される", gone);
    check("[SPA 遷移] 別パスへの pushState で状態が idle に戻る", (await send({ type: "GET_STATE", tabId })).status === "idle");
    await page.close();
  }
} finally {
  await context.close();
  server.close();
  console.log(failed ? `\n${failed} 件失敗` : "\nすべて成功");
  process.exitCode = failed ? 1 : 0;
}
