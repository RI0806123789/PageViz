// 本文の根の候補の調べ方（#320）。同じ要素を 2 回、複製・走査しないことと、選ばれる本文が変わらないことを確かめる。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractPage } from "./extract";
import * as visibility from "./visibility";

vi.mock("./visibility", async (original) => {
  const actual = await original<typeof visibility>();
  return { ...actual, cleanClone: vi.fn(actual.cleanClone) };
});

const LONG = "本文の長い段落。".repeat(40); // 200 字を超える

function run(body: string): { text: string; cleaned: string[]; repeated: number } {
  const doc = new DOMParser().parseFromString(`<title>題名</title>${body}`, "text/html");
  const text = extractPage(doc).text;
  const elements = vi.mocked(visibility.cleanClone).mock.calls.map(([el]) => el);
  return {
    text,
    cleaned: elements.map((el) => el.id || el.localName),
    repeated: elements.length - new Set(elements).size,
  };
}

beforeEach(() => {
  vi.mocked(visibility.cleanClone).mockClear();
});

describe("pickCleanedRoot の候補", () => {
  it('短い <main role="main"> は 1 回だけ調べて、body に切り替える', () => {
    const photos = '<figure><img alt="見本の写真"></figure>'.repeat(3);
    const result = run(`<main id="m" role="main"><h1>写真</h1>${photos}</main>`);
    expect(result.cleaned).toEqual(["m", "body"]);
    expect(result.text).toContain("# 写真");
  });

  it('短い <main> の後の、別の role="main" の要素を選ぶ', () => {
    const result = run(`<main id="m" role="main">短い</main><div id="d" role="main"><p>${LONG}</p></div>`);
    expect(result.cleaned).toEqual(["m", "d"]);
    expect(result.text).toBe(LONG);
  });

  it('<main> を、role="main" の要素より先に選ぶ', () => {
    const result = run(`<div id="d" role="main"><p>後${LONG}</p></div><main id="m"><p>先${LONG}</p></main>`);
    expect(result.cleaned).toEqual(["m"]);
    expect(result.text).toBe(`先${LONG}`);
  });

  it.each([
    ['短い <article role="main">', '<article id="a" role="main">短い</article><p>ほかの文</p>'],
    ['短い <body role="main">', '<body role="main"><p>短い</p></body>'],
    ['短い <main> の中の短い <article role="main">', '<main><article id="a" role="main">短い</article></main>'],
  ])("%s を、後の候補で調べ直さない", (_name, body) => {
    const result = run(body);
    expect(result.repeated).toBe(0);
    expect(result.text).toContain("短い");
  });
});
