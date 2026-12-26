# つぎはぎソング（独立Webアプリ版）

Aメロ・Bメロ・サビをみんなで分担して作る作曲リレーアプリ。
コード進行だけ共有して、お互いの展開は答え合わせまで秘密。完成曲はギャラリーに公開して、いいねランキング・新着順・ランダムピックアップ10曲で聴けます。公式デモは6曲（王道ポップス／夜のバラード／ダンス／8bitチップチューン／和風／ジャズ風）で、全音色と全ドラムキットが登場します。ドラムはキック・スネア・ハット・タム（高／低）・クラッシュの6種で、標準／電子／ジャズ／和太鼓風の全キットで鳴ります（和太鼓風ではタム＝太鼓、クラッシュ＝銅鑼風）。ドラム基本パターンは頭にクラッシュ、最後にタムのフィルが入ります。MIDIダウンロードではGMドラムマップ（キック36／スネア38／ハット42／タム低45／クラッシュ49／タム高50）に割り当てます。曲の作成者は、曲詳細画面の ↑ ↓ ボタンでセクション構成（並び順）を後から入れ替えられます（担当・音符・コード進行はセクションについて移動します）。答え合わせ済みの曲は、作成者と担当参加者だけが曲詳細画面からWAV／MIDIファイルとしてダウンロードできます（他人の曲にはダウンロードボタンが出ず、サーバー側でも権限を検証します）。公式デモは試聴専用でダウンロードできません。アカウントはメールアドレス＋パスワード方式で、曲の作成・担当・いいね等はログインが必要です（デモ試聴とギャラリー閲覧はログインなしでできます）。初めての人向けに使い方ガイド（チュートリアル）があり、全員完成・答え合わせ・いいねなどはアプリ内通知（🔔）で分かります。荒らし対策として、ギャラリーの曲への通報、管理者による非公開・削除、レート制限、NGワードチェックを入れています。パスワードを忘れた場合は、SMTP設定があれば再設定リンクをメールで送れます。DBは毎日自動バックアップ（14世代）されます。X等でシェアされたときのOGP画像・faviconも入っています。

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
| `SMTP_HOST` | パスワード再設定メールのSMTPサーバー。未設定だと再設定メールは無効 | （なし） |
| `SMTP_PORT` | SMTPポート。587=STARTTLS、465=最初からTLS | `587` |
| `SMTP_USER` | SMTP認証ユーザー名 | （なし） |
| `SMTP_PASS` | SMTP認証パスワード（Gmailならアプリパスワード） | （なし） |
| `MAIL_FROM` | 再設定メールの差出人アドレス | `SMTP_USER` と同じ |
| `SMTP_SECURE` | `1` で最初からTLS接続（465番ポートでは自動で有効） | （ポートで判定） |
| `APP_URL` | 再設定リンクの基底URL | `https://tsugihagi-song.com` |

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
- さくらのVPSでは `setup.sh` が毎日04:17に自動バックアップを登録します（下記「7. バックアップ」）
- Render / Railway の場合は、ディスクのスナップショット機能も使えます
- バックアップがサーバー上だけにあると、サーバー自体の故障では一緒に消えます。ときどき手元のPCやクラウドストレージへコピーしてください

## さくらのVPSでの公開手順

ドメイン `tsugihagi-song.com`（お名前.comで取得済み）を、さくらのVPSで公開する手順です。
サーバーの初期設定は同梱の `setup.sh` がほぼ自動でやります（Ubuntu / Rocky Linux 両対応）。

実際に申し込んだ環境（2026年12月）:

| 項目 | 内容 |
|---|---|
| プラン | **メモリー1GB** |
| リージョン | **大阪第3** |
| OS | **Rocky Linux 10 x86_64**（Ubuntuが選べなかったため。`setup.sh` はRocky対応済み） |
| 管理ユーザー名 | **rocky**（SSHログインに使う） |
| スタートアップスクリプト | なし |
| パケットフィルター | 後で **SSH(22) / HTTP(80) / HTTPS(443)** が許可されているか確認（下記） |

1GBプラン前提の構成です。`setup.sh` が突発的なメモリー不足に備えて
2GBのスワップファイルを追加し、Node.jsのヒープ上限は512MBに設定して起動します
（OSやCaddyの分を残すため）。512MBプランでも動きますが、その場合は
ヒープ上限を256MB程度に下げることを検討してください。
利用者が増えて重くなったら、プラン変更（スケールアップ）を検討してください
（目安は下の「サーバーの余裕（1GBプラン）」）。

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

- メモリーが約1.5GB未満でスワップがほぼ無ければ2GBのスワップファイルを追加（再起動後も有効）
- Node.js 22 のインストール（入っていればスキップ。RockyではNodeSourceのRPM手順）
- アプリを `/opt/tsugihagi-song` に配置（GitHub clone／zip展開のどちらにも対応）
- 専用ユーザー `tsugihagi` で動く systemd サービス登録（落ちても自動再起動、サーバー再起動時も自動起動）
- Caddy を入れて `tsugihagi-song.com` のHTTPS化（Let's Encrypt証明書は自動取得・自動更新。Rockyでは公式COPRからインストール）
- SELinuxが有効な場合は `httpd_can_network_connect` を有効化（Caddy→アプリの接続許可）
- ファイアウォールで SSH / 80 / 443 だけ許可（Ubuntuはufw、Rockyはfirewalld）
- DBの自動バックアップを cron に登録（毎日04:17、`backup.sh`、14世代保持）
- 管理者メール・SMTP設定などの環境変数を `/etc/tsugihagi-song.env`（rootのみ読める600）に保存。再実行時は既存の値を引き継ぐので、更新で設定は消えません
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
`setup.sh` が cron に登録し、**毎日04:17に自動でバックアップ**します。

- 保存先: `/var/lib/tsugihagi-song/backups/tsugihagi-YYYYMMDD-HHMMSS.db.gz`
- 世代管理: 新しい順に **14世代**（約2週間分）を残し、古いものは自動削除。
  変えたい場合は `sudo BACKUP_KEEP=30 ./setup.sh ...` のように実行
- `sqlite3` の `.backup` で取るので、稼働中でも整合性のあるコピーになります。
  作成時に整合性チェックも行い、壊れていたら保存しません
- ログ: `/var/log/tsugihagi-song-backup.log`
- 手動で今すぐ取る場合: `sudo /opt/tsugihagi-song/backup.sh`

⚠️ バックアップ先はDBと同じサーバー上です。サーバー自体が壊れたり
契約が切れたりすると一緒に消えるので、**週1回くらい手元のPCへコピー**してください。

```bash
# 手元のPC側のターミナルで（最新のバックアップを持ってくる）
scp rocky@<VPSのIPアドレス>:/var/lib/tsugihagi-song/backups/tsugihagi-*.db.gz ./
```

復元は、サービスを止めてファイルを元の場所に戻し、起動し直すだけです。

```bash
systemctl stop tsugihagi-song
# バックアップファイルから復元する場合
gzip -dc /var/lib/tsugihagi-song/backups/tsugihagi-YYYYMMDD-HHMMSS.db.gz \
  > /var/lib/tsugihagi-song/tsugihagi.db
# 手元にコピーした .db ファイルから戻す場合
# cp ~/tsugihagi-YYYYMMDD.db /var/lib/tsugihagi-song/tsugihagi.db
chown tsugihagi:tsugihagi /var/lib/tsugihagi-song/tsugihagi.db
rm -f /var/lib/tsugihagi-song/tsugihagi.db-wal /var/lib/tsugihagi-song/tsugihagi.db-shm
systemctl start tsugihagi-song
```

## アカウント・荒らし対策・通知

### アカウント

- メールアドレス＋パスワードで登録・ログインします。パスワードは scrypt でハッシュ化して保存し、平文では保存しません
- セッションは HttpOnly Cookie（30日）です。表示名はアカウントに紐づき、ヘッダーから変更できます
- ログインなしでできるのは、デモの試聴とギャラリー（公開曲）の閲覧だけです。曲の作成・セクション担当・募集中一覧の閲覧・いいね・通報・ダウンロードはログインが必要です（荒らし対策と、担当責任を明確にするため。未完成曲の曲名・作成者・コード進行をログインなしで見せないためでもあります）
- 旧・匿名方式で作った曲・担当・いいねは、同じ端末（ブラウザ）で登録／ログインしたときにアカウントへ引き継がれます
- 初めて開いたときは使い方ガイド（チュートリアル）が表示されます。ナビの「使い方」からいつでも開けます

### 募集中一覧（担当者募集）

- ナビの「募集中」タブに、つぎはぎモードで未担当セクションがある曲が並びます。部屋やリンクを知らなくても、ログインした人がその場でセクションを担当して共作に入れます
- 募集公開が既定です（曲作成画面のチェックが最初から入っています）。作成者は曲詳細画面からいつでも募集公開／非公開を切り替えられます
- 募集非公開の曲は「募集中」一覧とホームの一覧には出ません。ただし、曲のリンクや通知から開いたログイン済みユーザーは担当できます（友達招待の導線として残しています）
- 全セクションに担当が付くか、答え合わせ済みになると、自動で募集中一覧から消えます。ソロモードの曲は募集対象になりません
- 既存のつぎはぎ曲も、DBマイグレーションで募集公開が既定になります（不要な曲は作成者が曲詳細から非公開に切り替えてください）
- 部屋の雰囲気タグを付けられます（曲作成時と曲詳細で、作成者だけが変更可能）。タグは「ガチ部屋」「まったり部屋」「初心者歓迎」「大作狙い」「実験部屋」「サクッと短時間」から最大3つまで選択式で、短い一言（30文字まで、NGワードチェックあり）も付けられます。長く書けると展開のネタバレになるため、あえて短く制限しています
- 募集中一覧ではタグと一言が表示され、タグで絞り込めます（例：初心者の人は「初心者歓迎」や「まったり部屋」、大作を作りたい人は「ガチ部屋」や「大作狙い」で探せます）

### 管理者の指定方法

環境変数 `ADMIN_EMAILS` に管理者のメールアドレスを指定します。そのメールアドレスで登録したアカウントが管理者になります。

- ローカル: `ADMIN_EMAILS=you@example.com npm start`
- さくらのVPS: `sudo ADMIN_EMAILS=you@example.com ./setup.sh ...` と実行すると `/etc/tsugihagi-song.env` に書き込まれます（再実行時は既存の値を引き継ぎます）

管理者はヘッダーの「管理」ボタンから通報一覧を確認し、曲の非公開・削除・通報の却下（問題なし）ができます。

### 著作権まわりの運用と削除要請窓口

利用規約・著作権ページ（`public/index.html` の `viewTerms`）に、既存曲の再現・模倣の公開投稿禁止、通報・権利者要請時に運営判断で事前通知なく非公開・削除できること、判断が難しい場合はまず非公開にして投稿者に確認することがある旨を記載しています。

権利者からの削除要請の連絡先は、規約ページ内にプレースホルダー `support@example.com` と書いてあります。公開前に、実際に受信できるメールアドレスへ書き換えてください（`public/index.html` 内の `support@example.com` を検索して置換）。要請を受けたら、内容確認のうえ速やかに非公開・削除で対応する運用を想定しています。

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

### パスワード再設定メール

SMTPを設定すると、ログイン画面の「パスワードを忘れた場合はこちら」から
再設定リンク（有効期限1時間・1回だけ有効）をメールで送れます。
再設定すると、そのアカウントの既存ログインは全て切れます。
未設定の場合は再設定メールは無効で、画面には運営への連絡が案内されます
（その場合は下の手動リセットで対応してください）。

設定は環境変数で行います。さくらのVPSでは `setup.sh` 実行時に渡すと
`/etc/tsugihagi-song.env`（600）に保存され、再実行時も引き継がれます。

```bash
sudo ADMIN_EMAILS=you@example.com \
  SMTP_HOST=<SMTPサーバー> SMTP_PORT=587 \
  SMTP_USER=<ユーザー名> SMTP_PASS='<パスワード>' \
  MAIL_FROM=<差出人アドレス> \
  ./setup.sh https://github.com/<ユーザー名>/tsugihagi-song.git
```

SMTPサーバーの例:

| サービス | SMTP_HOST | ポート | ユーザー名／パスワード | 注意 |
|---|---|---|---|---|
| さくらのメール（さくらのレンタルサーバ／メールボックス） | 初期ドメイン（例: `xxx.sakura.ne.jp`） | 587 | メールアドレス／そのパスワード | さくらのVPS自体にはメール機能が無いので、別途メールサービス契約が必要。差出人はそのメールアドレスにする |
| Gmail | `smtp.gmail.com` | 587 | Gmailアドレス／**アプリパスワード** | 通常のパスワードは使えない。Googleアカウントで2段階認証を有効にしてアプリパスワードを発行する。差出人はGmailアドレスになる |
| その他のメール送信サービス | 各サービスの案内どおり | 587 または 465 | サービスの認証情報 | 465番ポートの場合は最初からTLSで自動接続 |

注意点:

- `MAIL_FROM` は、SMTPサーバーが送信を許可しているアドレスにしてください。
  許可されていないアドレスを差出人にすると、送信拒否や迷惑メール判定の原因になります
- 独自ドメインのアドレスから送りたい場合は、そのドメインのSPF／DKIM設定も必要です
  （設定しないと迷惑メールフォルダに入りやすくなります）
- `SMTP_PASS` は秘密情報です。GitHubに上げたり、人に教えたりしないでください
  （サーバー上では `/etc/tsugihagi-song.env` に600権限で保存されます）
- 再設定リンクの基底URLは `APP_URL`（既定 `https://tsugihagi-song.com`）です。
  ドメインを変えたら合わせて変更してください
- 再設定リクエストは、登録の有無にかかわらず同じ応答を返します
  （メールアドレスの登録有無が漏れないため）。送信は1時間に3回までに制限しています

#### 管理者による手動リセット（SMTP未設定時・緊急時）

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

## サーバーの余裕（1GBプラン）

前提: さくらのVPS メモリー1GB、Node.jsヒープ上限512MB、スワップ2GB。

- このアプリは、曲データの取得も作曲も軽い処理だけです。音の再生や
  WAV書き出しは利用者のブラウザ側で行うので、サーバー負荷は小さいです
- 同時接続の考え方: 同時にページを開いている人が数十人〜百人程度でも、
  1GBプランで問題なく動く見込みです。ボトルネックになりやすいのは
  ログイン時のパスワード照合（scrypt、意図的に重い処理）で、
  同時に大量のログインが来るとCPU待ちになりますが、通常の利用では
  まず問題になりません
- メモリー: Node.js本体＋アプリで通常100〜200MB程度。ヒープ上限512MBは
  異常時にOSごと落ちないための上限で、通常到達することはありません
- DBはSQLite 1ファイルで、曲が数万曲になっても数十MB程度です。
  バックアップ14世代分も圧縮されるので、ディスクを圧迫しません

プラン変更（スケールアップ）を検討するタイミングの目安:

- `free -h` でメモリー使用率が常に8割を超え、スワップ使用量が増え続けている
- ページ表示や曲一覧の取得が目に見えて遅くなった
- `journalctl -u tsugihagi-song` にメモリー不足の再起動（OOM）が記録されている
- 同時利用者が常時百人を超えるようになった

その場合は、まず2GBプランへの変更で十分なことが多いです。
アプリ側の変更は不要で、必要なら `setup.sh` のヒープ上限
（`--max-old-space-size`）を上げる程度です。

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
│   ├── index.html   # フロントエンド一式（OGPメタタグ含む）
│   ├── ogp.png      # シェア用OGP画像（1200x630）
│   ├── favicon.ico / favicon.png
├── backup.sh        # DBバックアップ（cronで毎日実行、14世代保持）
├── Dockerfile
├── package.json
├── setup.sh         # VPS用セットアップスクリプト（Ubuntu / Rocky Linux 両対応）
└── data/            # SQLite DBが入る（Git管理外。VPSでは /var/lib/tsugihagi-song/ を使用）
```
