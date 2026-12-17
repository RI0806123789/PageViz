import { describe, expect, it } from "vitest";
import { accessorOf, getterOf, uncurryThis } from "./intrinsics";
import * as primordials from "../viewer/primordials";

describe("intrinsics（コンテンツスクリプトと viewer で共通。#97）", () => {
  it("viewer の primordials は、同じ部品を使う（別々に書かない）", () => {
    expect(primordials.uncurryThis).toBe(uncurryThis);
    expect(primordials.getterOf).toBe(getterOf);
  });

  it("accessorOf は、プロトタイプのアクセサを使い、対象の上の覆い隠しを読まない", () => {
    class Base {
      get label(): string {
        return "native";
      }
    }
    class Child extends Base {}
    const target = new Child();
    Object.defineProperty(target, "label", { value: "clobbered" });

    // 親のプロトタイプにあるアクセサも、たどって使う
    expect(accessorOf<string>(Child.prototype, "label")(target)).toBe("native");
  });

  it("accessorOf は、アクセサが取り出せなければ、対象のプロパティを、直接読む", () => {
    const proto = { plain: 1 };
    expect(accessorOf<string>({}, "missing")({ missing: "direct" })).toBe("direct");
    expect(accessorOf<number>(proto, "plain")({ plain: 2 })).toBe(2);
  });
});
