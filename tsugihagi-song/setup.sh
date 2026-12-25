#!/usr/bin/env bash
# つぎはぎソング セットアップスクリプト
# 対応OS: Ubuntu 22.04 / 24.04（Debian系）、Rocky Linux 9 / 10（RHEL系）
#         ※さくらのVPSでは Rocky Linux 10 x86_64 / 大阪第3 / 512MB で使用
#
# 使い方:
#   GitHubから取得する場合:
#     sudo ./setup.sh https://github.com/<ユーザー名>/tsugihagi-song.git
#   zipを展開したフォルダの中で実行する場合:
#     sudo ./setup.sh
#   （すでに /opt/tsugihagi-song に配置済みの場合も引数なしでOK）
#
# 環境変数で変更できるもの:
#   DOMAIN        公開ドメイン（既定: tsugihagi-song.com）
#   INCLUDE_WWW   1 にすると www.<DOMAIN> もHTTPS対象にする（wwwのDNS設定が前提）
#   ACME_EMAIL    Let's Encrypt の連絡先メール（任意）
#   SSH_PORT      SSHのポート（既定: 22）
#   APP_DIR       アプリ配置先（既定: /opt/tsugihagi-song）
#   SWAP_SIZE_MB  メモリーが少ない場合に作るスワップのサイズMB（既定: 2048、0で無効）
#
# 何度実行しても壊れない（冪等に近い）作りにしてあります。
# データベースは /var/lib/tsugihagi-song/tsugihagi.db に置き、更新で消えません。

set -euo pipefail

DOMAIN="${DOMAIN:-tsugihagi-song.com}"
INCLUDE_WWW="${INCLUDE_WWW:-0}"
ACME_EMAIL="${ACME_EMAIL:-}"
SSH_PORT="${SSH_PORT:-22}"
APP_DIR="${APP_DIR:-/opt/tsugihagi-song}"
SWAP_SIZE_MB="${SWAP_SIZE_MB:-2048}"
APP_USER="tsugihagi"
DATA_DIR="/var/lib/tsugihagi-song"
DB_PATH="${DATA_DIR}/tsugihagi.db"
APP_PORT="3000"
REPO_URL="${1:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() { echo "[setup] $*"; }
die() { echo "[setup] エラー: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "root権限が必要です。sudo ./setup.sh のように実行してください。"

# ---------------------------------------------------------------- OS判定
OS_ID=""
OS_LIKE=""
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="${ID:-}"
  OS_LIKE="${ID_LIKE:-}"
fi

OS_FAMILY=""
case " $OS_ID $OS_LIKE " in
  *" ubuntu "*|*" debian "*) OS_FAMILY="debian" ;;
  *" rocky "*|*" rhel "*|*" centos "*|*" almalinux "*|*" fedora "*) OS_FAMILY="rhel" ;;
esac
# os-release で分からなければパッケージマネージャで判定する
if [ -z "$OS_FAMILY" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    OS_FAMILY="debian"
  elif command -v dnf >/dev/null 2>&1; then
    OS_FAMILY="rhel"
  fi
fi
[ -n "$OS_FAMILY" ] || die "対応していないOSです（Ubuntu / Debian 系か、Rocky Linux / RHEL 系で実行してください）。"
log "OS: ${PRETTY_NAME:-$OS_ID}（$OS_FAMILY 系としてセットアップします）"

# ---------------------------------------------------------------- スワップ（512MBプラン対策）
# メモリーが1GB未満で、スワップがほぼ無い場合はスワップファイルを追加する
if [ "$SWAP_SIZE_MB" -gt 0 ] 2>/dev/null; then
  mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
  swap_kb="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)"
  if [ "${mem_kb:-0}" -lt 1048576 ] && [ "${swap_kb:-0}" -lt 524288 ]; then
    if [ ! -f /swapfile ]; then
      log "メモリーが少ないため ${SWAP_SIZE_MB}MB のスワップファイルを作成します"
      if ! fallocate -l "${SWAP_SIZE_MB}M" /swapfile 2>/dev/null; then
        dd if=/dev/zero of=/swapfile bs=1M count="$SWAP_SIZE_MB" status=none
      fi
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null
    fi
    chmod 600 /swapfile
    if ! swapon --show=NAME --noheadings 2>/dev/null | grep -qx '/swapfile'; then
      swapon /swapfile
    fi
    if ! grep -q '^/swapfile[[:space:]]' /etc/fstab; then
      echo '/swapfile none swap sw 0 0' >> /etc/fstab
    fi
    log "スワップを有効にしました（再起動後も自動で有効になります）"
  fi
fi

# ---------------------------------------------------------------- 基本パッケージ
log "基本パッケージをインストールします"
if [ "$OS_FAMILY" = "debian" ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl ca-certificates gnupg git unzip rsync ufw \
    debian-keyring debian-archive-keyring apt-transport-https
else
  # Rocky Linux / RHEL系。最小構成でも入るものだけに絞る
  dnf install -y curl ca-certificates git unzip rsync firewalld policycoreutils
fi

# ---------------------------------------------------------------- Node.js 22
node_ok=0
if command -v node >/dev/null 2>&1; then
  ver="$(node -v | sed 's/^v//')"
  if [ "$(printf '%s\n%s\n' "22.5.0" "$ver" | sort -V | head -n1)" = "22.5.0" ]; then
    node_ok=1
  fi
fi
if [ "$node_ok" -eq 1 ]; then
  log "Node.js $(node -v) が入っているのでそのまま使います"
else
  log "Node.js 22 をインストールします（node:sqlite に 22.5 以上が必要）"
  if [ "$OS_FAMILY" = "debian" ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  else
    # NodeSource の RPM 手順
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    dnf install -y nodejs
  fi
fi
NODE_BIN="$(command -v node)"
log "Node.js: $($NODE_BIN -v) ($NODE_BIN)"

# ---------------------------------------------------------------- 実行ユーザー
if ! id "$APP_USER" >/dev/null 2>&1; then
  log "実行ユーザー $APP_USER を作成します"
  NOLOGIN_SHELL="$(command -v nologin || echo /usr/sbin/nologin)"
  useradd --system --home-dir "$APP_DIR" --shell "$NOLOGIN_SHELL" "$APP_USER"
fi

# ---------------------------------------------------------------- アプリ配置
mkdir -p "$APP_DIR" "$DATA_DIR"

# rootでgit操作しても所有者チェックに引っかからないようにする
if ! git config --global --get-all safe.directory 2>/dev/null | grep -qx "$APP_DIR"; then
  git config --global --add safe.directory "$APP_DIR"
fi

if [ -n "$REPO_URL" ]; then
  if [ -d "$APP_DIR/.git" ]; then
    log "既存のリポジトリを更新します"
    git -C "$APP_DIR" remote set-url origin "$REPO_URL" 2>/dev/null || true
    git -C "$APP_DIR" pull --ff-only
  elif [ -f "$APP_DIR/server.js" ]; then
    log "注意: $APP_DIR に既存のアプリがあるため clone はスキップします"
  else
    log "GitHubから clone します: $REPO_URL"
    # APP_DIR が空でないと clone できないので、一時ディレクトリ経由で配置する
    tmp_clone="$(mktemp -d)"
    git clone --depth 1 "$REPO_URL" "$tmp_clone/repo"
    rsync -a "$tmp_clone/repo/" "$APP_DIR/"
    rm -rf "$tmp_clone"
  fi
elif [ -d "$APP_DIR/.git" ] && [ "$SCRIPT_DIR" != "$APP_DIR" ]; then
  log "既存のリポジトリを更新します（git pull）"
  git -C "$APP_DIR" pull --ff-only || log "注意: git pull に失敗しました。既存のコードで続行します"
elif [ -f "$SCRIPT_DIR/server.js" ] && [ "$SCRIPT_DIR" != "$APP_DIR" ]; then
  log "このフォルダのコードを $APP_DIR に配置します（zip展開方式）"
  rsync -a --delete --exclude 'data/' --exclude '.git/' "$SCRIPT_DIR/" "$APP_DIR/"
elif [ -f "$APP_DIR/server.js" ]; then
  log "配置済みのコードをそのまま使います"
else
  die "アプリのコードが見つかりません。GitHubのURLを引数に渡すか、zipを展開したフォルダの中で実行してください。"
fi

[ -f "$APP_DIR/server.js" ] || die "$APP_DIR/server.js がありません。配置に失敗しています。"

# 旧配置（アプリ直下 data/）にDBがあれば、新しい場所へ移す（初回のみ）
if [ ! -f "$DB_PATH" ] && [ -f "$APP_DIR/data/tsugihagi.db" ]; then
  log "既存のデータベースを $DB_PATH へ移します"
  cp -a "$APP_DIR/data/tsugihagi.db" "$DB_PATH"
fi

chown -R "$APP_USER:$APP_USER" "$APP_DIR" "$DATA_DIR"
chmod 750 "$DATA_DIR"

# SELinux有効時は、systemdから実行できるようファイルのラベルを整える
if [ "$OS_FAMILY" = "rhel" ] && command -v restorecon >/dev/null 2>&1; then
  restorecon -R "$APP_DIR" "$DATA_DIR" 2>/dev/null || true
fi

# ---------------------------------------------------------------- systemd サービス
# 管理者メール（通報対応用）。未指定なら既存サービス設定の値を引き継ぐ
if [ -z "${ADMIN_EMAILS:-}" ] && [ -f /etc/systemd/system/tsugihagi-song.service ]; then
  ADMIN_EMAILS="$(sed -n 's/^Environment=ADMIN_EMAILS=//p' /etc/systemd/system/tsugihagi-song.service | head -1)"
fi
log "systemd サービスを登録します"
cat > /etc/systemd/system/tsugihagi-song.service <<EOF
[Unit]
Description=Tsugihagi Song
After=network.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN server.js
Restart=always
RestartSec=3
Environment=PORT=$APP_PORT
Environment=HOST=127.0.0.1
Environment=DB_PATH=$DB_PATH
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=256
Environment=ADMIN_EMAILS=${ADMIN_EMAILS:-}
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable tsugihagi-song >/dev/null
systemctl restart tsugihagi-song

# 起動確認（最大30秒待つ）
ok=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "$ok" -eq 1 ] || die "アプリが起動しませんでした。journalctl -u tsugihagi-song -n 50 でログを確認してください。"
log "アプリの起動を確認しました"

# ---------------------------------------------------------------- Caddy（HTTPS）
if ! command -v caddy >/dev/null 2>&1; then
  log "Caddy をインストールします"
  if [ "$OS_FAMILY" = "debian" ]; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    apt-get update -y
    apt-get install -y caddy
  else
    # Caddy公式のCOPR手順（Rocky Linux / RHEL系）
    dnf install -y 'dnf-command(copr)'
    dnf copr enable -y @caddy/caddy
    dnf install -y caddy
  fi
else
  log "Caddy はインストール済みです"
fi

mkdir -p /etc/caddy
CADDYFILE=/etc/caddy/Caddyfile
# 自分が書いたもの以外が既にある場合は、一度だけバックアップする
if [ -f "$CADDYFILE" ] && ! grep -q 'tsugihagi-song managed' "$CADDYFILE"; then
  cp -a "$CADDYFILE" "${CADDYFILE}.bak.$(date +%Y%m%d%H%M%S)"
  log "既存の Caddyfile をバックアップしました"
fi

site_hosts="$DOMAIN"
[ "$INCLUDE_WWW" = "1" ] && site_hosts="$DOMAIN, www.$DOMAIN"

{
  echo "# tsugihagi-song managed"
  if [ -n "$ACME_EMAIL" ]; then
    printf '{\n\temail %s\n}\n\n' "$ACME_EMAIL"
  fi
  cat <<EOF
$site_hosts {
	encode gzip
	reverse_proxy 127.0.0.1:$APP_PORT
}
EOF
} > "$CADDYFILE"

caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null

# SELinuxが有効な場合、Caddyからアプリ（127.0.0.1:$APP_PORT）への接続を許可する
if [ "$OS_FAMILY" = "rhel" ] && command -v getenforce >/dev/null 2>&1; then
  selinux_mode="$(getenforce 2>/dev/null || echo Disabled)"
  if [ "$selinux_mode" != "Disabled" ] && command -v setsebool >/dev/null 2>&1; then
    log "SELinux（$selinux_mode）: httpd_can_network_connect を有効にします"
    setsebool -P httpd_can_network_connect 1 || \
      log "注意: setsebool に失敗しました。HTTPSで502になる場合は手動で設定してください"
  fi
fi

systemctl enable caddy >/dev/null
systemctl restart caddy
log "Caddy を設定しました（$site_hosts → 127.0.0.1:$APP_PORT）"

# ---------------------------------------------------------------- ファイアウォール
log "ファイアウォールを設定します（SSH:$SSH_PORT / 80 / 443 のみ許可）"
if [ "$OS_FAMILY" = "debian" ]; then
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw allow "${SSH_PORT}/tcp" comment 'SSH' >/dev/null
  ufw allow 80/tcp comment 'HTTP' >/dev/null
  ufw allow 443/tcp comment 'HTTPS' >/dev/null
  ufw --force enable >/dev/null
else
  systemctl enable --now firewalld >/dev/null
  if [ "$SSH_PORT" = "22" ]; then
    firewall-cmd --permanent --add-service=ssh >/dev/null
  else
    firewall-cmd --permanent --add-port="${SSH_PORT}/tcp" >/dev/null
  fi
  firewall-cmd --permanent --add-service=http >/dev/null
  firewall-cmd --permanent --add-service=https >/dev/null
  firewall-cmd --reload >/dev/null
fi

# ---------------------------------------------------------------- 完了メッセージ
cat <<EOF

[setup] 完了しました！

  アプリ:     http://127.0.0.1:$APP_PORT （外部からは直接見えません）
  公開URL:    https://$DOMAIN
  データベース: $DB_PATH

  ※ HTTPS証明書は、Caddyが自動で取得します。
    お名前.comで $DOMAIN のAレコードがこのサーバーのIPアドレスを
    指していないと取得できません。DNS設定後に数分待ってから
    https://$DOMAIN を開いて確認してください。
    証明書の取得状況: journalctl -u caddy -n 50

  ※ さくらのVPSでは、コントロールパネルの「パケットフィルター設定」で
    22 / 80 / 443 が許可されているかも確認してください。
    許可されていないと、サーバー側で開けていても外からつながりません。

  よく使うコマンド:
    状態確認:   systemctl status tsugihagi-song
    ログ:       journalctl -u tsugihagi-song -f
    再起動:     systemctl restart tsugihagi-song
EOF
