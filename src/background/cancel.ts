// 利用者が「中止」を押したことを表す。エラーではなく、正常な中断として扱う
// （状態は「エラー」ではなく「待機」に戻し、元のページには何もしない）。
export class JobCancelledError extends Error {
  constructor() {
    super("中止しました。");
    this.name = "JobCancelledError";
  }
}
