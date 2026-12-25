// つぎはぎソング - 独立Webアプリ版サーバー
// 依存パッケージなし（Node.js 22.5+ の node:sqlite を使用）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
`);
// 既存DBへのマイグレーション：ギャラリー新着順用の公開日時
if (!db.prepare("PRAGMA table_info(songs)").all().some(c => c.name === 'published_at')) {
  db.exec('ALTER TABLE songs ADD COLUMN published_at INTEGER');
}

const id = () => crypto.randomUUID();
const esc = (s, max = 100) => String(s ?? '').slice(0, max).trim();

function songView(song, token) {
  const sections = db.prepare('SELECT * FROM sections WHERE song_id=? ORDER BY ord').all(song.id);
  const likeCount = db.prepare('SELECT COUNT(*) c FROM likes WHERE song_id=?').get(song.id).c;
  const liked = token ? !!db.prepare('SELECT 1 FROM likes WHERE song_id=? AND user_token=?').get(song.id, token) : false;
  // ダウンロードできるのは、答え合わせ済みの曲の作成者と担当参加者だけ
  const isParticipant = song.creator_token === token || sections.some(x => x.assignee_token && x.assignee_token === token);
  return {
    id: song.id, title: song.title, mode: song.mode, bpm: song.bpm,
    creatorName: song.creator_name, isCreator: song.creator_token === token,
    canDownload: !!song.revealed && isParticipant,
    revealed: !!song.revealed, published: !!song.published,
    createdAt: song.created_at,
    // 公開日時が無い既存の公開曲は作成日時で代用し、新着順でも埋もれないようにする
    publishedAt: song.published ? (song.published_at || song.created_at) : null,
    likeCount, liked,
    sections: sections.map(s => {
      const mine = s.assignee_token && s.assignee_token === token;
      return {
        id: s.id, name: s.name, bars: s.bars, chords: JSON.parse(s.chords),
        assigneeName: s.assignee_name, mine: !!mine, done: !!s.done,
        // 他人の音符は答え合わせまでサーバーから返さない
        notes: (mine || song.revealed) && s.notes ? JSON.parse(s.notes) : null,
      };
    }),
  };
}
const getSong = sid => db.prepare('SELECT * FROM songs WHERE id=?').get(sid);

// 保存される音符データの検証。音色は音符ごとに持てる（旧データの音色なしもそのまま通る）
const TIMBRES = ['piano', 'square', 'sine', 'saw', 'strings', 'organ', 'epiano', 'koto', 'shaku', 'sub', 'slap', 'pulse', 'tri8', 'noise'];
const DRUM_TYPES = ['kick', 'snare', 'hat'];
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
      if (TIMBRES.includes(n.timbre)) note.timbre = n.timbre;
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
    timbre: TIMBRES.includes(raw && raw.timbre) ? raw.timbre : 'piano',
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

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const token = esc(req.headers['x-user-token'], 100);
  const name = esc(decodeURIComponent(req.headers['x-user-name'] || 'すん'), 30) || 'すん';
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!token) return send(res, 400, { error: 'token required' });
      const body = req.method === 'POST' ? await readBody(req) : {};

      if (url.pathname === '/api/songs' && req.method === 'GET') {
        const songs = db.prepare('SELECT * FROM songs ORDER BY created_at DESC').all();
        return send(res, 200, songs.map(s => songView(s, token)));
      }
      if (url.pathname === '/api/songs' && req.method === 'POST') {
        const title = esc(body.title, 60) || '無題の曲';
        const mode = body.mode === 'solo' ? 'solo' : 'tsugihagi';
        const bpm = Math.min(200, Math.max(60, Number(body.bpm) || 120));
        const secs = Array.isArray(body.sections) && body.sections.length ? body.sections.slice(0, 8) : [];
        if (!secs.length) return send(res, 400, { error: 'sections required' });
        const sid = id();
        db.prepare('INSERT INTO songs (id,title,mode,bpm,creator_token,creator_name,revealed,published,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(sid, title, mode, bpm, token, name, 0, 0, Date.now());
        const ins = db.prepare('INSERT INTO sections VALUES (?,?,?,?,?,?,?,?,?,?)');
        secs.forEach((s, i) => {
          const bars = Math.min(16, Math.max(1, Number(s.bars) || 4));
          const chords = Array.from({ length: bars }, (_, b) => esc((s.chords || [])[b] || 'C', 10));
          const auto = mode === 'solo';
          ins.run(id(), sid, esc(s.name, 30) || `セクション${i + 1}`, i, bars,
            JSON.stringify(chords), auto ? token : null, auto ? name : null, 0, null);
        });
        return send(res, 200, songView(getSong(sid), token));
      }

      const m = url.pathname.match(/^\/api\/songs\/([\w-]+)\/(claim|release|save|done|reveal|publish|like|delete|bpm|reorder|download)$/);
      if (m && req.method === 'POST') {
        const song = getSong(m[1]);
        if (!song) return send(res, 404, { error: 'not found' });
        const action = m[2];
        const sec = body.sectionId ? db.prepare('SELECT * FROM sections WHERE id=? AND song_id=?').get(body.sectionId, song.id) : null;

        if (action === 'claim') {
          if (!sec) return send(res, 404, { error: 'section not found' });
          if (sec.assignee_token) return send(res, 409, { error: 'すでに担当者がいます' });
          if (song.mode === 'solo' && song.creator_token !== token)
            return send(res, 403, { error: 'ソロモードは作成者だけが担当できます' });
          if (song.mode === 'tsugihagi') {
            const mine = db.prepare('SELECT COUNT(*) c FROM sections WHERE song_id=? AND assignee_token=?').get(song.id, token).c;
            if (mine >= 1) return send(res, 409, { error: 'つぎはぎモードは1人1セクションまでです' });
          }
          db.prepare('UPDATE sections SET assignee_token=?, assignee_name=? WHERE id=?').run(token, name, sec.id);
        } else if (action === 'release') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当者だけが外せます' });
          db.prepare('UPDATE sections SET assignee_token=NULL, assignee_name=NULL, done=0, notes=NULL WHERE id=?').run(sec.id);
        } else if (action === 'save') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当者だけが保存できます' });
          db.prepare('UPDATE sections SET notes=? WHERE id=?').run(JSON.stringify(sanitizeNotes(body.notes, sec.bars)), sec.id);
        } else if (action === 'done') {
          if (!sec || sec.assignee_token !== token) return send(res, 403, { error: '担当者だけが変更できます' });
          db.prepare('UPDATE sections SET done=? WHERE id=?').run(body.done ? 1 : 0, sec.id);
        } else if (action === 'reveal') {
          const secs = db.prepare('SELECT * FROM sections WHERE song_id=?').all(song.id);
          const allDone = secs.every(s => s.assignee_token && s.done);
          const participant = song.creator_token === token || secs.some(s => s.assignee_token === token);
          if (!participant) return send(res, 403, { error: '参加者だけが答え合わせできます' });
          if (!allDone) return send(res, 409, { error: '全セクション完成してから答え合わせできます' });
          db.prepare('UPDATE songs SET revealed=1 WHERE id=?').run(song.id);
        } else if (action === 'publish') {
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが公開できます' });
          if (body.published && !song.revealed) return send(res, 409, { error: '答え合わせ済みの曲だけ公開できます' });
          if (body.published) {
            // 新たに公開したときだけ公開日時を更新（再公開で新着に上がる）
            if (!song.published) db.prepare('UPDATE songs SET published=1, published_at=? WHERE id=?').run(Date.now(), song.id);
          } else {
            db.prepare('UPDATE songs SET published=0, published_at=NULL WHERE id=?').run(song.id);
          }
        } else if (action === 'like') {
          if (!song.published) return send(res, 409, { error: '公開中の曲だけいいねできます' });
          if (song.creator_token === token) return send(res, 409, { error: '自分の曲にはいいねできません' });
          const has = db.prepare('SELECT 1 FROM likes WHERE song_id=? AND user_token=?').get(song.id, token);
          if (has) db.prepare('DELETE FROM likes WHERE song_id=? AND user_token=?').run(song.id, token);
          else db.prepare('INSERT INTO likes VALUES (?,?)').run(song.id, token);
        } else if (action === 'delete') {
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが削除できます' });
          db.prepare('DELETE FROM likes WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM sections WHERE song_id=?').run(song.id);
          db.prepare('DELETE FROM songs WHERE id=?').run(song.id);
          return send(res, 200, { ok: true });
        } else if (action === 'bpm') {
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが変更できます' });
          db.prepare('UPDATE songs SET bpm=? WHERE id=?').run(Math.min(200, Math.max(60, Number(body.bpm) || 120)), song.id);
        } else if (action === 'reorder') {
          // セクション構成の入れ替え。作成者だけが、答え合わせ前後どちらでも変更できる。
          // 担当者・音符・コード進行はセクション行に付いたまま ord だけを更新するので、
          // 秘匿（他人の音符を返さない仕組み）にも影響しない。
          if (song.creator_token !== token) return send(res, 403, { error: '作成者だけが構成を変更できます' });
          const secs = db.prepare('SELECT id FROM sections WHERE song_id=?').all(song.id);
          const ids = Array.isArray(body.sectionIds) ? body.sectionIds.map(x => String(x)) : [];
          const valid = ids.length === secs.length
            && new Set(ids).size === ids.length
            && ids.every(id => secs.some(s => s.id === id));
          if (!valid) return send(res, 400, { error: 'セクションの並びが正しくありません' });
          const upd = db.prepare('UPDATE sections SET ord=? WHERE id=? AND song_id=?');
          db.exec('BEGIN');
          try {
            ids.forEach((id, i) => upd.run(i, id, song.id));
            db.exec('COMMIT');
          } catch (e) {
            db.exec('ROLLBACK');
            throw e;
          }
        } else if (action === 'download') {
          // ダウンロード用データの取得。答え合わせ済みで、作成者か担当参加者のときだけ返す。
          // ギャラリーで他人の曲を聞くための音符データは従来どおり返るが、
          // ダウンロード手段（このエンドポイントとUI）は関係者以外には提供しない。
          if (!song.revealed) return send(res, 409, { error: '答え合わせ済みの曲だけダウンロードできます' });
          const secs = db.prepare('SELECT assignee_token FROM sections WHERE song_id=?').all(song.id);
          const participant = song.creator_token === token || secs.some(x => x.assignee_token && x.assignee_token === token);
          if (!participant) return send(res, 403, { error: '自分の関わった曲だけダウンロードできます' });
        }
        return send(res, 200, songView(getSong(song.id), token));
      }
      return send(res, 404, { error: 'not found' });
    }

    // 静的ファイル
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const fp = path.join(__dirname, 'public', path.normalize(file));
    if (!fp.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
});
server.listen(PORT, HOST, () => console.log(`つぎはぎソング listening on http://${HOST}:${PORT}`));
