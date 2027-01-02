// 設定画面（Options.tsx）の、モデル選択の判断。React にも chrome.* にも触れない純粋な関数（#51）。
// 画面の状態（useState）・通信・storage の読み書きは Options.tsx に残し、「何を選び・何を保存し・何を知らせるか」だけをここで決める。
import { redactSecrets } from "../shared/geminiError";
import { DEFAULT_MODEL } from "../shared/constants";
import { type ModelInfo, pickDefaultModel } from "../shared/models";
import { safeString } from "../shared/text";

/** 画面に出す通知。kind は、色ではなく、見出しの記号などで区別する（デザインの方針）。 */
export interface Notice {
  kind: "ok" | "warn" | "error";
  text: string;
}

/** 一覧の取得の結果。取得した一覧と、それに合わせて選んだモデル（使えるモデルがなければ、保存済みのもの、または空）。 */
export interface ModelListResult {
  list: ModelInfo[];
  selected: string;
}

/** プルダウンの選択肢 */
export interface ModelOption {
  id: string;
  label: string;
}

/** 処理の失敗を、利用者に見せる通知にする（例外のメッセージを添える）。 */
export function failureNotice(prefix: string, error: unknown, secrets: string[] = []): Notice {
  const detail = redactSecrets(safeString(error instanceof Error ? error.message : error), secrets);
  return { kind: "error", text: `${prefix}: ${detail}` };
}

/**
 * 取得した一覧を、画面に反映するときの、選択と通知。
 * 保存済みのモデルがこのキーで使えない場合は、勝手に差し替えず（選択は保存済みのまま）、警告する。
 * @param saved 優先するモデル（なければ null）
 * @param manual 未保存の手動選択か
 * @param authenticated 利用者が「認証」を押した結果か（開いたときの自動取得ではない）
 */
export function summarizeModelList(
  list: ModelInfo[],
  saved: string | null,
  authenticated: boolean,
  manual = false,
): { selected: string; notice: Notice } {
  if (list.length === 0) {
    return {
      selected: saved ?? "",
      notice: {
        kind: "warn",
        text: `${authenticated ? "認証しましたが、" : ""}この API キーで図解に使えるモデルが見つかりませんでした。API キーの権限やプランを確認してください。`,
      },
    };
  }

  const selected = saved ?? pickDefaultModel(list, DEFAULT_MODEL) ?? "";
  if (saved && !list.some((model) => model.id === saved)) {
    return {
      selected,
      notice: {
        kind: "warn",
        text: `${manual ? "選択中" : "保存済み"}のモデル「${saved}」は、この API キーで使えるモデルの一覧にありません。下の一覧から選び直して、保存してください。`,
      },
    };
  }
  return {
    selected,
    notice: { kind: "ok", text: `${authenticated ? "認証しました。" : ""}使えるモデルは ${list.length} 個です。` },
  };
}

/**
 * 別の画面で保存されたモデルが、表示中の一覧にないときの通知（なければ null）。
 * 一覧が古いだけかもしれないので、使えないとは断定せず、取り直しを案内する（#316）。
 */
export function staleListNotice(list: ModelInfo[], saved: string | null): Notice | null {
  if (!saved || list.length === 0 || list.some((model) => model.id === saved)) return null;
  return {
    kind: "warn",
    text: `別の画面で保存されたモデル「${saved}」は、表示中の一覧にありません。「認証してモデルを取得」で一覧を取り直すと、使えるかを確かめられます。`,
  };
}

/**
 * 「認証」で一覧を取り直すとき、優先するモデル。
 * 利用者が、プルダウンで選び直していれば、その選択を優先する（保存済みのモデルを渡すと、選んだものが破棄される。#50）。
 * 選び直していない（初期値のまま）・空なら、保存済みのモデル（なければ null）。
 */
export function chooseModelForListing(
  selectedModel: string,
  savedModel: string | null,
  manual = selectedModel !== DEFAULT_MODEL,
): string | null {
  return manual && selectedModel ? selectedModel : savedModel;
}

export type SaveDecision = { ok: true; model: string } | { ok: false; notice: Notice };

/**
 * 「保存」で、保存するモデルを決める（保存できなければ、その理由の通知）。
 * @param list 判断に使う一覧。分からなければ（キーがない・取得に失敗した）null。
 * @param selected 選んでいるモデル
 *
 * 一覧が分かっているときは、一覧にないモデル（このキーで使えないと分かっている、保存済みのもの）を保存しない。
 * 勝手に差し替えもしない（利用者が、一覧から選び直す）。一覧が分からないときは、選んでいるモデル（なければ既定）を保存する。
 */
export function decideModelToSave(list: ModelInfo[] | null, selected: string): SaveDecision {
  if (list !== null && list.length === 0) {
    return {
      ok: false,
      notice: { kind: "warn", text: "使えるモデルがないため保存できません。別の API キーで認証してください。" },
    };
  }

  const model = selected.trim() || (list === null ? DEFAULT_MODEL : (pickDefaultModel(list, DEFAULT_MODEL) ?? ""));
  if (!model) {
    return { ok: false, notice: { kind: "warn", text: "保存するモデルを選択してください。" } };
  }
  if (list !== null && !list.some((item) => item.id === model)) {
    return {
      ok: false,
      notice: {
        kind: "warn",
        text: `モデル「${model}」は、この API キーで使えるモデルの一覧にないため、保存できません。下の一覧から選び直して、保存してください。`,
      },
    };
  }
  return { ok: true, model };
}

/**
 * プルダウンの選択肢。
 *  - 一覧がある: 一覧そのまま。選んでいるモデルが一覧にないときは、その旨を添えて、先頭に残す。
 *  - 一覧が空: 選んでいるモデル（なければ「利用可能なモデルがありません」）だけ。
 *  - 未認証・失敗（null）: 選んでいる・保存済み・既定のモデルを、「未確認」として 1 つだけ出す。
 */
export function buildModelOptions(
  models: ModelInfo[] | null,
  selectedModel: string,
  savedModel: string | null,
): ModelOption[] {
  if (models === null) {
    const current = selectedModel || savedModel || DEFAULT_MODEL;
    return [{ id: current, label: `${current}（未確認）` }];
  }
  if (models.length === 0) {
    return [
      {
        id: selectedModel,
        label: selectedModel ? `${selectedModel}（利用可能なモデルなし）` : "利用可能なモデルがありません",
      },
    ];
  }
  const options: ModelOption[] = [...models];
  if (selectedModel && !models.some((model) => model.id === selectedModel)) {
    options.unshift({ id: selectedModel, label: `${selectedModel}（一覧にありません）` });
  }
  return options;
}

/** モデルのプルダウンの下に出す案内。 */
export function describeModelHint(models: ModelInfo[] | null): string {
  if (models === null) return "API キーを認証すると、使えるモデルが一覧に表示され、選べるようになります。";
  if (models.length === 0) return "この API キーで利用できるモデルが見つかりませんでした。";
  return "この API キーで使えるモデルです。応答の速さを重視するなら、flash や flash-lite がおすすめです。";
}
