// 自分の storage.onChanged を外部変更と取り違えないよう、書き込み前に同期用の参照値を進める。
// 失敗時は復元する。ただし、その間に受け取った別画面の変更は、古い値で上書きしない。
export async function writeWithRollback<T>(
  ref: { current: T },
  next: T,
  write: () => Promise<void>,
): Promise<void> {
  const previous = ref.current;
  ref.current = next;
  try {
    await write();
  } catch (error) {
    if (Object.is(ref.current, next)) ref.current = previous;
    throw error;
  }
}
