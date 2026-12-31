// つぎはぎソング - 独立Webアプリ版サーバー
// 依存パッケージなし（Node.js 22.5+ の node:sqlite を使用）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'tsugihagi.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS songs (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL,
  bpm INTEGER NOT NULL DEFAULT 120,
  creator_token TEXT NOT NULL, creator_name TEXT NOT NULL,
  revealed INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY, song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  name TEXT NOT NULL, ord INTEGER NOT NULL, bars INTEGER NOT NULL,
  chords TEXT NOT NULL, assignee_token TEXT, assignee_name TEXT,
  done INTEGER NOT NULL DEFAULT 0, notes TEXT
);
CREATE TABLE IF NOT EXISTS likes (
  song_id TEXT NOT NULL, user_token TEXT NOT NULL,
  PRIMARY KEY (song_id, user_token)
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_token TEXT NOT NULL, type TEXT NOT NULL,
  song_id TEXT, message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, song_id TEXT NOT NULL, reporter_token TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
  UNIQUE(song_id, reporter_token)
);
`);
// 既存DBへのマイグレーション：ギャラリー新着順用の公開日時
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'published_at')) {
  db.exec('ALTER TABLE songs ADD COLUMN published_at INTEGER');
}
// 既存DBへのマイグレーション：募集中一覧への掲載可否。
// 既存のつぎはぎ曲も担当者を探しやすくするため、既定は募集公開（1）にする。
// 作成者は曲詳細画面からいつでも募集非公開に切り替えられる。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'recruiting')) {
  db.exec('ALTER TABLE songs ADD COLUMN recruiting INTEGER NOT NULL DEFAULT 1');
}
// ソロ曲は募集対象ではない。旧データで recruiting=1 が残っていても
// 曲自体はそのままに、募集公開フラグだけ落として一覧に出ないようにする。
db.exec("UPDATE songs SET recruiting=0 WHERE mode='solo' AND recruiting!=0");
// 既存DBへのマイグレーション：募集中の部屋の雰囲気タグと短い一言。
// 長く書けると展開のネタバレになるため、タグは選択式・一言は短く制限する。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'room_tags')) {
  db.exec("ALTER TABLE songs ADD COLUMN room_tags TEXT NOT NULL DEFAULT '[]'");
}
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'room_note')) {
  db.exec("ALTER TABLE songs ADD COLUMN room_note TEXT NOT NULL DEFAULT ''");
}
// 既存DBへのマイグレーション：パスワードで入れる非公開部屋。
// 既存曲はパスワードなし（NULL）として扱う。平文は保存せず、
// アカウント用と同じ scrypt ハッシュだけを保存する。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'room_password_hash')) {
  db.exec('ALTER TABLE songs ADD COLUMN room_password_hash TEXT');
}
db.exec(`CREATE TABLE IF NOT EXISTS room_access (
  song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  user_token TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (song_id, user_token)
)`);
// 「非表示」機能：ブロックではなく、自分の画面の募集中一覧などで
// その人の募集を見えにくくするだけの個人設定。ギャラリーとランキングは
// 全員共通で表示し、相手の権限・曲の公開状態・募集やマッチングには
// 一切影響せず、相手に非表示にしたことも分からない。
// （作業が遅い／下手といった理由で誰かが孤立しないようにするため）
// 既存DBへのマイグレーション：公式デモ指定。
// 依頼した作曲者に公開版で作ってもらった曲を、管理者が公式デモに指定して
// デモ一覧に並べるための列。既存曲は未指定（0）として扱う。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'official_demo')) {
  db.exec('ALTER TABLE songs ADD COLUMN official_demo INTEGER NOT NULL DEFAULT 0');
}
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'official_demo_at')) {
  db.exec('ALTER TABLE songs ADD COLUMN official_demo_at INTEGER');
}
// 既存DBへのマイグレーション：選んだコード進行プリセット名。
// 既存曲は NULL のままにし、表示時にセクションのコード列から推定する。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'progression_name')) {
  db.exec('ALTER TABLE songs ADD COLUMN progression_name TEXT');
}
// セクションごとのコード進行プリセット名。既存曲は NULL のままにし、
// 曲全体の progression_name（旧仕様：全セクション共通）やコード列から表示時に推定する。
if (!db.prepare("PRAGMA table_info(sections)").all().some(c => c.name === 'progression_name')) {
  db.exec('ALTER TABLE sections ADD COLUMN progression_name TEXT');
}
// 既存DBへのマイグレーション：空の部屋の自動クローズ用。
// last_activity_at は担当・保存・部屋設定など、部屋で最後に活動があった時刻。
// 既存曲は作成日時を最後の活動として扱う。recruiting_auto_closed_at は
// 30日無活動で募集を自動で閉じた時刻（手動で閉じた場合は NULL）。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'last_activity_at')) {
  db.exec('ALTER TABLE songs ADD COLUMN last_activity_at INTEGER');
}
db.exec('UPDATE songs SET last_activity_at=created_at WHERE last_activity_at IS NULL');
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'recruiting_auto_closed_at')) {
  db.exec('ALTER TABLE songs ADD COLUMN recruiting_auto_closed_at INTEGER');
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_songs_empty_room_expiry
  ON songs(mode, recruiting, revealed, last_activity_at)`);
db.exec(`CREATE TABLE IF NOT EXISTS hidden_users (
  user_token TEXT NOT NULL, hidden_user_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_token, hidden_user_token)
)`);
// 通知の取得（受信者ごと）と、曲削除・開けない通知の掃除（曲ごと）用
db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_token, created_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_song_id ON notifications(song_id)');

const id = () => crypto.randomUUID();
const esc = (s, max = 100) => String(s ?? '').slice(0, max).trim();

// ---------- 表示名の重複防止 ----------
// 表示名は「誰が関わった曲か」を示す名前なので、他のアカウントと同じ名前は
// 登録時・変更時とも設定できないようにする。大文字小文字・前後の空白・
// 全角／半角の違い（NFKC正規化）は同じ名前として扱う。
const normalizeDisplayName = s => String(s ?? '').normalize('NFKC').trim().toLowerCase();
const DISPLAY_NAME_MAX_LENGTH = 30;
const cleanDisplayName = s => String(s ?? '').trim();
const displayNameTooLong = s => cleanDisplayName(s).length > DISPLAY_NAME_MAX_LENGTH;
const DISPLAY_NAME_TOO_LONG_ERROR = '表示名は30文字までです。30文字以内にしてください';
const DISPLAY_NAME_TAKEN_ERROR = 'その表示名はすでに使われています。別の表示名にしてください';
// 部屋の乱立防止：同時に作れるのは、答え合わせ前で進行中の
// つぎはぎ部屋（自分が部屋主のもの）3部屋まで。
// ソロ曲と答え合わせ済みの曲は数えない。
const ACTIVE_ROOM_LIMIT = 3;
const ACTIVE_ROOM_LIMIT_ERROR = '同時に作れる部屋は3部屋までです。今ある部屋を答え合わせするか削除してから、新しい部屋を作ってください';
// 荒らし対策：同時に参加できる部屋も3部屋まで。
// 数えるのは答え合わせ前で進行中の部屋のうち、自分がセクションを
// 担当している他人の部屋だけ（同じ部屋で複数セクション担当しても1部屋）。
// 自分が部屋主の部屋は上の「同時に作れる部屋は3部屋まで」で別に数え、
// ソロ曲と答え合わせ済みの曲は数えない。
const PARTICIPATION_ROOM_LIMIT = 3;
const PARTICIPATION_ROOM_LIMIT_ERROR = '同時に参加できる部屋は3部屋までです。今参加している部屋の「この部屋から抜ける」で抜けるか、答え合わせが終わってから、新しい部屋に参加してください';
// 空の部屋の自動クローズ：参加者（部屋主以外でセクションを担当している人）が
// 集まらず、30日間活動がない募集中の部屋は、曲を削除せず募集だけを閉じる。
// 部屋主には通知し、曲詳細からいつでも募集を再開できる。再開した時点から
// あらためて30日数えるため、再開直後にすぐ閉じることはない。
const EMPTY_ROOM_AUTO_CLOSE_MS = 30 * 24 * 60 * 60e3;

// 既存DBへのマイグレーション：正規化した表示名を保持する列を追加する。
// 既存ユーザー同士で表示名が重複していても移行で失敗しないよう、
// UNIQUE制約は列自体には付けず、重複が無い場合だけ一意インデックスを作る。
// 重複が残っている間は通常インデックス＋アプリ側チェックで新規の重複を防ぎ、
// 重複が解消された後の再起動で一意インデックスが自動で作られる。
if (!db.prepare("PRAGMA table_info(users)").all().some(c => c.name === 'display_name_norm')) {
  db.exec('ALTER TABLE users ADD COLUMN display_name_norm TEXT');
}
// 管理者なりすまし対策：新規登録だけではメールアドレスの所有が確認できないため、
// 管理者権限はメール確認済み（再設定リンク経由で本人確認できた）アカウントだけに与える。
// 既存アカウントは移行時に確認済みとして扱う（運用中の管理者を締め出さないため）。
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'download_count')) {
  db.exec('ALTER TABLE songs ADD COLUMN download_count INTEGER NOT NULL DEFAULT 0');
}
// ダウンロード数は同じ人が同じ曲で何回押しても1回だけ数える
db.exec(`CREATE TABLE IF NOT EXISTS song_downloads (
  song_id TEXT NOT NULL,
  user_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (song_id, user_token)
)`);
if (!db.prepare("PRAGMA table_info(users)").all().some(c => c.name === 'email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE users SET email_verified=1');
}
{
  const updNorm = db.prepare('UPDATE users SET display_name_norm=? WHERE id=?');
  for (const u of db.prepare('SELECT id, display_name, display_name_norm FROM users').all()) {
    const norm = normalizeDisplayName(u.display_name);
    if (u.display_name_norm !== norm) updNorm.run(norm, u.id);
  }
  const dup = db.prepare(`SELECT COUNT(*) c FROM (
    SELECT display_name_norm FROM users GROUP BY display_name_norm HAVING COUNT(*) > 1)`).get().c;
  if (dup > 0) {
    console.warn(`表示名が重複している既存アカウントが${dup}組あります。既存データはそのまま保持し、新規の重複だけを防ぎます`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_display_name_norm_lookup ON users(display_name_norm)');
  } else {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_display_name_norm_unique ON users(display_name_norm)');
  }
}
// 自分自身の現在の表示名（正規化して同じ）を再設定するのは許可する。
// 既存の重複が残っている場合でも、本人が同じ名前のまま保存し直せるようにするため。
function displayNameTaken(displayName, currentUser) {
  const norm = normalizeDisplayName(displayName);
  if (currentUser && norm === normalizeDisplayName(currentUser.display_name)) return false;
  const row = currentUser
    ? db.prepare('SELECT 1 FROM users WHERE display_name_norm=? AND id<>?').get(norm, currentUser.id)
    : db.prepare('SELECT 1 FROM users WHERE display_name_norm=?').get(norm);
  return !!row;
}
function isDisplayNameUniqueError(e) {
  return /UNIQUE constraint failed/i.test(String(e && e.message))
    && /display_name_norm|idx_users_display_name_norm/.test(String(e && e.message));
}

// ギャラリー公開曲のランキング順位。並びはギャラリーのいいねランキングと同じ
// （いいね数降順、同数のときは公開日時が古い順＝先に公開した曲が上）。
// いいね数が同じ曲も同順位にはせず、1位・2位・3位…と重ならない順位を振る。
// 全体とモード別の両方を返し、過去曲一覧・曲詳細でも同じ値を使う。
// 一覧表示で曲ごとに計算し直さないよう、呼び出し側で一度作って渡せる。
function publishedRanks() {
  const rows = db.prepare(`SELECT s.id, s.mode,
      COALESCE(s.published_at, s.created_at) AS published_at,
      (SELECT COUNT(*) FROM likes l WHERE l.song_id = s.id) AS like_count
    FROM songs s WHERE s.published=1`).all();
  const byRank = (a, b) => b.like_count - a.like_count
    || a.published_at - b.published_at
    || String(a.id).localeCompare(String(b.id));
  const ranks = new Map();
  [...rows].sort(byRank).forEach((r, i) => {
    ranks.set(r.id, { rankOverall: i + 1, publishedCountOverall: rows.length });
  });
  for (const mode of ['solo', 'tsugihagi']) {
    const inMode = rows.filter(r => r.mode === mode).sort(byRank);
    inMode.forEach((r, i) => {
      const entry = ranks.get(r.id);
      entry.rankMode = i + 1;
      entry.publishedCountMode = inMode.length;
    });
  }
  return ranks;
}

// ---------- パスワード非公開部屋 ----------
// 部屋主と既に担当している参加者はパスワードなしで入れる。
// それ以外の人は、正しいパスワードを入れて room_access に記録された後だけ入れる。
// ギャラリー公開済みの曲は公開曲として誰でも見られるため、鍵の対象外にする。
function isSongParticipant(song, token, sections) {
  if (!token) return false;
  if (song.creator_token === token) return true;
  const secs = sections || db.prepare('SELECT assignee_token FROM sections WHERE song_id=?').all(song.id);
  return secs.some(x => x.assignee_token && x.assignee_token === token);
}
function hasRoomAccess(song, token) {
  return !!token && !!db.prepare('SELECT 1 FROM room_access WHERE song_id=? AND user_token=?')
    .get(song.id, token);
}
function isRoomLocked(song, token, sections) {
  return !!song.room_password_hash && !song.published && !song.official_demo
    && !isSongParticipant(song, token, sections) && !hasRoomAccess(song, token);
}
const ROOM_PASSWORD_MIN = 4;
const ROOM_PASSWORD_MAX = 64;
// 戻り値：{ hash }（未設定なら hash=null）か { error, code }
function validateRoomPassword(raw, required) {
  const password = String(raw ?? '');
  if (!password) {
    return required
      ? { error: '部屋のパスワードを入力してください', code: 'room_password_required' }
      : { hash: null };
  }
  if ([...password].length < ROOM_PASSWORD_MIN)
    return { error: `部屋のパスワードは${ROOM_PASSWORD_MIN}文字以上にしてください`, code: 'room_password_too_short' };
  if ([...password].length > ROOM_PASSWORD_MAX)
    return { error: `部屋のパスワードは${ROOM_PASSWORD_MAX}文字までにしてください`, code: 'room_password_too_long' };
  return { hash: hashPassword(password) };
}

// ---------- 非表示（自分の画面だけの個人設定） ----------
// 曲データには作成者・担当者のユーザーID（アカウントID）だけを載せ、
// 非表示の判定は閲覧者本人の設定で行う。旧・匿名トークンの曲は
// アカウントに紐付かないため、非表示の対象にはならない（IDは null）。
const userIdFromToken = t => (t && String(t).startsWith('user:')) ? String(t).slice(5) : null;
function hiddenTokenSet(token) {
  if (!token) return new Set();
  return new Set(db.prepare('SELECT hidden_user_token FROM hidden_users WHERE user_token=?')
    .all(token).map(r => r.hidden_user_token));
}
function hiddenUsersList(token) {
  return db.prepare(`SELECT h.hidden_user_token, h.created_at, u.id, u.display_name
      FROM hidden_users h LEFT JOIN users u ON ('user:' || u.id) = h.hidden_user_token
      WHERE h.user_token=? ORDER BY h.created_at DESC`).all(token)
    .map(r => ({
      userId: r.id || userIdFromToken(r.hidden_user_token),
      displayName: r.display_name || '（不明なユーザー）',
      createdAt: r.created_at,
    }));
}

// コード進行プリセット名。作成画面の選択肢とそろえる（スペース版と同じ既定・並び）。
// セクションごとに違う進行を選べる。既定は Aメロ=小室進行、Bメロ=切ない進行、サビ=王道進行。
const PROGRESSION_PRESETS = {
  '小室進行': ['Am','F','C','G'],
  '切ない進行': ['Am','Em','F','C'],
  '王道進行': ['F','G','Em','Am'],
  'カノン進行': ['C','G','Am','Em','F','C','F','G'],
  'シンプル': ['C','F','G','C'],
  'ポップ': ['C','Am','F','G'],
};
// 旧仕様（全セクション共通・旧コード列）で作られた既存曲の表示用。
// 保存済みコード列は書き換えず、名前の推定だけ旧並びも受け付ける。
const LEGACY_PROGRESSION_PRESETS = {
  '小室進行': ['Am','F','G','C'],
  '切ない進行': ['Am','Em','F','G'],
  '切ない': ['Am','Em','F','G'],
};
const DEFAULT_SECTION_PRESETS = ['小室進行', '切ない進行', '王道進行'];
// マニュアルで選べるコード（作成画面の選択肢・ガイドコード音源とそろえる）
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const KEY_SHIFTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ALLOWED_CHORDS = new Set([...NOTE_NAMES, ...NOTE_NAMES.map(n => n + 'm'), 'Db','Eb','Gb','Ab','Bb','Dbm','Ebm','Gbm','Abm','Bbm']);
function transposeChord(chord, shift) {
  const m = /^([A-G][#b]?)(m?)$/.exec(chord || '');
  if (!m) return chord;
  const flatAlias = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };
  const root = NOTE_NAMES.indexOf(flatAlias[m[1]] || m[1]);
  if (root < 0) return chord;
  return NOTE_NAMES[(root + shift % 12 + 12) % 12] + m[2];
}
function chordsMatchPreset(list, preset) {
  return list.length > 0 && list.every((chord, i) => chord === preset[i % preset.length]);
}
// 推定用：プリセットの1周ぶんが丸ごとそろっているときだけ一致とみなす。
// 手で組み替えた列がカノン進行（8コード）の前半と偶然同じでも
// 「カノン進行」と表示せず、カスタム進行にするため。
function chordsMatchPresetFull(list, preset) {
  return list.length > 0 && list.length % preset.length === 0 && chordsMatchPreset(list, preset);
}
// キー選択で移調したプリセットも同じ進行名として扱う
function chordsMatchPresetAnyKey(list, preset) {
  return list.length > 0 && KEY_SHIFTS.some(shift =>
    list.every((chord, i) => chord === transposeChord(preset[i % preset.length], shift)));
}
function chordsMatchPresetFullAnyKey(list, preset) {
  return list.length > 0 && list.length % preset.length === 0 && chordsMatchPresetAnyKey(list, preset);
}
// プリセットと一致するキーの移調量（見つからなければ -1）
function presetKeyShift(list, preset) {
  return KEY_SHIFTS.find(shift =>
    list.every((chord, i) => chord === transposeChord(preset[i % preset.length], shift))) ?? -1;
}
// 進行名にキーを付ける（キーCのときは付けない）
function progressionNameWithKey(name, list, preset) {
  const shift = presetKeyShift(list, preset);
  return shift > 0 ? `${name}・キー${NOTE_NAMES[shift]}` : name;
}
function inferSectionProgressionName(sec, song) {
  let list = [];
  try { list = JSON.parse(sec.chords); } catch { list = []; }
  // 保存済みの進行名は、コード列がそのプリセットの並びと合っている
  // ときだけ使う（プリセットボタンで4小節のカノン進行を選んだ曲は
  // 名前が保存されているので、そのままカノン進行と表示される）。
  if (sec.progression_name && PROGRESSION_PRESETS[sec.progression_name]
    && chordsMatchPresetAnyKey(list, PROGRESSION_PRESETS[sec.progression_name]))
    return progressionNameWithKey(sec.progression_name, list, PROGRESSION_PRESETS[sec.progression_name]);
  // 旧仕様の曲は全セクション共通の進行名が曲に保存されている
  if (song && song.progression_name) {
    if (PROGRESSION_PRESETS[song.progression_name]
      && chordsMatchPresetAnyKey(list, PROGRESSION_PRESETS[song.progression_name]))
      return progressionNameWithKey(song.progression_name, list, PROGRESSION_PRESETS[song.progression_name]);
    if (song.progression_name === '切ない'
      && chordsMatchPreset(list, LEGACY_PROGRESSION_PRESETS['切ない']))
      return '切ない進行';
  }
  for (const [name, preset] of Object.entries(PROGRESSION_PRESETS))
    if (chordsMatchPresetFullAnyKey(list, preset))
      return progressionNameWithKey(name, list, preset);
  for (const [name, preset] of Object.entries(LEGACY_PROGRESSION_PRESETS))
    if (chordsMatchPresetFull(list, preset)) return name === '切ない' ? '切ない進行' : name;
  return 'カスタム進行';
}
// 曲全体の表示名。全セクション同じならその名前、違えば「A／B／サビ」の順に並べる。
function progressionSummaryName(sections, song) {
  const names = sections.map(sec => inferSectionProgressionName(sec, song));
  if (!names.length) return 'カスタム進行';
  return names.every(n => n === names[0]) ? names[0] : names.join('／');
}
function songView(song, token, ranks, hiddenSet) {
  const sections = db.prepare('SELECT * FROM sections WHERE song_id=? ORDER BY ord').all(song.id);
  const likeCount = db.prepare('SELECT COUNT(*) c FROM likes WHERE song_id=?').get(song.id).c;
  const liked = token ? !!db.prepare('SELECT 1 FROM likes WHERE song_id=? AND user_token=?').get(song.id, token) : false;
  // ダウンロードできるのは、答え合わせ済みの曲の作成者と担当参加者だけ
  const isParticipant = isSongParticipant(song, token, sections);
  const roomLocked = isRoomLocked(song, token, sections);
  const hidden = hiddenSet || hiddenTokenSet(token);
  // 公開中だけ順位を付ける。未公開・答え合わせ前は null（画面では「未公開」と出す）
  const rank = song.published ? (ranks || publishedRanks()).get(song.id) : null;
  return {
    id: song.id, title: song.title, mode: song.mode, bpm: song.bpm,
    creatorName: song.creator_name, isCreator: song.creator_token === token,
    // 鍵付き部屋の解錠前はコード進行を返さないため、進行名も伏せる
    progressionName: roomLocked ? null : progressionSummaryName(sections, song),
    // 非表示ボタンの対象特定用。閲覧者がこの作成者を非表示中かどうかも返す
    // （自分の画面の出し分けだけに使い、相手には伝わらない）
    creatorUserId: userIdFromToken(song.creator_token),
    creatorHidden: hidden.has(song.creator_token),
    isParticipant,
    canDownload: !!song.revealed && isParticipant,
    rankOverall: rank ? rank.rankOverall : null,
    publishedCountOverall: rank ? rank.publishedCountOverall : null,
    rankMode: rank ? rank.rankMode : null,
    publishedCountMode: rank ? rank.publishedCountMode : null,
    revealed: !!song.revealed, published: !!song.published,
    // 公式デモ指定（管理者のみ変更可）。指定中はデモ一覧に並び、
    // 作成者が削除・ギャラリー非公開・構成変更をして消すことはできない。
    officialDemo: !!song.official_demo,
    officialDemoAt: song.official_demo ? (song.official_demo_at || null) : null,
    // 募集公開設定。実際に募集中一覧へ出るのは、つぎはぎモード・未答え合わせ・
    // 未担当セクションあり、の条件も満たした曲だけ（下の isRecruitingSong）。
    recruiting: song.recruiting === undefined ? true : !!song.recruiting,
    // 空の部屋の自動クローズ。曲詳細で「自動で閉じました」と案内し、
    // 部屋主が募集を再開できるようにするための情報。
    lastActivityAt: song.last_activity_at || song.created_at,
    recruitingAutoClosedAt: song.recruiting_auto_closed_at || null,
    // 部屋の雰囲気タグと短い一言（募集中一覧で部屋の空気感が分かるように）
    roomTags: parseStoredRoomTags(song.room_tags),
    roomNote: song.room_note || '',
    // パスワード自体やハッシュは返さず、鍵の有無と今の閲覧者が入れるかだけを返す
    hasRoomPassword: !!song.room_password_hash,
    roomLocked,
    openSectionCount: sections.filter(s => !s.assignee_token).length,
    createdAt: song.created_at,
    // 公開日時が無い既存の公開曲は作成日時で代用し、新着順でも埋もれないようにする
    publishedAt: song.published ? (song.published_at || song.created_at) : null,
    likeCount, liked,
    sections: sections.map(s => {
      const mine = s.assignee_token && s.assignee_token === token;
      if (roomLocked) {
        // 鍵付き部屋は、解錠前はセクション名と小節数だけ。
        // コード進行・担当者・完成状態・音符は返さない。
        return {
          id: s.id, name: s.name, bars: s.bars, chords: [], progressionName: null,
          assigneeName: null, assigneeUserId: null, assigneeHidden: false,
          mine: false, done: false, notes: null,
        };
      }
      return {
        id: s.id, name: s.name, bars: s.bars, chords: JSON.parse(s.chords),
        progressionName: inferSectionProgressionName(s, song),
        assigneeName: s.assignee_name,
        assigneeUserId: userIdFromToken(s.assignee_token),
        assigneeHidden: !!s.assignee_token && hidden.has(s.assignee_token),
        mine: !!mine, done: !!s.done,
        // 他人の音符は答え合わせまでサーバーから返さない
        notes: (mine || song.revealed) && s.notes ? JSON.parse(s.notes) : null,
      };
    }),
  };
}
// 一覧用。ランキング順位を一度だけ計算して全曲で使い回す
function songViews(list, token) {
  const ranks = list.some(s => s.published) ? publishedRanks() : null;
  const hidden = hiddenTokenSet(token);
  return list.map(s => songView(s, token, ranks, hidden));
}
const getSong = sid => db.prepare('SELECT * FROM songs WHERE id=?').get(sid);
// ギャラリー公開できるのは、メロディ・ベース・ドラムのどれかに
// 音符（ドラムの打点を含む）が1つ以上入っている曲だけ。
// 空の曲の乱立を防ぐため、画面だけでなくサーバー側でも判定する。
function songHasAnyNotes(songId) {
  const sections = db.prepare('SELECT notes FROM sections WHERE song_id=?').all(songId);
  return sections.some(sec => {
    if (!sec.notes) return false;
    try {
      const notes = JSON.parse(sec.notes);
      return ['melody', 'bass', 'drums'].some(key =>
        Array.isArray(notes && notes[key]) && notes[key].length > 0);
    } catch {
      return false;
    }
  });
}
// ギャラリー公開できるのは、全部のセクションが完成して
// 答え合わせが終わった曲だけ。途中答え合わせだけでは公開できない。
function songAllSectionsDone(songId) {
  const sections = db.prepare('SELECT assignee_token, done FROM sections WHERE song_id=?').all(songId);
  return sections.length > 0 && sections.every(sec => sec.assignee_token && sec.done);
}
const PUBLISH_NOT_COMPLETED_ERROR = '全部のセクションが完成して答え合わせが終わってから公開できます';
// 「募集中」の条件：つぎはぎモードで、作成者が募集公開にしていて、
// まだ答え合わせ前で、未担当セクションが残っている曲。
const RECRUITING_WHERE = `s.mode='tsugihagi' AND s.recruiting=1 AND s.revealed=0
  AND EXISTS (SELECT 1 FROM sections x WHERE x.song_id=s.id AND x.assignee_token IS NULL)`;
function isRecruitingSong(song) {
  if (!song || song.mode !== 'tsugihagi' || !song.recruiting || song.revealed) return false;
  return !!db.prepare('SELECT 1 FROM sections WHERE song_id=? AND assignee_token IS NULL').get(song.id);
}
// 部屋で活動があった時刻を更新する。担当・担当解除・保存・完成状態・
// 部屋設定・募集再開などで呼ぶ。活動がある部屋は自動クローズの対象にならない。
function touchSongActivity(songId, now = Date.now()) {
  db.prepare('UPDATE songs SET last_activity_at=? WHERE id=?').run(now, songId);
}
// 期限切れの空き部屋を閉じる。対象は、募集中・未答え合わせ・未担当セクションありで、
// 部屋主以外の担当参加者がおらず、最後の活動から30日以上たった部屋だけ。
// 曲自体は削除せず recruiting=0 にして募集中一覧から外し、部屋主に通知する。
// 判定と更新を条件付きUPDATEで行うため、担当が入るタイミングと重なっても
// 参加者がいる部屋を閉じることはない（この関数自体も同期処理）。
// 起動時・1時間ごとの定期処理・一覧／通知／曲詳細の取得時に呼ぶ。
function closeExpiredEmptyRooms(now = Date.now()) {
  const cutoff = now - EMPTY_ROOM_AUTO_CLOSE_MS;
  const candidates = db.prepare(`SELECT s.id, s.title, s.creator_token FROM songs s
    WHERE s.mode='tsugihagi' AND s.recruiting=1 AND s.revealed=0
      AND COALESCE(s.last_activity_at, s.created_at) <= ?
      AND EXISTS (SELECT 1 FROM sections x
        WHERE x.song_id=s.id AND x.assignee_token IS NULL)
      AND NOT EXISTS (SELECT 1 FROM sections p
        WHERE p.song_id=s.id AND p.assignee_token IS NOT NULL
          AND p.assignee_token<>s.creator_token)
    ORDER BY s.last_activity_at, s.id`).all(cutoff);
  let closed = 0;
  for (const song of candidates) {
    const info = db.prepare(`UPDATE songs
      SET recruiting=0, recruiting_auto_closed_at=?
      WHERE id=? AND mode='tsugihagi' AND recruiting=1 AND revealed=0
        AND COALESCE(last_activity_at, created_at) <= ?
        AND EXISTS (SELECT 1 FROM sections x
          WHERE x.song_id=songs.id AND x.assignee_token IS NULL)
        AND NOT EXISTS (SELECT 1 FROM sections p
          WHERE p.song_id=songs.id AND p.assignee_token IS NOT NULL
            AND p.assignee_token<>songs.creator_token)`)
      .run(now, song.id, cutoff);
    if (!info.changes) continue;
    closed++;
    notify([song.creator_token], 'recruiting_auto_closed', song.id,
      `「${song.title}」は参加者が集まらず、30日間活動がなかったため募集を自動で閉じました。曲はそのまま残っています。曲詳細から募集を再開できます`);
  }
  return closed;
}

// ---------- 自動更新用の軽い変更チェック ----------
// 開きっぱなしの画面が、別端末・他人の変更を拾えるようにする。
// 曲一覧全体（音符を含む）を毎回返すと1GBサーバーでも通信・CPUが無駄になるため、
// 表示に関係する値だけをハッシュ化した短い版数文字列を返す。
// 答え合わせ前の他人の音符は、ハッシュの材料にも入れない。
function visibleSongRows(user, token) {
  return user
    ? db.prepare(`SELECT s.* FROM songs s
        WHERE (s.creator_token=?
           OR EXISTS (SELECT 1 FROM sections x WHERE x.song_id=s.id AND x.assignee_token=?)
           OR s.published=1
           OR s.official_demo=1
           OR (${RECRUITING_WHERE}))
          AND NOT (
            s.published=0 AND s.official_demo=0
            AND EXISTS (SELECT 1 FROM hidden_users h
              WHERE h.user_token=? AND h.hidden_user_token=s.creator_token)
            AND s.creator_token<>?
            AND NOT EXISTS (SELECT 1 FROM sections p
              WHERE p.song_id=s.id AND p.assignee_token=?))
        ORDER BY s.created_at DESC, s.id`).all(token, token, token, token, token)
    : db.prepare('SELECT * FROM songs WHERE published=1 OR official_demo=1 ORDER BY created_at DESC, id').all();
}
function recruitingSongRows(token) {
  return db.prepare(`SELECT s.* FROM songs s
    WHERE ${RECRUITING_WHERE}
      AND NOT (
        EXISTS (SELECT 1 FROM hidden_users h
          WHERE h.user_token=? AND h.hidden_user_token=s.creator_token)
        AND s.creator_token<>?
        AND NOT EXISTS (SELECT 1 FROM sections p
          WHERE p.song_id=s.id AND p.assignee_token=?))
    ORDER BY s.created_at DESC, s.id`).all(token, token, token);
}
function songRowsVersion(rows, token) {
  const hash = crypto.createHash('sha256');
  const hidden = hiddenTokenSet(token);
  hash.update(JSON.stringify([...hidden].sort()));
  if (!rows.length) return hash.digest('hex');
  const ids = rows.map(s => s.id);
  const sectionsBySong = new Map(ids.map(id => [id, []]));
  const likeCounts = new Map();
  const liked = new Set();
  // 曲数が増えてもSQLiteの変数上限に当たらないよう分割して取る
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const placeholders = chunk.map(() => '?').join(',');
    for (const sec of db.prepare(`SELECT * FROM sections WHERE song_id IN (${placeholders}) ORDER BY song_id, ord, id`).all(...chunk)) {
      if (sectionsBySong.has(sec.song_id)) sectionsBySong.get(sec.song_id).push(sec);
    }
    for (const r of db.prepare(
      `SELECT song_id, COUNT(*) c FROM likes WHERE song_id IN (${placeholders}) GROUP BY song_id`
    ).all(...chunk)) likeCounts.set(r.song_id, r.c);
    if (token) {
      for (const r of db.prepare(
        `SELECT song_id FROM likes WHERE user_token=? AND song_id IN (${placeholders})`
      ).all(token, ...chunk)) liked.add(r.song_id);
    }
  }
  for (const song of rows) {
    const sections = sectionsBySong.get(song.id) || [];
    const roomLocked = isRoomLocked(song, token, sections);
    hash.update(JSON.stringify([
      song.id, song.title, song.mode, song.bpm, song.creator_token, song.creator_name,
      song.revealed, song.published, song.published_at, song.recruiting,
      song.room_tags, song.room_note, song.official_demo, song.official_demo_at,
      song.progression_name, song.created_at,
      song.last_activity_at, song.recruiting_auto_closed_at,
      // パスワード自体ではなく、鍵の有無と今入れるかだけを版数に反映する
      !!song.room_password_hash, roomLocked,
      isSongParticipant(song, token, sections), hidden.has(song.creator_token),
      likeCounts.get(song.id) || 0, liked.has(song.id),
    ]));
    for (const sec of sections) {
      const mine = !!token && sec.assignee_token === token;
      hash.update(JSON.stringify(roomLocked
        ? [sec.id, sec.name, sec.ord, sec.bars]
        : [
            sec.id, sec.name, sec.ord, sec.bars, sec.chords, sec.progression_name,
            sec.assignee_token, sec.assignee_name, sec.done, mine,
            !!sec.assignee_token && hidden.has(sec.assignee_token),
            // 自分の音符と答え合わせ済みの音符だけ。秘密の音符は材料にしない
            (mine || song.revealed) ? sec.notes : null,
          ]));
    }
  }
  return hash.digest('hex');
}
function updatesView(user, token, songId) {
  const result = {
    songsVersion: songRowsVersion(visibleSongRows(user, token), token),
    recruitingVersion: user ? songRowsVersion(recruitingSongRows(token), token) : null,
    notificationsVersion: null,
    hiddenVersion: null,
    unread: 0,
    songVersion: null,
    songState: null,
  };
  if (user) {
    // 未読バッジと通知の版数を数える前に、開けない通知を消す
    pruneUnopenableNotifications(token);
    const notifications = db.prepare(
      'SELECT id, type, song_id, message, is_read, created_at FROM notifications WHERE user_token=? ORDER BY created_at DESC, id DESC LIMIT 50'
    ).all(token);
    result.unread = db.prepare(
      'SELECT COUNT(*) c FROM notifications WHERE user_token=? AND is_read=0'
    ).get(token).c;
    result.notificationsVersion = crypto.createHash('sha256')
      .update(JSON.stringify(notifications)).digest('hex');
    result.hiddenVersion = crypto.createHash('sha256')
      .update(JSON.stringify(hiddenUsersList(token))).digest('hex');
  }
  if (songId) {
    const song = getSong(songId);
    if (!song || (!user && !song.published && !song.official_demo)
        || (song.revealed && !song.published && !song.official_demo
          && !isSongParticipant(song, token))) {
      result.songState = 'unavailable';
    } else if (isRoomLocked(song, token)) {
      result.songState = 'locked';
      result.songVersion = songRowsVersion([song], token);
    } else {
      result.songState = 'available';
      result.songVersion = songRowsVersion([song], token);
    }
  }
  return result;
}

// ---------- 部屋の雰囲気タグ ----------
// 募集中一覧で「どんな部屋か」が分かるようにする。自由文を長く書けると
// 展開のネタバレになるため、タグは選択式（最大3つ）、一言は30文字まで。
const ROOM_TAGS = ['ガチ部屋', 'まったり部屋', '初心者歓迎', '大作狙い', '実験部屋', 'サクッと短時間'];
const ROOM_TAG_MAX = 3;
const ROOM_NOTE_MAX = 30;
function parseStoredRoomTags(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter(t => ROOM_TAGS.includes(t)) : [];
  } catch { return []; }
}
// 戻り値：{ tags } か { error }
function validateRoomTags(raw) {
  if (raw === undefined || raw === null) return { tags: [] };
  if (!Array.isArray(raw)) return { error: '部屋のタグの形式が正しくありません' };
  const tags = [...new Set(raw.map(t => String(t).trim()).filter(Boolean))];
  if (tags.some(t => !ROOM_TAGS.includes(t))) return { error: '選べない部屋のタグが含まれています' };
  if (tags.length > ROOM_TAG_MAX) return { error: `部屋のタグは${ROOM_TAG_MAX}つまで選べます` };
  return { tags };
}
// 戻り値：{ note } か { error }。NGワード判定は hasNgWord（後方で定義）を使う
function validateRoomNote(raw) {
  const note = String(raw ?? '').trim();
  if ([...note].length > ROOM_NOTE_MAX) return { error: `部屋の一言は${ROOM_NOTE_MAX}文字までにしてください` };
  if (note && hasNgWord(note)) return { error: 'その一言は使えません' };
  return { note };
}

// ---------- 認証（メールアドレス＋パスワード） ----------
// ログイン済みユーザーの識別子は 'user:<id>'。旧・匿名トークン方式のデータは
// 登録／ログイン時にこの識別子へ付け替えて引き継ぐ（下の claimAnonymousData）。
const userToken = user => 'user:' + user.id;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizeEmail = e => esc(e, 254).toLowerCase();

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), hash.toString('base64')].join('$');
}
function verifyPassword(password, stored) {
  try {
    const [kind, n, r, p, saltB64, hashB64] = String(stored).split('$');
    if (kind !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length,
      { N: Number(n), r: Number(r), p: Number(p) });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
// 存在しないメールでも同じ重さの計算をして、応答時間から登録有無が漏れにくくする
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

const SESSION_DAYS = 30;
const sessionHash = t => crypto.createHash('sha256').update(t).digest('hex');
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(req, token, maxAgeSec) {
  // Caddy等の前段でHTTPS終端する構成では x-forwarded-proto で判定する
  const secure = process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';
  return `tsugi_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}
function currentUser(req) {
  const t = parseCookies(req).tsugi_session;
  if (!t) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash=? AND s.expires_at > ?`).get(sessionHash(t), Date.now());
  return row || null;
}
function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)')
    .run(sessionHash(token), user.id, now, now + SESSION_DAYS * 86400e3);
  // 期限切れセッションの掃除（ついでに）
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_DAYS * 86400));
}
// 旧・匿名トークンの曲・担当・いいねをアカウントへ引き継ぐ。
// 匿名トークンは「持っている人が本人」という従来仕様のままなので、
// そのトークンを提示して登録／ログインしたアカウントが引き継ぐ。
function claimAnonymousData(user, anonToken) {
  if (!anonToken || anonToken.startsWith('user:')) return;
  const mine = userToken(user);
  if (anonToken === mine) return;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE songs SET creator_token=? WHERE creator_token=?').run(mine, anonToken);
    db.prepare('UPDATE sections SET assignee_token=? WHERE assignee_token=?').run(mine, anonToken);
    // いいねは主キー重複を避けて移し、残りは消す
    db.prepare('INSERT OR IGNORE INTO likes SELECT song_id, ? FROM likes WHERE user_token=?').run(mine, anonToken);
    db.prepare('DELETE FROM likes WHERE user_token=?').run(anonToken);
    // 表示名もアカウントの名前に揃える
    db.prepare('UPDATE songs SET creator_name=? WHERE creator_token=?').run(user.display_name, mine);
    db.prepare('UPDATE sections SET assignee_name=? WHERE assignee_token=?').run(user.display_name, mine);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- パスワード再設定（メール送信） ----------
// SMTP設定は環境変数で受け取る。未設定の場合は再設定メールを無効化し、
// 管理者による手動リセット（README参照）に案内する。
//   SMTP_HOST / SMTP_PORT（既定587） / SMTP_USER / SMTP_PASS / MAIL_FROM
//   SMTP_SECURE=1 で最初からTLS（465番ポート向け）。587ではSTARTTLSを使う。
//   APP_URL は再設定リンクの基底URL（既定 https://tsugihagi-song.com）
const SMTP = {
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT) || 587,
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || process.env.SMTP_USER || '',
  secure: process.env.SMTP_SECURE === '1' || Number(process.env.SMTP_PORT) === 465,
};
// Gmailアドレスだけ設定された場合に備え、ホスト未指定ならGmailのSMTPを使う
if (!SMTP.host && /@(gmail|googlemail)\.com$/i.test(SMTP.user)) SMTP.host = 'smtp.gmail.com';
const APP_URL = (process.env.APP_URL || 'https://tsugihagi-song.com').replace(/\/+$/, '');
// ユーザー名があるのにパスワードが無い等、不完全な設定を「使える」と
// 判定すると、送信失敗が隠れて再設定リンクが届かないままになる。
// そのため必要なものが揃ったときだけ設定済みとする。
const mailConfigured = () => !!(SMTP.host && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(SMTP.from)
  && (!SMTP.user || SMTP.pass));
const OPERATOR_CONTACT = 'tsugihagi.song@gmail.com';

// 外部パッケージなしの最小SMTPクライアント（net/tls のみ）。
// AUTH LOGIN / PLAIN、STARTTLS、暗黙TLS（465）に対応する。
function sendMail(to, subject, text) {
  return new Promise((resolve, reject) => {
    const timeoutMs = 20000;
    let socket = null;
    let buffer = '';
    let step = 0;
    let settled = false;
    const timer = setTimeout(() => fail(new Error('SMTP timeout')), timeoutMs);
    const fail = e => { if (!settled) { settled = true; clearTimeout(timer); try { socket && socket.destroy(); } catch {} reject(e); } };
    const done = () => { if (!settled) { settled = true; clearTimeout(timer); try { socket && socket.end(); } catch {} resolve(); } };

    // 件名は日本語を含むので RFC2047 の encoded-word にする
    const encSubject = '=?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=';
    let appHost = 'tsugihagi-song.com';
    try { appHost = new URL(APP_URL).hostname || appHost; } catch {}
    const body = [
      `From: ${SMTP.from}`,
      `To: ${to}`,
      `Subject: ${encSubject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${appHost}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
      '.',
    ].join('\r\n') + '\r\n';

    const commands = [];
    // 応答コードを見ながら1つずつコマンドを送る状態機械
    function send(line) { socket.write(line + '\r\n'); }
    function onResponse(code, lines) {
      const ehloName = appHost; // EHLOはFQDNで名乗る（サーバーによっては拒否されるため）
      try {
        switch (step) {
          case 0: // 接続直後の挨拶
            if (code !== 220) return fail(new Error('SMTP greeting ' + code));
            step = 1; send('EHLO ' + ehloName); break;
          case 1: // EHLO応答。STARTTLS可能で未暗号化なら切り替える
            if (code !== 250) return fail(new Error('SMTP EHLO ' + code));
            if (!SMTP.secure && /STARTTLS/i.test(lines)) {
              step = 2; send('STARTTLS');
            } else { step = 4; nextAuth(lines); }
            break;
          case 2: // STARTTLS開始 → TLSにアップグレードして再度EHLO
            if (code !== 220) return fail(new Error('SMTP STARTTLS ' + code));
            socket.removeAllListeners('data');
            socket = tls.connect({ socket, servername: SMTP.host }, () => {
              attach();
              step = 3; send('EHLO ' + ehloName);
            });
            socket.on('error', fail);
            break;
          case 3:
            if (code !== 250) return fail(new Error('SMTP EHLO(TLS) ' + code));
            step = 4; nextAuth(lines); break;
          case 4: // AUTH LOGIN のユーザー名要求
            if (code === 235) { step = 7; send(`MAIL FROM:<${SMTP.from}>`); break; }
            if (code !== 334) return fail(new Error('SMTP AUTH ' + code));
            step = 5; send(Buffer.from(SMTP.user, 'utf8').toString('base64')); break;
          case 5: // パスワード要求
            if (code !== 334) return fail(new Error('SMTP AUTH user ' + code));
            step = 6; send(Buffer.from(SMTP.pass, 'utf8').toString('base64')); break;
          case 6:
            if (code !== 235) return fail(new Error('SMTP AUTH pass ' + code));
            step = 7; send(`MAIL FROM:<${SMTP.from}>`); break;
          case 7:
            if (code !== 250) return fail(new Error('SMTP MAIL FROM ' + code));
            step = 8; send(`RCPT TO:<${to}>`); break;
          case 8:
            if (code !== 250 && code !== 251) return fail(new Error('SMTP RCPT TO ' + code));
            step = 9; send('DATA'); break;
          case 9:
            if (code !== 354) return fail(new Error('SMTP DATA ' + code));
            step = 10; socket.write(body); break;
          case 10:
            if (code !== 250) return fail(new Error('SMTP send ' + code));
            step = 11; send('QUIT'); break;
          default:
            done();
        }
      } catch (e) { fail(e); }
    }
    function nextAuth(ehloLines) {
      if (!SMTP.user) { step = 7; send(`MAIL FROM:<${SMTP.from}>`); return; }
      // LOGINが無くPLAINだけのサーバーにも対応する
      const authLine = String(ehloLines || '').split('\n').find(l => /AUTH/i.test(l)) || '';
      if (authLine && !/LOGIN/i.test(authLine) && /PLAIN/i.test(authLine)) {
        step = 6; // 応答235でMAIL FROMへ進む
        send('AUTH PLAIN ' + Buffer.from('\0' + SMTP.user + '\0' + SMTP.pass, 'utf8').toString('base64'));
      } else send('AUTH LOGIN');
    }
    function attach() {
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          // 複数行応答は "250-..." が続き、最後が "250 ..." になる
          const m = line.match(/^(\d{3})([ -])(.*)$/);
          if (!m) continue;
          commands.push(line);
          if (m[2] === ' ') {
            const lines = commands.join('\n');
            commands.length = 0;
            onResponse(Number(m[1]), lines);
          }
        }
      });
    }
    const connectOpts = { host: SMTP.host, port: SMTP.port, servername: SMTP.host };
    socket = SMTP.secure ? tls.connect(connectOpts) : net.connect(connectOpts);
    socket.on('error', e => fail(e));
    socket.on('close', () => { if (!settled && step < 11) fail(new Error('SMTP connection closed')); });
    attach();
  });
}

const RESET_TOKEN_HOURS = 24;
// 再設定リンクを発行する（メール送信・管理者発行で共用）。
// 以前は新しいリクエストのたびに古いリンクを無効化していたため、
// メールが複数届くと先に開いたリンクが「無効」と言われて使えなかった。
// 今は期限内のリンクはどれも使え、再設定が完了した時点で全て無効化する。
function issueResetLink(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM password_resets WHERE expires_at<=?').run(now);
  db.prepare('INSERT INTO password_resets VALUES (?,?,?,?)')
    .run(sessionHash(token), userId, now, now + RESET_TOKEN_HOURS * 3600e3);
  return { token, link: APP_URL + '/?reset_token=' + encodeURIComponent(token) };
}
async function requestPasswordReset(email) {
  const found = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!found) return;
  const issued = issueResetLink(found.id);
  try {
    await sendMail(found.email, 'つぎはぎソング パスワード再設定のお知らせ', [
      'つぎはぎソングのパスワード再設定のリクエストを受け付けました。',
      '',
      '下のリンクを開いて、新しいパスワードを設定してください。',
      issued.link,
      '',
      'リンクの有効期限は' + RESET_TOKEN_HOURS + '時間で、再設定が完了すると使えなくなります。',
      '心当たりがない場合は、このメールを無視してください。パスワードは変更されません。',
    ].join('\n'));
  } catch (e) {
    db.prepare('DELETE FROM password_resets WHERE token_hash=?').run(sessionHash(issued.token));
    throw e;
  }
}

// ログイン失敗のレート制限（メモリ内・簡易）。メール＋IPごとに15分で10回失敗したら止める
const loginFails = new Map();
function loginBlocked(key) {
  const rec = loginFails.get(key);
  return !!rec && rec.count >= 10 && Date.now() - rec.first < 15 * 60e3;
}
function recordLoginFail(key) {
  const now = Date.now();
  const rec = loginFails.get(key);
  if (!rec || now - rec.first >= 15 * 60e3) loginFails.set(key, { count: 1, first: now });
  else rec.count++;
  if (loginFails.size > 10000) loginFails.clear(); // 肥大化防止
}
const publicUser = user => user ? { id: user.id, email: user.email, displayName: user.display_name, isAdmin: isAdmin(user) } : null;

// ---------- 荒らし対策 ----------
// 管理者は環境変数 ADMIN_EMAILS（カンマ区切り）で指定したメールアドレスのアカウント
const ADMIN_EMAILS = new Set(String(process.env.ADMIN_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
function isAdmin(user) { return !!user && ADMIN_EMAILS.has(user.email) && !!user.email_verified; }

// 簡易NGワード（表示名・曲名）。完全な対策ではないが、露骨なものは弾く。
// 運用で増やしたい場合は環境変数 NG_WORDS（カンマ区切り）で追加できる。
const NG_WORDS = ['死ね', '殺す', 'レイプ', 'fuck', 'shit', 'bitch', 'nigger',
  ...String(process.env.NG_WORDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)];
function hasNgWord(text) {
  const t = String(text || '').toLowerCase().replace(/[\s　・._\-]/g, '');
  return NG_WORDS.some(w => t.includes(w.replace(/[\s　・._\-]/g, '')));
}

// 書き込み系のレート制限（メモリ内・簡易）。キーごとに時間窓内の回数を数える
// アプリ内通知。メール通知は送信基盤がないため対象外
function notify(userTokens, type, songId, message, excludeToken) {
  const ins = db.prepare('INSERT INTO notifications VALUES (?,?,?,?,?,0,?)');
  for (const t of new Set(userTokens)) {
    if (!t || t === excludeToken || !String(t).startsWith('user:')) continue;
    ins.run(id(), t, type, songId || null, message, Date.now());
  }
}
// 曲が消えた／その受信者には開けなくなった通知は残さず自動で消す。
// 「開ける」は曲詳細の取得（GET /api/songs/:id）と同じ判定で、曲が存在し、
// 答え合わせ済み・未公開・公式デモでない曲は作成者と担当参加者だけが開ける。
// 鍵付き部屋はパスワード入力画面へ進めるため、開けるものとして残す。
// song_id のない通知（曲に紐付かないお知らせ）は対象外。
// token を渡すとその受信者の分だけ、省略すると全員分を掃除する。
// 既存DBに残っている開けない通知も、起動時と取得時の掃除で消える。
function pruneUnopenableNotifications(token) {
  const scope = token ? 'user_token=? AND ' : '';
  const info = db.prepare(`DELETE FROM notifications
    WHERE ${scope}song_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM songs s
        WHERE s.id = notifications.song_id
          AND NOT (
            s.revealed=1 AND s.published=0 AND s.official_demo=0
            AND s.creator_token <> notifications.user_token
            AND NOT EXISTS (
              SELECT 1 FROM sections sec
              WHERE sec.song_id=s.id
                AND sec.assignee_token=notifications.user_token
            )
          )
      )`).run(...(token ? [token] : []));
  return info.changes;
}
function songParticipants(song) {
  const secs = db.prepare('SELECT assignee_token FROM sections WHERE song_id=?').all(song.id);
  return [song.creator_token, ...secs.map(x => x.assignee_token).filter(Boolean)];
}
const rateBuckets = new Map();
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const arr = (rateBuckets.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= limit) { rateBuckets.set(key, arr); return true; }
  arr.push(now);
  rateBuckets.set(key, arr);
  if (rateBuckets.size > 10000) rateBuckets.clear(); // 肥大化防止
  return false;
}

// 保存される音符データの検証。音色は音符ごとに持てる（旧データの音色なしもそのまま通る）
const TIMBRES = ['piano', 'square', 'sine', 'saw', 'strings', 'organ', 'epiano', 'koto', 'shaku', 'sub', 'slap', 'wood', 'woodbass', 'pulse', 'tri8', 'noise'];
const DRUM_TYPES = ['kick', 'snare', 'hat', 'tomHi', 'tomLo', 'crash'];
const DRUM_KITS = ['standard', 'electronic', 'jazz', 'taiko'];
function sanitizeNotes(raw, bars) {
  const maxStep = bars * 8;
  const pitched = list => (Array.isArray(list) ? list : []).slice(0, 4000)
    .filter(n => n && Number.isFinite(n.step) && Number.isFinite(n.pitch))
    .map(n => {
      const note = {
        step: Math.min(maxStep - 1, Math.max(0, Math.floor(n.step))),
        pitch: Math.min(127, Math.max(0, Math.floor(n.pitch))),
        len: Math.min(32, Math.max(1, Math.floor(n.len) || 1)),
      };
      if (TIMBRES.includes(n.timbre)) note.timbre = n.timbre === 'woodbass' ? 'wood' : n.timbre;
      if (Number.isFinite(n.vol)) note.vol = Math.min(0.5, Math.max(0, n.vol));
      return note;
    });
  const drums = (Array.isArray(raw && raw.drums) ? raw.drums : []).slice(0, 4000)
    .filter(n => n && Number.isFinite(n.step) && DRUM_TYPES.includes(n.type))
    .map(n => {
      const d = { step: Math.min(maxStep - 1, Math.max(0, Math.floor(n.step))), type: n.type };
      if (DRUM_KITS.includes(n.kit)) d.kit = n.kit;
      return d;
    });
  return {
    melody: pitched(raw && raw.melody),
    bass: pitched(raw && raw.bass),
    drums,
    timbre: TIMBRES.includes(raw && raw.timbre) ? (raw.timbre === 'woodbass' ? 'wood' : raw.timbre) : 'piano',
  };
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}


// ---------- X Player Card（埋め込みプレイヤー） ----------
// 公開済み（ギャラリー公開）または公式デモで、答え合わせ済みの曲だけを
// XのPlayer Card対象にする。未公開・未完成・パスワード部屋・存在しないIDは
// 曲名や作成者などのメタ情報を一切出さず、通常の汎用OGPへフォールバックする。
// プレイヤーは試聴専用で、WAV/MIDIダウンロード権限（作成者・担当参加者のみ）
// とは別扱いにする。ドメイン承認前でもメタタグ自体は正しく返す。
const PLAYER_CARD_WIDTH = 480;
const PLAYER_CARD_HEIGHT = 270;
const OFFICIAL_X_ACCOUNT = '@tsugihagi_song';
function isPlayerCardSong(song) {
  return !!song && !!song.revealed && (!!song.published || !!song.official_demo);
}
function playerCardSong(songId) {
  if (!songId || !/^[\w-]+$/.test(songId)) return null;
  const song = getSong(songId);
  return isPlayerCardSong(song) ? song : null;
}
const escapeHtmlAttr = value => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
function playerCardCredits(song) {
  const names = [song.creator_name];
  for (const row of db.prepare(
    'SELECT assignee_name FROM sections WHERE song_id=? ORDER BY ord').all(song.id)) {
    if (row.assignee_name && !names.includes(row.assignee_name)) names.push(row.assignee_name);
  }
  return names.slice(0, 6).map(name => name.endsWith('さん') ? name : `${name}さん`).join('、');
}
function playerCardMetaHtml(song) {
  const title = `${song.title} | つぎはぎソング`;
  const credits = playerCardCredits(song);
  const description = song.official_demo
    ? `公式デモ「${song.title}」（作成：${credits}）。つぎはぎソングで聴いてみてね！`
    : `「${song.title}」（作成：${credits}）。つぎはぎソングで完成した曲です。聴いてみてね！`;
  const pageUrl = `${APP_URL}/?song=${encodeURIComponent(song.id)}`;
  const playerUrl = `${APP_URL}/player/${encodeURIComponent(song.id)}`;
  const imageUrl = `${APP_URL}/ogp.png`;
  const meta = (attr, name, content) =>
    `<meta ${attr}="${name}" content="${escapeHtmlAttr(content)}">`;
  return [
    meta('name', 'description', description),
    meta('property', 'og:type', 'music.song'),
    meta('property', 'og:site_name', 'つぎはぎソング'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', pageUrl),
    meta('property', 'og:image', imageUrl),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:locale', 'ja_JP'),
    meta('name', 'twitter:card', 'player'),
    meta('name', 'twitter:site', OFFICIAL_X_ACCOUNT),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', imageUrl),
    meta('name', 'twitter:player', playerUrl),
    meta('name', 'twitter:player:width', String(PLAYER_CARD_WIDTH)),
    meta('name', 'twitter:player:height', String(PLAYER_CARD_HEIGHT)),
  ].join('\n');
}
function indexHtmlWithPlayerCard(song) {
  let html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  // 汎用OGP/Twitterメタと重複させない。クローラが先に読んだ
  // summary_large_image を採用してPlayer Cardにならない事故を防ぐ。
  html = html
    .replace(/<title>.*?<\/title>/i,
      `<title>${escapeHtmlAttr(song.title)} | つぎはぎソング</title>`)
    .replace(/<meta\s+name="description"[^>]*>\s*/i, '')
    .replace(/<meta\s+property="og:[^"]+"[^>]*>\s*/gi, '')
    .replace(/<meta\s+name="twitter:[^"]+"[^>]*>\s*/gi, '');
  return html.replace('</head>', `${playerCardMetaHtml(song)}\n</head>`);
}
function playerSongView(song) {
  // 試聴に必要な最小限だけを返す。ダウンロード可否や参加者トークン、
  // メールアドレス等は含めない。
  const sections = db.prepare(
    'SELECT name, bars, chords, notes, progression_name FROM sections WHERE song_id=? ORDER BY ord').all(song.id);
  return {
    id: song.id,
    title: song.title,
    creatorName: song.creator_name,
    bpm: song.bpm,
    officialDemo: !!song.official_demo,
    sections: sections.map(sec => ({
      name: sec.name,
      bars: sec.bars,
      chords: JSON.parse(sec.chords),
      progressionName: inferSectionProgressionName(sec, song),
      notes: sec.notes ? JSON.parse(sec.notes) : null,
    })),
  };
}
function sendHtml(req, res, code, html, extraHeaders = {}) {
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(req.method === 'HEAD' ? undefined : html);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // 旧・匿名トークン（登録／ログイン時の引き継ぎにだけ使う）
  const anonToken = esc(req.headers['x-user-token'], 100);
  const user = currentUser(req);
  const token = user ? userToken(user) : null;
  const name = user ? user.display_name : 'すん';
  try {
    if (url.pathname.startsWith('/api/')) {
      const body = req.method === 'POST' ? await readBody(req) : {};

      // ----- X埋め込みプレイヤー（試聴専用） -----
      // ログイン状態にかかわらず、公開済み曲・公式デモだけを返す。
      // 未公開曲は存在しないIDと同じ404にし、曲名等を漏らさない。
      const playerApiMatch = url.pathname.match(/^\/api\/player\/([\w-]+)$/);
      if (playerApiMatch && req.method === 'GET') {
        const song = playerCardSong(playerApiMatch[1]);
        if (!song) return send(res, 404, { error: 'not found' });
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, playerSongView(song));
      }

      // ----- 認証 -----
      if (url.pathname === '/api/auth/me' && req.method === 'GET') {
        return send(res, 200, { user: publicUser(user) });
      }
      if (url.pathname === '/api/auth/register' && req.method === 'POST') {
        const email = normalizeEmail(body.email);
        const password = String(body.password || '');
        const displayName = cleanDisplayName(body.displayName);
        if (!displayName) return send(res, 400, { error: '名前を入力してください', code: 'display_name_required' });
        if (displayNameTooLong(body.displayName))
          return send(res, 400, { error: DISPLAY_NAME_TOO_LONG_ERROR, code: 'display_name_too_long' });
        if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'メールアドレスの形式が正しくありません' });
        if (password.length < 8) return send(res, 400, { error: 'パスワードは8文字以上にしてください' });
        if (password.length > 200) return send(res, 400, { error: 'パスワードが長すぎます' });
        if (hasNgWord(displayName)) return send(res, 400, { error: 'その表示名は使えません', code: 'display_name_invalid' });
        if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email))
          return send(res, 409, { error: 'このメールアドレスはすでに登録されています。ログインしてください' });
        if (displayNameTaken(displayName, null))
          return send(res, 409, { error: DISPLAY_NAME_TAKEN_ERROR, code: 'display_name_taken' });
        const newUser = { id: id(), email, display_name: displayName, email_verified: 0 };
        try {
          db.prepare(`INSERT INTO users (id, email, password_hash, display_name, created_at, display_name_norm)
            VALUES (?,?,?,?,?,?)`)
            .run(newUser.id, email, hashPassword(password), displayName, Date.now(),
              normalizeDisplayName(displayName));
        } catch (e) {
          if (isDisplayNameUniqueError(e))
            return send(res, 409, { error: DISPLAY_NAME_TAKEN_ERROR, code: 'display_name_taken' });
          throw e;
        }
        claimAnonymousData(newUser, anonToken);
        startSession(req, res, newUser);
        return send(res, 200, { user: publicUser(newUser) });
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const email = normalizeEmail(body.email);
        const password = String(body.password || '');
        const failKey = email + '|' + (req.socket.remoteAddress || '');
        if (loginBlocked(failKey))
          return send(res, 429, { error: 'ログインの失敗が続いています。しばらく待ってから試してください' });
        const found = db.prepare('SELECT * FROM users WHERE email=?').get(email);
        const ok = verifyPassword(password, found ? found.password_hash : DUMMY_HASH) && !!found;
        if (!ok) {
          recordLoginFail(failKey);
          return send(res, 401, { error: 'メールアドレスかパスワードが違います' });
        }
        loginFails.delete(failKey);
        claimAnonymousData(found, anonToken);
        startSession(req, res, found);
        return send(res, 200, { user: publicUser(found) });
      }
      if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
        const t = parseCookies(req).tsugi_session;
        if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sessionHash(t));
        res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/auth/forgot-password' && req.method === 'POST') {
        if (!mailConfigured())
          return send(res, 503, { error: `パスワード再設定メールは現在使えません。登録したメールアドレスから運営（${OPERATOR_CONTACT}）へ連絡してください。再設定リンクをお渡しします`, code: 'mail_not_configured' });
        const email = normalizeEmail(body.email);
        if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'メールアドレスの形式が正しくありません' });
        // メール爆撃・列挙対策：メール＋IPごとに1時間で3回まで
        if (rateLimited('forgot:' + email + '|' + (req.socket.remoteAddress || ''), 3, 60 * 60e3))
          return send(res, 429, { error: '再設定メールの送信が続いています。しばらく待ってから試してください' });
        try { await requestPasswordReset(email); }
        catch (e) { console.error('password reset mail failed:', e.message); }
        // 登録の有無にかかわらず同じ応答にする
        return send(res, 200, { ok: true, message: `登録済みのメールアドレスであれば、再設定リンクを送信しました。届かない場合は迷惑メールフォルダも確認してください（有効期限${RESET_TOKEN_HOURS}時間）。それでも届かない場合は登録したメールアドレスから運営（${OPERATOR_CONTACT}）へ連絡してください` });
      }
      if (url.pathname === '/api/auth/reset-password' && req.method === 'POST') {
        const token = esc(body.token, 200);
        const password = String(body.password || '');
        if (password.length < 8) return send(res, 400, { error: 'パスワードは8文字以上にしてください' });
        if (password.length > 200) return send(res, 400, { error: 'パスワードが長すぎます' });
        const row = token && db.prepare(
          'SELECT * FROM password_resets WHERE token_hash=? AND expires_at>?').get(sessionHash(token), Date.now());
        if (!row) return send(res, 400, { error: '再設定リンクが無効か、期限切れです。もう一度リクエストしてください' });
        db.exec('BEGIN');
        try {
          db.prepare('UPDATE users SET password_hash=?, email_verified=1 WHERE id=?').run(hashPassword(password), row.user_id);
          db.prepare('DELETE FROM password_resets WHERE user_id=?').run(row.user_id); // 一度きり
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.user_id); // 既存ログインを全て切る
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/auth/display-name' && req.method === 'POST') {
        if (!user) return send(res, 401, { error: 'ログインが必要です' });
        const displayName = cleanDisplayName(body.displayName);
        if (!displayName) return send(res, 400, { error: '名前を入力してください', code: 'display_name_required' });
        if (displayNameTooLong(body.displayName))
          return send(res, 400, { error: DISPLAY_NAME_TOO_LONG_ERROR, code: 'display_name_too_long' });
        if (hasNgWord(displayName)) return send(res, 400, { error: 'その表示名は使えません', code: 'display_name_invalid' });
        if (displayNameTaken(displayName, user))
          return send(res, 409, { error: DISPLAY_NAME_TAKEN_ERROR, code: 'display_name_taken' });
        try {
          db.prepare('UPDATE users SET display_name=?, display_name_norm=? WHERE id=?')
            .run(displayName, normalizeDisplayName(displayName), user.id);
        } catch (e) {
          if (isDisplayNameUniqueError(e))
            return send(res, 409, { error: DISPLAY_NAME_TAKEN_ERROR, code: 'display_name_taken' });
          throw e;
        }
        // 既存の曲・担当の表示名も揃える
        db.prepare('UPDATE songs SET creator_name=? WHERE creator_token=?').run(displayName, token);
        db.prepare('UPDATE sections SET assignee_name=? WHERE assignee_token=?').run(displayName, token);
        return send(res, 200, { user: { id: user.id, email: user.email, displayName, isAdmin: isAdmin(user) } });
      }

      // ----- 曲 -----
      // 未ログインでできるのは公開曲（ギャラリー）の閲覧だけ。
      // 曲作成・担当・いいね等の書き込みは、荒らし対策と担当責任の明確化のためログイン必須。
      // 募集中一覧もログイン必須にする。未完成曲の曲名・作成者・コード進行を
      // ログインなしで見せないためと、担当にはログインが必要なため。
      if (url.pathname === '/api/songs' && req.method === 'GET') {
        closeExpiredEmptyRooms();
        // ログイン時は、自分の曲（今作ってる曲＋答え合わせ済みの過去曲。未公開分も含む）と
        // 公開曲・募集中の曲を返す。過去曲はギャラリーの「自分の曲」で表示する。
        // 他人の未公開の過去曲はこの条件に入らないので、他人には見えない。
        // 非表示中の人の未公開曲・募集は自分の画面の一覧から外す。ただし
        // 公開曲はギャラリー／ランキングを全員共通にするため必ず残し、
        // 自分が作成者・担当参加者の曲も作業に必要なので残す
        // （マッチングや担当には影響しない）。
        return send(res, 200, songViews(visibleSongRows(user, token), token));
      }
      if (url.pathname === '/api/recruiting' && req.method === 'GET') {
        if (!user) return send(res, 401, { error: 'ログインが必要です', code: 'auth_required' });
        closeExpiredEmptyRooms();
        // 部屋の雰囲気タグでの絞り込み（?tag=初心者歓迎 など）
        const tag = url.searchParams.get('tag') || '';
        if (tag && !ROOM_TAGS.includes(tag)) return send(res, 400, { error: '選べない部屋のタグです' });
        // 非表示中の人の募集は自分の画面から外すだけ。相手の募集自体や、
        // 相手が自分の部屋に入って担当することは一切妨げない。
        // 自分がすでに担当参加者の部屋は作業に必要なので残す。
        const songs = recruitingSongRows(token)
          .filter(s => !tag || parseStoredRoomTags(s.room_tags).includes(tag));
        return send(res, 200, songViews(songs, token));
      }
      // 自動更新用の軽い変更チェック。曲一覧・募集中・通知・非表示・
      // 開いている曲詳細について、表示に関係する値のハッシュだけを返す。
      // 変化があった画面だけが通常の一覧APIを取り直す。
      if (url.pathname === '/api/stats' && req.method === 'GET') {
        // フッター表示用の累計（曲数・参加者数・ダウンロード数）
        // フッターの曲数はギャラリー公開済みだけを数える（ギャラリーの曲数と一致させる）
        const songsCount = db.prepare('SELECT COUNT(*) c FROM songs WHERE published=1').get().c;
        const usersCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
        const downloads = db.prepare('SELECT COALESCE(SUM(download_count),0) c FROM songs').get().c;
        return send(res, 200, { songs: songsCount, users: usersCount, downloads });
      }
      if (url.pathname === '/api/updates' && req.method === 'GET') {
        closeExpiredEmptyRooms();
        const songId = esc(url.searchParams.get('songId') || '', 100) || null;
        return send(res, 200, updatesView(user, token, songId));
      }
      // 曲詳細の直接取得。募集非公開の曲でも、リンクや通知から開いた
      // ログイン済みユーザーは担当に入れる（友達招待の導線を残すため）。
      // 一覧には出ないので、知らない人には見つけにくい。
      // ただし答え合わせ済みで未公開の過去曲は、作成者と担当参加者だけが開ける
      // （ギャラリーの「自分の曲」で自分だけ確認できる形にするため）。
      const singleSongMatch = url.pathname.match(/^\/api\/songs\/([\w-]+)$/);
      if (singleSongMatch && req.method === 'GET') {
        closeExpiredEmptyRooms();
        const song = getSong(singleSongMatch[1]);
        if (!song) return send(res, 404, { error: 'not found' });
        if (!user && !song.published && !song.official_demo)
          return send(res, 401, { error: 'ログインが必要です', code: 'auth_required' });
        if (song.revealed && !song.published && !song.official_demo) {
          if (!isSongParticipant(song, token)) return send(res, 404, { error: 'not found' });
        }
        if (isRoomLocked(song, token)) {
          return send(res, 403, {
            error: 'この部屋はパスワードが必要です',
            code: 'room_password_required',
            song: {
              id: song.id, title: song.title, creatorName: song.creator_name,
              hasRoomPassword: true, roomLocked: true,
            },
          });
        }
        return send(res, 200, songView(song, token));
      }
      if (!user) return send(res, 401, { error: 'ログインが必要です', code: 'auth_required' });

      // ----- 非表示（自分の画面だけの個人設定） -----
      // 非表示にしても相手は自分の部屋に入って担当できるし、募集や
      // マッチングからも外れない。相手に通知も行かない。
      if (url.pathname === '/api/hidden-users' && req.method === 'GET') {
        return send(res, 200, { hiddenUsers: hiddenUsersList(token) });
      }
      if ((url.pathname === '/api/hidden-users' || url.pathname === '/api/hidden-users/remove')
          && req.method === 'POST') {
        const targetId = esc(body.userId, 100);
        if (!targetId) return send(res, 400, { error: '非表示にする相手が指定されていません' });
        if (targetId === user.id)
          return send(res, 400, { error: '自分自身は非表示にできません', code: 'cannot_hide_self' });
        const target = db.prepare('SELECT id FROM users WHERE id=?').get(targetId);
        if (!target) return send(res, 404, { error: 'そのユーザーが見つかりません' });
        if (rateLimited('hidden-users:' + token, 60, 60 * 60e3))
          return send(res, 429, { error: '非表示の操作が続いています。しばらく待ってから試してください' });
        if (url.pathname === '/api/hidden-users/remove') {
          db.prepare('DELETE FROM hidden_users WHERE user_token=? AND hidden_user_token=?')
            .run(token, 'user:' + targetId);
        } else {
          db.prepare('INSERT OR IGNORE INTO hidden_users VALUES (?,?,?)')
            .run(token, 'user:' + targetId, Date.now());
        }
        return send(res, 200, { hiddenUsers: hiddenUsersList(token) });
      }

      // ----- 通知 -----
      if (url.pathname === '/api/notifications' && req.method === 'GET') {
        closeExpiredEmptyRooms();
        // 一覧と未読数を返す前に、曲が消えた／開けない通知を消す
        pruneUnopenableNotifications(token);
        const rows = db.prepare('SELECT * FROM notifications WHERE user_token=? ORDER BY created_at DESC LIMIT 50').all(token);
        const unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_token=? AND is_read=0').get(token).c;
        return send(res, 200, {
          unread,
          notifications: rows.map(n => ({
            id: n.id, type: n.type, songId: n.song_id, message: n.message,
            read: !!n.is_read, createdAt: n.created_at,
          })),
        });
      }
      if (url.pathname === '/api/notifications/read' && req.method === 'POST') {
        pruneUnopenableNotifications(token);
        db.prepare('UPDATE notifications SET is_read=1 WHERE user_token=?').run(token);
        return send(res, 200, { ok: true, unread: 0 });
      }

      if (url.pathname === '/api/songs' && req.method === 'POST') {
        if (rateLimited('create:' + token, 10, 60 * 60e3))
          return send(res, 429, { error: '曲の作成が続いています。しばらく待ってから試してください' });
        // 曲名は必須。空欄のまま「無題の曲」で作らず、入力欄へ戻れるよう
        // code付きで返す（クライアントがエラー文を出して曲名欄へ移動する）。
        const title = esc(body.title, 60);
        if (!title)
          return send(res, 400, { error: '曲名を入力してください', code: 'title_required' });
        if (hasNgWord(title))
          return send(res, 400, { error: 'その曲名は使えません。別の曲名にしてください', code: 'title_invalid' });
        // 曲名は重複してもよい。曲カードや詳細には作成者名も表示されるため、
        // 自分の曲同士でも他人とでも、同じ曲名の曲を複数作れる。
        const mode = body.mode === 'solo' ? 'solo' : 'tsugihagi';
        // コード進行はセクションごとに選べる（sections[].progressionName）。
        // 旧クライアントの曲全体 progressionName は全セクション共通として受け付ける。
        // 未知の名前は保存せず、表示時にコード列から推定／カスタム進行として扱う。
        const legacyProgressionName = PROGRESSION_PRESETS[body.progressionName] ? body.progressionName
          : (body.progressionName === '切ない' ? '切ない進行' : null);
        const bpm = Math.min(200, Math.max(60, Number(body.bpm) || 120));
        const secs = Array.isArray(body.sections) ? body.sections : [];
        if (secs.length > 6) return send(res, 400, { error: 'セクションは6つまでです', code: 'too_many_sections' });
        // つぎはぎモードは分担して作るため2セクション以上必須（ソロは1つ可）。
        // 既存の1セクションつぎはぎ曲には影響しない（新規作成だけを止める）。
        if (mode === 'tsugihagi' && secs.length < 2)
          return send(res, 400, { error: 'つぎはぎモードは2セクション以上必要です。セクションを追加してください', code: 'too_few_sections' });
        if (!secs.length) return send(res, 400, { error: 'sections required' });
        // 部屋主が作成時に担当するセクション（ownerSectionIndex、0始まり）。
        // 未指定・null は「まだ決めない」で従来どおり全セクション未担当。
        // ソロモードでの指定・範囲外・整数でない指定は、曲を作らずに拒否する
        // （ソロは従来どおり全セクションが作成者の担当）。
        let ownerSectionIndex = null;
        if (body.ownerSectionIndex !== undefined && body.ownerSectionIndex !== null) {
          if (mode !== 'tsugihagi' || typeof body.ownerSectionIndex !== 'number'
              || !Number.isInteger(body.ownerSectionIndex)
              || body.ownerSectionIndex < 0 || body.ownerSectionIndex >= secs.length)
            return send(res, 400, { error: '自分の担当セクションの指定が正しくありません。選び直してください', code: 'invalid_owner_section' });
          ownerSectionIndex = body.ownerSectionIndex;
        }
        // 募集公開は既定でON（つぎはぎモードのみ意味を持つ）。
        // 作成画面のチェックを外した場合だけ募集非公開で作る。
        const recruiting = mode === 'tsugihagi' && body.recruiting !== false ? 1 : 0;
        // 部屋の雰囲気タグと一言は、つぎはぎモードの募集でだけ意味を持つ
        let roomTags = [], roomNote = '', roomPasswordHash = null;
        if (mode === 'tsugihagi') {
          const vt = validateRoomTags(body.roomTags);
          if (vt.error) return send(res, 400, { error: vt.error });
          const vn = validateRoomNote(body.roomNote);
          if (vn.error) return send(res, 400, { error: vn.error });
          const vp = validateRoomPassword(body.roomPassword, false);
          if (vp.error) return send(res, 400, { error: vp.error, code: vp.code });
          roomTags = vt.tags; roomNote = vn.note; roomPasswordHash = vp.hash;
          // 部屋の乱立防止（サーバー側検証）。数えるのは答え合わせ前で
          // 進行中のつぎはぎ部屋のうち、自分が部屋主のものだけ。
          // ソロ曲・答え合わせ済みの曲・他人の部屋の担当は数えない。
          // ここからINSERTまでは同期処理なので、同時リクエストでも
          // 上限を超えて作られることはない。
          const activeRooms = db.prepare(`SELECT COUNT(*) c FROM songs
            WHERE creator_token=? AND mode='tsugihagi' AND revealed=0`).get(token).c;
          if (activeRooms >= ACTIVE_ROOM_LIMIT)
            return send(res, 409, { error: ACTIVE_ROOM_LIMIT_ERROR, code: 'room_limit' });
        }
        // セクションごとの進行を確定する。プリセット名が有効ならコード列は
        // サーバー側でプリセットから作り、クライアント送信のコード列との
        // 食い違い（名前だけ王道で中身が別、等）を防ぐ。名前が無ければ
        // 送信されたコード列をそのまま使い、表示時に推定する。
        // マニュアル指定のコード列は許可リストで検証する（不正なコードは拒否）
        for (const s of secs) {
          if (!s || typeof s !== 'object' || !String(s.name || '').trim())
            return send(res, 400, { error: 'セクション名が空のところがあります。名前を入れてください', code: 'section_name_required' });
          if ([...String(s.name).trim()].length > 20)
            return send(res, 400, { error: 'セクション名は20文字までです', code: 'section_name_too_long' });
          if (![2,4,6,8].includes(Number(s.bars)))
            return send(res, 400, { error: '小節数は2・4・6・8小節から選んでください', code: 'invalid_bars' });
          if (Array.isArray(s.chords) && s.chords.some(c => !ALLOWED_CHORDS.has(c)))
            return send(res, 400, { error: '選べないコードが含まれています', code: 'invalid_chord' });
        }
        const sectionPlans = secs.map((s, i) => {
          const bars = Number(s.bars);
          let presetName = PROGRESSION_PRESETS[s.progressionName] ? s.progressionName
            : (s.progressionName === '切ない' ? '切ない進行'
              : (s.progressionName === undefined ? legacyProgressionName : null));
          const manual = Array.isArray(s.chords) && s.chords.length
            ? Array.from({ length: bars }, (_, b) => s.chords[b % s.chords.length]) : null;
          // 進行もコード列も指定がなければ、スペース版と同じ既定をセクション順に当てる
          if (!presetName && !manual)
            presetName = DEFAULT_SECTION_PRESETS[i] || 'シンプル';
          // マニュアルのコード列がプリセットと違う場合はカスタム進行として
          // そのまま保存する（名前だけプリセットで中身が違う状態にはしない）。
          // プリセットと一致する場合はそのプリセット名で保存する。
          let chords;
          if (manual) {
            chords = manual;
            // プリセットボタンで選んだ名前が送られ、コード列がその並びと
            // 合っていればその名前で保存する（4小節のカノン進行など）。
            // 名前が無い手組みの列は、プリセット1周ぶんが丸ごと
            // そろっているときだけその名前になり、それ以外は
            // カスタム進行（名前なし）で保存する。
            if (!(presetName && chordsMatchPresetAnyKey(chords, PROGRESSION_PRESETS[presetName]))) {
              const matched = Object.entries(PROGRESSION_PRESETS)
                .find(([, preset]) => chordsMatchPresetFullAnyKey(chords, preset));
              presetName = matched ? matched[0] : null;
            }
          } else {
            chords = Array.from({ length: bars }, (_, b) =>
              PROGRESSION_PRESETS[presetName][b % PROGRESSION_PRESETS[presetName].length]);
          }
          return { name: esc(String(s.name).trim(), 20), bars, chords, presetName };
        });
        // 曲全体の progression_name は後方互換用。全セクション同じときだけ入れる。
        const progressionName = sectionPlans.length
          && sectionPlans.every(x => x.presetName && x.presetName === sectionPlans[0].presetName)
          ? sectionPlans[0].presetName : null;
        const sid = id();
        const createdAt = Date.now();
        // 曲とセクション（部屋主の担当割り当てを含む）を1つのトランザクションで
        // 作り、「作成と同時に担当」が途中で崩れないようにする。担当が付いた
        // セクションは既存の claim 判定（assignee_token あり）で他人に埋められない。
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO songs (id,title,mode,bpm,creator_token,creator_name,revealed,published,created_at,recruiting,room_tags,room_note,room_password_hash,progression_name,last_activity_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(sid, title, mode, bpm, token, name, 0, 0, createdAt, recruiting, JSON.stringify(roomTags), roomNote, roomPasswordHash, progressionName, createdAt);
          const ins = db.prepare(`INSERT INTO sections
            (id,song_id,name,ord,bars,chords,assignee_token,assignee_name,done,notes,progression_name)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
          sectionPlans.forEach((plan, i) => {
            const auto = mode === 'solo' || i === ownerSectionIndex;
            ins.run(id(), sid, plan.name, i, plan.bars,
              JSON.stringify(plan.chords), auto ? token : null, auto ? name : null, 0, null,
              plan.presetName);
          });
          db.exec('COMMIT');
        } catch (e) {
          try { db.exec('ROLLBACK'); } catch {}
          throw e;
        }
        return send(res, 200, songView(getSong(sid), token));
      }

      // ----- 管理者（ADMIN_EMAILS のアカウントだけ） -----
      if (url.pathname.startsWith('/api/admin/')) {
        if (!isAdmin(user)) return send(res, 403, { error: '管理者だけが使えます' });
        if (url.pathname === '/api/admin/mail-status' && req.method === 'GET') {
          return send(res, 200, { configured: mailConfigured(), host: SMTP.host || null,
            from: SMTP.from || null, contact: OPERATOR_CONTACT });
        }
        if (url.pathname === '/api/admin/test-mail' && req.method === 'POST') {
          if (!mailConfigured())
            return send(res, 503, { error: 'SMTPが未設定（または不完全）です。READMEの手順で設定してください', code: 'mail_not_configured' });
          try {
            await sendMail(user.email, 'つぎはぎソング テストメール',
              'パスワード再設定メールの送信テストです。このメールが届いていればSMTP設定は使えます。');
            return send(res, 200, { ok: true, message: `${user.email} へテストメールを送りました` });
          } catch (e) {
            console.error('test mail failed:', e.message);
            return send(res, 502, { error: 'テストメールを送れませんでした: ' + e.message });
          }
        }
        if (url.pathname === '/api/admin/reset-link' && req.method === 'POST') {
          // SMTP未設定時・メールが届かない人向けに、管理者が再設定リンクを発行する。
          // 本人確認は運営側で行うこと（登録メールアドレスからの連絡か等）。
          const email = normalizeEmail(body.email);
          const found = db.prepare('SELECT * FROM users WHERE email=?').get(email);
          if (!found) return send(res, 404, { error: 'そのメールアドレスのアカウントがありません' });
          const { link } = issueResetLink(found.id);
          console.log(`admin issued password reset link for ${email} by ${user.email}`);
          return send(res, 200, { ok: true, link, expiresInHours: RESET_TOKEN_HOURS });
        }
        if (url.pathname === '/api/admin/reports' && req.method === 'GET') {
          const rows = db.prepare(`
            SELECT r.song_id, r.reason, r.created_at, s.title, s.creator_name, s.published
            FROM reports r LEFT JOIN songs s ON s.id = r.song_id
            ORDER BY r.created_at DESC LIMIT 200`).all();
          const bySong = new Map();
          for (const r of rows) {
            if (!bySong.has(r.song_id)) bySong.set(r.song_id, {
              songId: r.song_id, title: r.title, creatorName: r.creator_name,
              published: !!r.published, count: 0, reasons: [], latestAt: r.created_at,
            });
            const g = bySong.get(r.song_id);
            g.count++; if (r.reason) g.reasons.push(r.reason);
          }
          return send(res, 200, [...bySong.values()]);
        }
        if (url.pathname === '/api/admin/songs' && req.method === 'GET') {
          const rows = db.prepare(`
            SELECT id, title, creator_name, published, published_at, official_demo
            FROM songs WHERE revealed=1 ORDER BY published DESC, published_at DESC, created_at DESC LIMIT 200`).all();
          return send(res, 200, rows.map(r => ({
            songId: r.id, title: r.title, creatorName: r.creator_name,
            published: !!r.published, officialDemo: !!r.official_demo,
          })));
        }
        const am = url.pathname.match(/^\/api\/admin\/songs\/([\w-]+)\/(unpublish|republish|delete|dismiss-reports|official-demo)$/);
        if (am && req.method === 'POST') {
          const song = getSong(am[1]);
          if (!song && am[2] !== 'dismiss-reports') return send(res, 404, { error: 'not found' });
          if (am[2] === 'official-demo') {
            // 公式デモの指定・解除は管理者だけ（この分岐自体が管理者チェック済み）。
            // 完成・答え合わせ済みの曲だけ指定できる。
            if (body.officialDemo) {
              const secs = db.prepare('SELECT assignee_token, done FROM sections WHERE song_id=?').all(song.id);
              if (!song.revealed || !secs.length || !secs.every(x => x.assignee_token && x.done))
                return send(res, 409, { error: '完成・答え合わせ済みの曲だけ公式デモに指定できます', code: 'official_demo_not_ready' });
              if (!song.official_demo) {
                db.prepare('UPDATE songs SET official_demo=1, official_demo_at=? WHERE id=?').run(Date.now(), song.id);
                notify([song.creator_token], 'official_demo', song.id,
                  `「${song.title}」が公式デモに指定されました。デモ一覧に並びます`, token);
              }
            } else if (song.official_demo) {
              db.prepare('UPDATE songs SET official_demo=0, official_demo_at=NULL WHERE id=?').run(song.id);
              notify([song.creator_token], 'official_demo', song.id,
                `「${song.title}」の公式デモ指定が解除されました`, token);
            }
          } else if (am[2] === 'republish') {
            // 通報で非公開にした曲が問題なかった場合のロールバック。
            // 完成・答え合わせ済みの曲だけ公開に戻せる。
            const secs = db.prepare('SELECT assignee_token, done FROM sections WHERE song_id=?').all(song.id);
            if (!song.revealed || !secs.length || !secs.every(x => x.assignee_token && x.done))
              return send(res, 409, { error: '完成・答え合わせ済みの曲だけ公開に戻せます' });
            if (!song.published) {
              db.prepare('UPDATE songs SET published=1, published_at=? WHERE id=?').run(Date.now(), song.id);
              notify([song.creator_token], 'republished', song.id,
                `「${song.title}」がギャラリーに公開に戻りました`, token);
            }
          } else if (am[2] === 'unpublish' || am[2] === 'delete') {
            // 公式デモ指定中は、管理者でも先に指定を解除しないと消せない
            // （誤操作でデモが消えるのを防ぐ。権利侵害等は解除してから対応する）
            if (song.official_demo)
              return send(res, 409, { error: '公式デモに指定されている曲です。先に公式デモ指定を解除してください', code: 'official_demo_protected' });
            if (am[2] === 'unpublish') {
              db.prepare('UPDATE songs SET published=0, published_at=NULL WHERE id=?').run(song.id);
            } else {
              db.prepare('DELETE FROM reports WHERE song_id=?').run(song.id);
              db.prepare('DELETE FROM notifications WHERE song_id=?').run(song.id);
              db.prepare('DELETE FROM room_access WHERE song_id=?').run(song.id);
              db.prepare('DELETE FROM likes WHERE song_id=?').run(song.id);
              db.prepare('DELETE FROM sections WHERE song_id=?').run(song.id);
              db.prepare('DELETE FROM songs WHERE id=?').run(song.id);
              return send(res, 200, { ok: true });
            }
          } else {
            db.prepare('DELETE FROM reports WHERE song_id=?').run(am[1]);
            return send(res, 200, { ok: true });
          }
          return send(res, 200, songView(getSong(song.id), token));
        }
        return send(res, 404, { error: 'not found' });
      }

      const m = url.pathname.match(/^\/api\/songs\/([\w-]+)\/(claim|release|save|done|reveal|publish|recruiting|room|room-password|convert-solo|unlock|like|delete|bpm|reorder|download|report)$/);
      if (m && req.method === 'POST') {
        const song = getSong(m[1]);
        if (!song) return send(res, 404, { error: 'not found' });
        const action = m[2];
        const sec = body.sectionId ? db.prepare('SELECT * FROM sections WHERE id=? AND song_id=?').get(body.sectionId, song.id) : null;
        // 鍵付き部屋は、解錠（unlock）以外の操作をサーバー側でも止める。
        // 部屋主・担当参加者・解錠済みの人は isRoomLocked が false になる。
        if (action !== 'unlock' && isRoomLocked(song, token)) {
          return send(res, 403, {
            error: 'この部屋はパスワードが必要です',
            code: 'room_password_required',
            song: {
              id: song.id, title: song.title, creatorName: song.creator_name,
              hasRoomPassword: true, roomLocked: true,
            },
          });
        }

        if (action === 'unlock') {
          if (!song.room_password_hash || !isRoomLocked(song, token)) {
            // パスワードなし・部屋主・参加者・解錠済みはそのまま入れる
          } else {
            if (rateLimited('room-unlock:' + song.id + ':' + token, 20, 60 * 60e3))
              return send(res, 429, { error: 'パスワードの試行が続いています。しばらく待ってから試してください', code: 'room_password_rate_limited' });
            const password = String(body.roomPassword ?? '');
            if (!password)
              return send(res, 400, { error: '部屋のパスワードを入力してください', code: 'room_password_required' });
            if (!verifyPassword(password, song.room_password_hash))
              return send(res, 403, { error: 'パスワードが違います', code: 'room_password_wrong' });
            const accessInfo = db.prepare('INSERT OR IGNORE INTO room_access VALUES (?,?,?)')
              .run(song.id, token, Date.now());
            if (accessInfo.changes) touchSongActivity(song.id);
          }
        } else if (action === 'room-password') {
          // 部屋主だけが、つぎはぎモードの答え合わせ前に設定・変更・解除できる。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが部屋のパスワードを変更できます' });
          if (song.mode !== 'tsugihagi') return send(res, 400, { error: '部屋のパスワードはつぎはぎモードの曲だけ設定できます' });
          if (song.revealed) return send(res, 409, { error: '答え合わせ済みの曲は部屋のパスワードを変更できません' });
          if (body.remove) {
            db.prepare('UPDATE songs SET room_password_hash=NULL WHERE id=?').run(song.id);
            db.prepare('DELETE FROM room_access WHERE song_id=?').run(song.id);
          } else {
            const vp = validateRoomPassword(body.roomPassword, true);
            if (vp.error) return send(res, 400, { error: vp.error, code: vp.code });
            db.prepare('UPDATE songs SET room_password_hash=? WHERE id=?').run(vp.hash, song.id);
            // パスワードを変えたら、旧パスワードで入った人の解錠は取り消す
            // （部屋主と担当参加者は元々パスワードなしで入れる）。
            db.prepare('DELETE FROM room_access WHERE song_id=?').run(song.id);
          }
          touchSongActivity(song.id);
        } else if (action === 'claim') {
          if (!sec) return send(res, 404, { error: 'section not found' });
          if (song.revealed) return send(res, 409, { error: '答え合わせ済みの曲は担当できません' });
          if (sec.assignee_token) return send(res, 409, { error: 'すでに担当者がいます' });
          if (song.mode === 'solo' && song.creator_token !== token)
            return send(res, 403, { error: 'ソロモードは作成者だけが担当できます' });
          if (song.mode === 'tsugihagi') {
            const mine = db.prepare('SELECT COUNT(*) c FROM sections WHERE song_id=? AND assignee_token=?').get(song.id, token).c;
            if (mine >= 1) return send(res, 409, { error: 'つぎはぎモードは1人1セクションまでです' });
            // 荒らし対策（サーバー側検証）：同時に参加できる部屋は3部屋まで。
            // 数えるのは答え合わせ前で進行中の他人の部屋のうち、自分が
            // セクションを担当している部屋だけ。同じ部屋で複数セクション
            // 担当していても1部屋と数える（DISTINCT）。自分が部屋主の部屋は
            // 「同時に作れる部屋は3部屋まで」で別に数えるため、ここでは
            // 数えず、自分の部屋の担当もこの上限では止めない。
            // ソロ曲と答え合わせ済みの曲は数えない。担当から外れる・
            // 答え合わせが終わる等で空きが出れば新しく参加できる。
            // ここから下の条件付きUPDATEまでは同期処理なので、
            // 同時リクエストでも上限を超えて参加することはない。
            if (song.creator_token !== token) {
              const participatingRooms = db.prepare(`SELECT COUNT(DISTINCT s.id) c
                FROM songs s JOIN sections sec ON sec.song_id = s.id
                WHERE sec.assignee_token=? AND s.mode='tsugihagi' AND s.revealed=0
                  AND s.creator_token<>?`).get(token, token).c;
              if (participatingRooms >= PARTICIPATION_ROOM_LIMIT)
                return send(res, 409, { error: PARTICIPATION_ROOM_LIMIT_ERROR, code: 'participation_room_limit' });
            }
          }
          // 答え合わせと競合しても、成立したのは片方だけになるよう条件付きで更新する。
          const claimInfo = db.prepare(`UPDATE sections SET assignee_token=?, assignee_name=?
            WHERE id=? AND song_id=? AND assignee_token IS NULL
              AND EXISTS (SELECT 1 FROM songs WHERE id=sections.song_id AND revealed=0)`)
            .run(token, name, sec.id, song.id);
          if (!claimInfo.changes)
            return send(res, 409, { error: '答え合わせ済みか、すでに担当者がいるため担当できません' });
          touchSongActivity(song.id);
          notify([song.creator_token], 'claim', song.id,
            `${name}さんが「${song.title}」の${sec.name}を担当しました`, token);
        } else if (action === 'release') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当している本人だけが担当から外れて部屋から抜けられます' });
          if (song.revealed) return send(res, 409, { error: '答え合わせ済みの曲は担当から外れて部屋から抜けられません' });
          const releaseInfo = db.prepare(`UPDATE sections
            SET assignee_token=NULL, assignee_name=NULL, done=0, notes=NULL
            WHERE id=? AND song_id=? AND assignee_token=?
              AND EXISTS (SELECT 1 FROM songs WHERE id=sections.song_id AND revealed=0)`)
            .run(sec.id, song.id, token);
          if (!releaseInfo.changes)
            return send(res, 409, { error: '答え合わせ済みの曲は担当から外れて部屋から抜けられません' });
          // 他人のパスワード部屋から抜けたら入室記録も消す。残すと
          // 「入ったまま」の状態になり、入り直しにパスワードが要らなくなる。
          // まだ別のセクションを担当している間は参加者なので消さない。
          if (song.creator_token !== token && !isSongParticipant(song, token))
            db.prepare('DELETE FROM room_access WHERE song_id=? AND user_token=?').run(song.id, token);
          touchSongActivity(song.id);
          // 部屋主には、担当が空いたことを知らせる（自分の部屋の担当解除は除く）
          if (song.creator_token !== token)
            notify([song.creator_token], 'release', song.id,
              `${name}さんが「${song.title}」の${sec.name}の担当から外れて、部屋から抜けました`, token);
        } else if (action === 'save') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当者だけが保存できます' });
          // 完成済みセクションは編集できない（画面側でも読み取り専用にする）。
          // 直したいときは先に「未完成に戻す」必要がある。答え合わせ済みも同様。
          if (sec.done || song.revealed)
            return send(res, 409, { error: '完成済みのセクションは編集できません。未完成に戻してから編集してください' });
          const saveInfo = db.prepare(`UPDATE sections SET notes=?
            WHERE id=? AND song_id=? AND assignee_token=? AND done=0
              AND EXISTS (SELECT 1 FROM songs WHERE id=sections.song_id AND revealed=0)`)
            .run(JSON.stringify(sanitizeNotes(body.notes, sec.bars)), sec.id, song.id, token);
          if (!saveInfo.changes)
            return send(res, 409, { error: '完成済みか答え合わせ済みのため編集できません。未完成に戻してから編集してください' });
          touchSongActivity(song.id);
        } else if (action === 'done') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当者だけが変更できます' });
          // 答え合わせ後は完成状態を変えられない（開示済みの曲が未完成に戻らないように）
          if (song.revealed) return send(res, 409, { error: '答え合わせ済みの曲は完成状態を変更できません' });
          // 完成の取り消しと答え合わせが競合した場合も、条件付き更新により
          // 先に成立した方だけが反映される。答え合わせが先ならここは 409 になる。
          const doneInfo = db.prepare(`UPDATE sections SET done=?
            WHERE id=? AND song_id=? AND assignee_token=?
              AND EXISTS (SELECT 1 FROM songs WHERE id=sections.song_id AND revealed=0)`)
            .run(body.done ? 1 : 0, sec.id, song.id, token);
          if (!doneInfo.changes)
            return send(res, 409, { error: 'すでに答え合わせ済みのため、完成状態を変更できません' });
          touchSongActivity(song.id);
          if (body.done) {
            const secs = db.prepare('SELECT * FROM sections WHERE song_id=?').all(song.id);
            if (secs.every(x => x.assignee_token && x.done) && !song.revealed) {
              notify(songParticipants(song), 'all_done', song.id,
                song.mode === 'solo'
                  ? `「${song.title}」の全部のセクションが完成しました！答え合わせできます`
                  : `「${song.title}」が全員完成しました！答え合わせできます`, token);
            }
          }
        } else if (action === 'reveal') {
          // 答え合わせ権限：全セクション完成時は部屋主／担当参加者。
          // 途中（未完成）で答え合わせできるのは、つぎはぎモードの部屋主だけ。
          // パスワードで解錠して入っただけの人（room_access のみ）は参加者ではない。
          const secs = db.prepare('SELECT * FROM sections WHERE song_id=?').all(song.id);
          const allDone = secs.length > 0 && secs.every(s => s.assignee_token && s.done);
          const isCreator = song.creator_token === token;
          const participant = isSongParticipant(song, token, secs);
          if (song.revealed) return send(res, 409, { error: 'この曲はすでに答え合わせ済みです' });
          if (!participant) return send(res, 403, { error: '答え合わせできるのは部屋主と担当参加者だけです。パスワードで入っただけでは答え合わせできません' });
          const canRevealEarly = isCreator && song.mode === 'tsugihagi';
          if (!allDone && !canRevealEarly)
            return send(res, 409, { error: '全部のセクションが完成していないため、まだ答え合わせできません。直前に完成が取り消された場合も、もう一度全員完成してから試してください。途中で答え合わせできるのは部屋主だけです' });
          // 判定と更新を1つの条件付きUPDATEで行い、完成取り消しと競合しても
          // 片方だけが成立するようにする。部屋主の途中答え合わせは従来どおり可。
          const revealInfo = db.prepare(`UPDATE songs SET revealed=1
            WHERE id=? AND revealed=0 AND (
              ?=1 OR (
                EXISTS (SELECT 1 FROM sections WHERE song_id=songs.id)
                AND NOT EXISTS (
                  SELECT 1 FROM sections
                  WHERE song_id=songs.id AND (assignee_token IS NULL OR done=0)
                )
              )
            )`).run(song.id, canRevealEarly ? 1 : 0);
          if (!revealInfo.changes) {
            const fresh = getSong(song.id);
            if (fresh && fresh.revealed)
              return send(res, 409, { error: 'この曲はすでに答え合わせ済みです' });
            return send(res, 409, { error: '全部のセクションが完成していないため、まだ答え合わせできません。直前に完成が取り消された場合も、もう一度全員完成してから試してください。途中で答え合わせできるのは部屋主だけです' });
          }
          touchSongActivity(song.id);
          notify(songParticipants(song), 'reveal', song.id,
            `「${song.title}」が答え合わせされました。通して聞いてみよう`, token);
        } else if (action === 'publish') {
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが公開できます' });
          if (!body.published && song.official_demo)
            return send(res, 409, { error: '公式デモに指定されている曲はギャラリーから下げられません。管理者に公式デモ指定の解除を依頼してください', code: 'official_demo_protected' });
          if (body.published && !song.published && (!song.revealed || !songAllSectionsDone(song.id)))
            return send(res, 409, {
              error: PUBLISH_NOT_COMPLETED_ERROR,
              code: 'not_completed',
            });
          if (body.published && !song.published && !songHasAnyNotes(song.id))
            return send(res, 409, {
              error: '公開できませんでした',
              code: 'publish_failed',
            });
          if (body.published) {
            // 新たに公開したときだけ公開日時を更新（再公開で新着に上がる）
            if (!song.published) db.prepare('UPDATE songs SET published=1, published_at=? WHERE id=?').run(Date.now(), song.id);
          } else {
            db.prepare('UPDATE songs SET published=0, published_at=NULL WHERE id=?').run(song.id);
          }
        } else if (action === 'convert-solo') {
          // 人が集まらなかったつぎはぎ部屋を、部屋主がソロモードに変える。
          // 他の参加者（部屋主以外でセクションを担当している人）がいる部屋は
          // 勝手に変えられない。判定と更新を条件付きUPDATEで行い、
          // 担当が入るタイミングと重なっても片方だけが成立する。
          if (song.creator_token !== token) return send(res, 403, { error: '部屋主だけがソロモードに変えられます' });
          if (song.mode !== 'tsugihagi') return send(res, 400, { error: 'ソロモードに変えられるのはつぎはぎモードの曲だけです' });
          if (song.revealed) return send(res, 409, { error: '答え合わせ済みの曲はソロモードに変えられません' });
          const convertInfo = db.prepare(`UPDATE songs
            SET mode='solo', recruiting=0, room_password_hash=NULL,
                recruiting_auto_closed_at=NULL, last_activity_at=?
            WHERE id=? AND mode='tsugihagi' AND revealed=0
              AND NOT EXISTS (
                SELECT 1 FROM sections
                WHERE song_id=songs.id AND assignee_token IS NOT NULL AND assignee_token<>?
              )`).run(Date.now(), song.id, token);
          if (!convertInfo.changes)
            return send(res, 409, { error: '他の参加者がいるため、ソロモードに変えられません', code: 'has_participants' });
          // 未担当セクションは全部部屋主の担当にして、自分で完成まで進められるようにする。
          db.prepare(`UPDATE sections SET assignee_token=?, assignee_name=?
            WHERE song_id=? AND assignee_token IS NULL`).run(token, name, song.id);
          // 鍵付き部屋だった場合、パスワードで入っただけの人の入室記録も消す。
          db.prepare('DELETE FROM room_access WHERE song_id=?').run(song.id);
        } else if (action === 'recruiting') {
          // 募集中一覧への掲載可否。作成者だけが切り替えられる。
          // 非公開にしても、リンクを知っているログイン済みユーザーは担当できる。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが募集設定を変更できます' });
          if (song.mode !== 'tsugihagi') return send(res, 400, { error: '募集設定はつぎはぎモードの曲だけ変更できます' });
          // 自動クローズ後の再開もここを通る。再開時点を最後の活動にして
          // あらためて30日数え、自動クローズ表示も消す。手動で閉じた場合も
          // 自動クローズとは区別するため recruiting_auto_closed_at は消す。
          db.prepare(`UPDATE songs
            SET recruiting=?, recruiting_auto_closed_at=NULL, last_activity_at=?
            WHERE id=?`).run(body.recruiting ? 1 : 0, Date.now(), song.id);
        } else if (action === 'room') {
          // 部屋の雰囲気タグと一言の変更。作成者だけが、つぎはぎモードの曲で変更できる。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが部屋のタグを変更できます' });
          if (song.mode !== 'tsugihagi') return send(res, 400, { error: '部屋のタグはつぎはぎモードの曲だけ変更できます' });
          const vt = validateRoomTags(body.roomTags);
          if (vt.error) return send(res, 400, { error: vt.error });
          const vn = validateRoomNote(body.roomNote);
          if (vn.error) return send(res, 400, { error: vn.error });
          db.prepare('UPDATE songs SET room_tags=?, room_note=? WHERE id=?')
            .run(JSON.stringify(vt.tags), vn.note, song.id);
          touchSongActivity(song.id);
        } else if (action === 'like') {
          if (rateLimited('like:' + token, 60, 10 * 60e3))
            return send(res, 429, { error: 'いいねが続いています。しばらく待ってから試してください' });
          if (!song.published) return send(res, 409, { error: '公開中の曲だけいいねできます' });
          // 作成者・担当参加者は自分の曲にいいねできない（既存のいいねは消さずに残す）
          if (isSongParticipant(song, token)) return send(res, 403, { error: '自分の曲にはいいねできません', code: 'own_song_like' });
          const has = db.prepare('SELECT 1 FROM likes WHERE song_id=? AND user_token=?').get(song.id, token);
          if (has) db.prepare('DELETE FROM likes WHERE song_id=? AND user_token=?').run(song.id, token);
          else {
            db.prepare('INSERT INTO likes VALUES (?,?)').run(song.id, token);
            notify([song.creator_token], 'like', song.id,
              `${name}さんが「${song.title}」にいいねしました`, token);
          }
        } else if (action === 'delete') {
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが削除できます' });
          if (song.official_demo)
            return send(res, 409, { error: '公式デモに指定されている曲は削除できません。管理者に公式デモ指定の解除を依頼してください', code: 'official_demo_protected' });
          // 曲を消したら、その曲の通知も全受信者分まとめて消す
          // （「曲を開く」を押しても開けない通知を残さない）
          db.prepare('DELETE FROM notifications WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM room_access WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM likes WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM sections WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM songs WHERE id=?').run(song.id);
          return send(res, 200, { ok: true });
        } else if (action === 'bpm') {
          // テンポ変更は、作っている途中の曲だけ部屋主ができる。
          // 答え合わせ済み・ギャラリー公開済み・公式デモ指定中の曲は、
          // 出来上がった曲としてテンポを固定する。答え合わせ等と競合しても
          // 片方だけが成立するよう、条件付きUPDATEで原子的に判定する。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけがテンポを変更できます' });
          const bpm = Math.min(200, Math.max(60, Number(body.bpm) || 120));
          const bpmInfo = db.prepare(`UPDATE songs
            SET bpm=?, last_activity_at=?
            WHERE id=? AND creator_token=? AND revealed=0 AND published=0 AND official_demo=0`)
            .run(bpm, Date.now(), song.id, token);
          if (!bpmInfo.changes) {
            const fresh = getSong(song.id);
            if (fresh && fresh.official_demo)
              return send(res, 409, { error: '公式デモに指定されている曲はテンポを変更できません', code: 'official_demo_protected' });
            if (fresh && fresh.published)
              return send(res, 409, { error: 'ギャラリー公開済みの曲はテンポを変更できません', code: 'already_published' });
            if (fresh && fresh.revealed)
              return send(res, 409, { error: '答え合わせ済みの曲はテンポを変更できません', code: 'already_revealed' });
            return send(res, 409, { error: 'この曲はテンポを変更できません', code: 'bpm_locked' });
          }
        } else if (action === 'reorder') {
          // セクション構成の入れ替え。作成者だけが変更できるが、他の参加者が
          // 担当している曲や答え合わせ済みの曲では、作ったあとの構成を
          // 勝手に変えられないようにする。他の参加者がいない間だけ変更できる。
          // 担当が入るタイミングと重なっても片方だけが成立するよう、
          // 判定と更新を1つのトランザクションで行う。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが構成を変更できます' });
          const ids = Array.isArray(body.sectionIds) ? body.sectionIds.map(x => String(x)) : [];
          db.exec('BEGIN IMMEDIATE');
          try {
            const current = db.prepare('SELECT revealed, official_demo FROM songs WHERE id=?').get(song.id);
            if (!current) {
              db.exec('ROLLBACK');
              return send(res, 404, { error: '曲が見つかりません' });
            }
            if (current.official_demo) {
              db.exec('ROLLBACK');
              return send(res, 409, { error: '公式デモに指定されている曲は構成を変更できません', code: 'official_demo_protected' });
            }
            if (current.revealed) {
              db.exec('ROLLBACK');
              return send(res, 409, { error: '答え合わせ済みの曲は構成を変更できません', code: 'already_revealed' });
            }
            const hasOtherParticipants = db.prepare(`SELECT 1 FROM sections
              WHERE song_id=? AND assignee_token IS NOT NULL AND assignee_token<>? LIMIT 1`)
              .get(song.id, token);
            if (hasOtherParticipants) {
              db.exec('ROLLBACK');
              return send(res, 409, { error: '他の参加者がいるため、構成を変更できません', code: 'has_participants' });
            }
            const secs = db.prepare('SELECT id FROM sections WHERE song_id=?').all(song.id);
            const valid = ids.length === secs.length
              && new Set(ids).size === ids.length
              && ids.every(id => secs.some(s => s.id === id));
            if (!valid) {
              db.exec('ROLLBACK');
              return send(res, 400, { error: 'セクションの並びが正しくありません' });
            }
            const upd = db.prepare('UPDATE sections SET ord=? WHERE id=? AND song_id=?');
            ids.forEach((id, i) => upd.run(i, id, song.id));
            db.exec('COMMIT');
          } catch (e) {
            try { db.exec('ROLLBACK'); } catch {}
            throw e;
          }
          touchSongActivity(song.id);
        } else if (action === 'report') {
          // ギャラリーの曲への通報。1人1曲1回まで、管理者が確認する
          if (!song.published) return send(res, 409, { error: '公開中の曲だけ通報できます' });
          if (song.creator_token === token) return send(res, 409, { error: '自分の曲は通報できません' });
          if (rateLimited('report:' + token, 10, 24 * 60 * 60e3))
            return send(res, 429, { error: '通報が続いています。しばらく待ってから試してください' });
          const reason = esc(body.reason, 200);
          const info = db.prepare('INSERT OR IGNORE INTO reports VALUES (?,?,?,?,?)')
            .run(id(), song.id, token, reason, Date.now());
          if (info.changes > 0 && ADMIN_EMAILS.size) {
            const admins = db.prepare('SELECT id FROM users').all()
              .filter(u => ADMIN_EMAILS.has(
                (db.prepare('SELECT email FROM users WHERE id=?').get(u.id) || {}).email));
            notify(admins.map(u => 'user:' + u.id), 'report', song.id,
              `「${song.title}」が通報されました`, token);
          }
          return send(res, 200, { ok: true, already: info.changes === 0 });
        } else if (action === 'download') {
          // ダウンロード用データの取得。答え合わせ済みで、作成者か担当参加者のときだけ返す。
          // 公式デモも同じで、他の人はダウンロードできない（作成者・担当参加者は従来どおり）。
          // ギャラリーで他人の曲を聞くための音符データは従来どおり返るが、
          // ダウンロード手段（このエンドポイントとUI）は関係者以外には提供しない。
          if (!song.revealed) return send(res, 409, { error: '答え合わせ済みの曲だけダウンロードできます' });
          const secs = db.prepare('SELECT assignee_token FROM sections WHERE song_id=?').all(song.id);
          const participant = song.creator_token === token || secs.some(x => x.assignee_token && x.assignee_token === token);
          if (!participant) return send(res, 403, { error: '自分の関わった曲だけダウンロードできます' });
          const ins = db.prepare('INSERT OR IGNORE INTO song_downloads (song_id, user_token, created_at) VALUES (?,?,?)')
            .run(song.id, token, Date.now());
          if (ins.changes > 0)
            db.prepare('UPDATE songs SET download_count=download_count+1 WHERE id=?').run(song.id);
        }
        return send(res, 200, songView(getSong(song.id), token));
      }
      return send(res, 404, { error: 'not found' });
    }

    // X Player Cardのiframeページ。公開済み曲・公式デモだけ200で返し、
    // それ以外は曲名を含まない汎用ページを404で返す（存在の有無も伏せる）。
    const playerPageMatch = url.pathname.match(/^\/player\/([\w-]+)$/);
    if (playerPageMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const song = playerCardSong(playerPageMatch[1]);
      const html = fs.readFileSync(path.join(__dirname, 'public', 'player.html'), 'utf8');
      return sendHtml(req, res, song ? 200 : 404, html, {
        // Xのiframeから読み込めるよう frame-ancestors は制限しない。
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      });
    }
    // 曲リンク（/?song=<id>）では、公開済み曲・公式デモのときだけ
    // サーバー側で曲ごとのPlayer Cardメタを差し込む。非公開曲や
    // 存在しないIDでは通常のindex.html（汎用メタ）をそのまま返す。
    if ((url.pathname === '/' || url.pathname === '/index.html')
        && (req.method === 'GET' || req.method === 'HEAD')) {
      const song = playerCardSong(url.searchParams.get('song') || '');
      if (song) return sendHtml(req, res, 200, indexHtmlWithPlayerCard(song));
    }

    // 静的ファイル
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const fp = path.join(__dirname, 'public', path.normalize(file));
    if (!fp.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    const ext = path.extname(fp);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    // OGP画像とfaviconはシェア時にクローラが取りに来るので、少し長めにキャッシュさせる
    if (['.png', '.ico', '.jpg', '.webp', '.svg'].includes(ext)) headers['Cache-Control'] = 'public, max-age=86400';
    // HTML/JSは更新がすぐ届くようキャッシュさせない（古い画面のままになる事故防止）
    if (['.html', '.js', '.webmanifest'].includes(ext)) headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    fs.createReadStream(fp).pipe(res);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
});
// 空の部屋の自動クローズは、起動時と1時間ごとの定期処理でも行う。
// 一覧・通知・曲詳細の取得時にも判定するため、定期処理の間隔を待たずに反映される。
// 既存DBに残っている、曲が消えた／開けない通知も起動時に掃除する。
// 通知一覧・未読数の取得時にも掃除するため、表示やバッジに残ることはない。
pruneUnopenableNotifications();
closeExpiredEmptyRooms();
const emptyRoomTimer = setInterval(() => {
  try { pruneUnopenableNotifications(); closeExpiredEmptyRooms(); }
  catch (e) { console.error(e); }
}, 60 * 60e3);
if (emptyRoomTimer.unref) emptyRoomTimer.unref();
server.listen(PORT, HOST, () => console.log(`つぎはぎソング listening on http://${HOST}:${PORT}`));
