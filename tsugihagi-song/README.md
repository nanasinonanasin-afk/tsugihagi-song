# つぎはぎソング（独立Webアプリ版）

Aメロ・Bメロ・サビをみんなで分担して作る作曲リレーアプリ。
コード進行だけ共有して、お互いの展開は答え合わせまで秘密。完成曲はギャラリーに公開して、いいね数で競えます。

## 構成

- Node.js（22.5以上）だけ。外部パッケージ不要
- データベースは SQLite（`data/tsugihagi.db` に自動作成）
- フロントエンドは `public/index.html` 1ファイル

## ローカルで動かす

```bash
cd tsugihagi-song
npm start
# http://localhost:3000 を開く
```

環境変数:

| 変数 | 意味 | 既定値 |
|---|---|---|
| `PORT` | ポート番号 | `3000` |
| `DB_PATH` | SQLiteファイルの場所 | `data/tsugihagi.db` |

## 公開までの手順

### 1. ドメインを取る

候補（空きは取得サイトで確認してください）:

- `tsugihagi-song.com` / `tsugihagi-song.jp` / `tsugihagi.app`
- `tsugihagisong.com` / `tugihagi-song.com`

取得先の例:

- Cloudflare Registrar（原価に近く、更新料も安い）
- お名前.com（国内で定番。ただし更新料とオプション勧誘に注意）
- ムームードメイン（国内、シンプル）

費用感: `.com` で年1,500〜2,000円ほど、`.jp` で年3,000円ほど。

### 2. ホスティング先を選ぶ

SQLiteを使うので「ディスクが残る」場所が必要です。

| 候補 | 費用感 | 向き |
|---|---|---|
| さくらのVPS / ConoHa VPS | 月700〜1,000円ほど | 自分で管理できる。自由度が高い |
| Render（Web Service＋Persistent Disk） | 月7ドル＋ディスク代ほど | デプロイが楽。GitHub連携 |
| Railway（Volume付き） | 月5ドルほどから | デプロイが楽 |
| Fly.io（Volume付き） | 月数ドルほど | Dockerでそのまま動く |

おすすめは、まず Render か Railway で小さく始めて、人が増えたらVPSに移す形です。

### 3. デプロイする

**Render / Railway の場合**

1. このフォルダをGitHubのリポジトリに上げる
2. Render / Railway で「New Web Service」→ そのリポジトリを選ぶ
3. 起動コマンドは `npm start`（DockerfileがあるのでDockerでも可）
4. 永続ディスク（Persistent Disk / Volume）を追加し、マウント先を `/app/data` にする
5. 環境変数 `DB_PATH=/app/data/tsugihagi.db` を設定する（Dockerの場合は設定済み）
6. カスタムドメインに取得したドメインを追加し、案内されたDNSレコードをドメイン側に設定する
7. HTTPSは自動で付きます

**VPSの場合（概要）**

1. Node.js 22以上を入れる
2. このフォルダを置いて `npm start`（常駐化は systemd や pm2）
3. 前段に Caddy か nginx を置いて、ドメインとHTTPS（Let's Encrypt）を設定する
4. ファイアウォールで 80/443 だけ開ける

### 4. バックアップ

- データは `data/tsugihagi.db` の1ファイルだけです
- 定期的にこのファイルをコピーして保管してください（例：週1回、クラウドストレージへ）
- Render / Railway の場合は、ディスクのスナップショット機能も使えます

## 運用メモ

- ユーザー登録は不要で、ブラウザごとに匿名IDが発行されます（表示名の既定は「すん」）
- 他人の音符は答え合わせまでサーバーから返しません
- 問題のある投稿は、現時点ではDBから直接削除する運用です。公開規模が大きくなったら管理画面の追加を検討してください
- マネタイズ（広告・有料プラン）を始める前に、利用規約の弁護士確認と商標確認をおすすめします

## ファイル構成

```
tsugihagi-song/
├── server.js        # APIサーバー（Node標準ライブラリのみ）
├── public/
│   └── index.html   # フロントエンド一式
├── Dockerfile
├── package.json
└── data/            # SQLite DBが入る（Git管理外）
```
