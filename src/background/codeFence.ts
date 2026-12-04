// モデルが、HTML 全体をコードフェンスで囲んで返す場合の処理。
// 一括の表示（応答が揃ってから、中身を取り出す）と、逐次の表示（先頭・末尾を、届いた分から取り除く）の
// 両方で、同じ定義を使う。言語名は、```html5 のように数字・記号を含むものも許す。
//
// 応答は、最大で約 100 万字（API_MAX_RESPONSE_CHARS）。` を並べた、細工された応答で、サービスワーカーを固められないよう
// （#47）、ここは、正規表現（` の連続や、任意の文字の繰り返しを、入れ子にしたもの）を使わず、文字列を前から走査する
// （線形時間）。以前の正規表現は、` を N 個並べた後ろに < を置くだけで、文字数の 2 乗（3 乗）の時間がかかった。
// 結果は、以前の正規表現と同じ（codeFence.test.ts が、旧実装との比較で確かめる）。

const BACKTICK = 96; // `
const LF = 10;
const CR = 13;
const LT = 60; // <
const SPACE = 32;
const TAB = 9;
const MIN_FENCE = 3;

const isBlank = (code: number): boolean => code === SPACE || code === TAB;
// 言語名に使える文字: [a-zA-Z0-9_+-]
const isLangChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 43 || code === 45;

/** text[from] から続く ` の個数。 */
function backtickRun(text: string, from: number): number {
  let end = from;
  while (end < text.length && text.charCodeAt(end) === BACKTICK) end += 1;
  return end - from;
}

/** from から続く、空白・タブの個数。 */
function blankRun(text: string, from: number): number {
  let end = from;
  while (end < text.length && isBlank(text.charCodeAt(end))) end += 1;
  return end - from;
}

/** from から、空白・タブを飛ばした先が、行の終わり（改行 LF・CRLF か、文字列の終わり）か。 */
function atLineEnd(text: string, from: number): boolean {
  const at = from + blankRun(text, from);
  if (at === text.length || text.charCodeAt(at) === LF) return true;
  return text.charCodeAt(at) === CR && text.charCodeAt(at + 1) === LF;
}

/**
 * 開きの行の、フェンスの後ろ（言語名などの情報。改行・` を含まない）と、改行（LF か CRLF）を読み、
 * 次の行（本文）の開始位置を返す。開きの行でなければ -1。
 */
function openingLineEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === BACKTICK) return -1;
    if (code === LF) return i + 1;
    if (code === CR) return text.charCodeAt(i + 1) === LF ? i + 2 : -1;
  }
  return -1;
}

/**
 * 閉じのフェンス（位置 fence）の直前の、改行 1 つ（CRLF・LF・CR）の、先頭の位置。from より前には、戻らない。
 * 空白・タブは、含めない（本文に残す）。改行がなければ、fence。
 */
function newlineBefore(text: string, fence: number, from: number): number {
  let start = fence;
  if (start > from && text.charCodeAt(start - 1) === LF) {
    start -= 1;
    if (start > from && text.charCodeAt(start - 1) === CR) start -= 1;
  } else if (start > from && text.charCodeAt(start - 1) === CR) {
    start -= 1;
  }
  return start;
}

/** 閉じのフェンスの直前の、インデント（空白・タブ）と、その前の改行 1 つを含めた、先頭の位置。from より前には、戻らない。 */
function indentAndNewlineBefore(text: string, fence: number, from: number): number {
  let start = fence;
  while (start > from && isBlank(text.charCodeAt(start - 1))) start -= 1;
  return newlineBefore(text, start, from);
}

// 逐次の表示で、先頭の ```html 行（3 個以上の ` と言語名・属性・改行まで）。
// 先頭に固定してあり、` の後ろは ` 以外なので、前から 1 回で終わる（線形時間）。
export const OPENING_FENCE = /^`{3,}[^\r\n`]*\r?\n/;

/**
 * 逐次の表示で、末尾の ``` 行（および閉じフェンス後に続く、HTML タグを含まない補足文）を取り除く。
 * 生の HTML 内部の <pre>```...```</pre> は、後ろに </pre>（<）が続くため、取り除かない。
 *
 * 取り除く部分は、直前の改行 + インデント + ` を 3 個以上 + 空白・タブ +（改行 + 以降すべて）で、文字列の終わりまで。
 * この部分は < を含まないので、最後の < より後ろだけを調べればよい。その中で、最初の、「3 個以上の ` の連続の後ろが、
 * 行の終わり」になる連続から、取り除く（以前の正規表現の、最も左の一致と同じ）。
 */
export function stripClosingFence(text: string): string {
  const from = text.lastIndexOf("<") + 1;
  for (let i = text.indexOf("`", from); i !== -1; ) {
    const length = backtickRun(text, i);
    const end = i + length;
    if (length >= MIN_FENCE && atLineEnd(text, end)) return text.slice(0, indentAndNewlineBefore(text, i, from));
    i = text.indexOf("`", end);
  }
  return text;
}

// ---------- 全体が、フェンスで囲まれている ----------

// 複数行: ```html\n…\n```。本文（閉じの直前の改行は、含めない）。
function wholeMultiline(text: string): string | null {
  const fence = backtickRun(text, 0);
  if (fence < MIN_FENCE) return null;
  const bodyStart = openingLineEnd(text, fence);
  if (bodyStart === -1) return null;
  // 閉じは、末尾の、開きと同じ個数の `
  const closeStart = text.length - fence;
  if (closeStart < bodyStart) return null;
  for (let i = closeStart; i < text.length; i += 1) if (text.charCodeAt(i) !== BACKTICK) return null;
  return text.slice(bodyStart, newlineBefore(text, closeStart, bodyStart));
}

// 1 行: ```html <p>a</p>```。
function wholeSingleLine(text: string): string | null {
  const length = text.length;
  const leading = backtickRun(text, 0);
  if (leading < MIN_FENCE) return null;
  let trailing = 0;
  while (trailing < length && text.charCodeAt(length - 1 - trailing) === BACKTICK) trailing += 1;
  // 開きの個数は、多いほうから試す（以前の正規表現の、貪欲な量指定子が、後ろへ戻る順）
  for (let count = leading; count >= MIN_FENCE; count -= 1) {
    if (trailing < count) continue;
    const bodyEnd = length - count;
    // 言語名 + 空白・タブ（開きの個数が、先頭の連続のすべてのときだけ。そうでなければ、次の文字は `）
    if (count === leading) {
      let langEnd = count;
      while (langEnd < bodyEnd && isLangChar(text.charCodeAt(langEnd))) langEnd += 1;
      const blanks = langEnd > count ? blankRun(text, langEnd) : 0;
      // 空白は、貪欲に取る。本文（1 文字以上）が残らなければ、1 文字ずつ返す
      const bodyStart = Math.min(langEnd + blanks, bodyEnd - 1);
      if (blanks > 0 && bodyStart >= langEnd + 1) return text.slice(bodyStart, bodyEnd);
    }
    if (bodyEnd - count >= 1) return text.slice(count, bodyEnd);
  }
  return null;
}

// ---------- 説明文に挟まれた、フェンス ----------

// 3 個以上の ` の連続（これより短いものは、フェンスにならない）。line は、行の通し番号（CR・LF のたびに増える）。
interface FenceRun {
  start: number;
  end: number;
  line: number;
}

// 文字列を、前から 1 回だけ走査して、3 個以上の ` の連続を集める。
function scanRuns(text: string): FenceRun[] {
  const runs: FenceRun[] = [];
  let line = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    if (code === BACKTICK) {
      const length = backtickRun(text, i);
      if (length >= MIN_FENCE) runs.push({ start: i, end: i + length, line });
      i += length;
    } else {
      if (code === LF || code === CR) line += 1;
      i += 1;
    }
  }
  return runs;
}

// 複数行: 説明文の後ろの、行頭から始まる開きの行と、それを閉じる行。最初に閉じられる開きの、本文を返す。
function embeddedMultiline(text: string, runs: FenceRun[]): string | null {
  // 閉じにできる連続（後ろが、行の終わり）の、後ろからの最大の長さ
  const closable = runs.map((run) => atLineEnd(text, run.end));
  const maxClosingAfter = Array.from({ length: runs.length + 1 }, () => 0);
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    maxClosingAfter[i] = Math.max(maxClosingAfter[i + 1]!, closable[i] ? runs[i]!.end - runs[i]!.start : 0);
  }

  for (let i = 0; i < runs.length - 1; i += 1) {
    const open = runs[i]!;
    const count = open.end - open.start;
    if (maxClosingAfter[i + 1]! < count) continue;
    // 開きの行: 文書の先頭か、改行の後で、インデントの後に始まり、情報（言語名など）と改行で終わる
    let head = open.start;
    while (head > 0 && isBlank(text.charCodeAt(head - 1))) head -= 1;
    if (head > 0 && text.charCodeAt(head - 1) !== LF) continue;
    const bodyStart = openingLineEnd(text, open.end);
    if (bodyStart === -1) continue;
    // 最初の、閉じにできる連続（開きと同じ個数以上）。閉じは、その連続の末尾の count 個。ここまで来れば、必ず見つかる
    for (let j = i + 1; j < runs.length; j += 1) {
      const close = runs[j]!;
      if (!closable[j] || close.end - close.start < count) continue;
      const closeStart = close.end - count;
      if (closeStart < bodyStart) continue;
      return text.slice(bodyStart, indentAndNewlineBefore(text, closeStart, bodyStart));
    }
  }
  return null;
}

// 1 行: 説明文の中の、```html <p>a</p>``` の形（< を含む）。最初に成り立つ行の、本文。
function embeddedSingleLine(text: string, runs: FenceRun[]): string | null {
  for (let first = 0; first < runs.length; ) {
    let last = first + 1;
    while (last < runs.length && runs[last]!.line === runs[first]!.line) last += 1;
    const body = singleLineBody(text, runs, first, last);
    if (body !== null) return body;
    first = last;
  }
  return null;
}

// 1 行（runs[first..last) が、その行の連続）の中で、最初に成り立つ「開き + 本文（< を含む）+ 閉じ」の、本文。
// 以前の正規表現は、貪欲な量指定子の結果として、「開きの後ろの、最初の < より後ろに、閉じがある」開きのうち、最も左のものを選び、
// 本文は、その行の中で、いちばん右にある閉じの手前までだった。
function singleLineBody(text: string, runs: FenceRun[], first: number, last: number): string | null {
  if (last - first < 2) return null;
  // 後ろからの、最大の長さ
  const maxLengthAfter = Array.from({ length: last - first + 1 }, () => 0);
  for (let i = last - 1; i >= first; i -= 1) {
    maxLengthAfter[i - first] = Math.max(maxLengthAfter[i - first + 1]!, runs[i]!.end - runs[i]!.start);
  }

  let lt = -1; // 直前に見つけた、行の中の < の位置
  let firstAfter = first + 1;
  for (let i = first; i < last - 1; i += 1) {
    const open = runs[i]!;
    // 開きの後ろの、最初の <（同じ行の中）。前の結果が、この開きより後ろなら、そのまま使う（探す範囲は、重ならない）
    if (lt < open.end) {
      lt = -1;
      for (let at = open.end; at < text.length; at += 1) {
        const code = text.charCodeAt(at);
        if (code === LT) {
          lt = at;
          break;
        }
        if (code === LF || code === CR) break;
      }
      if (lt === -1) return null; // この行の、これより後ろの開きの後ろにも、< はない
    }
    // < より後ろにある連続のうち、最大の長さ（閉じにできる、いちばん長いもの）
    if (firstAfter < i + 1) firstAfter = i + 1;
    while (firstAfter < last && runs[firstAfter]!.start < lt) firstAfter += 1;
    const openLength = open.end - open.start;
    const count = Math.min(openLength, maxLengthAfter[firstAfter - first]!);
    if (count < MIN_FENCE) continue;
    // 本文の開始位置: 開きの個数が、連続のすべてのとき、言語名 + 空白・タブの後ろ。そうでなければ、開きの直後
    let bodyStart = open.start + count;
    if (count === openLength) {
      let langEnd = bodyStart;
      while (langEnd < lt && isLangChar(text.charCodeAt(langEnd))) langEnd += 1;
      const blanks = langEnd > bodyStart ? blankRun(text, langEnd) : 0;
      if (blanks > 0 && langEnd + blanks <= lt) bodyStart = langEnd + blanks;
    }
    // 本文の終わり: 行の中で、いちばん右にある、count 個以上の連続の、末尾の count 個の手前
    for (let j = last - 1; j >= firstAfter; j -= 1) {
      const close = runs[j]!;
      if (close.end - close.start >= count) return text.slice(bodyStart, close.end - count);
    }
  }
  return null;
}

// モデルがコードフェンスで囲って返した場合に、中身の HTML だけ取り出す。
// ```html5 等の言語名、1 行フェンス、フェンス前後の短い説明文にも対応する（生 HTML 内部の <pre>```...```</pre> は壊さない）。
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  // 全体がコードフェンスで囲まれている場合（複数行・1 行とも）
  const wholeMulti = wholeMultiline(trimmed);
  if (wholeMulti !== null) return wholeMulti.trim();
  const wholeSingle = wholeSingleLine(trimmed);
  if (wholeSingle !== null) return wholeSingle.trim();

  // 先頭または末尾に説明文が付いていて、その中に HTML のコードフェンスがある場合
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) {
    const runs = scanRuns(trimmed);
    if (runs.length >= 2) {
      const embeddedMulti = embeddedMultiline(trimmed, runs);
      if (embeddedMulti?.includes("<")) return embeddedMulti.trim();
      const embeddedSingle = embeddedSingleLine(trimmed, runs);
      if (embeddedSingle) return embeddedSingle.trim();
    }
  }
  return trimmed;
}
