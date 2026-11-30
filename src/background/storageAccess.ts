// storage の読み書きを、拡張機能のページとサービスワーカー（信頼できる文脈）だけに限る（#46）。
//
// Manifest V3 の storage.local は、既定で、コンテンツスクリプトからも読み書きできる（TRUSTED_AND_UNTRUSTED_CONTEXTS）。
// コンテンツスクリプトは、ホストページと同じレンダラのプロセスで動くので、レンダラが侵害されると、メッセージを
// 使わずに、chrome.storage.local.get("apiKey") で、平文の API キーを読まれ、同意（consent）を書き換えられる。
// content.js は storage を使わないので、制限しても、困らない（ポップアップ・設定画面は、拡張機能のページ）。
// storage.session は、既定で TRUSTED_CONTEXTS だが、明示しておく。
//
// 設定は、サービスワーカーが起動するたびに行う（index.ts のトップレベル。インストール・ブラウザの起動のときも）。
// コンテンツスクリプトは、サービスワーカーが注入するので、注入より前に、必ず一度は設定される。

type RestrictableArea = { setAccessLevel?: (options: { accessLevel: `${chrome.storage.AccessLevel}` }) => Promise<void> };

async function restrict(area: RestrictableArea): Promise<void> {
  // setAccessLevel がない（古い Chrome）なら、何もしない。
  if (typeof area.setAccessLevel !== "function") return;
  await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
}

export async function restrictStorageAccess(): Promise<void> {
  await Promise.allSettled([
    restrict(chrome.storage.local as RestrictableArea),
    restrict(chrome.storage.session as RestrictableArea),
  ]);
}
