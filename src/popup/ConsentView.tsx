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
            <strong>無料枠では、送った内容と結果が Google の製品改善に使われ、人が確認することがあります。</strong>
          </li>
          <li>
            個人情報や機密情報を含むページ（メール、ネットバンキング、社内ページなど）では使用しないでください。
          </li>
          <li>
            生成結果は公開・再配布せず、対象サイトの規約と法令を守ってください。
          </li>
        </ul>
        <p className="muted">
          有料サービスでは改善に使われません。詳細は Gemini API の利用規約を確認してください。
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
