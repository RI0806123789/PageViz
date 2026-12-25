// プライバシーチェックの、git の出力の解釈（#119。scripts/privacy-check.mjs から分けた）。
// 履歴の範囲・git log -p の追加行・blob の差分・ファイル名の一覧を、文字列から読む。git を実行はしない
// （実行は、scripts/privacy-check.mjs の main()）。

/**
 * 調べる履歴の範囲（git log に渡す引数）を決める。
 * - `--all`: HEAD の全履歴。
 * - `--base <ref>`: `<ref>..HEAD`（利用者が決めた範囲なので、そのまま使う）。
 * - どちらもなし: origin/main との分岐点から。ただし、分岐点がない、または HEAD 自身のとき
 *   （main の上・初回の push・手動実行）は、`HEAD..HEAD` で 0 件にせず、HEAD の全履歴を調べる（#48）。
 * @param {{ all?: boolean, base?: string, mergeBase?: string | null, head: string }} input
 * @returns {string[]}
 */
export function historyRange({ all = false, base, mergeBase, head }) {
  if (all) return ["HEAD"];
  if (base) return [`${base}..HEAD`];
  if (!mergeBase || mergeBase === head) return ["HEAD"];
  return [`${mergeBase}..HEAD`];
}

const ZERO_BLOB = /^0+$/;

/**
 * `git log -p -m --full-index --format="@@COMMIT %h"` の出力を読む。
 * - added: 追加された行（履歴に残る行）。同じハンクの中で続く「+」の行は、改行でつないで 1 つにまとめる
 *   （改行をまたいで書かれた個人の語を、scanText が見つけられるように。#48。以前は 1 行ずつ渡していて、
 *   履歴では、改行をまたぐ語を一度も調べていなかった）。
 * - binaries: git がバイナリとみなした変更（「Binary files … differ」）。変更前後の blob（--full-index の
 *   index 行）と、変更後のパス。UTF-16 のファイルは、ここに入るので、blob を読んで、別に調べる。
 * 差分のヘッダ（--- a/… と +++ b/…）と、内容の行は、「@@ … @@」（ハンクの始まり）で区別する:
 * ハンクの中では、「+」で始まる行はすべて追加行（内容が「++」で始まる行は「+++…」になるが、ヘッダではない）。
 * 場所（where）は、commit のハッシュだけ（件名は、出力に出さない。#48）。
 * @param {string} log
 * @returns {{ added: { where: string, text: string }[], binaries: { where: string, path: string, oldBlob: string, newBlob: string }[] }}
 */
export function parseHistoryLog(log) {
  const added = [];
  const binaries = [];
  let commit = "";
  let inHunk = false;
  let block = null;
  let filePath = "";
  let blobs = null;
  const flush = () => {
    if (block) added.push({ where: `[履歴 ${commit}]`, text: block.join("\n") });
    block = null;
  };
  for (const line of log.split("\n")) {
    if (inHunk && line.startsWith("+")) {
      (block ??= []).push(line.slice(1));
      continue;
    }
    flush();
    if (line.startsWith("@@COMMIT ")) {
      // 件名などが続いていても、ハッシュだけを使う（場所の表示に、件名を出さない）。
      commit = line.slice(9).trim().split(/\s+/)[0] ?? "";
      inHunk = false;
    } else if (line.startsWith("diff ")) {
      inHunk = false;
      blobs = null;
      // --no-renames では両側が同じパス。パス自体に「 b/」があっても中央で分ける。
      const pair = line.slice("diff --git ".length);
      const middle = (pair.length - 1) / 2;
      const destination = pair.slice(middle + 1);
      filePath = pair[middle] === " " && /^"?b\//.test(destination)
        ? destination.replace(/^"?b\//, "").replace(/"$/, "")
        : "";
    } else if (line.startsWith("@@")) {
      inHunk = true;
    } else if (!inHunk && line.startsWith("index ")) {
      const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line);
      if (m) blobs = { oldBlob: m[1], newBlob: m[2] };
    } else if (!inHunk && line.startsWith("Binary files ") && blobs) {
      binaries.push({ where: `[履歴 ${commit}]`, path: filePath, ...blobs });
    }
  }
  flush();
  return { added, binaries };
}

/**
 * `git ls-tree -r -z <commit>` の出力から、blob（ファイル・シンボリックリンク）のパスと oid を取り出す。
 * サブモジュール（commit）は、中身がこのリポジトリにないので除く。
 * @param {string} output
 * @returns {{ path: string, oid: string }[]}
 */
export function parseTree(output) {
  const entries = [];
  for (const record of output.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [, type, oid] = record.slice(0, tab).split(" ");
    if (type === "blob") entries.push({ path: record.slice(tab + 1), oid });
  }
  return entries;
}

/**
 * `git cat-file --batch` の出力（`<oid> <種類> <大きさ>\n<中身>\n` の繰り返し）を、blob の oid → 中身にする。
 * 中身は改行や NUL を含むので、区切り文字ではなく、大きさで区切る。取得できなかったもの（`<oid> missing`）は入らない。
 * @param {Buffer} output
 * @returns {Map<string, Buffer>}
 */
export function parseCatFileBatch(output) {
  const blobs = new Map();
  for (let i = 0; i < output.length; ) {
    const end = output.indexOf(0x0a, i);
    if (end < 0) break;
    const [oid, type, size] = output.toString("latin1", i, end).split(" ");
    i = end + 1;
    if (size === undefined) continue;
    const length = Number(size);
    if (type === "blob") blobs.set(oid, output.subarray(i, i + length));
    i += length + 1;
  }
  return blobs;
}

/** 履歴の追加行だけ（parseHistoryLog の added）。 */
export function addedLinesFromLog(log) {
  return parseHistoryLog(log).added;
}

/** blob のハッシュが、「なし」（追加の前・削除の後）を表すか。 */
export function isNullBlob(blob) {
  return ZERO_BLOB.test(blob);
}

/**
 * 変更後の文章のうち、変更前になかった行を、続いている行ごとにまとめて返す（git がバイナリとみなした
 * UTF-16 のファイルの、履歴の追加行の代わり）。行の比較は、行の多重集合で行う（同じ行が、変更前に
 * 残っている回数だけ、「変わらない行」とみなす）。順序の入れ替えだけの行は、追加とみなさない
 * （内容は、変更前にもあったため）。
 * @param {string} before
 * @param {string} after
 * @returns {string[]}
 */
export function addedBlocks(before, after) {
  const remaining = new Map();
  for (const line of before.replace(/\r\n?/g, "\n").split("\n")) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  const blocks = [];
  let block = null;
  for (const line of after.replace(/\r\n?/g, "\n").split("\n")) {
    const left = remaining.get(line) ?? 0;
    if (left > 0) {
      remaining.set(line, left - 1);
      if (block) blocks.push(block.join("\n"));
      block = null;
    } else {
      (block ??= []).push(line);
    }
  }
  if (block) blocks.push(block.join("\n"));
  return blocks.filter((text) => text.trim() !== "");
}

/**
 * `git log --name-status -z` の出力から、ファイル名を取り出す（改名・コピーは、前後の両方）。
 * -z（NUL 区切り）なので、日本語などの非 ASCII の名前も、八進数に変換されず、そのまま読める。
 * @param {string} output
 * @returns {string[]}
 */
export function namesFromNameStatus(output) {
  const tokens = output.split("\0").filter((token) => token !== "");
  const names = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i]?.trim() ?? "";
    // 状態は、A・M・D・R100・C75 などの、英大文字 1 字（と、数字）。
    if (!/^[A-Z]\d{0,3}$/.test(status)) {
      i += 1;
      continue;
    }
    const paths = status.startsWith("R") || status.startsWith("C") ? 2 : 1;
    names.push(...tokens.slice(i + 1, i + 1 + paths));
    i += 1 + paths;
  }
  return names;
}
