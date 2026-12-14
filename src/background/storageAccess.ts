// storage の読み書きを、拡張機能のページとサービスワーカー（信頼できる文脈）だけに限る（#46）。
//
// Manifest V3 の storage.local は、既定で、コンテンツスクリプトからも読み書きできる（TRUSTED_AND_UNTRUSTED_CONTEXTS）。
// コンテンツスクリプトは、ホストページと同じレンダラのプロセスで動くので、レンダラが侵害されると、メッセージを
// 使わずに、chrome.storage.local.get("apiKey") で、平文の API キーを読まれ、同意（consent）を書き換えられる。
// content.js は storage を使わないので、制限しても、困らない（ポップアップ・設定画面は、拡張機能のページ）。
// storage.session は、既定で TRUSTED_CONTEXTS だが、明示しておく。
//
// 設定は、サービスワーカーが起動するたびに行う（index.ts のトップレベル。インストール・ブラウザの起動のときも）。
// 同じ起動内では結果を共有し、成功を確認できるまで生成を始めない（#67）。失敗は再読み込みまで保持する。
import { JobError } from "./jobError";

type RestrictableArea = { setAccessLevel?: (options: { accessLevel: `${chrome.storage.AccessLevel}` }) => Promise<void> };

async function restrict(area: RestrictableArea | undefined, name: string): Promise<void> {
  if (typeof area?.setAccessLevel !== "function") {
    throw new JobError("STORAGE_ACCESS_FAILED", `この Chrome は storage.${name} のアクセス制限に対応していません。Chrome を更新し、拡張機能を再読み込みしてください。`);
  }
  try {
    await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    // API の例外文には秘密情報が混ざる可能性があるため、固定の案内だけを返す。
    throw new JobError("STORAGE_ACCESS_FAILED", `storage.${name} のアクセス制限に失敗しました。拡張機能を再読み込みしてから、もう一度実行してください。`);
  }
}

export async function restrictStorageAccess(): Promise<void> {
  await Promise.all([
    restrict(chrome.storage.local, "local"),
    restrict(chrome.storage.session, "session"),
  ]);
}

let storageAccessReady: Promise<void> | undefined;

/** 起動時・イベント・生成処理で、同じ制限の完了（失敗も含む）を待つ。 */
export function ensureStorageAccess(): Promise<void> {
  return storageAccessReady ??= restrictStorageAccess();
}
