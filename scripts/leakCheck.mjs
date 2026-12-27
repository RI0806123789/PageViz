// 配布用ビルド（dist/）への、秘密情報の混入検査（scripts/build.mjs が使う）。
//
// 開発者の API キー（.env）が、成果物に入っていないことを、次の 3 通りで確かめる:
//   1. .env・環境変数の GEMINI_API_KEY の値そのものが、含まれていない
//   2. 値が分からなくても、秘密情報の形（Google API キー・各種トークン・秘密鍵）が、含まれていない
//      （ソースに、別のキーが、書き込まれていた場合も、検出する）
//   3. 秘密情報を置くファイルの名前（.env・.pem・.key・id_rsa など）が、成果物にない
//      （Vite は public/ の中身を、拡張子によらず dist/ へ写すため）
// 中身は、拡張子から画像・フォントなどのバイナリと分かるファイルを除き、すべて読む（#48。以前は、拡張子の
// 許可リストで読むファイルを決めていて、.env・.pem・拡張子のないファイルなどを、素通りさせていた）。
// 文字コードは、BOM で判断する（privacyPatterns.mjs の decodeText）。テキストとして読めないファイルは、
// Latin-1 として読む（API キーなどの ASCII の秘密情報は、バイナリの中でも、そのまま見つかるため）。
// 見つけた値は、返さない（ファイルと、種類だけ）。
import fs from "node:fs";
import path from "node:path";
import { decodeText, findIssues, isBinaryFile } from "./privacyPatterns.mjs";

// これより短い値は、キーの値としては、使わない。短いダミー（"k" など）は、コードの識別子や、
// 文字列（"apiKey" など）に、偶然、一致して、ビルドを、誤って失敗させるため。
const MIN_KEY_CHARS = 8;

// 秘密情報の形として、成果物で検出する分類（privacyPatterns.mjs の findIssues と同じ定義を使う）
const SECRET_SHAPES = new Set(["Google API キー", "トークン類", "秘密鍵"]);
// 秘密情報を置くファイルの名前（成果物に、あってはならない）。公開鍵（id_rsa.pub など）は含めない。
const SECRET_FILE_NAME = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^\\/]+\.(?:pem|key|p12|pfx|jks|keystore|ppk))$/i;

/** 秘密情報を置くファイルの名前か（.env・.env.local・.pem・.key・id_rsa など）。 */
export function isSecretFileName(file) {
  return SECRET_FILE_NAME.test(file);
}

/** ファイルの中身を、文字列として読む（BOM で文字コードを判断。読めなければ Latin-1）。 */
export function readAsText(file) {
  const bytes = fs.readFileSync(file);
  try {
    return decodeText(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

/**
 * 1 つのテキストを調べて、混入の種類を返す（値は返さない）。
 * @param {string} content
 * @param {string[]} keys 開発者のキーの値（空・短すぎるものは、使わない）
 * @returns {string[]} 例: ["キーの値", "Google API キーの形"]
 */
export function leakKindsOf(content, keys) {
  const kinds = [];
  for (const raw of keys) {
    const key = raw.trim();
    if (key.length < MIN_KEY_CHARS) continue;
    // 孤立サロゲートは URL エンコードできないため、生の値だけを調べる。
    const forms = key.isWellFormed() ? [key, encodeURIComponent(key), encodeURI(key)] : [key];
    if (forms.some((form) => content.includes(form))) {
      kinds.push("キーの値");
      break;
    }
  }
  for (const category of new Set(findIssues(content).map((issue) => issue.category))) {
    if (SECRET_SHAPES.has(category)) kinds.push(`${category}の形`);
  }
  return kinds;
}

function* listFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* listFiles(file);
    else yield { file, isLink: entry.isSymbolicLink() };
  }
}

/**
 * ビルドの出力のディレクトリを調べる。
 * @returns {{ file: string, kinds: string[] }[]} 混入のあったファイル（dir からの相対パス）と、種類
 */
export function scanBuildOutput(dir, keys) {
  const leaks = [];
  for (const { file, isLink } of listFiles(dir)) {
    const relative = path.relative(dir, file);
    const kinds = isSecretFileName(relative) ? ["秘密情報のファイル名"] : [];
    if (isLink) kinds.push("シンボリックリンク");
    else if (!isBinaryFile(file)) kinds.push(...leakKindsOf(readAsText(file), keys));
    if (kinds.length > 0) leaks.push({ file: relative, kinds });
  }
  return leaks;
}
