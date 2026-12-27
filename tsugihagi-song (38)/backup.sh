#!/usr/bin/env bash
# つぎはぎソング SQLite DB バックアップスクリプト
#
# setup.sh が cron に登録し、毎日1回実行されます。手動でも実行できます:
#   sudo /opt/tsugihagi-song/backup.sh
#
# 環境変数で変更できるもの:
#   DB_PATH       バックアップ元DB（既定: /var/lib/tsugihagi-song/tsugihagi.db）
#   BACKUP_DIR    バックアップ先（既定: /var/lib/tsugihagi-song/backups）
#   BACKUP_KEEP   残す世代数（既定: 14。日次実行なら約2週間分）
#
# sqlite3 コマンドがあれば .backup（オンラインで安全なコピー）を使い、
# 無ければ cp でコピーします。gzip 圧縮して保存し、古い世代は削除します。

set -euo pipefail

DB_PATH="${DB_PATH:-/var/lib/tsugihagi-song/tsugihagi.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/tsugihagi-song/backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"

log() { echo "[backup] $*"; }

[ -f "$DB_PATH" ] || { log "DBが見つかりません: $DB_PATH（まだ曲が作られていない場合は正常です）"; exit 0; }
mkdir -p "$BACKUP_DIR"

stamp="$(date +%Y%m%d-%H%M%S)"
tmp_db="${BACKUP_DIR}/.tsugihagi-${stamp}.db.tmp"
out="${BACKUP_DIR}/tsugihagi-${stamp}.db.gz"

if command -v sqlite3 >/dev/null 2>&1; then
  # 稼働中でも整合性のあるコピーが取れる
  sqlite3 "$DB_PATH" ".backup '${tmp_db}'"
else
  cp -a "$DB_PATH" "$tmp_db"
  # WALモードの場合は -wal / -shm も一緒にコピーしておく（復元時に使う）
  [ -f "${DB_PATH}-wal" ] && cp -a "${DB_PATH}-wal" "${tmp_db}-wal" || true
  [ -f "${DB_PATH}-shm" ] && cp -a "${DB_PATH}-shm" "${tmp_db}-shm" || true
fi

# 整合性チェック（sqlite3 がある場合）。壊れていたら保存しない
if command -v sqlite3 >/dev/null 2>&1; then
  result="$(sqlite3 "$tmp_db" 'PRAGMA integrity_check;' | head -1)"
  if [ "$result" != "ok" ]; then
    log "整合性チェックに失敗しました: $result"
    rm -f "$tmp_db" "${tmp_db}-wal" "${tmp_db}-shm"
    exit 1
  fi
fi

gzip -c "$tmp_db" > "${out}.tmp"
mv "${out}.tmp" "$out"
rm -f "$tmp_db" "${tmp_db}-wal" "${tmp_db}-shm"
chmod 600 "$out"
log "バックアップを作成しました: $out"

# 世代管理：新しい順に BACKUP_KEEP 世代を残して古いものを削除
# shellcheck disable=SC2012
ls -1t "${BACKUP_DIR}"/tsugihagi-*.db.gz 2>/dev/null | tail -n "+$((BACKUP_KEEP + 1))" | while read -r old; do
  log "古いバックアップを削除します: $old"
  rm -f "$old"
done

log "現在のバックアップ: $(ls -1 "${BACKUP_DIR}"/tsugihagi-*.db.gz 2>/dev/null | wc -l) 世代（上限 ${BACKUP_KEEP}）"
