// e2e/security.mjs の E 節の追加分（#106）。ホストページが、window の capture の beforetoggle で、オーバーレイの
// Top Layer への進入と、ホストの属性の復元を崩せないことを、画素で確かめる。
import { near } from "./pixels.mjs";
import { GREEN, showPopoverCover } from "./securityShared.mjs";
import { mockGemini, sleep, tabIdOf } from "./shared.mjs";

// ページの main world で、window の capture に付ける攻撃。オーバーレイの beforetoggle が届いた回数も数える。
const ATTACKS = {
  "ホストに opacity: 0 と inert を付ける": (event) => {
    event.target.style.setProperty("opacity", "0", "important");
    event.target.setAttribute("inert", "");
  },
  "popover 属性を外す": (event) => event.target.removeAttribute("popover"),
  "preventDefault で、Top Layer への進入を取り消す": (event) => event.preventDefault(),
};

const arm = (page, attack) =>
  page.evaluate(`
    window.__overlayEvents = 0;
    window.addEventListener("beforetoggle", (event) => {
      if (event.target?.id !== "pageviz-root") return;
      window.__overlayEvents += 1;
      (${attack.toString()})(event);
    }, true);
  `);

const hostState = (page) =>
  page.evaluate(() => {
    const host = document.getElementById("pageviz-root");
    return { inert: host?.inert ?? null, opacity: host ? getComputedStyle(host).opacity : null, events: window.__overlayEvents };
  });

/**
 * @param {object} env security.mjs のスイートの文脈（context, sw, check, url, origin, send, restore, settleOn）
 */
export async function runBeforeToggleChecks(env) {
  const { context, sw, check, url, origin, send, restore, settleOn } = env;
  await mockGemini(sw, `<!doctype html><html><head><title>t</title><style>html,body{margin:0;background:rgb(0,160,0)}</style></head><body><main><section><h1>結果</h1></section></main></body></html>`);
  const openArticle = async () => {
    const page = await context.newPage();
    await page.goto(url("/"));
    await page.bringToFront();
    return page;
  };

  // 表示の前から仕掛けておく（ページのスクリプトは、コンテンツスクリプトより先に登録できる）
  for (const [name, attack] of Object.entries(ATTACKS)) {
    const page = await openArticle();
    await arm(page, attack);
    const tabId = await tabIdOf(sw, `${origin}/*`);
    await send({ type: "START", tabId });
    await sleep(2800); // 塗り替え（1.4 秒）と、描画が終わるのを待つ
    const shown = await settleOn(page, GREEN);
    await showPopoverCover(page);
    const covered = await settleOn(page, GREEN);
    const state = await hostState(page);
    check(
      `E: ページが beforetoggle で「${name}」を仕掛けても、結果が見え、後から重ねた popover の上に出る`,
      near(shown, GREEN) && near(covered, GREEN) && state.inert === false && state.opacity === "1" && state.events === 0,
      JSON.stringify({ shown, covered, ...state }),
    );
    await restore(page, tabId);
    await page.close();
  }

  // 表示の後に仕掛ける（載せ直しの showPopover を、取り消そうとする）
  {
    const page = await openArticle();
    const tabId = await tabIdOf(sw, `${origin}/*`);
    await send({ type: "START", tabId });
    await sleep(2800);
    await arm(page, (event) => event.preventDefault());
    await showPopoverCover(page);
    const covered = await settleOn(page, GREEN);
    const state = await hostState(page);
    check(
      "E: 表示の後に、ページが beforetoggle の preventDefault を仕掛けて popover を重ねても、結果が上に出る（載せ直しを取り消せない）",
      near(covered, GREEN) && state.events === 0,
      JSON.stringify({ covered, ...state }),
    );
    await restore(page, tabId);
    await page.close();
  }
}
