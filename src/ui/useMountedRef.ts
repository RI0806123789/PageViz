// 画面（コンポーネント）が表示されている間だけ true の参照（#126。ポップアップと設定画面で共通）。
// 非同期の処理の後で、閉じた画面の状態を書かないために使う。
import { type RefObject, useEffect, useRef } from "react";

export function useMountedRef(): RefObject<boolean> {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return mountedRef;
}
