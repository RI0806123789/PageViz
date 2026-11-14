// 開発ビルド専用: .env の GEMINI_API_KEY で、保存済みの API キーを初期化する。
// 配布用ビルドでは __DEV_API_KEY__ が空文字になり、何もしない。
import { getApiKey, setApiKey } from "../shared/storage";

// scripts/build.mjs が、ビルド時に値を埋め込む。
declare const __DEV_API_KEY__: string;

export async function seedDevApiKey(): Promise<void> {
  if (!__DEV_API_KEY__) return;
  // 利用者が設定画面で入れたキーは上書きしない。
  if (await getApiKey()) return;
  await setApiKey(__DEV_API_KEY__);
}
