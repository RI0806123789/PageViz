// E2E: 実際の Chromium に dist を読み込み、Gemini 応答だけを差し替えて、抽出 → 生成 → 上書き表示 → 復元と各エラー経路を検証する。
// 事前に: npm run build && npx playwright install chromium
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-e2e-"));
const EXT = path.join(work, "ext");
fs.cpSync(DIST, EXT, { recursive: true });
// 検証用コピーのみ: activeTab の「ユーザー操作による付与」を再現できないため、全ホスト権限を足す
const manifestPath = path.join(EXT, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.host_permissions = ["<all_urls>"];
fs.writeFileSync(manifestPath, JSON.stringify(manifest));

const ARTICLE = `<!doctype html><html lang="ja"><head><title>テスト記事</title></head><body>
<nav>ナビ</nav><main><h1>ブログの見出し</h1>
<p>${"これはテスト用の本文です。".repeat(30)}</p>
<ul><li>要点1</li><li>要点2</li></ul></main><footer>フッター</footer></body></html>`;

const server = http.createServer((req, res) => {
  const headers = { "content-type": "text/html; charset=utf-8" };
  if (req.url === "/csp") headers["content-security-policy"] = "default-src 'self'; frame-src 'none'";
  res.writeHead(200, headers);
  res.end(ARTICLE);
});
await new Promise((r) => server.listen(5188, r));

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  console.log("extension id:", id);

  const setStorage = (items) => sw.evaluate((i) => chrome.storage.local.set(i), items);
  const clearStorage = (keys) => sw.evaluate((k) => chrome.storage.local.remove(k), keys);
  await setStorage({ apiKey: "dummy-key", consent: { version: 1, acceptedAt: 1 } });

  const MOCK_HTML = `<!doctype html><html><head><title>t</title></head><body>
<header id="hd">ヘッダー</header><h1 id="h">図解結果</h1><a href="https://example.com">link</a>
<script>document.getElementById('h').dataset.ran='yes';
fetch('https://example.com/x').then(()=>{document.body.dataset.net='open'}).catch(()=>{document.body.dataset.net='blocked'});
</script></body></html>`;

  // Gemini API の呼び出しをサービスワーカー内で差し替える
  await sw.evaluate((html) => {
    self.__mode = "ok";
    self.__delay = 0; // 応答までの遅延（ミリ秒）。段階の遷移を観測するために使う
    self.__calls = [];
    self.fetch = async (url, init) => {
      self.__calls.push({ url: String(url), headers: init.headers, body: init.body });
      if (self.__delay) await new Promise((resolve) => setTimeout(resolve, self.__delay));
      if (self.__mode === "403") return new Response(JSON.stringify({ error: { message: "bad" } }), { status: 403 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```html\n" + html + "\n```" }] }, finishReason: "STOP" }] }));
    };
  }, MOCK_HTML);

  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => sender.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const tabIdOf = (url) => sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0]?.id, url);
  const jobState = (tabId) => send({ type: "GET_STATE", tabId });

  // ---------- A. 正常系 ----------
  const page = await context.newPage();
  await page.goto("http://localhost:5188/article");
  const tabId = await tabIdOf("http://localhost:5188/article");
  check("タブ ID を取得", typeof tabId === "number");

  const started = await send({ type: "START", tabId });
  check("START が done を返す", started.status === "done", JSON.stringify(started));

  const calls = await sw.evaluate(() => self.__calls);
  const body = JSON.parse(calls[0].body);
  const userText = body.contents[0].parts[0].text;
  check("API キーは URL でなくヘッダー", !calls[0].url.includes("dummy-key") && calls[0].headers["x-goog-api-key"] === "dummy-key");
  check("本文に見出し・リストが含まれる", userText.includes("# ブログの見出し") && userText.includes("- 要点1"));
  check("ナビ・フッターは送信されない", !userText.includes("ナビ") && !userText.includes("フッター"));

  check("オーバーレイが追加された", await page.evaluate(() => !!document.getElementById("pageviz-root")));
  check("ページのスクロールが固定された", (await page.evaluate(() => document.documentElement.style.overflow)) === "hidden");
  check("元のページの DOM は無変更", (await page.evaluate(() => document.querySelector("h1")?.textContent)) === "ブログの見出し");

  const viewer = page.frames().find((f) => f.url().startsWith(`chrome-extension://${id}/viewer.html`));
  check("viewer フレームが存在する", !!viewer);
  if (viewer) {
    await viewer.waitForFunction(() => document.body?.dataset.net !== undefined, null, { timeout: 5000 }).catch(() => {});
    check("AI 生成の HTML が表示された", (await viewer.evaluate(() => document.getElementById("h")?.textContent)) === "図解結果");
    check("AI 生成の JS が実行された", (await viewer.evaluate(() => document.getElementById("h")?.dataset.ran)) === "yes");
    check("viewer からの外部ネットワークは遮断", (await viewer.evaluate(() => document.body.dataset.net)) === "blocked",
      String(await viewer.evaluate(() => document.body.dataset.net)));
    check("<base target=_blank> が挿入された", (await viewer.evaluate(() => document.querySelector("base")?.target)) === "_blank");
    check("<header> を <head> と誤認しない", (await viewer.evaluate(() => document.getElementById("hd")?.tagName)) === "HEADER");
  }

  check("ポップアップ用の状態は done", (await jobState(tabId)).status === "done");

  // 復元
  const restored = await send({ type: "RESTORE", tabId });
  check("RESTORE が idle を返す", restored.status === "idle");
  // 解除は、逆向きの演出（下から上へ引き戻す）をしてから取り除くので、消えるのを待つ。
  const overlayGone = () =>
    page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).then(() => true, () => false);
  check("オーバーレイが除去された", await overlayGone());
  check("スクロール固定が解除された", (await page.evaluate(() => document.documentElement.style.overflow)) === "");

  // ---------- F. ページ上の「元の表示に戻す」ボタン ----------
  await send({ type: "START", tabId });
  const vp = page.viewportSize();
  await page.mouse.click(vp.width - 60, 28);
  check("ページ上のボタンで閉じられる", await overlayGone());
  check("閉じた後、状態が idle に戻る", (await jobState(tabId)).status === "idle");

  // ---------- H. 段階の遷移（円形プログレスバーの元になる状態）----------
  await sw.evaluate(() => {
    self.__delay = 700;
    self.__stages = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "session") return;
      for (const [key, change] of Object.entries(changes)) {
        if (!key.startsWith("job:")) continue;
        const v = change.newValue;
        self.__stages.push(v?.status === "loading" ? { stage: v.stage, startedAt: v.startedAt, stageStartedAt: v.stageStartedAt } : { stage: v?.status ?? "idle" });
      }
    });
  });
  const staged = await send({ type: "START", tabId });
  const trail = await sw.evaluate(() => self.__stages);
  check("段階が prepare → extract → generate → render → done の順に進む",
    staged.status === "done" && JSON.stringify(trail.map((s) => s.stage)) === JSON.stringify(["prepare", "extract", "generate", "render", "done"]),
    JSON.stringify(trail.map((s) => s.stage)));
  const loadings = trail.filter((s) => s.startedAt !== undefined);
  check("全体の開始時刻は段階をまたいで引き継がれる", new Set(loadings.map((s) => s.startedAt)).size === 1);
  check("段階の開始時刻は後の段階ほど新しい", loadings.every((s, i) => i === 0 || s.stageStartedAt >= loadings[i - 1].stageStartedAt));
  const generating = loadings.find((s) => s.stage === "generate");
  const rendering = loadings.find((s) => s.stage === "render");
  check("生成の段階は、API の遅延（700ms）以上続く", rendering.stageStartedAt - generating.stageStartedAt >= 650,
    `${rendering.stageStartedAt - generating.stageStartedAt}ms`);
  await sw.evaluate(() => { self.__delay = 0; });
  await send({ type: "RESTORE", tabId });
  await page.waitForFunction(() => !document.getElementById("pageviz-root"), null, { timeout: 4000 }).catch(() => {});

  // ---------- B. API エラー ----------
  await sw.evaluate(() => { self.__mode = "403"; });
  const failed = await send({ type: "START", tabId });
  check("403 は API_ERROR（キー確認を促す）", failed.status === "error" && failed.code === "API_ERROR" && failed.message.includes("API キー"), JSON.stringify(failed));
  check("エラー時はオーバーレイを出さない", !(await page.evaluate(() => !!document.getElementById("pageviz-root"))));
  check("エラー時も元の DOM は無変更", (await page.evaluate(() => document.querySelector("h1")?.textContent)) === "ブログの見出し");
  await sw.evaluate(() => { self.__mode = "ok"; });

  // ---------- C/D. 前提条件 ----------
  await clearStorage(["consent"]);
  const noConsent = await send({ type: "START", tabId });
  check("未同意は NO_CONSENT", noConsent.status === "error" && noConsent.code === "NO_CONSENT");
  check("未同意のとき状態は idle のまま", (await jobState(tabId)).status === "idle");
  await setStorage({ consent: { version: 1, acceptedAt: 1 } });
  await clearStorage(["apiKey"]);
  const noKey = await send({ type: "START", tabId });
  check("キー未設定は NO_API_KEY", noKey.status === "error" && noKey.code === "NO_API_KEY");
  await setStorage({ apiKey: "dummy-key" });
  await setStorage({ consent: { version: 0, acceptedAt: 1 } });
  const oldConsent = await send({ type: "START", tabId });
  check("古い同意バージョンは再同意を要求", oldConsent.status === "error" && oldConsent.code === "NO_CONSENT");
  await setStorage({ consent: { version: 1, acceptedAt: 1 } });

  // ---------- E. 実行できないページ ----------
  for (const url of ["chrome://version", "about:blank", "https://chromewebstore.google.com/"]) {
    const unsupportedTab = await sw.evaluate(async (u) => (await chrome.tabs.create({ url: u })).id, url);
    await new Promise((r) => setTimeout(r, 300));
    const unsupported = await send({ type: "START", tabId: unsupportedTab });
    check(`${url} は UNSUPPORTED_PAGE`, unsupported.status === "error" && unsupported.code === "UNSUPPORTED_PAGE", JSON.stringify(unsupported));
  }

  // ---------- G. フレームを禁じる CSP のページ ----------
  const cspPage = await context.newPage();
  await cspPage.goto("http://localhost:5188/csp");
  const cspTab = await tabIdOf("http://localhost:5188/csp");
  const csp = await send({ type: "START", tabId: cspTab });
  console.log("INFO  frame-src 'none' のページ →", JSON.stringify(csp));
  check("CSP でフレームが禁じられても、失敗時は元の表示に戻る（オーバーレイが残らない）",
    csp.status === "done" || !(await cspPage.evaluate(() => !!document.getElementById("pageviz-root"))));
} finally {
  await context.close();
  server.close();
  const failedCount = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failedCount}/${results.length} passed`);
  process.exitCode = failedCount ? 1 : 0;
}
