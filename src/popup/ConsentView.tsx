import { AI_NOTICE_TEXT } from "../shared/constants";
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
      <div className="card consent">
        <h2>ページ内容の送信について</h2>
        <p>
          ご利用は<strong>18 歳以上</strong>の方に限ります。
          <a href="https://aistudio.google.com/docs/terms" target="_blank" rel="noopener noreferrer">Gemini API 追加利用規約</a>
          をご確認ください。
        </p>
        <ul>
          <li>
            このページの<strong>タイトル・URL（パスを含む）・本文</strong>を Google の Gemini API に送ります。送信後は取り消せません。
          </li>
          <li>
            ご自身の API キーをこのブラウザ内に暗号化せず保存します。EEA・スイス・英国では課金を有効にしたキーだけを使ってください。
          </li>
          <li>
            <strong>無料枠では、送信内容と結果が Google の製品改善に使われ、人が確認することがあります。</strong>
            有料サービスでは製品改善に使われません。
          </li>
          <li>個人情報や機密情報を含むページでは使わないでください。</li>
          <li>生成結果は公開・再配布せず、対象サイトの規約と法令を守ってください。</li>
        </ul>
        <p>{AI_NOTICE_TEXT}</p>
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
