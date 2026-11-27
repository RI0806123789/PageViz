import { Header } from "../ui/Header";

interface Props {
  disabled?: boolean;
  onAccept: () => void;
  onCancel: () => void;
}

// 同意文面を変えたときは、constants.ts の CONSENT_VERSION も上げること。
export function ConsentView({ disabled = false, onAccept, onCancel }: Props) {
  return (
    <div className="panel">
      <Header sub="実行の前に、ご確認ください" />
      <div className="card">
        <h2>ページ内容の送信について</h2>
        <ul>
          <li>
            実行すると、表示中のページの<strong>タイトル・URL・本文テキスト</strong>が、Google の
            Gemini API へ送信されます。
          </li>
          <li>送信にはご自身の API キーを使います。キーはこのブラウザ内にだけ保存されます。</li>
          <li>
            個人情報や機密情報を含むページ（メール、ネットバンキング、社内ページなど）では使用しないでください。
          </li>
          <li>
            生成結果の公開・再配布はしないでください。対象サイトの規約と法令は、ご自身で守ってください。
          </li>
        </ul>
        <p className="muted">
          API の利用プランによって、Google による送信内容の扱いが異なります。詳細は Google の規約を確認してください。
        </p>
      </div>
      <div className="row">
        <button type="button" disabled={disabled} onClick={onCancel}>
          キャンセル
        </button>
        <button type="button" className="primary" disabled={disabled} onClick={onAccept}>
          同意して実行
        </button>
      </div>
    </div>
  );
}
