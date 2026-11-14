import { Logo } from "./Logo";

// ポップアップと設定画面で共通のヘッダー。
export function Header({ title = "PageViz", sub }: { title?: string; sub?: string }) {
  return (
    <div className="header">
      <Logo size={26} />
      <div className="header-title">
        <h1>{title}</h1>
        {sub && <span className="header-sub">{sub}</span>}
      </div>
    </div>
  );
}
