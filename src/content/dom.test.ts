// コンテンツスクリプトの DOM Clobbering への備え（dom.ts。#46・#264）。
// jsdom は、名前つきの要素による、フォームの覆い隠しを再現しないので、フォームの上に、同名の自分のプロパティを置いて再現する
// （本物のブラウザでの、実際の名前つきの要素は、e2e/security.mjs の G が確かめる）。
import { describe, expect, it } from "vitest";
import { appendNodes, htmlStyleOf, insertNodesBefore, replaceNodeWith } from "./dom";

/** 親 <div> の中の、names のプロパティを <input> で覆い隠したフォーム。 */
function clobberedForm(...names: string[]): { parent: HTMLElement; form: HTMLFormElement } {
  const parent = document.createElement("div");
  parent.innerHTML = "<form><p>一</p></form>";
  const form = parent.querySelector("form")!;
  for (const name of names) {
    Object.defineProperty(form, name, { value: document.createElement("input"), configurable: true });
  }
  return { parent, form };
}

const paragraph = (text: string): HTMLElement => {
  const el = document.createElement("p");
  el.textContent = text;
  return el;
};

describe("フォームの組み込みが覆い隠されても、保持した関数で操作できる（#264）", () => {
  it("前提: 覆い隠すと、直接のアクセスは、別の物（<input>）になる", () => {
    const { form } = clobberedForm("append", "style");
    expect(typeof form.append).not.toBe("function");
    expect(form.style).toBeInstanceOf(HTMLInputElement);
  });

  it("appendNodes は、末尾に、順に足す", () => {
    const { form } = clobberedForm("append");
    appendNodes(form, paragraph("二"), paragraph("三"));
    expect(form.innerHTML).toBe("<p>一</p><p>二</p><p>三</p>");
  });

  it("insertNodesBefore は、要素の直前に入れる", () => {
    const { parent, form } = clobberedForm("before");
    insertNodesBefore(form, paragraph("前"));
    expect(parent.innerHTML).toBe("<p>前</p><form><p>一</p></form>");
  });

  it("replaceNodeWith は、要素を置き換える", () => {
    const { parent, form } = clobberedForm("replaceWith");
    replaceNodeWith(form, paragraph("代わり"));
    expect(parent.innerHTML).toBe("<p>代わり</p>");
  });

  it("htmlStyleOf は、要素のインラインのスタイルを返す", () => {
    const { form } = clobberedForm("style");
    htmlStyleOf(form).setProperty("overflow", "hidden");
    expect(form.getAttribute("style")).toContain("overflow: hidden");
  });
});
