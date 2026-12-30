// 設計図（PageViz-flow.drawio）の構造の検査。draw.io で編集したり、手でテキストを直したりしたときに、
// 壊れやすい点（エッジの端が存在しない・id の重複・ノードの重なり・レーンからのはみ出し）を、機械的に確かめる。
// 内容（処理の流れが現行の仕様と合っているか）までは、確かめられない。仕様を変えたら、図も更新すること（CLAUDE.md）。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as messages from "../src/shared/messages";

// vitest は、リポジトリの直下で動く（jsdom 環境では、import.meta.url が file: として扱えないため、cwd から探す）。
const xml = fs.readFileSync(path.join(process.cwd(), "PageViz-flow.drawio"), "utf8");
const doc = new DOMParser().parseFromString(xml, "text/xml");
const cells = [...doc.querySelectorAll("mxCell")];

const geometryOf = (cell) => {
  const g = cell.querySelector("mxGeometry");
  if (!g) return null;
  const values = ["x", "y", "width", "height"].map((name) => {
    const raw = g.getAttribute(name)?.trim();
    return raw ? Number(raw) : NaN;
  });
  const [x, y, width, height] = values;
  return values.every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null;
};

const sourceNames = (text) =>
  [...text.matchAll(/(?<![A-Za-z0-9_.-])[A-Za-z][A-Za-z0-9_-]*\.tsx?(?![A-Za-z0-9_-])/g)].map((m) => m[0]);

const vertices = cells.filter((c) => c.getAttribute("vertex") === "1");
const edges = cells.filter((c) => c.getAttribute("edge") === "1");
const isLane = (c) => c.getAttribute("id")?.startsWith("lane_");
// 重なりを調べる対象: レーン（入れ物）と、題・副題（文字だけ）を除く、図の部品
const parts = vertices.filter((c) => !isLane(c) && !["title", "subtitle"].includes(c.getAttribute("id")));
const lanes = vertices.filter(isLane);

describe("PageViz-flow.drawio の構造", () => {
  it("原点を許容し、属性の欠落・空白・非有限値・正でない寸法を拒む", () => {
    const cell = new DOMParser().parseFromString('<mxCell><mxGeometry x="0" y="0" width="1" height="1"/></mxCell>', "text/xml");
    const g = cell.querySelector("mxGeometry");
    expect(geometryOf(cell)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    for (const [name, value] of [["x", null], ["y", " "], ["x", "Infinity"], ["width", "0"], ["height", "-1"]]) {
      const original = g.getAttribute(name);
      if (value === null) g.removeAttribute(name);
      else g.setAttribute(name, value);
      expect(geometryOf(cell)).toBeNull();
      g.setAttribute(name, original);
    }
  });

  it("ハイフン入りのファイル名を途中で切らない", () => {
    expect(sourceNames("src/background/dev-key.ts と my-ui.tsx")).toEqual(["dev-key.ts", "my-ui.tsx"]);
  });

  it("XML として読め、図の部品とエッジがある", () => {
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(parts.length).toBeGreaterThan(20);
    expect(edges.length).toBeGreaterThan(20);
  });

  it("id が重複していない", () => {
    const ids = cells.map((c) => c.getAttribute("id"));
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("すべてのエッジの source と target が、存在する部品を指している", () => {
    const known = new Set(vertices.map((c) => c.getAttribute("id")));
    const broken = edges
      .filter((e) => !known.has(e.getAttribute("source") ?? "") || !known.has(e.getAttribute("target") ?? ""))
      .map((e) => e.getAttribute("id"));
    expect(broken).toEqual([]);
  });

  it("すべての部品が座標と大きさを持つ", () => {
    expect([...parts, ...lanes].filter((c) => geometryOf(c) === null).map((c) => c.getAttribute("id"))).toEqual([]);
  });

  it("部品どうしが重ならない（ノードの重なりなし）", () => {
    const overlaps = [];
    for (let i = 0; i < parts.length; i += 1) {
      for (let j = i + 1; j < parts.length; j += 1) {
        const a = geometryOf(parts[i]);
        const b = geometryOf(parts[j]);
        if (!a || !b) continue;
        const separated = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        if (!separated) overlaps.push(`${parts[i].getAttribute("id")} × ${parts[j].getAttribute("id")}`);
      }
    }
    expect(overlaps).toEqual([]);
  });

  it("すべての部品が、いずれかのレーンの中に収まっている", () => {
    const laneBoxes = lanes.map(geometryOf).filter(Boolean);
    const outside = parts
      .filter((c) => {
        const g = geometryOf(c);
        if (!g) return true;
        return !laneBoxes.some(
          (lane) => g.x >= lane.x && g.y >= lane.y && g.x + g.width <= lane.x + lane.width && g.y + g.height <= lane.y + lane.height,
        );
      })
      .map((c) => c.getAttribute("id"));
    expect(outside).toEqual([]);
  });

  it("現行の主な仕様が、図に書かれている（逐次の表示・中止・打ち切り・待ち時間・部品集・集計）", () => {
    const text = [...doc.querySelectorAll("mxCell")].map((c) => c.getAttribute("value") ?? "").join("\n");
    for (const keyword of [
      "RENDER_START", // 逐次の表示
      "CANCEL", // 中止
      "RESTORE", // 解除
      "OVERLAY_CLOSED", // ページ上のボタンからの通知
      "VIEWER_PLAY", // 二段の描画の合図
      "MAX_TOKENS", // 打ち切り
      "page_outline", // 見出し・表の機械的な集計
      "部品集", // viewer が注入する CSS
      "store.abortRunningJob", // タブの移動・閉鎖でも打ち切る
      "shell.html", // viewer を、CSP を決められる殻の子フレームにする（生成物の外部への移動を防ぐ）
      "MessageChannel", // viewer との接続（トークン + ポート）
      "messageGuard", // メッセージの送信元・形の検証
      "DOCUMENT_PREAMBLE", // 部品集は <head> を探さず、固定の前置きで入れる（#47。#123 で図を直した）
      "linkFilter.ts", // <link> とフレームを作る要素の取り除き（#84）
      "visibility.ts", // 本文抽出の分割（#98）
      "fit.ts", // 1 画面の図解の収まり（#80・#93）
      "halftone.ts", // 網点の間隔と矢じり（#206）
      "contrast.ts", // 地に溶ける色の文字を、描画後に直す（#286）
    ]) {
      expect([keyword, text.includes(keyword)]).toEqual([keyword, true]);
    }
  });

  // ---------- ソースとの同期（#51）: 一覧は、ソースの定数から読む。図に、書き写した一覧を持たない ----------

  const text = [...doc.querySelectorAll("mxCell")].map((c) => c.getAttribute("value") ?? "").join("\n");
  // 名前が、別の名前の一部（RENDER が RENDER_START の一部、など）で、一致したことにならないよう、前後の語の文字を除く。
  const mentions = (name) => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text);

  it("すべてのエラーコード（ERROR_CODES）が、図に書かれている", () => {
    expect(messages.ERROR_CODES.filter((code) => !mentions(code))).toEqual([]);
  });

  it("すべての生成中の段階（LOADING_STAGES）が、図に書かれている（【準備】【抽出】【生成】【表示】）", () => {
    // 段階を増やしたら、ここにも足す（足さなければ、この検査が失敗して、図の更新を促す）。
    const labels = { prepare: "準備", extract: "抽出", generate: "生成", render: "表示" };
    expect(Object.keys(labels)).toEqual([...messages.LOADING_STAGES]);
    expect(messages.LOADING_STAGES.filter((stage) => !text.includes(`【${labels[stage]}】`))).toEqual([]);
  });

  it("すべてのメッセージの type（ポップアップ・サービスワーカー・コンテンツスクリプト）が、図に書かれている", () => {
    const types = [...messages.BACKGROUND_REQUEST_TYPES, ...messages.CONTENT_REQUEST_TYPES, ...messages.CONTENT_EVENT_TYPES];
    expect(types.length).toBeGreaterThanOrEqual(12); // 読み取れていること（空の一覧で、素通りしない）
    expect(types.filter((type) => !mentions(type))).toEqual([]);
  });

  it("すべての viewer とのメッセージ（VIEWER_*）が、図に書かれている", () => {
    const names = Object.keys(messages).filter((key) => key.startsWith("VIEWER_"));
    expect(names.length).toBeGreaterThanOrEqual(8); // 読み取れていること（空の一覧で、素通りしない）
    expect(names.filter((name) => !mentions(name))).toEqual([]);
  });

  it("図に書かれた .ts・.tsx のファイル名と src/ の下のディレクトリが、実在する（名前の変更・削除で、図が古くならない）", () => {
    const files = new Set();
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.add(entry.name);
      }
    };
    walk(path.join(process.cwd(), "src"));
    const written = sourceNames(text);
    expect(written.length).toBeGreaterThan(5);
    expect(written.filter((name) => !files.has(name))).toEqual([]);

    const dirs = [...text.matchAll(/(?<![A-Za-z0-9_/])(src\/[a-z]+)(?![A-Za-z0-9_])/g)].map((m) => m[1]);
    expect(dirs.length).toBeGreaterThan(3);
    expect(dirs.filter((dir) => !fs.existsSync(path.join(process.cwd(), dir)))).toEqual([]);
  });

  it("責務ごとに分けたモジュール（#51）が、図に書かれている", () => {
    for (const name of [
      "jobs.ts",
      "jobCoordinator.ts",
      "jobError.ts",
      "overlay.ts",
      "overlayDom.ts",
      "topLayer.ts",
      "hostGuard.ts",
      "viewerChannel.ts",
      "modelSelection.ts",
      "hints.ts",
      "linkFilter.ts",
      "primordials.ts",
      "natives.ts",
    ]) {
      expect([name, text.includes(name)]).toEqual([name, true]);
    }
  });
});
