// パスワード再設定リンクをターミナルから発行する（運営用）
// SMTP未設定時や、管理者アカウント自体に入れないときの最終手段。
//
// 使い方（サーバー上で）:
//   sudo node /opt/tsugihagi-song/reset-link.js user@example.com
//
// 表示されたリンクを本人に渡すと、24時間以内に新しいパスワードを設定できます。
// 本人確認（登録メールアドレスからの連絡か等）は渡す前に運営側で行ってください。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('使い方: node reset-link.js <登録メールアドレス>');
  process.exit(1);
}
const candidates = [
  process.env.DB_PATH,
  '/var/lib/tsugihagi-song/tsugihagi.db',
  path.join(__dirname, 'data', 'tsugihagi.db'),
].filter(Boolean);
const dbPath = candidates.find(p => fs.existsSync(p));
if (!dbPath) {
  console.error('データベースが見つかりません。DB_PATH を指定してください。');
  process.exit(1);
}
const appUrl = (process.env.APP_URL || 'https://tsugihagi-song.com').replace(/\/+$/, '');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000');
const user = db.prepare('SELECT id, email FROM users WHERE email=?').get(email);
if (!user) {
  console.error('そのメールアドレスのアカウントがありません: ' + email);
  process.exit(1);
}
const token = crypto.randomBytes(32).toString('base64url');
const now = Date.now();
db.prepare('DELETE FROM password_resets WHERE expires_at<=?').run(now);
db.prepare('INSERT INTO password_resets VALUES (?,?,?,?)').run(
  crypto.createHash('sha256').update(token).digest('hex'),
  user.id, now, now + 24 * 3600e3);
console.log('再設定リンク（24時間有効・再設定完了で無効化）:');
console.log(appUrl + '/?reset_token=' + encodeURIComponent(token));
