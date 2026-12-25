# つぎはぎソング（独立Webアプリ版）

Aメロ・Bメロ・サビをみんなで分担して作る作曲リレーアプリ。
コード進行だけ共有して、お互いの展開は答え合わせまで秘密。完成曲はギャラリーに公開して、いいねランキング・新着順・ランダムピックアップ10曲で聴けます。公式デモは6曲（王道ポップス／夜のバラード／ダンス／8bitチップチューン／和風／ジャズ風）で、全音色と全ドラムキットが登場します。曲の作成者は、曲詳細画面の ↑ ↓ ボタンでセクション構成（並び順）を後から入れ替えられます（担当・音符・コード進行はセクションについて移動します）。答え合わせ済みの曲は、作成者と担当参加者だけが曲詳細画面からWAV／MIDIファイルとしてダウンロードできます（他人の曲にはダウンロードボタンが出ず、サーバー側でも権限を検証します）。公式デモは試聴専用でダウンロードできません。アカウントはメールアドレス＋パスワード方式で、曲の作成・担当・いいね等はログインが必要です（デモ試聴とギャラリー閲覧はログインなしでできます）。初めての人向けに使い方ガイド（チュートリアル）があり、全員完成・答え合わせ・いいねなどはアプリ内通知（🔔）で分かります。荒らし対策として、ギャラリーの曲への通報、管理者による非公開・削除、レート制限、NGワードチェックを入れています。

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
| `HOST` | 待ち受けアドレス（VPSでは `127.0.0.1` にして外から直接触れなくする） | `0.0.0.0` |
| `DB_PATH` | SQLiteファイルの場所 | `data/tsugihagi.db` |
| `ADMIN_EMAILS` | 管理者アカウントのメールアドレス（カンマ区切りで複数可）。通報一覧の確認と曲の非公開・削除ができる | （なし） |
| `NG_WORDS` | 表示名・曲名のNGワード追加（カンマ区切り） | （内蔵の簡易リストのみ） |
| `COOKIE_SECURE` | `1` でセッションCookieにSecure属性を付ける（前段でHTTPS終端する場合は `x-forwarded-proto` でも自動判定） | （自動判定） |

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

このプロジェクトでは、プリペイドカードが使える支払い方法の都合で、**さくらのVPS** で公開することにしました（手順は下の「さくらのVPSでの公開手順」）。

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

## さくらのVPSでの公開手順

ドメイン `tsugihagi-song.com`（お名前.comで取得済み）を、さくらのVPSで公開する手順です。
サーバーの初期設定は同梱の `setup.sh` がほぼ自動でやります（Ubuntu / Rocky Linux 両対応）。

実際に申し込んだ環境（2026年12月）:

| 項目 | 内容 |
|---|---|
| プラン | **メモリー512MB** |
| リージョン | **大阪第3** |
| OS | **Rocky Linux 10 x86_64**（Ubuntuが選べなかったため。`setup.sh` はRocky対応済み） |
| 管理ユーザー名 | **rocky**（SSHログインに使う） |
| スタートアップスクリプト | なし |
| パケットフィルター | 後で **SSH(22) / HTTP(80) / HTTPS(443)** が許可されているか確認（下記） |

512MBでもこのアプリは動きます。`setup.sh` がメモリー不足に備えて
2GBのスワップファイルを追加し、Node.jsのメモリー上限も抑えて起動します。
利用者が増えて重くなったら、プラン変更（スケールアップ）を検討してください。

申し込み時に **管理ユーザー（rocky）のパスワード** を決める画面があります。
これはSSHログインに使う大事なパスワードなので、自分で決めて安全な場所に控えてください（誰にも教えないこと）。

### 2. お名前.comでDNSを設定する（先にやると証明書取得がスムーズ）

サーバーができたら、コントロールパネルで **IPアドレス** を確認して、お名前.com側で設定します。

1. お名前.com Navi にログイン →「ドメイン」→ `tsugihagi-song.com` →「DNSレコード設定」
2. 次のAレコードを追加する

   | ホスト名 | TYPE | VALUE | TTL |
   |---|---|---|---|
   | （空欄） | A | VPSのIPアドレス | 3600 |
   | www | A | VPSのIPアドレス | 3600 |

3. 「DNSレコード設定用ネームサーバー変更確認」にチェックが入っていることを確認して保存

反映には数分〜数時間かかります。`nslookup tsugihagi-song.com` でIPアドレスが返ってくればOKです。

### 3. SSHでサーバーに接続する

WindowsならPowerShell、Macならターミナルで:

```bash
ssh rocky@<VPSのIPアドレス>
```

初回は「接続を続けますか？」と聞かれるので `yes` と入力し、申し込み時に決めた管理ユーザー（rocky）のパスワードを入れます。

あわせて、さくらのVPSコントロールパネルの「パケットフィルター設定」で、
**22 / 80 / 443** が許可されているか確認してください（許可されていないと、WebもSSHもつながりません）。

### 4. setup.sh を実行する

**方法A: GitHubから取得（おすすめ）**

```bash
git clone https://github.com/<ユーザー名>/tsugihagi-song.git
cd tsugihagi-song
chmod +x setup.sh
sudo ./setup.sh https://github.com/<ユーザー名>/tsugihagi-song.git
```

**方法B: zipをアップロードして展開**

```bash
# 手元のPCから（別のターミナルで）
scp tsugihagi-song.zip rocky@<VPSのIPアドレス>:~/
# サーバー側で
unzip tsugihagi-song.zip && cd tsugihagi-song
chmod +x setup.sh
sudo ./setup.sh
```

※Rocky Linux 10 の最小構成では `git` や `unzip` が入っていないことがあります。
方法Aで `git: command not found` になったら、先に `sudo dnf install -y git` を実行してください。
方法Bで `unzip` が無い場合は `sudo dnf install -y unzip` です。

`setup.sh` がやること（OSを判定して Ubuntu / Rocky Linux で手順を切り替えます）:

- メモリーが1GB未満なら2GBのスワップファイルを追加（512MBプラン対策。再起動後も有効）
- Node.js 22 のインストール（入っていればスキップ。RockyではNodeSourceのRPM手順）
- アプリを `/opt/tsugihagi-song` に配置（GitHub clone／zip展開のどちらにも対応）
- 専用ユーザー `tsugihagi` で動く systemd サービス登録（落ちても自動再起動、サーバー再起動時も自動起動）
- Caddy を入れて `tsugihagi-song.com` のHTTPS化（Let's Encrypt証明書は自動取得・自動更新。Rockyでは公式COPRからインストール）
- SELinuxが有効な場合は `httpd_can_network_connect` を有効化（Caddy→アプリの接続許可）
- ファイアウォールで SSH / 80 / 443 だけ許可（Ubuntuはufw、Rockyはfirewalld）
- アプリ自体は `127.0.0.1:3000` でのみ待ち受け、外からはCaddy経由でしか触れません

何度実行しても壊れない作りなので、失敗したら原因を直して再実行してOKです。
`www` 付きでも公開したい場合は、wwwのAレコードを設定したうえで `sudo INCLUDE_WWW=1 ./setup.sh ...` と実行してください。

### 5. 動作確認

1. ブラウザで https://tsugihagi-song.com を開く（鍵マークが付いていればHTTPS成功）
2. デモソングが再生できるか、曲が作れるか試す
3. スマホでも開いて、音が鳴るか確認する（iPhoneは消音モードをオフに）

うまくいかないとき:

```bash
systemctl status tsugihagi-song   # アプリの状態
journalctl -u tsugihagi-song -n 50  # アプリのログ
journalctl -u caddy -n 50         # 証明書まわりのログ
curl -I http://127.0.0.1:3000/    # アプリ単体が応答するか
```

証明書が取れない場合は、たいていDNSがまだ反映されていないか、パケットフィルターで80/443が閉じています。
DNSが反映されれば、Caddyが自動で再試行して証明書を取得します。

### 6. 更新方法

GitHubに新しいコードを上げたら、サーバーで:

```bash
sudo /opt/tsugihagi-song/setup.sh https://github.com/<ユーザー名>/tsugihagi-song.git
```

これで git pull ＋ サービス再起動まで済みます。データベースは消えません。
（手動なら `git -C /opt/tsugihagi-song pull && systemctl restart tsugihagi-song` でも可）

### 7. バックアップ

データは **`/var/lib/tsugihagi-song/tsugihagi.db`** の1ファイルだけです。

```bash
# サーバー側でコピーを作る
cp /var/lib/tsugihagi-song/tsugihagi.db ~/tsugihagi-$(date +%Y%m%d).db
# 手元のPCへ持ってくる（PC側のターミナルで）
scp rocky@<VPSのIPアドレス>:~/tsugihagi-*.db ./
```

週1回くらいコピーして、手元やクラウドストレージに保管しておくと安心です。
復元は、サービスを止めてファイルを元の場所に戻し、起動し直すだけです。

```bash
systemctl stop tsugihagi-song
cp ~/tsugihagi-YYYYMMDD.db /var/lib/tsugihagi-song/tsugihagi.db
chown tsugihagi:tsugihagi /var/lib/tsugihagi-song/tsugihagi.db
systemctl start tsugihagi-song
```

## アカウント・荒らし対策・通知

### アカウント

- メールアドレス＋パスワードで登録・ログインします。パスワードは scrypt でハッシュ化して保存し、平文では保存しません
- セッションは HttpOnly Cookie（30日）です。表示名はアカウントに紐づき、ヘッダーから変更できます
- ログインなしでできるのは、デモの試聴とギャラリー（公開曲）の閲覧だけです。曲の作成・セクション担当・いいね・通報・ダウンロードはログインが必要です（荒らし対策と、担当責任を明確にするため）
- 旧・匿名方式で作った曲・担当・いいねは、同じ端末（ブラウザ）で登録／ログインしたときにアカウントへ引き継がれます
- 初めて開いたときは使い方ガイド（チュートリアル）が表示されます。ナビの「使い方」からいつでも開けます

### 管理者の指定方法

環境変数 `ADMIN_EMAILS` に管理者のメールアドレスを指定します。そのメールアドレスで登録したアカウントが管理者になります。

- ローカル: `ADMIN_EMAILS=you@example.com npm start`
- さくらのVPS: `sudo ADMIN_EMAILS=you@example.com ./setup.sh ...` と実行すると systemd サービスに書き込まれます（再実行時は既存の値を引き継ぎます）

管理者はヘッダーの「管理」ボタンから通報一覧を確認し、曲の非公開・削除・通報の却下（問題なし）ができます。

### 荒らし対策

- ギャラリーの曲に「通報」ボタン（1人1曲1回まで、理由は任意）。通報されると管理者に通知が届きます
- レート制限: ログイン失敗（15分で10回）、曲作成（1時間で10曲）、いいね（10分で60回）、通報（1日で10件）
- 表示名・曲名の簡易NGワードチェック（`NG_WORDS` 環境変数で追加可能）

### 通知

アプリ内通知（ヘッダーの🔔、未読バッジ付き）で次が分かります。メール通知は送信基盤がないため対象外です。

- 自分の曲のセクションが担当されたとき
- つぎはぎモードで全員完成したとき
- 担当セクションの曲が答え合わせされたとき
- 自分の曲にいいねが付いたとき
- （管理者）曲が通報されたとき

### パスワード再設定（将来の課題）

メール送信基盤がないため、パスワード再設定メールは未実装です。忘れたユーザーには、管理者がサーバー上で手動リセットしてください。

```bash
# サーバー上で（DB_PATHは環境に合わせる）
systemctl stop tsugihagi-song
DB_PATH=/var/lib/tsugihagi-song/tsugihagi.db node -e "
const crypto=require('crypto');const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.env.DB_PATH);
const salt=crypto.randomBytes(16);
const hash=crypto.scryptSync(process.argv[1],salt,64,{N:16384,r:8,p:1});
const stored=['scrypt',16384,8,1,salt.toString('base64'),hash.toString('base64')].join('\$');
const info=db.prepare('UPDATE users SET password_hash=? WHERE email=?').run(stored,process.argv[2]);
console.log('updated',info.changes);
" '新しいパスワード' 'user@example.com'
systemctl start tsugihagi-song
```

将来、メール送信サービスを導入したら再設定フローを実装する想定です。

## 運用メモ

- アカウントはメールアドレス＋パスワード方式です（表示名の既定は「すん」）。管理者は `ADMIN_EMAILS` で指定します
- 他人の音符は答え合わせまでサーバーから返しません
- 問題のある投稿は、通報→管理画面（ヘッダーの「管理」）から非公開・削除できます
- マネタイズ（広告・有料プラン）を始める前に、利用規約の弁護士確認と商標確認をおすすめします

## ファイル構成

```
tsugihagi-song/
├── server.js        # APIサーバー（Node標準ライブラリのみ）
├── public/
│   └── index.html   # フロントエンド一式
├── Dockerfile
├── package.json
├── setup.sh         # VPS用セットアップスクリプト（Ubuntu / Rocky Linux 両対応）
└── data/            # SQLite DBが入る（Git管理外。VPSでは /var/lib/tsugihagi-song/ を使用）
```
