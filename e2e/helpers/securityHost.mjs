// e2e/security.mjs の G 節（ホストの改変・組み込みの覆い隠し・storage の読み取り）（#125 で、security.mjs から分けた）。
// ホストページが、オーバーレイのホストを改変する・コンテンツスクリプトの組み込みを覆い隠す・storage を読む（#46）。
import { GREEN, showPopoverCover } from "./securityShared.mjs";
import { overlayLayerState } from "./shadow.mjs";
import { hasOverlay, overlayGone, sleep, tabIdOf } from "./shared.mjs";
import { near } from "./pixels.mjs";

/**
 * @param {object} env security.mjs のスイートの文脈（context, sw, id, check, url, origin, send, open, restore, settleOn）
 */
export async function runHostChecks(env) {
  const { context, sw, id, check, url, origin, send, restore, settleOn } = env;

  // ---------- G. ホストページによる、ホストの改変・組み込みの覆い隠し・storage の読み取り（#46） ----------
  {
    // Gemini への要求の本文を記録する（抽出された本文を確かめる）
    const mockRecording = (html) =>
      sw.evaluate((body) => {
        self.__geminiRequests = [];
        self.fetch = async (_url, init) => {
          self.__geminiRequests.push(typeof init?.body === "string" ? init.body : "");
          return new Response(body);
        };
      }, JSON.stringify({ candidates: [{ content: { parts: [{ text: html }] }, finishReason: "STOP" }] }));
    await mockRecording(`<!doctype html><html><head><title>t</title><style>html,body{margin:0;background:rgb(0,160,0)}</style></head><body><main><section><h1>結果</h1></section></main></body></html>`);
    const shownAt = async (path = "/") => {
      const page = await context.newPage();
      await page.goto(url(path));
      await page.bringToFront();
      const tabId = await tabIdOf(sw, `${origin}/*`);
      const started = await send({ type: "START", tabId });
      await sleep(2800);
      return { page, tabId, started };
    };
    const stateOf = async (tabId) => send({ type: "GET_STATE", tabId });
    const waitIdle = async (tabId, timeout = 3000) => {
      const deadline = Date.now() + timeout;
      let state = await stateOf(tabId);
      while (state.status !== "idle" && Date.now() < deadline) {
        await sleep(100);
        state = await stateOf(tabId);
      }
      return state;
    };

    // G1: ホストは popover ではないので、ページは hidePopover() で閉じられない（#46 では、閉じられた後の載せ直しが要った。#106）
    {
      const { page } = await shownAt();
      const error = await page.evaluate(() => {
        try {
          document.getElementById("pageviz-root").hidePopover();
          return null;
        } catch (e) {
          return e.name;
        }
      });
      await showPopoverCover(page);
      const covered = await settleOn(page, GREEN);
      check("G: ページは、ホストを hidePopover() で閉じられず、popover を重ねても、結果が上に出る", error === "NotSupportedError" && near(covered, GREEN), JSON.stringify({ error, covered }));
      await page.close();
    }

    // G2: ホストの属性の改変（popover の付加・display:none・inert・hidden・class）は、元に戻る
    const TAMPERS = {
      "popover 属性を付けて popover を重ねる": (host) => host.setAttribute("popover", "auto"),
      "style で display:none !important にする": (host) => host.style.setProperty("display", "none", "important"),
      "hidden にする": (host) => { host.hidden = true; },
      "inert にする": (host) => { host.inert = true; },
      "class を付ける（ページの CSS で隠す）": (host) => { host.className = "x"; },
    };
    for (const [name, tamper] of Object.entries(TAMPERS)) {
      const { page } = await shownAt();
      await page.evaluate(`(${tamper.toString()})(document.getElementById("pageviz-root"))`);
      await showPopoverCover(page);
      const covered = await settleOn(page, GREEN);
      const attrs = await page.evaluate(() => {
        const host = document.getElementById("pageviz-root");
        return host ? { names: host.getAttributeNames().sort(), inert: host.inert } : null;
      });
      const layer = await overlayLayerState(page);
      check(`G: ページがホストに「${name}」をしても、属性が戻り、結果が上に出る`, near(covered, GREEN) && attrs?.names.join(",") === "id,style" && !attrs.inert && layer.open === true, JSON.stringify({ covered, attrs, layer }));
      await page.close();
    }

    // G3: inert にされた後も、閉じるボタンを押せる（押すと、元のページに戻り、状態が「待機」になる）
    {
      const { page, tabId } = await shownAt();
      await page.evaluate(() => { document.getElementById("pageviz-root").inert = true; });
      await sleep(200);
      await page.mouse.click(1280 - 14 - 40, 14 + 12); // 右上の「元の表示に戻す」
      const gone = await overlayGone(page);
      const state = await waitIdle(tabId);
      check("G: inert にされた後も、閉じるボタンで解除でき、状態が「待機」になる", gone && state.status === "idle", JSON.stringify({ gone, state }));
      await page.close();
    }

    // G4: ホストを取り外す・同じ場所に付け直す（iframe が読み込み直しになり、結果が消える）・inert な要素の中へ移す。
    //     どれも、表示を終わりにして、状態を「待機」にする（以前は、ポップアップが「図解を表示しています。」のままだった）。
    const DETACHES = {
      "取り外す（host.remove()）": () => document.getElementById("pageviz-root").remove(),
      "ルートを差し替える": () => {
        const host = document.getElementById("pageviz-root");
        document.documentElement.replaceWith(document.createElement("html"));
        document.documentElement.append(host);
      },
      "同じ場所に付け直す": () => document.documentElement.append(document.getElementById("pageviz-root")),
      "inert な要素の中へ移す": () => { const box = document.createElement("div"); box.inert = true; document.body.append(box); box.append(document.getElementById("pageviz-root")); },
    };
    for (const [name, detach] of Object.entries(DETACHES)) {
      const { page, tabId } = await shownAt();
      const before = await stateOf(tabId);
      await page.evaluate(`(${detach.toString()})()`);
      const state = await waitIdle(tabId);
      const host = await hasOverlay(page);
      check(`G: ページがホストを「${name}」と、表示を終わりにして、状態が「待機」になる`, before.status === "done" && state.status === "idle" && !host, JSON.stringify({ before, state, host }));
      await page.close();
    }

    // G5: 名前つきの要素で、コンテンツスクリプトの組み込みを覆い隠すページでも、抽出・表示・解除が動く
    {
      const { page, tabId, started } = await shownAt("/clobber");
      const sent = await sw.evaluate(() => self.__geminiRequests.at(-1) ?? "");
      check("G: 覆い隠しのあるページでも、START は done になる（重複注入の印・抽出・表示が止まらない）", started.status === "done", JSON.stringify(started));
      check("G: 本文が抽出され、本文の中のフォーム（remove が覆い隠されている）は除かれる", sent.includes("覆い隠しの検証用の本文です。") && !sent.includes("削除") && sent.includes("本当のタイトル"), sent.slice(0, 200));
      const placement = await page.evaluate(() => {
        const host = document.getElementById("pageviz-root");
        const html = Object.getOwnPropertyDescriptor(Document.prototype, "documentElement").get.call(document);
        return { exists: !!host, parentIsHtml: host?.parentElement === html, inert: host ? host.closest("[inert]") !== null : null };
      });
      check("G: ホストは、本物の <html> の直下に付く（inert の中の <form name=documentElement> ではない）", placement.exists && placement.parentIsHtml && placement.inert === false, JSON.stringify(placement));
      const shown = await settleOn(page, GREEN);
      check("G: 結果が表示される", near(shown, GREEN), JSON.stringify(shown));
      await page.mouse.click(1280 - 14 - 40, 14 + 12);
      const gone = await overlayGone(page);
      const state = await waitIdle(tabId);
      check("G: 閉じるボタンで解除でき、状態が「待機」になる", gone && state.status === "idle", JSON.stringify({ gone, state }));
      await page.close();
    }

    // G7: CSS で見えない本文を、抽出しない（実 Chromium の計算済みのスタイル）。見えるグラデーションの文字は、残す。
    {
      const { page, tabId, started } = await shownAt("/hidden");
      const sent = await sw.evaluate(() => self.__geminiRequests.at(-1) ?? "");
      const leaked = ["フィルター非表示", "倍率非表示", "縦倍率ゼロ", "欠損アルファ", "不可視の祖先の命令", "折りたたみの命令", "極薄の命令", "極小の命令", "透明色の命令", "隠し画像の命令"].filter((t) => sent.includes(t));
      const kept = ["見える本文です。", "グラデーションの見出し", "[画像: 見える画像]"].filter((t) => sent.includes(t));
      check("G: 不可視の祖先の中の main・見えない画像・極薄・極小・透明な文字を、本文に入れない", started.status === "done" && leaked.length === 0, JSON.stringify({ started, leaked }));
      check("G: 見える本文・グラデーションの文字（background-clip: text）・見える画像の代替テキストは、残す", kept.length === 3, JSON.stringify({ kept }));
      await restore(page, tabId);
      await page.close();
    }

    // G6: コンテンツスクリプトの文脈（Isolated World）から、storage.local の API キーを読めない（侵害されたレンダラの代わり）。
    //     拡張機能のページ（設定画面）からは、読める（対照）。
    {
      const { page } = await shownAt();
      const session = await context.newCDPSession(page);
      const contexts = [];
      session.on("Runtime.executionContextCreated", (event) => contexts.push(event.context));
      await session.send("Runtime.enable");
      await sleep(300);
      const isolated = contexts.find((c) => c.auxData?.type === "isolated" && String(c.origin).startsWith(`chrome-extension://${id}`));
      let result = { error: "コンテンツスクリプトの文脈が見つからない", contexts: contexts.map((c) => [c.name, c.origin, c.auxData?.type]) };
      if (isolated) {
        const evaluated = await session.send("Runtime.evaluate", {
          contextId: isolated.id,
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const out = {};
            for (const area of ["local", "session"]) {
              try { const got = await chrome.storage[area].get(null); out[area] = { read: true, keys: Object.keys(got) }; }
              catch (e) { out[area] = { read: false, error: String(e && e.message || e) }; }
            }
            try { await chrome.storage.local.set({ consent: { version: 999, acceptedAt: 1 } }); out.write = true; } catch (e) { out.write = false; }
            return out;
          })()`,
        });
        result = evaluated.result?.value ?? evaluated;
      }
      await session.detach().catch(() => {});
      check("G: コンテンツスクリプトの文脈から、storage.local（API キー・同意）を読めない", result.local?.read === false, JSON.stringify(result));
      check("G: コンテンツスクリプトの文脈から、storage.local に書けない（同意を偽装できない）", result.write === false, JSON.stringify(result));
      check("G: コンテンツスクリプトの文脈から、storage.session（処理状態）を読めない", result.session?.read === false, JSON.stringify(result));
      const options = await context.newPage();
      await options.goto(`chrome-extension://${id}/options.html`);
      const fromOptions = await options.evaluate(() => chrome.storage.local.get("apiKey").then((r) => typeof r.apiKey === "string" && r.apiKey.length > 0, () => false));
      check("G: 拡張機能のページ（設定画面）からは、storage.local の API キーを読める（対照）", fromOptions === true);
      await options.close();
      await page.close();
    }
  }
}
