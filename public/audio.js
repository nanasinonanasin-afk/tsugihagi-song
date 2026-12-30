// つぎはぎソング共通の音声合成・再生エンジン。
// 本体（index.html）とX埋め込みプレイヤー（player.html）の両方で使う。
// 音色・ドラム・再生仕様を変えるときは、このファイルだけを直す。
'use strict';
// ---------- 音声 ----------
// Androidは端末によって音声バッファが小さく、メインスレッドの遅れで音が途切れやすい。
// Androidだけバッファを大きめにし（latencyHint）、先読みを長くし、音色の重ねを減らす。
const IS_ANDROID = /Android/i.test(navigator.userAgent || '');
let AC = null, AUDIO_UNLOCKED = false;
function audio() {
  if (!AC) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    try { AC = new Ctx(IS_ANDROID ? { latencyHint: 'balanced' } : undefined); }
    catch (e) { AC = new Ctx(); }
  }
  if (AC.state !== 'running') AC.resume();
  if (!AUDIO_UNLOCKED) {
    // iOSアンロック：無音バッファをタップの中で鳴らす（初回だけでよい）
    const b = AC.createBuffer(1, 1, 22050), s = AC.createBufferSource();
    s.buffer = b; s.connect(AC.destination); s.start(0);
    AUDIO_UNLOCKED = true;
  }
  if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch(e){} }
  return AC;
}
// 再生中の音源を覚えておき、停止ボタンで先読み分もすぐ止められるようにする
const LIVE_SOURCES = new Set();
function trackSource(src) {
  if (RENDER_AC) return src; // WAV書き出し（オフライン）は対象外
  LIVE_SOURCES.add(src);
  src.onended = () => LIVE_SOURCES.delete(src);
  return src;
}
const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);
// ダウンロード用レンダリング中は OfflineAudioContext を使う（通常再生は AC）
let RENDER_AC = null, OUT_NODE = null;
function outNode(ac) { // 音割れ防止のコンプレッサー経由で出力する
  if (!OUT_NODE || OUT_NODE.context !== ac) {
    const comp = ac.createDynamicsCompressor(), g = ac.createGain();
    g.gain.value = 0.9; comp.connect(g); g.connect(ac.destination);
    OUT_NODE = comp;
  }
  return OUT_NODE;
}
// ノイズ波形は一度だけ作って使い回す。ドラムのたびに生成すると
// Androidでメモリ確保と乱数生成が重なり、音がぶつぶつ途切れる原因になる。
const NOISE_BUFFERS = new WeakMap();
function noiseBuffer(ac) {
  let buf = NOISE_BUFFERS.get(ac);
  if (!buf) {
    const len = Math.floor(ac.sampleRate * 2);
    buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    NOISE_BUFFERS.set(ac, buf);
  }
  return buf;
}
function noiseSource(ac) {
  const src = ac.createBufferSource(); src.buffer = noiseBuffer(ac); src.loop = true;
  return trackSource(src);
}
// 使い回しバッファの途中から鳴らして、毎回同じノイズにならないようにする
const noiseOffset = () => Math.random() * 1.5;
function tone(midi, at, dur, timbre, vol = 0.22) {
  const ac = RENDER_AC || AC, f = midiHz(midi), out = ac.createGain();
  // Androidの通常再生だけ、倍音やLFOなどの重ねを減らして同時発音の負荷を下げる
  // （WAV書き出しはオフラインなので常にフル音質）
  const lite = IS_ANDROID && !RENDER_AC;
  out.connect(outNode(ac));
  const env = (peak, attack, decayTo = 0.001, sustain = null) => {
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + Math.max(0.003, attack));
    if (sustain != null) {
      g.gain.setTargetAtTime(sustain, at + attack, Math.max(0.03, dur / 4));
      g.gain.setValueAtTime(sustain, Math.max(at + attack, at + dur - 0.03));
      g.gain.linearRampToValueAtTime(0.0001, at + dur + 0.03);
    } else {
      g.gain.exponentialRampToValueAtTime(decayTo, at + dur);
    }
    g.connect(out); return g;
  };
  const osc = (type, freq, dest, detune = 0) => {
    const o = ac.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune;
    o.connect(dest); o.start(at); o.stop(at + dur + 0.1); return trackSource(o);
  };
  const filter = (type, freq, q = 0.7) => {
    const fl = ac.createBiquadFilter(); fl.type = type; fl.frequency.value = freq; fl.Q.value = q;
    fl.connect(out); return fl;
  };
  switch (timbre) {
    case 'strings': { // デチューンしたノコギリ波2本＋ゆっくりした立ち上がり
      const g = env(vol * 0.8, Math.min(0.12, dur * 0.35), 0.001, vol * 0.55);
      const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = Math.min(3600, f * 6);
      fl.connect(g); osc('sawtooth', f, fl, -7); osc('sawtooth', f, fl, 7); if (!lite) osc('sawtooth', f / 2, fl, 0);
      break; }
    case 'organ': { // 倍音を重ねた持続音
      const g = env(vol * 0.75, 0.015, 0.001, vol * 0.65);
      (lite ? [[1,1],[2,0.5]] : [[1,1],[2,0.5],[3,0.25],[4,0.15]]).forEach(([m,a]) => {
        const hg = ac.createGain(); hg.gain.value = a; hg.connect(g); osc('sine', f * m, hg);
      });
      break; }
    case 'epiano': { // エレピ：澄んだ基音＋ベルのような倍音、軽いトレモロ
      const g = env(vol, 0.005);
      osc('sine', f, g);
      const hg = ac.createGain(); hg.gain.setValueAtTime(vol * 0.35, at);
      hg.gain.exponentialRampToValueAtTime(0.001, at + Math.min(dur, 0.25)); hg.connect(out);
      osc('sine', f * 3.01, hg);
      if (!lite) {
        const lfo = trackSource(ac.createOscillator()), lg = ac.createGain();
        lfo.frequency.value = 4.5; lg.gain.value = vol * 0.08;
        lfo.connect(lg); lg.connect(g.gain); lfo.start(at); lfo.stop(at + dur + 0.1);
      }
      break; }
    case 'koto': { // 琴風：強い撥弦＋フィルターが閉じていく
      const g = env(vol * 1.1, 0.003);
      const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 2;
      fl.frequency.setValueAtTime(Math.min(6000, f * 10), at);
      fl.frequency.exponentialRampToValueAtTime(Math.max(400, f * 1.5), at + dur);
      fl.connect(g);
      const o = osc('sawtooth', f * 1.01, fl);
      o.frequency.exponentialRampToValueAtTime(f, at + 0.05);
      break; }
    case 'shaku': { // 尺八風：息のノイズ＋ビブラート
      const g = env(vol * 0.85, Math.min(0.09, dur * 0.3), 0.001, vol * 0.6);
      const o = osc('triangle', f, g);
      const vib = trackSource(ac.createOscillator()), vg = ac.createGain();
      vib.frequency.value = 5; vg.gain.setValueAtTime(0, at);
      vg.gain.linearRampToValueAtTime(f * 0.008, at + Math.min(dur, 0.35));
      vib.connect(vg); vg.connect(o.frequency); vib.start(at); vib.stop(at + dur + 0.1);
      if (!lite) {
        const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f * 2; bp.Q.value = 1.2;
        const ng = ac.createGain(); ng.gain.value = vol * 0.12;
        const ns = noiseSource(ac); ns.connect(bp); bp.connect(ng); ng.connect(out);
        ns.start(at, noiseOffset()); ns.stop(at + dur + 0.1);
      }
      break; }
    case 'sub': { // 808系サブベース：音程が落ちて長く伸びるサイン波
      const g = env(vol * 1.5, 0.004);
      const o = osc('sine', f, g);
      o.frequency.setValueAtTime(f * 1.6, at);
      o.frequency.exponentialRampToValueAtTime(f, at + 0.09);
      if (!lite) {
        const hg = ac.createGain(); hg.gain.setValueAtTime(vol * 0.25, at);
        hg.gain.exponentialRampToValueAtTime(0.001, at + 0.05); hg.connect(out);
        osc('triangle', f * 2, hg);
      }
      break; }
    case 'wood': case 'woodbass': { // ウッドベース：指で弾く丸い低音＋胴の鳴り。アタック後すっと減衰する
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(vol * 1.35, at + 0.004);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, vol * 0.22), at + Math.min(dur * 0.7, 0.35));
      g.gain.exponentialRampToValueAtTime(0.001, at + dur + 0.05);
      g.connect(out);
      const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 1;
      fl.frequency.setValueAtTime(Math.min(2400, Math.max(700, f * 12)), at);
      fl.frequency.exponentialRampToValueAtTime(Math.max(300, f * 3), at + Math.min(dur, 0.3));
      fl.connect(g);
      const o = osc('triangle', f * 1.01, fl); // 弾いた直後だけわずかに高く、すぐ音程に落ち着く
      o.frequency.exponentialRampToValueAtTime(f, at + 0.04);
      osc('sine', f, fl); // 基音の太さ
      if (!lite) {
        // 胴の鳴りとして2倍音を短く足し、指が弦に触れる音を薄く添える（Android通常再生では省略）
        const hg = ac.createGain(); hg.gain.setValueAtTime(0.35, at);
        hg.gain.exponentialRampToValueAtTime(0.001, at + Math.min(dur, 0.18)); hg.connect(fl);
        osc('sine', f * 2, hg);
        const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.8;
        const ng = ac.createGain(); ng.gain.setValueAtTime(vol * 0.18, at);
        ng.gain.exponentialRampToValueAtTime(0.001, at + 0.025);
        bp.connect(ng); ng.connect(out);
        const ns = noiseSource(ac); ns.connect(bp); ns.start(at, noiseOffset()); ns.stop(at + 0.04);
      }
      break; }
    case 'slap': { // スラップベース風：鋭いアタック＋フィルターの開閉
      const g = env(vol * 1.2, 0.003);
      const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 4;
      fl.frequency.setValueAtTime(3200, at);
      fl.frequency.exponentialRampToValueAtTime(500, at + Math.min(dur, 0.18));
      fl.connect(g); osc('sawtooth', f, fl);
      if (!lite) {
        const ng = ac.createGain(); ng.gain.setValueAtTime(vol * 0.4, at);
        ng.gain.exponentialRampToValueAtTime(0.001, at + 0.03); ng.connect(out);
        const ns = noiseSource(ac); ns.connect(ng); ns.start(at, noiseOffset()); ns.stop(at + 0.05);
      }
      break; }
    case 'pulse': { // 8bit矩形波（細いパルス波）：倍音を足して矩形らしく
      const g = env(vol * 0.7, 0.003, 0.001, vol * 0.55);
      osc('square', f, g);
      if (!lite) { const hg = ac.createGain(); hg.gain.value = 0.35; hg.connect(g); osc('square', f * 2, hg); }
      break; }
    case 'tri8': { // 8bit三角波：ファミコンのベースのような丸くて太い三角波
      const g = env(vol * 1.15, 0.003, 0.001, vol * 0.95);
      osc('triangle', f, g);
      if (!lite) { const hg = ac.createGain(); hg.gain.value = 0.12; hg.connect(g); osc('sine', f * 2, hg); }
      break; }
    case 'noise': { // 8bitノイズ：音程に合わせたバンドパスノイズ
      const g = env(vol * 0.8, 0.003, 0.001, vol * 0.6);
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = Math.min(9000, Math.max(300, f * 2)); bp.Q.value = 1.5;
      bp.connect(g);
      const ns = noiseSource(ac); ns.connect(bp); ns.start(at, noiseOffset()); ns.stop(at + dur + 0.1);
      break; }
    default: { // piano / square（ピコピコ）/ sine（やわらか）/ saw（シンセ）
      const g = env(vol, 0.01);
      osc({ piano:'triangle', square:'square', sine:'sine', saw:'sawtooth' }[timbre] || 'triangle', f, g);
    }
  }
}
function drum(kind, at, kit = 'standard') {
  const ac = RENDER_AC || AC;
  const hit = (type, f0, f1, dur, vol) => {
    const o = trackSource(ac.createOscillator()), g = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    o.connect(g).connect(outNode(ac)); o.start(at); o.stop(at + dur + 0.05);
  };
  const noiseHit = (dur, vol, filterType, freq, q = 0.7) => {
    // 波形は使い回し、減衰はゲインのエンベロープで付ける（毎回の生成を避ける）
    const src = noiseSource(ac);
    const fl = ac.createBiquadFilter(); fl.type = filterType; fl.frequency.value = freq; fl.Q.value = q;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    src.connect(fl).connect(g).connect(outNode(ac));
    src.start(at, noiseOffset()); src.stop(at + dur + 0.05);
  };
  if (kit === 'electronic') { // 808/909風
    if (kind === 'kick') hit('sine', 190, 38, 0.42, 0.55);
    else if (kind === 'snare') { noiseHit(0.16, 0.32, 'bandpass', 1800, 0.8); hit('triangle', 210, 150, 0.09, 0.18); }
    else if (kind === 'tomHi') hit('sine', 240, 110, 0.28, 0.35);
    else if (kind === 'tomLo') hit('sine', 160, 70, 0.35, 0.4);
    else if (kind === 'crash') { noiseHit(1.0, 0.18, 'highpass', 7000); noiseHit(0.5, 0.1, 'bandpass', 9000, 0.7); }
    else noiseHit(0.05, 0.13, 'highpass', 8500); // hat
  } else if (kit === 'jazz') { // ブラシ風で柔らかく
    if (kind === 'kick') hit('sine', 110, 55, 0.14, 0.32);
    else if (kind === 'snare') noiseHit(0.28, 0.2, 'lowpass', 4200);
    else if (kind === 'tomHi') { hit('sine', 200, 130, 0.16, 0.22); noiseHit(0.05, 0.05, 'lowpass', 2500); }
    else if (kind === 'tomLo') { hit('sine', 140, 95, 0.18, 0.24); noiseHit(0.05, 0.05, 'lowpass', 1800); }
    else if (kind === 'crash') noiseHit(0.7, 0.1, 'highpass', 6500); // 柔らかいライド／クラッシュ風
    else noiseHit(0.09, 0.08, 'highpass', 6000); // hat
  } else if (kit === 'taiko') { // 和太鼓風：キック=ドン、スネア=カッ（縁）、ハット=締太鼓、タム=太鼓、クラッシュ=銅鑼風
    if (kind === 'kick') { hit('sine', 105, 52, 0.5, 0.6); noiseHit(0.06, 0.12, 'lowpass', 900); }
    else if (kind === 'snare') { noiseHit(0.045, 0.3, 'bandpass', 2600, 4); hit('square', 900, 700, 0.03, 0.06); }
    else if (kind === 'tomHi') { hit('sine', 300, 200, 0.18, 0.3); noiseHit(0.04, 0.08, 'lowpass', 1600); }
    else if (kind === 'tomLo') { hit('sine', 130, 65, 0.4, 0.5); noiseHit(0.05, 0.1, 'lowpass', 1000); }
    else if (kind === 'crash') { hit('triangle', 1200, 900, 0.5, 0.07); noiseHit(0.6, 0.14, 'bandpass', 6000, 0.8); }
    else { hit('sine', 420, 300, 0.12, 0.22); noiseHit(0.03, 0.1, 'highpass', 5000); } // hat
  } else { // standard（キック／スネア／ハットは従来どおり）
    if (kind === 'kick') hit('sine', 150, 45, 0.15, 0.5);
    else if (kind === 'snare') noiseHit(0.12, 0.35, 'highpass', 1200);
    else if (kind === 'tomHi') { hit('sine', 220, 140, 0.18, 0.35); noiseHit(0.04, 0.06, 'lowpass', 3000); }
    else if (kind === 'tomLo') { hit('sine', 150, 90, 0.22, 0.4); noiseHit(0.04, 0.06, 'lowpass', 2000); }
    else if (kind === 'crash') { noiseHit(0.9, 0.22, 'highpass', 5000); noiseHit(0.4, 0.1, 'bandpass', 8000, 0.7); }
    else noiseHit(0.04, 0.15, 'highpass', 7000); // hat
  }
}
// ガイドコードの構成音。全12音のメジャー／マイナーに対応する
// （キー選択で移調したコードも鳴らせるようにするため）。
const CHORD_TONES = (() => {
  const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const tones = {};
  names.forEach((name, i) => {
    tones[name] = [60 + i, 64 + i, 67 + i];
    tones[name + 'm'] = [60 + i, 63 + i, 67 + i];
  });
  // 旧フラット表記（既存曲のガイドコード用）
  tones['Db'] = tones['C#']; tones['Eb'] = tones['D#']; tones['Gb'] = tones['F#'];
  tones['Ab'] = tones['G#']; tones['Bb'] = tones['A#'];
  tones['Dbm'] = tones['C#m']; tones['Ebm'] = tones['D#m']; tones['Gbm'] = tones['F#m'];
  tones['Abm'] = tones['G#m']; tones['Bbm'] = tones['A#m'];
  return tones;
})();
function playChord(chord, at, dur) { (CHORD_TONES[chord] || CHORD_TONES.C).forEach(m => tone(m - 12, at, dur, 'piano', 0.10)); }

// 再生エンジン：sections=[{bars,chords,notes}]
// opts={guide,metronome,loop,onStep,onEnd,startSectionIndex,endSectionIndex,
//       startStep,loopStartStep,loopEndStep,getSections}
// getSections を渡すと、再生中でも最新のセクション（音符）を読み直す。
// 作曲画面のループ再生で、打ち込んだ音符が次の小節／次のループから鳴るようにするため。
// guide / metronome は真偽値のほか、毎回評価する関数でもよい。
// startSectionIndex を指定すると、そのセクションの頭から再生する。
// endSectionIndex（排他的）を指定すると、そのセクションの手前で止める
// （「このセクションだけ聞く」用）。
// startStep（全体を通したステップ番号）を指定すると、そこから再生を始める
// （作曲画面でループ再生中に小節ボタンを押し、その小節の頭へ飛ぶ用）。
// ループの戻り先は loopStartStep で別に指定でき、省略時は開始位置に戻る。
// 飛んだ先から始めても、ループ自体は先頭へ戻して続けたいときに使う。
// loopEndStep（排他的）を指定すると、その手前で loopStartStep へ戻る
// （作曲画面で「この小節だけループ」するときに使う）。
let playTimer = null;
let playToken = 0;
function stopPlay() {
  playToken++; // 予約済みの onStep / onEnd が停止後に画面を書き換えないようにする
  if (playTimer) { clearInterval(playTimer); playTimer = null; }
  // 先読みで予約済みの音も止める（先読みを長くしても停止が遅れないように）
  LIVE_SOURCES.forEach(src => { try { src.stop(); } catch (e) {} try { src.disconnect(); } catch (e) {} });
  LIVE_SOURCES.clear();
  document.querySelectorAll('.playing').forEach(e => e.classList.remove('playing'));
  if (typeof window.clearPlaybackUi === 'function') window.clearPlaybackUi();
}
function playSections(sections, bpm, opts = {}) {
  audio(); stopPlay();
  const token = playToken;
  const liveSections = () => {
    if (typeof opts.getSections !== 'function') return sections;
    try { return opts.getSections() || sections; } catch (e) { return sections; }
  };
  sections = liveSections();
  const stepDur = 60 / bpm / 2; // 8分音符
  const offsets = []; let acc = 0;
  sections.forEach(s => { offsets.push(acc); acc += s.bars * 8; });
  const totalSteps = acc;
  if (!totalSteps) return;
  const clampSection = v => Math.max(0, Math.min(sections.length, Number.isInteger(v) ? v : 0));
  const startSection = clampSection(opts.startSectionIndex || 0);
  const endSection = opts.endSectionIndex == null ? sections.length
    : Math.max(startSection, clampSection(opts.endSectionIndex));
  const rangeStart = startSection < sections.length ? offsets[startSection] : totalSteps;
  const endStep = endSection < sections.length ? offsets[endSection] : totalSteps;
  if (rangeStart >= endStep) return;
  const clampStep = (v, fallback) => Number.isInteger(v)
    ? Math.max(rangeStart, Math.min(endStep - 1, v)) : fallback;
  const startStep = clampStep(opts.startStep, rangeStart);
  const loopStartStep = clampStep(opts.loopStartStep, startStep);
  const loopEndStep = opts.loop && Number.isInteger(opts.loopEndStep)
    ? Math.max(loopStartStep + 1, Math.min(endStep, opts.loopEndStep)) : endStep;
  // 音符をステップごとに振り分ける。getSections がある場合（作曲画面のループ再生）は
  // 予約のたびに最新の音符で作り直し、打ち込んだ音が次の小節／次のループから鳴るようにする。
  // 既に予約済みの音はそのままなので、二重に鳴ることはない。
  let byStep = new Map();
  let currentSections = sections;
  const rebuildByStep = () => {
    currentSections = liveSections();
    const map = new Map();
    const bucket = g => { let b = map.get(g); if (!b) { b = { melody: [], bass: [], drums: [] }; map.set(g, b); } return b; };
    currentSections.forEach((sec, si) => {
      if (si >= offsets.length) return;
      const notes = sec.notes || {};
      (notes.melody || []).forEach(n => bucket(offsets[si] + n.step).melody.push([n, notes.timbre]));
      (notes.bass || []).forEach(n => bucket(offsets[si] + n.step).bass.push(n));
      (notes.drums || []).forEach(n => bucket(offsets[si] + n.step).drums.push(n));
    });
    byStep = map;
  };
  rebuildByStep();
  // Androidは画面描画などでメインスレッドが止まりやすいので、先読みを長めに取る
  const lookahead = IS_ANDROID ? 0.35 : 0.2;
  let step = startStep, ended = false, nextAt = AC.currentTime + (IS_ANDROID ? 0.12 : 0.06);
  const tick = () => {
    if (typeof opts.getSections === 'function') rebuildByStep();
    while (nextAt < AC.currentTime + lookahead) {
      if (step >= (opts.loop ? loopEndStep : endStep)) {
        if (opts.loop) { step = loopStartStep; }
        else {
          if (ended) return;
          ended = true;
          // 最後の音が鳴り終わる頃に終了通知する（予約済みの音は止めない）
          clearInterval(playTimer); playTimer = null;
          const delay = Math.max(0, (nextAt - AC.currentTime) * 1000);
          if (opts.onEnd) setTimeout(() => { if (token === playToken) opts.onEnd(); }, delay);
          return;
        }
      }
      let si = 0;
      while (si < sections.length - 1 && step >= offsets[si] + sections[si].bars * 8) si++;
      const local = step - offsets[si], sec = currentSections[si] || sections[si];
      const b = byStep.get(step);
      if (b) {
        b.melody.forEach(([n, secTimbre]) => tone(n.pitch, nextAt, stepDur * (n.len || 1) * 0.95, n.timbre || secTimbre || 'piano', typeof n.vol === 'number' ? n.vol : 0.22));
        b.bass.forEach(n => tone(n.pitch, nextAt, stepDur * (n.len || 1) * 0.95, n.timbre || 'sine', typeof n.vol === 'number' ? n.vol : 0.3));
        b.drums.forEach(n => drum(n.type, nextAt, n.kit || 'standard'));
      }
      const guideOn = typeof opts.guide === 'function' ? opts.guide() : opts.guide;
      const metroOn = typeof opts.metronome === 'function' ? opts.metronome() : opts.metronome;
      if (guideOn && local % 8 === 0) playChord(sec.chords[local / 8], nextAt, stepDur * 8);
      if (metroOn && local % 2 === 0) tone(local % 8 === 0 ? 88 : 84, nextAt, 0.05, 'sine', 0.08);
      if (opts.onStep) {
        const cur = step, delay = Math.max(0, (nextAt - AC.currentTime) * 1000);
        setTimeout(() => { if (token === playToken) opts.onStep(cur, si, local); }, delay);
      }
      step++; nextAt += stepDur;
    }
  };
  tick(); // 最初の分はすぐ予約する
  if (!ended) playTimer = setInterval(tick, IS_ANDROID ? 50 : 40);
}
