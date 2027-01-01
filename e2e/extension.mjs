// E2E: 実際の Chromium に dist を読み込み、Gemini 応答だけを差し替えて、抽出 → 生成 → 上書き表示 → 復元と各エラー経路を検証する。
// 事前に: npm run build && npx playwright install chromium
import { CONSENT_VERSION, clickOverlayClose, consentValue, findViewerFrame, hasOverlay, openSender, overlayGone, setStorage as setStorageIn, sleep, tabIdOf as tabIdOfPattern } from "./helpers/shared.mjs";
import { runSuite } from "./helpers/suite.mjs";
import { checkStorageAccess } from "./helpers/storageAccess.mjs";

const ARTICLE = `<!doctype html><html lang="ja"><head><title>テスト記事</title></head><body>
<nav>ナビ</nav><main><h1>ブログの見出し</h1>
<div contenteditable><p>書きかけの返信</p><span contenteditable="false">公開済みの引用</span></div>
<div contenteditable="plaintext-only">未送信のメモ</div>
<p>${"これはテスト用の本文です。".repeat(30)}</p>
<ul><li>要点1</li><li>要点2</li></ul></main><footer>フッター</footer></body></html>`;

const serve = (req, res) => {
  const headers = { "content-type": "text/html; charset=utf-8" };
  if (req.url === "/csp") headers["content-security-policy"] = "default-src 'self'; frame-src 'none'";
  res.writeHead(200, headers);
  res.end(ARTICLE);
};

await runSuite("extension", { serve }, async ({ context, sw, id, check, url, launch, extPath, work }) => {
  console.log("extension id:", id);

  const setStorage = (items) => setStorageIn(sw, items); // shared.mjs の setStorage（#125）
  const clearStorage = (keys) => sw.evaluate((k) => chrome.storage.local.remove(k), keys);
  await setStorage({ apiKey: "dummy-key", consent: consentValue() });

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
      const requestUrl = typeof url === "string" ? url : "href" in url ? url.href : url.url;
      self.__calls.push({ url: requestUrl, headers: init.headers, body: init.body });
      if (self.__delay) await new Promise((resolve) => setTimeout(resolve, self.__delay));
      if (self.__mode === "403") return new Response(JSON.stringify({ error: { message: "bad" } }), { status: 403 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```html\n" + html + "\n```" }] }, finishReason: "STOP" }] }));
    };
  }, MOCK_HTML);

  const { send } = await openSender(context, id);
  // shared.mjs の tabIdOf（#125）。この検査では、パターンに合うタブは 1 枚ずつしか開かない
  const tabIdOf = (pattern) => tabIdOfPattern(sw, pattern);
  const jobState = (tabId) => send({ type: "GET_STATE", tabId });

  // ---------- A. 正常系 ----------
  const page = await context.newPage();
  const articleUrl = url("/article?access_token=dummy-token&code=dummy-code#dummy-fragment");
  await page.goto(articleUrl);
  const tabId = await tabIdOf(url("/article*"));
  check("タブ ID を取得", typeof tabId === "number");

  const started = await send({ type: "START", tabId });
  check("START が done を返す", started.status === "done", JSON.stringify(started));

  const calls = await sw.evaluate(() => self.__calls);
  const body = JSON.parse(calls[0].body);
  const userText = body.contents[0].parts[0].text;
  check("API キーは URL でなくヘッダー", !calls[0].url.includes("dummy-key") && calls[0].headers["x-goog-api-key"] === "dummy-key");
  check("本文に見出し・リストが含まれる", userText.includes("# ブログの見出し") && userText.includes("- 要点1"));
  check("ナビ・フッターは送信されない", !userText.includes("ナビ") && !userText.includes("フッター"));
  check("編集欄の下書きはリクエストに含めず、編集不可の引用は残す",
    !calls[0].body.includes("書きかけの返信") && !calls[0].body.includes("未送信のメモ") && userText.includes("公開済みの引用"));
  check("送信するページ URL はクエリ・フラグメントを含まない", userText.includes(`URL: ${url("/article")}\n`));
  check("クエリ内の認証情報がリクエスト本文に残らない", !calls[0].body.includes("dummy-token") && !calls[0].body.includes("dummy-code"));
  check("元ページの URL は変えない", page.url() === articleUrl);

  check("オーバーレイが追加された", await hasOverlay(page));
  check("ページのスクロールが固定された", (await page.evaluate(() => document.documentElement.style.overflow)) === "hidden");
  check("元のページの DOM は無変更", (await page.evaluate(() => document.querySelector("h1")?.textContent)) === "ブログの見出し");

  const viewer = findViewerFrame(page);
  check("viewer フレームが存在する", !!viewer);
  if (viewer) {
    await viewer.waitForFunction(() => document.body?.dataset.net !== undefined, null, { timeout: 5000 }).catch(() => {});
    check("AI 生成の HTML が表示された", (await viewer.evaluate(() => document.getElementById("h")?.textContent)) === "図解結果");
    check("AI 生成の JS が実行された", (await viewer.evaluate(() => document.getElementById("h")?.dataset.ran)) === "yes");
    check("viewer からの外部ネットワークは遮断", (await viewer.evaluate(() => document.body.dataset.net)) === "blocked",
      String(await viewer.evaluate(() => document.body.dataset.net)));
    check("<base> は挿入されない（リンクは、親が仲介して開く）", (await viewer.evaluate(() => document.querySelector("base"))) === null);
    check("<header> を <head> と誤認しない", (await viewer.evaluate(() => document.getElementById("hd")?.tagName)) === "HEADER");
  }

  check("ポップアップ用の状態は done", (await jobState(tabId)).status === "done");

  // 復元
  const restored = await send({ type: "RESTORE", tabId });
  check("RESTORE が idle を返す", restored.status === "idle");
  // 解除は、逆向きの演出（下から上へ引き戻す）をしてから取り除くので、消えるのを待つ。
  check("オーバーレイが除去された", await overlayGone(page));
  check("スクロール固定が解除された", (await page.evaluate(() => document.documentElement.style.overflow)) === "");

  // ---------- F. ページ上の「元の表示に戻す」ボタン ----------
  const second = await send({ type: "START", tabId });
  check("完了状態に現在の表示の識別子を保存する", typeof second.streamId === "string" && second.streamId !== started.streamId);
  // 本物のコンテンツスクリプトの送信元から、以前の表示の閉鎖通知を遅れて送る。
  await sw.evaluate(async ({ tabId, streamId }) => {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (streamId) => chrome.runtime.sendMessage({ type: "OVERLAY_CLOSED", streamId }),
      args: [streamId],
    });
  }, { tabId, streamId: started.streamId });
  const afterStale = await jobState(tabId);
  check("古い閉鎖通知は新しい完了状態と表示を消さない",
    afterStale.status === "done" && afterStale.streamId === second.streamId && await hasOverlay(page));
  await clickOverlayClose(page);
  check("ページ上のボタンで閉じられる", await overlayGone(page));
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
  await overlayGone(page);

  // ---------- B. API エラー ----------
  await sw.evaluate(() => { self.__mode = "403"; });
  const failed = await send({ type: "START", tabId });
  check("403 は API_ERROR（キー確認を促す）", failed.status === "error" && failed.code === "API_ERROR" && failed.message.includes("API キー"), JSON.stringify(failed));
  check("エラー時はオーバーレイを出さない", !(await hasOverlay(page)));
  check("エラー時も元の DOM は無変更", (await page.evaluate(() => document.querySelector("h1")?.textContent)) === "ブログの見出し");
  await sw.evaluate(() => { self.__mode = "ok"; });

  // ---------- C/D. 前提条件 ----------
  await clearStorage(["consent"]);
  const noConsent = await send({ type: "START", tabId });
  check("未同意は NO_CONSENT", noConsent.status === "error" && noConsent.code === "NO_CONSENT");
  check("未同意のとき状態は idle のまま", (await jobState(tabId)).status === "idle");
  await setStorage({ consent: consentValue() });
  await clearStorage(["apiKey"]);
  const noKey = await send({ type: "START", tabId });
  check("キー未設定は NO_API_KEY", noKey.status === "error" && noKey.code === "NO_API_KEY");
  await setStorage({ apiKey: "dummy-key" });
  await setStorage({ consent: consentValue(CONSENT_VERSION - 1) });
  const oldConsent = await send({ type: "START", tabId });
  check("古い同意バージョンは再同意を要求", oldConsent.status === "error" && oldConsent.code === "NO_CONSENT");
  await setStorage({ consent: consentValue() });

  // ---------- E. 実行できないページ ----------
  const unsupportedTabs = [];
  for (const url of ["chrome://version", "about:blank", "https://chromewebstore.google.com/"]) {
    const unsupportedTab = await sw.evaluate(async (u) => (await chrome.tabs.create({ url: u })).id, url);
    unsupportedTabs.push(unsupportedTab);
    await new Promise((r) => setTimeout(r, 300));
    const unsupported = await send({ type: "START", tabId: unsupportedTab });
    check(`${url} は UNSUPPORTED_PAGE`, unsupported.status === "error" && unsupported.code === "UNSUPPORTED_PAGE", JSON.stringify(unsupported));
  }

  // 対象外のタブを閉じ、後片付け（閉じたタブの状態を捨てる。tabLifecycle.ts の handleTabRemoved）が終わるまで待つ。
  // 開いたままだと、読み込みの遅いページ（ウェブストア）の遷移・読み込みの通知が後から届き、エラーの状態が
  // 仕様どおりに消えて（handleTabUpdated）、次の I の比較の途中で、状態が変わることがあった（#297）。
  // 閉じたタブの通知は無視されるので、片付いた後は、もう変わらない。
  await sw.evaluate((ids) => Promise.all(ids.map((tab) => chrome.tabs.remove(tab).catch(() => undefined))), unsupportedTabs);
  const leftoverKeys = () => sw.evaluate(async (ids) => {
    const keys = ids.flatMap((tab) => [`job:${tab}`, `jobUrl:${tab}`]);
    return Object.keys(await chrome.storage.session.get(keys));
  }, unsupportedTabs);
  let leftover = await leftoverKeys();
  for (let i = 0; i < 100 && leftover.length > 0; i++) {
    await sleep(50);
    leftover = await leftoverKeys();
  }
  check("対象外のタブを閉じると、処理状態が片付く", leftover.length === 0, leftover.join(" "));

  // ---------- I. 不正なメッセージの拒否（送信元・形の検証）----------
  // 形の不正な依頼（tabId が整数でない・負・欠落、知らない type）は、応答せず、状態も作らない（job:undefined などの汚染がない）。
  // 前のケースの状態に頼らず、記事のタブに、決まった状態を置いて始める。キーだけでなく値も比べて、既存の状態の変更も見つける。
  const existing = { status: "error", code: "API_ERROR", message: "検査用の既存の状態" };
  await sw.evaluate((items) => chrome.storage.session.set(items), { [`job:${tabId}`]: existing });
  const sessionSnapshot = () => sw.evaluate(async () => {
    const all = await chrome.storage.session.get(null);
    return JSON.stringify(Object.keys(all).sort().map((key) => [key, all[key]]));
  });
  const before = await sessionSnapshot();
  check("比較の対象に、既存の処理状態が入っている（対照）", before.includes(existing.message), before);
  const rejected = [];
  for (const bad of [
    { type: "START", tabId: "1" },
    { type: "START", tabId: -1 },
    { type: "START", tabId: 1.5 },
    { type: "CANCEL" },
    { type: "GET_STATE", tabId: null },
    { type: "NO_SUCH_TYPE", tabId: tabId },
    null,
  ]) {
    rejected.push(await send(bad));
  }
  check("形の不正な依頼には、応答しない", rejected.every((r) => r === undefined), JSON.stringify(rejected));
  const valid = await jobState(tabId);
  check("正しい依頼は、これまでどおり受け付ける（GET_STATE）", valid.status === "error" && valid.message === existing.message, JSON.stringify(valid));
  const after = await sessionSnapshot();
  check("形の不正な依頼で、処理状態（job:…）が作られない・汚されない", after === before, `${before} → ${after}`);
  await sw.evaluate((key) => chrome.storage.session.remove(key), `job:${tabId}`);

  // ---------- G. フレームを禁じる CSP のページ ----------
  const cspPage = await context.newPage();
  await cspPage.goto(url("/csp"));
  const cspTab = await tabIdOf(url("/csp"));
  const csp = await send({ type: "START", tabId: cspTab });
  console.log("INFO  frame-src 'none' のページ →", JSON.stringify(csp));
  check("CSP でフレームが禁じられても、失敗時は元の表示に戻る（オーバーレイが残らない）",
    csp.status === "done" || !(await hasOverlay(cspPage)));

  await checkStorageAccess({ launch, extPath, work, check, url });
});
