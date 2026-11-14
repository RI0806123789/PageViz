// PageViz のマーク（無彩色）。文章の行が、図（棒グラフ）に変わるイメージ。
// 拡張機能のアイコン（assets/icon.svg）と同じ図形にしてある。
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6.5" fill="currentColor" />
      <g fill="var(--bg)">
        <rect x="5" y="5" width="14" height="2.2" rx="1.1" />
        <rect x="5" y="9.2" width="9" height="2.2" rx="1.1" />
        <rect x="5" y="15.5" width="3.2" height="3.5" rx="1" />
        <rect x="10.4" y="13.5" width="3.2" height="5.5" rx="1" />
        <rect x="15.8" y="14.5" width="3.2" height="4.5" rx="1" />
      </g>
    </svg>
  );
}
