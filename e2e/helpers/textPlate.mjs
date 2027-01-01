// #298: 網点の上の文字（■）の、左右の縁と、その外側に敷かれた台を、画素から測る。
// 文字の幅も、字形の左右の余白も、フォントによって違う（■ の送り幅は、Noto Sans CJK で 1em、Liberation Sans で 0.6em）ので、
// 決まった座標では、台の外の網点を拾う。文字ごとの範囲（ブラウザの計測）の中で、縁を画素で探し、そのすぐ外を調べる。
// ブラウザに頼らない計算だけを置く（textPlate.test.mjs が、合成した画像で確かめる）。
import { near } from "./pixels.mjs";

const INK_TOLERANCE = 6;
const GROUND_TOLERANCE = 14; // 縁のアンチエイリアスの、わずかな混ざりを許す
const ROWS = 3; // 文字の中心の行から、上下に調べる行数（いちばん低い ■（0.48em、15px の文字で 7px）にも収まる）
const CELL_MARGIN = 2; // 縁を探す範囲に、文字の送り幅の外側へ足す幅（太字の合成などで、字形がはみ出す分）

/**
 * 文字の左右の、台の画素を読む。台（縁取りの片側 3.5px）のうち、縁の混ざった画素を避けた、縁の外側の 2 列。
 * @param {{ pixels: number[][], width: number }} area 文字のまわりの画素（行ごとに並べたもの。regionOf の結果）
 * @param {{ cells: { left: number, right: number }[], centerY: number }} text 文字ごとの左右の端と、文字の中心の高さ（area の左上が原点）
 * @param {number[]} ink 文字の色
 * @returns {{ text: number[], plate: number[][] }} 文字の中心の色と、台の画素の色
 */
export function readTextAndPlate({ pixels, width }, { cells, centerY }, ink) {
  const row = Math.floor(centerY);
  const at = (x, y) => pixels[y * width + x];
  const center = ({ left, right }) => Math.floor((left + right) / 2);
  const plate = [];
  for (const [cell, step] of [[cells[0], -1], [cells.at(-1), 1]]) {
    const limit = step < 0 ? Math.floor(cell.left) - CELL_MARGIN : Math.ceil(cell.right) + CELL_MARGIN;
    let edge = center(cell); // 文字の色でなくなる、最初の列
    while (edge !== limit && near(at(edge, row), ink, INK_TOLERANCE)) edge += step;
    for (const x of [edge + step, edge + step * 2]) for (let y = row - ROWS; y <= row + ROWS; y++) plate.push(at(x, y));
  }
  return { text: at(center(cells[Math.floor(cells.length / 2)]), row), plate };
}

/** 文字が、くっきり（ベタで）描かれているか。 */
export const isSolidText = ({ text }, ink) => near(text, ink, INK_TOLERANCE);

/** 台の画素が、すべて地の色か。 */
export const isPlateFilled = ({ plate }, ground) => plate.length > 0 && plate.every((px) => near(px, ground, GROUND_TOLERANCE));
