# 公開の手順（Vercel ＋ Neon）

GitHub Pages では動きません（サーバーと DB が必要です）。データベースは Vercel の画面からつなげる Neon（PostgreSQL）を使います。Supabase の PostgreSQL でも同じように動きます（下の「Supabase を使う場合」）。

## 1. 最小の公開（外部の AI・OCR を使わない）

追加の費用はかかりません（Vercel・Neon の無料プランの範囲）。OCR はサーバー内の Tesseract で動きます。

1. [Vercel](https://vercel.com/new) でこのリポジトリをインポート（Framework は Next.js のまま）。
2. **Environment Variables** に2つ登録して **Deploy**。
   | 名前 | 値 |
   | --- | --- |
   | `SEED_LOGIN_PASSWORD` | 見本の会社のログイン用パスワード（12文字以上・自分で決める） |
   | `CRON_SECRET` | 16文字以上のランダムな文字列（毎日の定期処理用） |
3. 初回のビルドは `DATABASE_URL` が無いので失敗します（想定どおり）。
4. プロジェクトの **Storage → Create Database → Neon** を選ぶ。Region は **Singapore**、プランは Free。**Connect Project** で Production と Preview にチェックし、Custom Prefix は空のまま。`DATABASE_URL` と `DATABASE_URL_UNPOOLED` が自動で入ります。
5. **Deployments** で最新のものを **Redeploy**。本番のビルドでだけ、マイグレーション → 見本の会社とデモの元データの作成 が自動で行われます（`scripts/deploy/vercel-build.ts`）。プレビューのビルドでは DB を変更しません。
6. 公開した URL を開き、「デモを試す」で動くことを確かめます。

- 毎日 3:00（日本時間）に、期限切れのデモの削除と、止まった読み取りの再開が行われます（`vercel.json` の Cron）。
- Vercel の関数は Neon と同じシンガポール（`sin1`）で動かします。
- Vercel の関数は1回の送信が 4.5MB までのため、1ファイルの上限は 4MB になります（設定画面の値と小さい方）。
- 公開後は GitHub Actions の **公開環境の E2E テスト**（`production-e2e.yml`、入力に公開 URL）で、公開環境に対して E2E を実行できます。

## 2. 外部の AI で項目を取り出す（任意・有料）

規則の抽出で動くので必須ではありません。使うと、ラベルの書き方が独特な書類でも項目を取り出しやすくなります。

1. [Anthropic Console](https://console.anthropic.com/) でアカウントを作り、**Billing** で支払い方法とクレジットを登録する。
2. **API Keys → Create Key** でキーを作る（作成時に一度だけ表示されます）。
3. Vercel の **Settings → Environment Variables** に登録して **Redeploy**。
   | 名前 | 値 |
   | --- | --- |
   | `ANTHROPIC_API_KEY` | 作ったキー（`NEXT_PUBLIC_` を付けない） |
   | `LLM_MODEL` | 使うモデルの ID（Anthropic のドキュメントの「Models」の一覧から選ぶ） |
4. 管理者でログインし、**設定 → 外部の AI で項目を取り出す** をオンにして保存。オンにした組織の書類だけが送られます（デモ環境では使えません）。

- 送るのは読み取った文字と位置だけで、画像は送りません。口座番号・電話番号は伏せます。
- 回数・トークンは **設定 → 今月の読み取りの利用量** に出ます。料金は Anthropic Console で確認してください。
- 実際の取引先の書類を送ってよいか、社内の取り扱いを確認してからオンにしてください。

## 3. Google Document AI で OCR する（任意・有料）

既定の Tesseract（サーバー内）で動くので必須ではありません。画像・スキャン PDF が外部（Google Cloud）に送られます。

1. Google Cloud でプロジェクトを作り、課金を有効にする。**Document AI API** を有効にする。
2. **Document AI → プロセッサを作成 → Document OCR**（リージョン us または eu）。プロセッサの名前（`projects/…/locations/…/processors/…`）を控える。
3. **IAM → サービスアカウント** を作り、ロール「Document AI API ユーザー」を付ける。**鍵 → JSON** を作ってダウンロード。
4. Vercel の Environment Variables に登録して Redeploy。
   | 名前 | 値 |
   | --- | --- |
   | `OCR_PROVIDER` | `google-document-ai` |
   | `GOOGLE_DOCUMENT_AI_PROCESSOR` | 2. のプロセッサの名前 |
   | `GOOGLE_SERVICE_ACCOUNT_JSON` | 3. の JSON の中身（1行のまま貼り付け） |

## Supabase を使う場合

- `DATABASE_URL` に Supabase の **Transaction pooler**（ポート 6543）、`DATABASE_URL_UNPOOLED` に **Session pooler**（ポート 5432）の接続文字列を登録します。`vercel.json` の `regions` は `hnd1`（東京）に変えてください。
- 書類のファイルを Supabase Storage に置きたい場合だけ、非公開のバケット `documents` を作り、`SUPABASE_URL` と `SUPABASE_SERVICE_ROLE_KEY`（強い権限を持つ秘密の値。`NEXT_PUBLIC_` を付けない）を登録します。登録しなければ DB の非公開の表に保存します。

## お客さまに提供する（公開デモとは別の環境）

公開デモ（誰でも「デモを試す」で入れる）と、お客さまの書類を預かる環境は分けます。デモの負荷や不具合がお客さまに影響せず、見本の組織（共通のパスワード）もお客さまのデータベースに入りません。

1. 上の「1. 最小の公開」と同じ手順で、**別の Vercel プロジェクト**と**別の Neon のデータベース**を作る。
2. Environment Variables に `DEMO_ENABLED=false` と `CRON_SECRET` を登録する（`SEED_LOGIN_PASSWORD` は不要）。トップはログイン画面になり、デモの入口は出ません。
3. お客さまの組織は、手元のパソコンからスクリプトで作る（`.env.local` の `DATABASE_URL` を、お客さま用のデータベースの接続文字列にしておく）。

```bash
npm run ops -- create --name "株式会社〇〇" --admin-email taro@example.com --admin-name "山田 太郎"   # 2週間のお試し（--trial-days で変更、0 は期限なし）
npm run ops -- list                                    # 組織の一覧と期限
npm run ops -- extend --org <組織ID> --until 2027-03-31  # 契約したら期限を延ばす（--none で期限なし）
npm run ops -- usage --month 2026-12                   # 組織ごとの書類・ページ・AI のトークン（請求の確認用）
npm run ops -- export --org <組織ID> --out ./控え.zip    # 全データの書き出し（画面の「すべてのデータを書き出す」と同じ）
npm run ops -- delete --org <組織ID> --confirm "<組織名>" # 解約後の削除（元に戻せません。先に export）
```

- 初期パスワードは作ったときに1回だけ表示します。お客さまに伝え、メニューの「パスワードの変更」で変えてもらいます。メンバーの追加・パスワードの再設定は、お客さまの管理者が「設定 → メンバー」で行えます。
- 利用期限を過ぎた組織は、アップロード・修正・確定・設定の変更ができなくなります（DB の関数が断る）。閲覧と出力、管理者の「すべてのデータを書き出す」（原本と CSV の ZIP）はできます。期限を過ぎた組織の書類は外部の AI に送りません。
- 画像の表示用のコピーは JPEG で保存します（PNG だと写真1枚で 10MB 近くになるため）。それでも原本と表示用のコピーは DB に入るので、Neon の無料プランの容量（0.5GB）は、写真の書類なら数百件で足りなくなります。お客さまの環境では、有料のプランか、ファイルを Supabase Storage に置く設定（下の「Supabase を使う場合」）にしてください。

## 環境変数の一覧

[.env.example](../.env.example) を参照してください。すべてサーバー専用です（`NEXT_PUBLIC_` は使いません）。
