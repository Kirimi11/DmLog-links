# DmLog更新リンク

DmLogの更新リンク集です。誰でもログインなしで見られ、管理パスワードを知っている人だけがリンクを追加・編集・削除できます。

## ファイル構成

- `index.html`：ページ本体
- `api/links.js`：リンクの読み書きAPI（Vercelのサーバーレス関数）
- 保存先：Upstash Redis（Vercelの Storage から無料で追加できます）

## 公開手順

1. **GitHubに置く**：新しいリポジトリ（例：`dmlog-links`）を作り、このフォルダの中身をすべてアップロードします。
2. **Vercelで取り込む**：Vercel で「Add New → Project」を開き、そのリポジトリを Import します。設定は変えずに Deploy します。
3. **保存先を追加**：プロジェクトの「Storage」タブで「Upstash for Redis」（Marketplace）を作成し、このプロジェクトに Connect します。`KV_REST_API_URL` と `KV_REST_API_TOKEN` が自動で追加されます。
4. **管理パスワードを設定**：「Settings → Environment Variables」で `ADMIN_PASSWORD` を追加します。値は推測されにくい8文字以上の文字列にしてください（長いほど安全です）。
5. **再デプロイ**：「Deployments」で最新のデプロイを Redeploy すると、設定が反映されます。

## 使い方

- ページ下部の「管理者ログイン」からパスワードを入れると、「＋ リンクを追加」と編集・削除ボタンが表示されます。
- ログイン状態は、ブラウザのタブを閉じると解除されます。
- パスワードを変えたいときは `ADMIN_PASSWORD` を書き換えて Redeploy します。
