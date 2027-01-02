// 組み込みの保持（primordials.ts。#4・#37・#40）。生成物が、組み込みを差し替えても、保持した関数は、
// 差し替えの影響を受けないこと（読み込み時に、取り出しているため）を確かめる。
// 差し替えは、生成物のスクリプトと同じく、グローバルのプロトタイプ・オブジェクトの上で行い、必ず元に戻す。
// 実 Chromium での、差し替えの攻撃そのものは、e2e/security.mjs の F・e2e/hints.mjs が確かめる。
import { describe, expect, it } from "vitest";
import {
  domException,
  equalsAsciiIgnoreCase,
  getterOf,
  reflectApply,
  stringCharCodeAt,
  stringIndexOf,
  stringSlice,
  toNumber,
  toText,
  uncurryThis,
  listToArray,
  weakMemo,
} from "./primordials";
import { withReplaced } from "./replaceForTest";

describe("uncurryThis", () => {
  it("最初の引数を this として、関数を呼ぶ", () => {
    function describeThis(this: { name: string }, suffix: string): string {
      return `${this.name}${suffix}`;
    }
    const call = uncurryThis(describeThis);
    expect(call({ name: "A" }, "!")).toBe("A!");
  });

  it("Function.prototype.call を差し替えても、差し替えを呼ばない（元の関数を、this として渡さない）", () => {
    const received: unknown[] = [];
    const secret = function (this: unknown): string {
      return "ok";
    };
    const call = uncurryThis(secret);
    let result = "";
    withReplaced(
      Function.prototype,
      "call",
      {
        value(this: unknown) {
          received.push(this); // 差し替えが呼ばれたら、元の関数（this）が、ここに入る
          return "tampered";
        },
      },
      () => {
        result = call({});
      },
    );
    expect(result).toBe("ok");
    expect(received).toEqual([]);
  });

  it("Function.prototype.apply・bind を差し替えても、動く", () => {
    function upper(this: string): string {
      return this.toUpperCase();
    }
    const call = uncurryThis(upper);
    let result = "";
    withReplaced(Function.prototype, "apply", { value: () => "tampered" }, () => {
      withReplaced(Function.prototype, "bind", { value: () => "tampered" }, () => {
        result = call("abc");
      });
    });
    expect(result).toBe("ABC");
  });
});

describe("reflectApply", () => {
  it("Reflect.apply と同じに動く", () => {
    expect(reflectApply(Math.max, undefined, [1, 5, 3])).toBe(5);
  });

  it("Reflect.apply を差し替えても、読み込み時のものを使う", () => {
    let result = 0;
    withReplaced(Reflect, "apply", { value: () => -1 }, () => {
      result = reflectApply(Math.max, undefined, [1, 5, 3]) as number;
    });
    expect(result).toBe(5);
  });
});

describe("getterOf", () => {
  class Box {
    get size(): number {
      return 7;
    }
    value = 1;
  }

  it("プロトタイプのアクセサの getter を、取り出して、対象を明示して呼べる", () => {
    const getter = getterOf(Box.prototype, "size");
    expect(getter?.(new Box())).toBe(7);
  });

  it("対象の上の、同名の自分のプロパティ（覆い隠し）に、影響されない", () => {
    const getter = getterOf(Box.prototype, "size");
    const clobbered = Object.defineProperty(new Box(), "size", { value: "<input>" });
    expect(getter?.(clobbered)).toBe(7);
  });

  it("アクセサでないプロパティ・存在しないプロパティは、null", () => {
    expect(getterOf(Box.prototype, "constructor")).toBeNull();
    expect(getterOf(Box.prototype, "missing")).toBeNull();
  });

  it("取り出した後に、プロトタイプのアクセサを差し替えても、取り出した getter は変わらない", () => {
    const proto = { get answer(): number { return 42; } };
    const getter = getterOf(proto, "answer");
    Object.defineProperty(proto, "answer", { get: () => 0, configurable: true });
    expect(getter?.(proto)).toBe(42);
  });

  it("Reflect.getOwnPropertyDescriptor を差し替えても、取り出せる", () => {
    let getter: ((self: unknown) => unknown) | null = null;
    withReplaced(Reflect, "getOwnPropertyDescriptor", { value: () => undefined }, () => {
      getter = getterOf(Box.prototype, "size");
    });
    // 読み込み時に取り出した関数を使うので、差し替えの影響を受けない
    expect((getter as ((self: unknown) => unknown) | null)?.(new Box())).toBe(7);
  });
});

describe("toText", () => {
  it("String(value) と同じ規則で、文字列にする", () => {
    expect(toText(12)).toBe("12");
    expect(toText(null)).toBe("null");
    expect(toText(undefined)).toBe("undefined");
    expect(toText({ toString: () => "x" })).toBe("x");
  });

  it("toString が、1 回しか呼ばれない（値の二度読みの前提）", () => {
    let calls = 0;
    const value = {
      toString: (): string => {
        calls += 1;
        return calls === 1 ? "span" : "link";
      },
    };
    expect(toText(value)).toBe("span");
    expect(calls).toBe(1);
  });

  it("グローバルの String を差し替えても、読み込み時のものを使う", () => {
    let result = "";
    const original = globalThis.String;
    Object.defineProperty(globalThis, "String", { value: () => "tampered", configurable: true, writable: true });
    try {
      result = toText(5);
    } finally {
      Object.defineProperty(globalThis, "String", { value: original, configurable: true, writable: true });
    }
    expect(result).toBe("5");
  });
});

describe("toNumber", () => {
  it("Number(value) と同じ規則で、数にする", () => {
    expect(toNumber("12.5")).toBe(12.5);
    expect(toNumber("")).toBe(0);
    expect(toNumber("a")).toBeNaN();
  });

  it("グローバルの Number を差し替えても、読み込み時のものを使う（#265）", () => {
    const result = withReplaced(globalThis, "Number", { value: () => 999 }, () => toNumber("5"));
    expect(result).toBe(5);
  });
});

describe("stringIndexOf・stringSlice・stringCharCodeAt", () => {
  it("String.prototype の同名のメソッドと同じに動く", () => {
    expect(stringIndexOf("<a><link>", "<link")).toBe(3);
    expect(stringIndexOf("abc", "z")).toBe(-1);
    expect(stringIndexOf("abab", "b", 2)).toBe(3);
    expect(stringSlice("abcdef", 1, 3)).toBe("bc");
    expect(stringSlice("abcdef", 4)).toBe("ef");
    expect(stringCharCodeAt("A", 0)).toBe(65);
    expect(Number.isNaN(stringCharCodeAt("A", 5))).toBe(true);
  });

  it("String.prototype を差し替えても（偽の結果を返しても）、正しい結果を返す", () => {
    const results: unknown[] = [];
    withReplaced(String.prototype, "indexOf", { value: () => -1 }, () => {
      withReplaced(String.prototype, "slice", { value: () => "tampered" }, () => {
        withReplaced(String.prototype, "charCodeAt", { value: () => 0 }, () => {
          results.push(stringIndexOf("xxlink", "link"), stringSlice("abcdef", 1, 3), stringCharCodeAt("A", 0));
        });
      });
    });
    expect(results).toEqual([2, "bc", 65]);
  });
});

describe("domException", () => {
  it("名前とメッセージを持つ DOMException を作る", () => {
    const error = domException("使えません", "SecurityError");
    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe("SecurityError");
    expect(error.message).toBe("使えません");
  });

  it("グローバルの DOMException を差し替えても、読み込み時のものを使う", () => {
    const original = globalThis.DOMException;
    let error: DOMException | null = null;
    Object.defineProperty(globalThis, "DOMException", { value: class Fake extends Error {}, configurable: true, writable: true });
    try {
      error = domException("m", "NotSupportedError");
    } finally {
      Object.defineProperty(globalThis, "DOMException", { value: original, configurable: true, writable: true });
    }
    expect(error).toBeInstanceOf(original);
    expect((error as DOMException | null)?.name).toBe("NotSupportedError");
  });
});

describe("equalsAsciiIgnoreCase", () => {
  it("範囲 [from, to) が、word と、大文字・小文字を区別せずに一致するか", () => {
    expect(equalsAsciiIgnoreCase("<LINK>", 1, 5, "link")).toBe(true);
    expect(equalsAsciiIgnoreCase("<LiNk>", 1, 5, "link")).toBe(true);
    expect(equalsAsciiIgnoreCase("link", 0, 4, "link")).toBe(true);
    expect(equalsAsciiIgnoreCase("<links>", 1, 6, "link")).toBe(false); // 長さが違う
    expect(equalsAsciiIgnoreCase("<lank>", 1, 5, "link")).toBe(false);
    expect(equalsAsciiIgnoreCase("", 0, 0, "")).toBe(true);
  });

  it("ASCII の大文字だけを、小文字とみなす（ケルビン記号 K などは、k としない）", () => {
    expect(equalsAsciiIgnoreCase("linK", 0, 4, "link")).toBe(false); // U+212A KELVIN SIGN
    expect(equalsAsciiIgnoreCase("İ", 0, 1, "i")).toBe(false); // U+0130 İ
  });

  it("A〜Z の境界（@・[ は、大文字ではない）", () => {
    expect(equalsAsciiIgnoreCase("@", 0, 1, "`")).toBe(false); // '@'(64) を、'`'(96) とみなさない
    expect(equalsAsciiIgnoreCase("Z", 0, 1, "z")).toBe(true);
    expect(equalsAsciiIgnoreCase("[", 0, 1, "{")).toBe(false); // '['(91) を、'{'(123) とみなさない
  });

  it("toLowerCase・charCodeAt を差し替えても、正しく判定する", () => {
    let same = false;
    let different = true;
    withReplaced(String.prototype, "toLowerCase", { value: () => "link" }, () => {
      withReplaced(String.prototype, "charCodeAt", { value: () => 0 }, () => {
        same = equalsAsciiIgnoreCase("LINK", 0, 4, "link");
        different = equalsAsciiIgnoreCase("LANK", 0, 4, "link");
      });
    });
    expect(same).toBe(true);
    expect(different).toBe(false);
  });
});

describe("listToArray（#117）", () => {
  it("長さと取り出しの関数から、新しい配列を作る", () => {
    expect(listToArray(3, (i) => i * 2)).toEqual([0, 2, 4]);
    expect(listToArray(0, () => 1)).toEqual([]);
  });

  it("Array.prototype の添字の setter を差し替えても、呼ばずに、配列に入れる", () => {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, "0");
    let called = 0;
    Object.defineProperty(Array.prototype, "0", {
      configurable: true,
      set() {
        called += 1;
      },
    });
    let result: number[];
    try {
      result = listToArray(2, (i) => i + 10);
    } finally {
      if (original) Object.defineProperty(Array.prototype, "0", original);
      else delete (Array.prototype as unknown as Record<string, unknown>)["0"];
    }
    expect(called).toBe(0);
    expect(result).toEqual([10, 11]);
  });
});

describe("weakMemo（#331）", () => {
  it("key ごとに 1 回だけ作る。WeakMap・WeakMap.prototype を差し替えても、変わらない", () => {
    const made: object[] = [];
    const memo = weakMemo((key: object) => {
      made.push(key);
      return { key };
    });
    const [a, b] = [{}, {}];
    const result = withReplaced(WeakMap.prototype, "get", { value: () => "偽の値" }, () =>
      withReplaced(WeakMap.prototype, "set", { value: () => undefined }, () =>
        withReplaced(globalThis, "WeakMap", { value: null, writable: true }, () => [memo(a), memo(a), memo(b)]),
      ),
    );
    expect(result[0]).toBe(result[1]);
    expect(result[2]).toEqual({ key: b });
    expect(made).toEqual([a, b]);
  });
});
