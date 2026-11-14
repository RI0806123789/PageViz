// 円形プログレスバーの進み具合の計算。
//
// Gemini の生成には進捗を返す仕組みがなく、所要時間も事前に分からない。そのため、
// 「どの段階にいるか」は実際の状態（サービスワーカーが保存）に基づいて示し、
// 各段階の中の進みは時間に応じた「目安」で動かす。段階の終わりには到達させず
// （100% は完了時のみ）、実際の進行より先走らないようにしている。
import type { LoadingStage } from "../shared/messages";

export interface StageInfo {
  stage: LoadingStage;
  label: string;
}

export const STAGES: StageInfo[] = [
  { stage: "prepare", label: "準備" },
  { stage: "extract", label: "本文の抽出" },
  { stage: "generate", label: "図解の生成（Gemini）" },
  { stage: "render", label: "表示" },
];

// 各段階が全体のどこからどれだけを占めるか（%）と、段階内で約 63% 進むまでの目安時間（ミリ秒）。
// 生成が最も長く、所要時間も大きくばらつくため、広い範囲と長い時定数を割り当てている。
const LAYOUT: Record<LoadingStage, { start: number; width: number; tau: number }> = {
  prepare: { start: 0, width: 8, tau: 600 },
  extract: { start: 8, width: 17, tau: 1_200 },
  generate: { start: 25, width: 65, tau: 10_000 },
  render: { start: 90, width: 10, tau: 1_000 },
};

// 段階の中で到達させる最大の割合。指数関数は、時間が十分に経つと浮動小数点で 1 になってしまい、
// 段階の終端（最後の段階なら 100%）に届いてしまうため、明示的に頭打ちにする。
const MAX_STAGE_FRACTION = 0.98;

/** 現在の段階と、その段階に入ってからの経過時間から、進み具合（0〜100 未満）を見積もる。 */
export function estimateProgress(stage: LoadingStage, stageElapsedMs: number): number {
  const { start, width, tau } = LAYOUT[stage];
  const fraction = Math.min(MAX_STAGE_FRACTION, 1 - Math.exp(-Math.max(0, stageElapsedMs) / tau));
  return start + width * fraction;
}

export function stageIndex(stage: LoadingStage): number {
  return STAGES.findIndex((info) => info.stage === stage);
}
