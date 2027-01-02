// 抽出した本文（extract.ts が作る簡易 Markdown 風のテキスト）の構成を、機械的に集計する。
// 見出しの一覧と表・箇条書きの数を Gemini に渡し、要点を選ぶ手がかりにする。
// 集計はこちらで行うので、モデルの解釈に頼らない。

import { isListLine, matchHeading } from "../shared/markdownMarkers";
import { sliceSafe } from "../shared/text";

export interface Heading {
  level: number;
  text: string;
}

export interface PageStructure {
  /** 先頭から MAX_HEADINGS 個まで */
  headings: Heading[];
  /** 見出しの総数（headings より多い場合がある） */
  headingTotal: number;
  tableCount: number;
  listCount: number;
}

const MAX_HEADINGS = 40;
const MAX_HEADING_CHARS = 80;

// プロンプト中のデータ区画（page_meta・page_outline・page_content）の目印。ページ由来の文字列に同じ文字列があると、
// 区画から抜け出したように見せかけられるため、先頭の「<」を全角の「＜」に置き換えて無力化する。
// 「<」と名前の間、スラッシュの前後には、空白・タブ・改行を挟める（`< /page_content>` など。モデルは、そう書かれていても、
// 区画の終わりと読みうる）ので、挟まれた空白は、そのまま残して、同じように無力化する。
// 空白の量指定子を隣り合わせない（`\s*\/?\s*` は、長い空白で 2 乗の時間がかかる。#87）。
// 目印の内部だけで不可視文字を許容し、本文中の絵文字や異体字は変えない。
const invisible = String.raw`\p{Default_Ignorable_Code_Point}\p{Cf}\x00-\x08\x0e-\x1f\x7f-\x9f`;
const invisibleChar = new RegExp(`[${invisible}]`, "gu");
const gap = String.raw`[\s${invisible}]*`;
const sectionNames = ["page_content", "page_outline", "page_meta"]
  .map((name) => name.split("").join(`[${invisible}]*`))
  .join("|");
const SECTION_TAG = new RegExp(`<${gap}(?:/${gap})?(?:${sectionNames})`, "giu");

/** ページ由来の文字列が、データ区画の終わりを偽装できないようにする。 */
export function neutralizeSectionTags(text: string): string {
  return text.replace(SECTION_TAG, (tag) => "＜" + tag.slice(1).replace(invisibleChar, ""));
}

export function analyzeStructure(text: string): PageStructure {
  const headings: Heading[] = [];
  let headingTotal = 0;
  let tableCount = 0;
  let listCount = 0;

  let fenceLen = 0;
  let inTable = false;
  let inList = false;

  for (const raw of text.split("\n")) {
    const line = raw.trim();

    // コードブロックの中は、見出しや表として数えない（コメントの「# …」など）。
    // 単一行の ```inline``` で誤って入らず、ブロック内の ```lang 行で誤って閉じないよう、
    // CommonMark と同じく「情報文字列に ` を含まない開きフェンス」と「開き以上の長さの閉じフェンス」で判定する。
    if (fenceLen === 0) {
      const openFence = /^(`{3,})([^`]*)$/.exec(line);
      if (openFence) {
        fenceLen = openFence[1]!.length;
        inTable = false;
        continue;
      }
    } else {
      const closeFence = /^(`{3,})\s*$/.exec(line);
      if (closeFence && closeFence[1]!.length >= fenceLen) {
        fenceLen = 0;
      }
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      headingTotal += 1;
      if (headings.length < MAX_HEADINGS) {
        headings.push({ level: heading.level, text: sliceSafe(heading.text, MAX_HEADING_CHARS) });
      }
      inTable = false;
      if (!raw.startsWith("  ")) inList = false;
      continue;
    }

    if (line.startsWith("|")) {
      if (!inTable) tableCount += 1;
      inTable = true;
    } else if (isListLine(line)) {
      if (!inList) listCount += 1;
      inList = true;
      inTable = false;
    } else {
      // リスト項目内のコード・表・引用をまたいでも、次の項目は同じリストに数える。
      inTable = false;
      if (!line || (!line.startsWith(">") && !raw.startsWith("  "))) inList = false;
    }
  }

  return { headings, headingTotal, tableCount, listCount };
}

/** <page_outline> の中身（見出しの一覧と、表・箇条書きの数）。 */
export function formatOutline(structure: PageStructure): string {
  const { headings, headingTotal, tableCount, listCount } = structure;
  const lines: string[] = [];

  if (headingTotal === 0) {
    lines.push("見出し: なし");
  } else {
    const more = headingTotal > headings.length ? `（先頭の ${headings.length} 個を表示）` : "";
    lines.push(`見出し: 全 ${headingTotal} 個${more}`);
    for (const heading of headings) {
      lines.push(`- ${"  ".repeat(Math.max(0, heading.level - 1))}${neutralizeSectionTags(heading.text)}`);
    }
  }
  lines.push(`表: ${tableCount} 個`);
  lines.push(`箇条書き: ${listCount} 個`);
  return lines.join("\n");
}
