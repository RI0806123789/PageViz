// 配布用ビルド（dist/）への、秘密情報の混入検査（scripts/build.mjs が使う）。
//
// 開発者の API キー（.env）が、成果物に入っていないことを、次の 2 通りで確かめる:
//   1. .env・環境変数の GEMINI_API_KEY の値そのものが、含まれていない
//   2. 値が分からなくても、秘密情報の形（Google API キー・各種トークン・秘密鍵）が、含まれていない
//      （ソースに、別のキーが、書き込まれていた場合も、検出する）
// テキストのファイルだけを読む（画像などのバイナリを、UTF-8 として読むと、偶然の一致や、読み誤りが起きるため）。
// 見つけた値は、返さない（ファイルと、種類だけ）。
import fs from "node:fs";
import path from "node:path";
import { findIssues } from "./privacy-check.mjs";

// これより短い値は、キーの値としては、使わない。短いダミー（"k" など）は、コードの識別子や、
// 文字列（"apiKey" など）に、偶然、一致して、ビルドを、誤って失敗させるため。
const MIN_KEY_CHARS = 8;

const TEXT_FILE = /\.(?:js|mjs|cjs|css|html|json|svg|txt|map|webmanifest)$/i;
// 秘密情報の形として、成果物で検出する分類（privacy-check.mjs の findIssues と同じ定義を使う）
const SECRET_SHAPES = new Set(["Google API キー", "トークン類", "秘密鍵"]);

/** 内容を読んで調べるファイルか。 */
export function isTextAsset(file) {
  return TEXT_FILE.test(file);
}

/**
 * 1 つのテキストを調べて、混入の種類を返す（値は返さない）。
 * @param {string} content
 * @param {string[]} keys 開発者のキーの値（空・短すぎるものは、使わない）
 * @returns {string[]} 例: ["キーの値", "Google API キーの形"]
 */
export function leakKindsOf(content, keys) {
  const kinds = [];
  if (keys.some((key) => key.trim().length >= MIN_KEY_CHARS && content.includes(key.trim()))) kinds.push("キーの値");
  for (const category of new Set(findIssues(content).map((issue) => issue.category))) {
    if (SECRET_SHAPES.has(category)) kinds.push(`${category}の形`);
  }
  return kinds;
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}

/**
 * ビルドの出力のディレクトリを調べる。
 * @returns {{ file: string, kinds: string[] }[]} 混入のあったファイル（dir からの相対パス）と、種類
 */
export function scanBuildOutput(dir, keys) {
  const leaks = [];
  for (const file of listFiles(dir)) {
    if (!isTextAsset(file)) continue;
    const kinds = leakKindsOf(fs.readFileSync(file, "utf8"), keys);
    if (kinds.length > 0) leaks.push({ file: path.relative(dir, file), kinds });
  }
  return leaks;
}
