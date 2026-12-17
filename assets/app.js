// 게임 월드 — 방사형 게임 허브 + 사용자 프로필 + 미니게임. 데이터는 Worker+KV 동기화(읽기 공개·쓰기 토큰).

const API_BASE   = 'https://game-world-api.junyoung-cha83.workers.dev';  // 배포 후 확정
const STORAGE_KEY = 'game-world-state-v1';
const TOKEN_KEY   = 'game-world-edit-token';
const CURUSER_KEY = 'game-world-current-user';
const REPAIR_KEY  = 'game-world-repaired-v1';  // 부풀려진 기록 1회 정정 여부(기기별)
// 화면 우상단에 표시되는 버전. index.html 이 이 파일을 부를 때 붙인 ?v= 을 그대로 읽는다 —
// 손으로 적어 두면 배포 때 올리는 걸 잊어 '표시된 버전 ≠ 실제 돌아가는 파일' 이 되기 때문이다.
const BUILD = (() => {
  try { const v = new URL(document.currentScript.src).searchParams.get('v'); if (v) return 'b' + v; } catch {}
  return 'b?';
})();
const DELETE_PW = '0000';   // 사용자 삭제 확인 비밀번호(기본값)

function DEFAULT_STATE() { return { version: 1, users: [], scores: {} }; }
let state = DEFAULT_STATE();

// ── 유틸 ──────────────────────────────────────────────
function uid() { return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function escapeHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
function setSync(t) { const el = document.getElementById('syncStatus'); if (el) el.textContent = t || ''; }

// ── 상태 저장/동기화 ──────────────────────────────────
function loadLocal() { try { const r = localStorage.getItem(STORAGE_KEY); if (r) { const p = JSON.parse(r); if (p && Array.isArray(p.users)) return p; } } catch {} return null; }
function saveLocalRaw() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {} }
function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
function migrate(s) {
  s.version = s.version || 1;
  if (!Array.isArray(s.users)) s.users = [];
  if (!s.scores || typeof s.scores !== 'object') s.scores = {};
  for (const u of s.users) { u.id = u.id || uid(); u.name = String(u.name || ''); u.photo = typeof u.photo === 'string' ? u.photo : ''; u.created_at = u.created_at || new Date().toISOString(); }
  // 야구 배팅 제거 정리 — 남아있는 배팅 기록·가상 포인트 삭제(다시 살아나지 않도록)
  if (s.wallets) delete s.wallets;
  for (const k in s.scores) { if (s.scores[k]) { delete s.scores[k].betbaseball; delete s.scores[k].kbo; } }   // kbo: 2026-12 프로야구 새 판으로 바뀌며 옛 기록 리셋(새 기록은 kbo2)
  return s;
}
async function fetchFromServer() {
  if (!API_BASE) return null;
  try { const r = await fetch(`${API_BASE}/api/data`, { cache: 'no-store' }); if (r.ok) { const j = await r.json(); if (j && Array.isArray(j.users)) return j; } } catch {}
  return null;
}
let _pushTimer = null;
function save() { saveLocalRaw(); clearTimeout(_pushTimer); _pushTimer = setTimeout(pushToServer, 600); }
async function pushToServer() {
  if (!API_BASE) return;
  const token = getToken();
  if (!token) { setSync('동기화 꺼짐'); return; }
  setSync('동기화 중…');
  try {
    const r = await fetch(`${API_BASE}/api/data`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Edit-Token': token }, body: JSON.stringify(state) });
    setSync(r.ok ? '✓ 동기화됨' : (r.status === 401 ? '비번 오류' : '동기화 실패'));
  } catch { setSync('오프라인'); }
}
// 로컬 우선으로 사용자/점수 병합 — 빈 원격이 로컬을 덮어쓰지 않게 함
function normName(s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
// 같은 게임 통계 병합 — 카운터는 max (멱등: 같은 데이터를 여러 번 병합해도 커지지 않음)
function mergeStat(a, b, gid) {
  if (!a) return b ? { ...b } : b; if (!b) return { ...a };
  // 단계별 기록 키(sudoku_3·gp_easy 등)는 GAMES 에 없으므로 기록판 목록에서도 찾는다 — 못 찾으면 순위·시간이 '높을수록 좋음'으로 잘못 합쳐짐
  const dir = (GAMES.find(x => x.id === gid) || (typeof boardGames === 'function' && boardGames().find(x => x.id === gid)) || {}).best || 'high';
  const out = { plays: Math.max(a.plays||0, b.plays||0), wins: Math.max(a.wins||0, b.wins||0),
    losses: Math.max(a.losses||0, b.losses||0), draws: Math.max(a.draws||0, b.draws||0), best: null };
  const bs = [a.best, b.best].filter(v => v != null);
  if (bs.length) out.best = dir === 'high' ? Math.max(...bs) : Math.min(...bs);
  const ls = [a.lap, b.lap].filter(v => v != null);          // 그랑프리 최고 랩(작을수록 좋음)
  if (ls.length) out.lap = Math.min(...ls);
  const ms = [a.moves, b.moves].filter(v => v != null);      // 슬라이딩퍼즐 최소 이동 수
  if (ms.length) out.moves = Math.min(...ms);
  if (a.lv != null || b.lv != null) {                       // 화투 레벨·연승·연패 — 판을 더 많이 한 쪽(최신 기기) 값을 따른다
    const src = (a.lv != null && (b.lv == null || (a.plays || 0) >= (b.plays || 0))) ? a : b;
    out.lv = src.lv; out.ws = src.ws || 0; out.lz = src.lz || 0;
  }
  if (Array.isArray(a.stars) || Array.isArray(b.stars)) {   // 낱말퍼즐 단계별 별 — 칸마다 큰 값, 최고 기록은 별 합계
    const sa = a.stars || [], sb = b.stars || [];
    out.stars = Array.from({ length: Math.max(sa.length, sb.length) }, (_, i) => Math.max(sa[i] || 0, sb[i] || 0));
    out.best = Math.max(out.best || 0, out.stars.reduce((t, x) => t + x, 0));
  }
  return out;
}
// 로컬·원격 상태를 '이름' 기준으로 정규화 병합 → { state, remap(oldId→canonId) }.
//  · 같은 이름은 대표 사용자 하나로 합침(대표 id 는 원격 우선 → 기기 간 안정).
//  · 카운터: 이름이 '중복'(서로 다른 id 2개↑)이면 신뢰 가능한 원격 값으로 정정 → 로컬 폭주(수십만) 복구.
//    단일 id 면 max(로컬,원격) — 멱등이라 재동기화로 값이 불어나지 않음.
function reconcile(local, remote) {
  local = local || {}; remote = remote || {};
  const ls = local.scores || {}, rs = remote.scores || {};
  const groups = {};   // 키(정규화 이름) → { localIds, remoteIds, user }
  const touch = (u, from) => {
    const key = normName(u.name) || ('__id__' + u.id);   // 이름 없으면 개별 보존
    const g = groups[key] || (groups[key] = { localIds: [], remoteIds: [], user: null });
    (from === 'remote' ? g.remoteIds : g.localIds).push(u.id);
    if (from === 'remote' || !g.user) g.user = u;         // 원격 프로필(사진 등) 우선
  };
  for (const u of (local.users || [])) touch(u, 'local');
  for (const u of (remote.users || [])) touch(u, 'remote');

  const users = [], scores = {}, remap = {};
  for (const key of Object.keys(groups)) {
    const g = groups[key];
    const canon = g.remoteIds[0] || g.localIds[0];
    users.push({ ...g.user, id: canon });
    for (const id of g.localIds.concat(g.remoteIds)) remap[id] = canon;
    const distinct = new Set([...g.localIds, ...g.remoteIds]);
    const isDup = distinct.size > 1;                      // 같은 이름에 서로 다른 id 가 여러 개
    const remoteScore = g.remoteIds[0] ? (rs[g.remoteIds[0]] || {}) : {};
    const localMax = {};
    for (const id of g.localIds) { const sc = ls[id] || {};
      for (const gid of Object.keys(sc)) localMax[gid] = mergeStat(localMax[gid], sc[gid], gid); }
    const out = {};
    for (const gid of new Set([...Object.keys(remoteScore), ...Object.keys(localMax)])) {
      if (gid === 'betbaseball' || gid === 'kbo') continue;                        // 야구 배팅·옛 프로야구 기록은 병합에서 제외(제거)
      if (isDup) out[gid] = normStat({ ...(remoteScore[gid] || localMax[gid]) });  // 중복 → 원격 우선(정정)
      else out[gid] = mergeStat(localMax[gid], remoteScore[gid], gid);             // 단일 → max(멱등)
    }
    scores[canon] = out;
  }
  return { state: { version: 1, users, scores }, remap };
}
function idsCollapsed(remap) { return Object.keys(remap).some(k => remap[k] !== k); }

// 부풀려진 로컬 기록 1회 정정: 서버(진실)와 같은 이름 사용자의 게임 중,
//  로컬 판수가 서버보다 '명백히' 큰 경우(부풀림)만 서버 실제값으로 리셋/재산출.
//  기기별 1회만 실행(REPAIR_KEY). 정상 로컬-우세(소량 미동기화)는 건드리지 않음.
function repairOnce(remote) {
  if (!remote || localStorage.getItem(REPAIR_KEY) === '1') return false;
  const rByName = {};
  for (const u of (remote.users || [])) rByName[normName(u.name)] = u;
  const rs = remote.scores || {};
  let changed = false;
  for (const u of state.users) {
    const ru = rByName[normName(u.name)]; if (!ru) continue;
    const rsc = rs[ru.id] || {};
    const lsc = state.scores[u.id] = state.scores[u.id] || {};
    for (const gid of Object.keys(rsc)) {
      const rp = (rsc[gid] || {}).plays || 0, lp = (lsc[gid] || {}).plays || 0;
      if (lp > rp && lp > rp * 2 + 50) {   // 명백한 부풀림만 → 서버값으로 리셋
        lsc[gid] = normStat({ ...rsc[gid] });
        changed = true;
      }
    }
  }
  localStorage.setItem(REPAIR_KEY, '1');
  if (changed) { saveLocalRaw(); if (getToken()) pushToServer(); }
  return changed;
}

async function loadInitial() {
  const local = loadLocal();
  const remote = await fetchFromServer();
  if (local || remote) {
    const dd = reconcile(local ? migrate(local) : null, remote ? migrate(remote) : null);
    state = migrate(dd.state);
    const cur = localStorage.getItem(CURUSER_KEY);
    if (cur && dd.remap[cur] && dd.remap[cur] !== cur) setCurrentUser(dd.remap[cur]);   // 현재 사용자 재매핑
    repairOnce(remote);                                   // 부풀려진 로컬 기록 1회 정정
    saveLocalRaw();
    // 중복 id 가 대표로 접혔으면 서버에도 반영 → 서버에서 중복 id 제거(재발 방지)
    if (remote && getToken() && idsCollapsed(dd.remap)) pushToServer();
    setSync(remote ? '✓ 동기화됨' : (getToken() ? '오프라인(로컬)' : ''));
  } else {
    state = DEFAULT_STATE(); setSync('');
  }
}
// 앱을 다시 볼 때(포그라운드 복귀)마다 서버 최신본을 받아와 병합 → 다른 기기 기록 자동 반영.
// (기존엔 앱 콜드스타트에서만 pull → PWA 가 메모리에서 복귀하면 갱신 안 되던 문제)
let _resyncing = false;
async function resyncFromServer() {
  if (_resyncing || !API_BASE || document.hidden) return;
  _resyncing = true;
  try {
    const remote = await fetchFromServer();
    if (remote) {
      const dd = reconcile(state, migrate(remote));   // 이름 기준 정규화 병합(멱등 + 중복 정정)
      state = migrate(dd.state);
      const cur = localStorage.getItem(CURUSER_KEY);
      if (cur && dd.remap[cur] && dd.remap[cur] !== cur) setCurrentUser(dd.remap[cur]);
      repairOnce(remote);                                          // 부풀려진 로컬 기록 1회 정정
      saveLocalRaw();
      if (getToken() && idsCollapsed(dd.remap)) pushToServer();   // 중복 접힘 → 서버 정규화
      if (currentView === 'records') renderBoard();
      else if (currentView === 'hub') renderHub();
      else if (currentView === 'profile') renderProfile();
      setSync('✓ 동기화됨');
    }
  } catch {}
  _resyncing = false;
}

// ── 사용자 ────────────────────────────────────────────
function getCurrentUser() { const id = localStorage.getItem(CURUSER_KEY); return state.users.find(u => u.id === id) || null; }
function setCurrentUser(id) { localStorage.setItem(CURUSER_KEY, id); }
function deleteUser(id) {
  state.users = state.users.filter(u => u.id !== id);
  if (state.scores[id]) delete state.scores[id];
  if (localStorage.getItem(CURUSER_KEY) === id) localStorage.removeItem(CURUSER_KEY);
  save();
}
function avatarInner(u) {
  if (u && u.photo) return `<img src="${u.photo}" alt="" />`;
  const ini = u ? (u.name || '?').trim().charAt(0) : '＋';
  return `<span class="ini">${escapeHtml(ini || '?')}</span>`;
}
function setAvatar(imgId, fbId, u) {
  const img = document.getElementById(imgId), fb = document.getElementById(fbId);
  if (u && u.photo) { img.src = u.photo; img.style.display = ''; fb.style.display = 'none'; }
  else { img.removeAttribute('src'); img.style.display = 'none'; fb.style.display = ''; fb.textContent = u ? (u.name || '?').trim().charAt(0) || '?' : '＋'; }
}
// 사진 파일 → 정사각 리사이즈 → base64(jpeg)
function resizePhoto(file, size = 256) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = size;
      const ctx = c.getContext('2d'); const s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(); };
    img.src = url;
  });
}

// ── 점수 ──────────────────────────────────────────────
// 사용자(이름)별 게임 누적 통계: { plays, wins, losses, draws, best }
function getStat(gid, u) { u = u || getCurrentUser(); if (!u) return null; const s = state.scores[u.id] && state.scores[u.id][gid]; return s || null; }
function normStat(s) { s = (s && typeof s === 'object') ? s : {}; for (const k of ['plays','wins','losses','draws']) s[k] = s[k] || 0; if (s.best === undefined) s.best = null; return s; }
function recordStat(gid, opt) {
  opt = opt || {};
  const u = getCurrentUser(); if (!u) return;
  state.scores[u.id] = state.scores[u.id] || {};
  const s = state.scores[u.id][gid] = normStat(state.scores[u.id][gid]);
  s.plays++;
  if (opt.result === 'win') s.wins++; else if (opt.result === 'loss') s.losses++; else if (opt.result === 'draw') s.draws++;
  if (opt.best != null) { const dir = (GAMES.find(x => x.id === gid) || boardGames().find(x => x.id === gid) || {}).best || 'high';
    if (s.best == null || (dir === 'high' ? opt.best > s.best : opt.best < s.best)) s.best = opt.best; }
  save(); refreshStat(gid);
}
function refreshStat(gid) { const el = document.getElementById('gameBest'); if (el) { const g = GAMES.find(x => x.id === gid); if (g) el.textContent = g.fmtStat(getStat(gid)); } }

// ── 레트로 배경음악 (WebAudio 합성) ────────────────────
// 음원 파일 없이 사각파(리드)·삼각파(베이스)·노이즈(하이햇)로 8비트풍 곡을 실시간 연주한다.
// 스케줄러는 lookahead 방식 — 25ms 마다 0.2초 앞의 음을 미리 예약하므로
// 각 게임의 requestAnimationFrame 루프에 박자가 밀리지 않는다.
const BGM_KEY = 'game-world-bgm';
const BGM_LOOKAHEAD = 0.2, BGM_TICK = 25;

// 음이름 → 주파수. '-' 는 빈 박(쉼표). c4 = 가온다 = MIDI 60
const NOTE_SEMI = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
function noteHz(n) {
  const m = /^([a-g])(#?)(\d)$/.exec(n || ''); if (!m) return 0;
  const semi = NOTE_SEMI[m[1]] + (m[2] ? 1 : 0) + (+m[3] + 1) * 12;
  return 440 * Math.pow(2, (semi - 69) / 12);
}

// 곡 — lead/bass 는 8분음표 한 칸씩. hat 은 '몇 칸마다 하이햇'(0이면 없음)
const BGM_SONGS = {
  calm: { tempo: 92, hat: 0,      // 보드게임 — 생각할 때 방해되지 않게 잔잔히
    lead: 'a4 - c5 - e5 - d5 - c5 - b4 - a4 - - - g4 - b4 - d5 - c5 - b4 - a4 - g4 - - -',
    bass: 'a2 - - - a2 - - - e2 - - - e2 - - - g2 - - - g2 - - - e2 - - - e2 - - -' },
  march: { tempo: 138, hat: 2,    // 스포츠 — 경쾌한 행진곡
    lead: 'c5 - e5 - g5 - e5 - f5 - a5 - g5 - - - e5 - c5 - d5 - e5 - c5 - g4 - c5 - - -',
    bass: 'c3 - g2 - c3 - g2 - f2 - c3 - g2 - g2 - c3 - g2 - c3 - g2 - g2 - g2 - c3 - - -' },
  chip: { tempo: 150, hat: 4,     // 레트로 — 정통 8비트 아르페지오
    lead: 'e5 b4 e5 g5 a5 g5 e5 b4 d5 a4 d5 f5 a5 f5 d5 a4 c5 g4 c5 e5 g5 e5 c5 g4 b4 f#4 b4 d5 f#5 d5 b4 f#4',
    bass: 'e2 - - - e2 - - - d2 - - - d2 - - - c2 - - - c2 - - - b1 - - - b1 - - -' },
  bright: { tempo: 118, hat: 4,   // 퀴즈·자유 — 밝고 가벼운 곡
    lead: 'g4 - b4 - d5 - b4 - c5 - e5 - d5 - - - a4 - c5 - e5 - c5 - d5 - b4 - g4 - - -',
    bass: 'g2 - - - d3 - - - c3 - - - g2 - - - a2 - - - e3 - - - d3 - - - g2 - - -' },
};
for (const s of Object.values(BGM_SONGS)) { s.lead = s.lead.split(' '); s.bass = s.bass.split(' '); }

// 박자를 세면 반칙이 되는 게임 — 10초 맞추기는 비트에 맞춰 세면 게임이 성립하지 않는다
const BGM_SKIP = { timer10: 1, sudoku: 1 };   // 집중하는 게임은 음악 없이

const bgm = { ctx: null, master: null, noise: null, song: null, key: null, step: 0, next: 0, timer: null };
const bgmEnabled = () => localStorage.getItem(BGM_KEY) === 'on';

function bgmInit() {
  if (bgm.ctx) return true;
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
  try { bgm.ctx = new AC(); } catch { return false; }
  bgm.master = bgm.ctx.createGain();
  bgm.master.gain.value = 0.12;            // 배경음이지 주인공이 아니다
  bgm.master.connect(bgm.ctx.destination);
  sfx.master = bgm.ctx.createGain();       // 효과음은 배경음악과 따로 — 배경음악이 꺼져 있어도 들려야 한다
  sfx.master.gain.value = 0.9;
  sfx.master.connect(bgm.ctx.destination);
  const len = Math.floor(bgm.ctx.sampleRate * 0.1);
  bgm.noise = bgm.ctx.createBuffer(1, len, bgm.ctx.sampleRate);
  const d = bgm.noise.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return true;
}
function bgmTone(t, hz, dur, type, vol) {
  if (!hz) return;
  const o = bgm.ctx.createOscillator(), g = bgm.ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(hz, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.008);            // 짧은 어택
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);      // 자연스러운 디케이
  o.connect(g).connect(bgm.master);
  o.start(t); o.stop(t + dur + 0.02);
}
function bgmHat(t) {
  const src = bgm.ctx.createBufferSource(); src.buffer = bgm.noise;
  const f = bgm.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 6000;
  const g = bgm.ctx.createGain();
  g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  src.connect(f).connect(g).connect(bgm.master);
  src.start(t); src.stop(t + 0.06);
}
function bgmSchedule() {
  const s = bgm.song; if (!s) return;
  const spb = 30 / s.tempo;                                  // 8분음표 한 칸 길이(초)
  while (bgm.next < bgm.ctx.currentTime + BGM_LOOKAHEAD) {
    const t = bgm.next, i = bgm.step % s.lead.length;
    bgmTone(t, noteHz(s.lead[i]), spb * 1.6, 'square', 0.16);
    bgmTone(t, noteHz(s.bass[i % s.bass.length]), spb * 1.8, 'triangle', 0.22);
    if (s.hat && i % s.hat === 0) bgmHat(t);
    bgm.step++; bgm.next += spb;
  }
}
// 게임 → 곡. HUB_CATEGORIES 의 분류를 그대로 쓴다(게임별 데이터 추가 불필요)
function bgmForGame(id) {
  if (!id || BGM_SKIP[id]) return null;
  const cat = HUB_CATEGORIES.find(c => c.ids.includes(id));
  return (cat && cat.bgm) || 'chip';
}
function bgmPlay(key) {
  if (!key || !bgmEnabled() || !bgmInit()) return;
  bgm.master.gain.value = 0.12;                              // bgmStop 이 내려둔 음량 되돌리기
  if (bgm.key === key) { bgm.ctx.resume().catch(() => {}); return; }   // 같은 곡이면 이어서
  bgmStop();
  bgm.key = key; bgm.song = BGM_SONGS[key] || BGM_SONGS.chip; bgm.step = 0;
  // resume() 은 비동기 — 재개된 뒤의 시각을 기준으로 첫 음을 잡아야 박자가 안 밀린다
  bgm.ctx.resume().then(() => {
    if (bgm.key !== key) return;                             // 그새 다른 곡으로 바뀜
    bgm.next = bgm.ctx.currentTime + 0.1;
    clearInterval(bgm.timer);
    bgm.timer = setInterval(bgmSchedule, BGM_TICK);
  }).catch(() => {});
}
// suspend 까지 해야 미리 예약된 0.2초치 음이 남아 울리지 않는다
function bgmStop() {
  clearInterval(bgm.timer); bgm.timer = null; bgm.song = null; bgm.key = null;
  if (bgm.master) bgm.master.gain.value = 0;   // 효과음이 ctx 를 다시 깨울 수 있으니 예약된 음이 나중에 울리지 않게 음량부터 0
  if (bgm.ctx) bgm.ctx.suspend().catch(() => {});
}
function bgmSyncBtn() {
  const b = document.getElementById('bgmBtn'); if (!b) return;
  const on = bgmEnabled();
  b.textContent = on ? '🔊' : '🔇';
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = on ? '배경음악 끄기' : '배경음악 켜기';
}
// 토글 탭이 곧 '사용자 제스처' — iOS 는 이 안에서만 AudioContext 를 열 수 있다
function bgmToggle() {
  const on = !bgmEnabled();
  localStorage.setItem(BGM_KEY, on ? 'on' : 'off');
  bgmSyncBtn();
  if (on) bgmPlay(bgmForGame(currentGameId)); else bgmStop();
}

// ── 효과음 (WebAudio 합성) ─────────────────────────────
// 음원 파일 없이 만든다: 아주 짧은 노이즈 버스트(어택) + 빠르게 사그라드는 고음 배음(몸통) = 당구공 '딱!'.
// AudioContext 는 배경음악과 공유한다(모바일 브라우저는 컨텍스트 개수 제한이 있다). 음량 버스만 따로 둔다.
const SFX_KEY = 'game-world-sfx';
const sfx = { master: null, last: 0, lastC: 0 };   // last=공 충돌 · lastC=쿠션 (서로 막지 않게 따로)
// 충돌 한 번마다 불리는 자리라 localStorage 는 처음 한 번만 읽고 캐시한다
let sfxOn = null;
const sfxEnabled = () => (sfxOn === null ? (sfxOn = localStorage.getItem(SFX_KEY) !== 'off') : sfxOn);   // 기본 켜짐
function sfxSet(on) { sfxOn = !!on; localStorage.setItem(SFX_KEY, on ? 'on' : 'off'); }
// 소리 낼 준비가 된 ctx. 배경음악이 꺼져 있으면 ctx 가 suspend 상태라 깨워야 한다
function sfxCtx() {
  if (!sfxEnabled() || !bgmInit()) return null;
  if (bgm.ctx.state === 'suspended') bgm.ctx.resume().catch(() => {});
  return bgm.ctx;
}
// 공끼리 부딪히는 '딱!' — s(0~1) 는 부딪힌 세기. 세게 맞을수록 크고 높고 단단하다
function sfxBallHit(s) {
  const c = sfxCtx(); if (!c) return;
  const t = c.currentTime;
  if (t - sfx.last < 0.02) return;        // 한 프레임에 여러 번 부딪혀도(브레이크샷) 소리는 하나만 — 겹치면 지저분하다
  sfx.last = t;
  s = Math.max(0.05, Math.min(1, s));
  const vol = 0.12 + 0.5 * s;
  const src = c.createBufferSource(); src.buffer = bgm.noise;          // 어택: 밴드패스로 깎은 짧은 노이즈
  const bp = c.createBiquadFilter(); bp.type = 'bandpass';
  bp.frequency.value = 2400 + 2800 * s; bp.Q.value = 1.1;
  const ng = c.createGain();
  ng.gain.setValueAtTime(vol, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
  src.connect(bp).connect(ng).connect(sfx.master);
  src.start(t); src.stop(t + 0.05);
  const base = 1500 + 1000 * s;                                        // 몸통: 기음+배음이 살짝 내려가며 0.05초 안에 사라진다
  for (const [mul, v, dur] of [[1, 0.45, 0.055], [2.6, 0.22, 0.03]]) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(base * mul, t);
    o.frequency.exponentialRampToValueAtTime(base * mul * 0.7, t + dur);
    g.gain.setValueAtTime(vol * v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(sfx.master); o.start(t); o.stop(t + dur + 0.02);
  }
}
// 쿠션 '툭' — 천에 눌린 둔한 소리라 고음을 걷어낸다
function sfxCushion(s) {
  const c = sfxCtx(); if (!c) return;
  const t = c.currentTime;
  if (t - sfx.lastC < 0.02) return;
  sfx.lastC = t;
  s = Math.max(0.05, Math.min(1, s));
  const vol = 0.06 + 0.22 * s;
  const src = c.createBufferSource(); src.buffer = bgm.noise;
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700 + 500 * s;
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  src.connect(lp).connect(g).connect(sfx.master);
  src.start(t); src.stop(t + 0.08);
  const o = c.createOscillator(), og = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(180, t); o.frequency.exponentialRampToValueAtTime(110, t + 0.07);
  og.gain.setValueAtTime(vol * 0.8, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  o.connect(og).connect(sfx.master); o.start(t); o.stop(t + 0.09);
}
// 큐가 수구를 때리는 '탁' — 나무+가죽이라 공끼리보다 낮고 무디다
function sfxCueShot(s) {
  const c = sfxCtx(); if (!c) return;
  const t = c.currentTime;
  s = Math.max(0.05, Math.min(1, s));
  const vol = 0.14 + 0.3 * s;
  const src = c.createBufferSource(); src.buffer = bgm.noise;
  const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900 + 700 * s; bp.Q.value = 0.9;
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  src.connect(bp).connect(g).connect(sfx.master);
  src.start(t); src.stop(t + 0.06);
}
// 포켓에 빠지는 '툭 또르륵'
function sfxPocket() {
  const c = sfxCtx(); if (!c) return;
  const t = c.currentTime;
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(300, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.22);
  g.gain.setValueAtTime(0.28, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
  o.connect(g).connect(sfx.master); o.start(t); o.stop(t + 0.28);
  const src = c.createBufferSource(); src.buffer = bgm.noise;
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1200;
  const ng = c.createGain();
  ng.gain.setValueAtTime(0.14, t + 0.02); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
  src.connect(lp).connect(ng).connect(sfx.master);
  src.start(t + 0.02); src.stop(t + 0.16);
}
// 판 위에 말·돌을 놓는 '딱!' — kind: 'stone'=오목(유리알이 나무판에) · 'piece'=장기·체스(나무말)
// cap=true 면 잡는 수 — 말끼리 부딪히니 조금 더 크고 낮게
function sfxPlace(kind, cap) {
  const c = sfxCtx(); if (!c) return;
  const t = c.currentTime;
  if (t - sfx.last < 0.02) return;
  sfx.last = t;
  const stone = kind !== 'piece';
  const vol = (stone ? 0.34 : 0.3) * (cap ? 1.25 : 1);
  // 어택 — 돌은 높고 맑게(하이패스), 나무말은 낮고 둔하게(밴드패스)
  const src = c.createBufferSource(); src.buffer = bgm.noise;
  const f = c.createBiquadFilter();
  if (stone) { f.type = 'highpass'; f.frequency.value = 2800; }
  else { f.type = 'bandpass'; f.frequency.value = cap ? 900 : 1100; f.Q.value = 0.8; }
  const ng = c.createGain();
  const nd = stone ? 0.018 : 0.026;
  ng.gain.setValueAtTime(vol, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + nd);
  src.connect(f).connect(ng).connect(sfx.master);
  src.start(t); src.stop(t + nd + 0.02);
  // 몸통 — 판이 울리는 짧은 여운. 돌은 2.6kHz대, 나무말은 500Hz대
  const base = stone ? 2600 : (cap ? 430 : 520);
  const dur = stone ? 0.045 : 0.08;
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(base, t);
  o.frequency.exponentialRampToValueAtTime(base * 0.7, t + dur);
  g.gain.setValueAtTime(vol * 0.55, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(sfx.master); o.start(t); o.stop(t + dur + 0.02);
}
// 게임 설정화면의 '효과음' 체크박스 — 켜고 끄면 바로 저장된다
function sfxOptHtml(id) {
  return `<label class="fb-opt"><input type="checkbox" id="${id}"${sfxEnabled() ? ' checked' : ''}> <b>효과음</b>
      <small>공이 부딪히는 딱! 소리, 쿠션·포켓 소리</small></label>`;
}
function sfxOptBind(el, id) {
  const cb = el.querySelector('#' + id); if (!cb) return;
  cb.onchange = () => { sfxSet(cb.checked); if (cb.checked) sfxBallHit(0.5); };   // 켜는 순간 한 번 들려준다
}

// ── 게임 레지스트리 (여기에 추가만 하면 방사형 메뉴 자동 반영) ──
const GAMES = [
  { id: 'rps',   name: '가위바위보', emoji: '✊', color: '#f472b6', best: 'high',
    fmtStat: s => s ? `${s.plays}판·${s.wins}승 · 최고 ${s.best || 0}연승` : '아직 기록 없음', start: startRPS },
  { id: 'guess', name: '숫자 맞히기', emoji: '🔢', color: '#60a5fa', best: 'low',
    fmtStat: s => s ? `${s.plays}판 · 최고 ${s.best != null ? s.best + '번만에' : '-'}` : '아직 기록 없음', start: startGuess },
  { id: 'ttt',   name: '틱택토',     emoji: '⭕', color: '#34d399', best: 'high',
    fmtStat: s => s ? `${s.plays}판 · ${s.wins}승 ${s.losses}패 ${s.draws}무` : '아직 기록 없음', start: startTTT },
  { id: 'flags', name: '국기 맞히기', emoji: '🚩', color: '#fbbf24', best: 'high',
    fmtStat: s => s ? `${s.plays}판·${s.wins}정답 · 최고 ${s.best || 0}연속` : '아직 기록 없음', start: startFlags },
  { id: 'capital', name: '수도 맞히기', emoji: '🏙️', color: '#22d3ee', best: 'high',
    fmtStat: s => s ? `${s.plays}판·${s.wins}정답 · 최고 ${s.best || 0}연속` : '아직 기록 없음', start: startCapital },
  { id: 'mapq', name: '지도 맞히기', emoji: '🗺️', color: '#fb923c', best: 'high',
    fmtStat: s => s ? `${s.plays}판·${s.wins}정답 · 최고 ${s.best || 0}연속` : '아직 기록 없음', start: startMap },
  { id: 'baseball', name: '3아웃 야구', emoji: '⚾', color: '#84cc16', best: 'low',
    fmtStat: s => s ? `${s.plays}게임·${s.wins}승 · 최소 ${s.best != null ? s.best + '번' : '-'}` : '아직 기록 없음', start: startBaseball },
  { id: 'omok', name: '오목', emoji: '⚫', color: '#a78bfa', best: 'high',
    fmtStat: () => omokAggFmt(), start: startOmok },
  { id: 'janggi', name: '장기', emoji: '漢', color: '#ef4444', best: 'high',
    fmtStat: () => janggiAggFmt(), start: startJanggi },
  { id: 'chess', name: '체스', emoji: '♞', color: '#eab308', best: 'high',
    fmtStat: () => chessAggFmt(), start: startChess },
  { id: 'spot', name: '틀린그림찾기', emoji: '🔍', color: '#e879f9', best: 'high',
    fmtStat: s => s ? `${s.plays}판·${s.wins}클리어 · 최고 ${s.best || 0}연속` : '아직 기록 없음', start: startSpot },
  { id: 'color', name: '색칠하기', emoji: '🎨', color: '#fb7185', best: 'high',
    fmtStat: () => '자유롭게 색칠해요', start: startColor },
  { id: 'timer10', name: '10초 맞추기', emoji: '⏱️', color: '#38bdf8', best: 'low',
    fmtStat: s => s ? `${s.plays}판 · 최고 ±${s.best != null ? (s.best / 1000).toFixed(2) : '-'}초` : '아직 기록 없음', start: startTimer10 },
  { id: 'brush', name: '붓칠하기', emoji: '🖌️', color: '#f59e0b', best: 'high',
    fmtStat: () => '자유롭게 붓칠해요', start: startBrush },
  { id: 'draw', name: '그림그리기', emoji: '✏️', color: '#64748b', best: 'high',
    fmtStat: () => '자유롭게 그려요', start: startDraw },
  { id: 'roulette', name: '룰렛', emoji: '🎡', color: '#f43f5e', best: 'high',
    fmtStat: () => '돌려돌려 룰렛~', start: startRoulette },
  { id: 'kbo2', name: '프로야구', emoji: '🏟️', color: '#22c55e', best: 'high',
    fmtStat: s => s ? `${s.plays}경기·${s.wins}승 · 최다 ${s.best || 0}점` : '아직 기록 없음', start: startKbo },
  { id: 'archery', name: '양궁', emoji: '🎯', color: '#dc2626', best: 'high',
    fmtStat: s => s ? `${s.plays}경기·${s.wins}승 · 최고 ${s.best || 0}단계 격파` : '아직 기록 없음', start: startArchery },
  { id: 'pocket', name: '포켓볼', emoji: '🎱', color: '#16a34a', best: 'low',
    fmtStat: s => s ? `${s.plays}판·${s.wins}클리어 · 최소 ${s.best != null ? s.best + '타' : '-'}` : '아직 기록 없음', start: startPocket },
  { id: 'fourball', name: '4구', emoji: '🔴', color: '#b91c1c', best: 'high',
    svg: '<svg viewBox="0 0 100 100" width="100%" height="100%"><g stroke-linecap="round"><line x1="18" y1="18" x2="82" y2="82" stroke="#6b3f18" stroke-width="11"/><line x1="82" y1="18" x2="18" y2="82" stroke="#6b3f18" stroke-width="11"/><line x1="18" y1="18" x2="82" y2="82" stroke="#d8a05a" stroke-width="6.5"/><line x1="82" y1="18" x2="18" y2="82" stroke="#d8a05a" stroke-width="6.5"/></g><g stroke="rgba(0,0,0,.4)" stroke-width="1"><circle cx="50" cy="20" r="11" fill="#facc15"/><circle cx="80" cy="50" r="11" fill="#f8fafc"/><circle cx="50" cy="80" r="11" fill="#22c55e"/><circle cx="20" cy="50" r="11" fill="#38bdf8"/></g><g fill="rgba(255,255,255,.6)"><circle cx="46" cy="16" r="2.6"/><circle cx="76" cy="46" r="2.6"/><circle cx="46" cy="76" r="2.6"/><circle cx="16" cy="46" r="2.6"/></g></svg>',
    fmtStat: () => fourAggFmt(), start: startFourball },
  { id: 'sudoku', name: '스도쿠', emoji: '🔲', color: '#14b8a6', best: 'low',
    svg: '<svg viewBox="0 0 100 100" width="100%" height="100%"><rect x="14" y="14" width="72" height="72" rx="6" fill="#f8fafc"/><g stroke="#94a3b8" stroke-width="1.5"><line x1="38" y1="14" x2="38" y2="86"/><line x1="62" y1="14" x2="62" y2="86"/><line x1="14" y1="38" x2="86" y2="38"/><line x1="14" y1="62" x2="86" y2="62"/></g><rect x="14" y="14" width="72" height="72" rx="6" fill="none" stroke="#0f766e" stroke-width="4"/><g font-family="system-ui,sans-serif" font-weight="800" font-size="17" text-anchor="middle" fill="#0f766e"><text x="26" y="32">5</text><text x="74" y="32">3</text><text x="50" y="56">7</text><text x="26" y="80">1</text><text x="74" y="80">9</text></g><text x="50" y="80" font-family="system-ui,sans-serif" font-weight="800" font-size="17" text-anchor="middle" fill="#f97316">4</text></svg>',
    fmtStat: () => sudokuAggFmt(), start: startSudoku },
  { id: 'crossword', name: '낱말퍼즐', emoji: '📝', color: '#10b981', best: 'high',
    fmtStat: () => cwAggFmt(), start: startCrossword },
  { id: 'yeoubi', name: '소나기', emoji: '🌧️', color: '#f59e0b', best: 'high',
    svg: '<svg viewBox="0 0 100 100" width="100%" height="100%"><g fill="#e2e8f0"><circle cx="36" cy="40" r="16"/><circle cx="56" cy="32" r="20"/><circle cx="72" cy="44" r="13"/><rect x="24" y="40" width="58" height="17" rx="8"/></g><g stroke="#e0f2fe" stroke-width="5" stroke-linecap="round"><line x1="32" y1="66" x2="26" y2="84"/><line x1="50" y1="66" x2="44" y2="84"/><line x1="68" y1="66" x2="62" y2="84"/></g></svg>',
    fmtStat: () => yeoubiAggFmt(), start: startYeoubi },
  { id: 'grandprix', name: '그랑프리', emoji: '🏎️', color: '#dc2626', best: 'low',
    fmtStat: () => gpAggFmt(), start: startGrandprix },
  { id: 'slide', name: '슬라이딩퍼즐', emoji: '🧩', color: '#0ea5e9', best: 'low',
    svg: '<svg viewBox="0 0 100 100" width="100%" height="100%"><g stroke="#0c4a6e" stroke-width="2"><rect x="18" y="18" width="20" height="20" rx="3" fill="#fde047"/><rect x="40" y="18" width="20" height="20" rx="3" fill="#f97316"/><rect x="62" y="18" width="20" height="20" rx="3" fill="#ef4444"/><rect x="18" y="40" width="20" height="20" rx="3" fill="#a3e635"/><rect x="40" y="40" width="20" height="20" rx="3" fill="#22d3ee"/><rect x="18" y="62" width="20" height="20" rx="3" fill="#c084fc"/><rect x="62" y="62" width="20" height="20" rx="3" fill="#f9a8d4"/><rect x="40" y="62" width="20" height="20" rx="3" fill="#fff" opacity=".35"/></g><path d="M62 50 h12 m-5 -5 l5 5 -5 5" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"/></svg>',
    fmtStat: () => slideAggFmt(), start: startSlide },
  { id: 'hwatu', name: '화투', emoji: '🎴', color: '#15803d', best: 'high',
    fmtStat: () => hwAggFmt(), start: startHwatu },
  { id: 'freethrow', name: '자유투', emoji: '🏀', color: '#ea580c', best: 'high',
    fmtStat: () => ftAggFmt(), start: startFreethrow },
  { id: 'tetris', name: '테트리스', emoji: '🟦', color: '#0ea5e9', best: 'high',
    fmtStat: s => s ? `${s.plays}판 · 최고 ${(s.best || 0).toLocaleString('ko-KR')}점` : '아직 기록 없음', start: startTetris },
  { id: 'ddong', name: '똥벼락', emoji: '💩', color: '#92400e', best: 'high',
    fmtStat: () => ddAggFmt(), start: startDdong },
];
// 오목 난이도(급수) — 기록은 급수별로 따로 누적/순위
const OMOK_LEVELS = [
  { key: 'omok_easy', label: '초급', desc: '쉬움' },
  { key: 'omok_mid',  label: '중급', desc: '보통' },
  { key: 'omok_hard', label: '상급', desc: '어려움' },
  { key: 'omok_pro',  label: '프로', desc: '매우 어려움' },
];
const omokFmt = s => s ? `${s.plays}판 · ${s.wins}승 ${s.losses}패 ${s.draws}무` : '아직 기록 없음';
function omokAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = OMOK_LEVELS.map(l => { const s = getStat(l.key, u); return s && s.plays ? `${l.label} ${s.wins}승` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 장기 난이도(vs컴퓨터) — 급수별 기록
const JANGGI_LEVELS = [
  { key: 'janggi_easy', label: '초급', ai: 'easy', desc: '쉬움' },
  { key: 'janggi_mid',  label: '중급', ai: 'mid',  desc: '보통' },
  { key: 'janggi_adv',  label: '고급', ai: 'adv',  desc: '어려움' },
  { key: 'janggi_pro',  label: '프로', ai: 'pro',  desc: '매우 어려움' },
];
const janggiFmt = s => s ? `${s.plays}판 · ${s.wins}승 ${s.losses}패` : '아직 기록 없음';
function janggiAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = JANGGI_LEVELS.map(l => { const s = getStat(l.key, u); return s && s.plays ? `${l.label} ${s.wins}승` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 체스 난이도(vs컴퓨터) — 급수별 기록
const CHESS_LEVELS = [
  { key: 'chess_easy', label: '초급', ai: 1, desc: '쉬움' },
  { key: 'chess_mid',  label: '중급', ai: 2, desc: '보통' },
  { key: 'chess_adv',  label: '고급', ai: 3, desc: '어려움' },
  { key: 'chess_pro',  label: '프로', ai: 4, desc: '매우 어려움' },
];
// 4구 — 연습(10샷 도전 점수)과 대결(vs 컴퓨터 승패)을 따로 기록. 2인 대결은 기록하지 않음
const FOUR_MODES = [
  { key: 'four_solo', name: '4구 연습', fmt: s => s ? `${s.plays}판 · 최고 ${s.best || 0}점` : '아직 기록 없음' },
  { key: 'four_vs',   name: '4구 대결', fmt: s => s ? `${s.plays}판 · ${s.wins}승 ${s.losses}패` : '아직 기록 없음' },
];
function fourAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const solo = getStat('four_solo', u), vs = getStat('four_vs', u), parts = [];
  if (solo && solo.plays) parts.push(`연습 최고 ${solo.best || 0}점`);
  if (vs && vs.plays) parts.push(`대결 ${vs.wins}승 ${vs.losses}패`);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
const chessFmt = s => s ? `${s.plays}판 · ${s.wins}승 ${s.losses}패 ${s.draws}무` : '아직 기록 없음';
function chessAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = CHESS_LEVELS.map(l => { const s = getStat(l.key, u); return s && s.plays ? `${l.label} ${s.wins}승` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 기록판에 쓸 게임 목록 — 오목·장기는 급수로 펼침
function boardGames() {
  const out = [];
  for (const g of GAMES) {
    if (g.id === 'color' || g.id === 'brush' || g.id === 'draw' || g.id === 'roulette') continue;   // 기록 없는 게임 → 순위판 제외
    if (g.id === 'omok') for (const l of OMOK_LEVELS) out.push({ id: l.key, emoji: '⚫', name: `오목 ${l.label}`, best: 'high', fmtStat: omokFmt });
    else if (g.id === 'janggi') for (const l of JANGGI_LEVELS) out.push({ id: l.key, emoji: '漢', name: `장기 ${l.label}`, best: 'high', fmtStat: janggiFmt });
    else if (g.id === 'chess') for (const l of CHESS_LEVELS) out.push({ id: l.key, emoji: '♞', name: `체스 ${l.label}`, best: 'high', fmtStat: chessFmt });
    else if (g.id === 'slide') for (const k of SLIDE_SIZES) out.push({ id: 'slide_' + k, emoji: '🧩', name: `슬라이딩퍼즐 ${k}×${k}`, best: 'low', fmtStat: slideFmt });
    else if (g.id === 'grandprix') for (const m of GP_MODES) out.push({ id: m.key, emoji: '🏎️', name: `그랑프리 ${m.label}`, best: 'low', fmtStat: gpFmt });
    else if (g.id === 'yeoubi') for (const m of YB_MODES) out.push({ id: m.key, emoji: '🌧️', name: `소나기 ${m.label}`, best: 'high', fmtStat: ybFmt });
    else if (g.id === 'crossword') { for (const T of CW_DATA.tiers) if (T.puzzles.length) out.push({ id: cwKey(T.id), emoji: '📝', name: `낱말퍼즐 ${T.label}`, best: 'high', fmtStat: cwFmt }); }
    else if (g.id === 'sudoku') for (const l of SUDOKU_LEVELS) out.push({ id: l.key, emoji: '🔲', name: `스도쿠 ${l.label}`, best: 'low', fmtStat: sudokuFmt });
    else if (g.id === 'hwatu') { out.push({ id: HW_LV_KEY, emoji: '🎴', name: '화투 컴퓨터전', best: 'high', fmtStat: hwFmt }); out.push({ id: HW_VS_KEY, emoji: '🎴', name: '화투 친구전', best: 'high', fmtStat: hwVsFmt }); }
    else if (g.id === 'freethrow') out.push(...ftBoardEntries());
    else if (g.id === 'ddong') out.push(...ddBoardEntries());
    else if (g.id === 'fourball') for (const m of FOUR_MODES) out.push({ id: m.key, emoji: '🔴', name: m.name, best: 'high', fmtStat: m.fmt });
    else out.push(g);
  }
  return out;
}

// ── 허브(방사형) ──────────────────────────────────────
// 홈 화면 카테고리 분류
// bgm: 이 분류의 게임에 깔릴 배경음악(BGM_SONGS 의 키)
const HUB_CATEGORIES = [
  { label: '🎨 자유',  bgm: 'bright', ids: ['color', 'brush', 'draw', 'roulette'] },
  { label: '🧠 퀴즈',  bgm: 'bright', ids: ['quizworld', 'flags', 'capital', 'mapq'] },
  { label: '🕹️ 레트로', bgm: 'chip',   ids: ['timer10', 'rps', 'guess', 'yeoubi', 'baseball', 'tetris', 'ddong'] },
  { label: '♟️ 보드',  bgm: 'calm',   ids: ['omok', 'janggi', 'chess', 'hwatu', 'ttt', 'spot', 'slide', 'sudoku', 'crossword'] },
  { label: '⚾ 스포츠', bgm: 'march',  ids: ['kbo2', 'archery', 'pocket', 'fourball', 'grandprix', 'freethrow'] },
];
// 게임이 아니라 다른 앱으로 가는 카드 — GAMES 에 넣지 않아 기록·순위판에는 안 나온다.
// 같은 주소(github.io)라 지금 고른 사용자·동기화 비밀번호를 퀴즈세상이 그대로 읽는다.
const HUB_LINKS = [
  { id: 'quizworld', name: '퀴즈세상', emoji: '🧩', color: '#7c5cff', href: '../quiz-world/' },
];
// ── 메인화면 새로고침 ─────────────────────────────────
// 이 앱은 '새로고침할 때만' 새 버전을 적용한다(게임 중에 판이 리셋되지 않도록).
// 설치형 PWA 에는 주소창도 당겨서-새로고침도 마땅치 않아서 버튼을 따로 둔다.
// 새 sw.js 를 먼저 내려받아 두면 이어지는 reload 에서 곧바로 새 버전이 적용된다.
async function hubRefresh() {
  const b = document.getElementById('hubRefresh');
  if (b) { if (b.disabled) return; b.disabled = true; b.classList.add('spinning'); }
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    // update() 가 응답 없이 늘어질 수 있다 — 버튼이 계속 도는 채로 멈추지 않게 시간을 끊는다
    if (reg) await Promise.race([reg.update(), new Promise(r => setTimeout(r, 2500))]);
  } catch {}
  location.reload();
}

function renderHub() {
  const hub = document.getElementById('hub');
  const u = getCurrentUser();
  const byId = id => GAMES.find(g => g.id === id) || HUB_LINKS.find(g => g.id === id);
  hub.innerHTML = `
    <div class="hub-header">
      <button class="hub-avatar" id="hubAvatar">${avatarInner(u)}</button>
      <div class="hub-greet">${u ? escapeHtml(u.name) + ' 님, 즐겜!' : '게임을 골라요'}<small>사진을 누르면 프로필</small></div>
      <button class="hub-refresh" id="hubRefresh" title="새로고침 — 새 버전·기록 다시 받기" aria-label="새로고침">⟳</button>
    </div>
    <div class="hub-cats">
      ${HUB_CATEGORIES.map(cat => `
        <section class="hub-cat">
          <h3 class="hub-cat-title">${cat.label}</h3>
          <div class="hub-grid">
            ${cat.ids.map(byId).filter(Boolean).map(g => `
              <button class="game-card" data-id="${g.id}">
                <span class="gc-emoji" style="background:${g.color}">${g.svg || g.emoji}</span>
                <span class="gc-name">${escapeHtml(g.name)}</span>
              </button>`).join('')}
          </div>
        </section>`).join('')}
    </div>`;
  hub.querySelector('#hubAvatar').onclick = () => showView('profile');
  hub.querySelector('#hubRefresh').onclick = hubRefresh;
  hub.querySelectorAll('.game-card').forEach(b => b.onclick = () => {
    const link = HUB_LINKS.find(l => l.id === b.dataset.id);
    if (link) { location.href = link.href; return; }   // 같은 창으로 이동 — 뒤로가기로 게임월드에 돌아온다
    openGame(b.dataset.id);
  });
  document.getElementById('hubHint').textContent = '';
}

// ── 뷰 전환 ───────────────────────────────────────────
let currentView = 'hub';
let currentGameId = null;   // 지금 열려 있는 게임 id — 배경화면·배경음악 선택에 쓴다
function showView(name) {
  currentView = name;
  // 게임을 나가면 배경화면·배경음악을 원래대로 (뒤로가기·하단 탭 어느 쪽으로 나가도 여기를 지난다)
  if (name !== 'game' && ybRunning) { ybRunning(); ybRunning = null; }
  if (name !== 'game' && gpRunning) { gpRunning(); gpRunning = null; }
  if (name !== 'game' && typeof ftLeave === 'function') ftLeave();
  if (name !== 'game' && typeof ddLeave === 'function') ddLeave();   // 똥벼락 애니메이션·키 정리   // 자유투 애니메이션 정지
  if (name !== 'game' && typeof kbLeave === 'function') kbLeave();   // 프로야구 루프·키 정리
  if (name !== 'game' && typeof hwLeave === 'function') hwLeave();   // 화투 친구전 폴링 중단   // 소나기 판 정리(전체화면·키보드 감지 해제)
  if (name !== 'game') {
    delete document.body.dataset.game; document.body.style.removeProperty('--gc');
    currentGameId = null; bgmStop();
  }
  // 게임 플레이 중에는 당겨서 새로고침(pull-to-refresh) 비활성화 — 실수로 리로드되어 게임 리셋 방지
  document.body.classList.toggle('playing', name === 'game');
  ['hub', 'game', 'records', 'profile'].forEach(v => document.getElementById(v + 'View').classList.toggle('hidden', v !== name));
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'profile') renderProfile();
  if (name === 'records') { renderBoard(); resyncFromServer(); }   // 기록 열 때마다 서버 최신 반영
  if (name === 'hub') renderHub();
  navSync();
}

// ── 기기 뒤로가기 ─────────────────────────────────────
// 그냥 두면 안드로이드/브라우저 뒤로가기가 앱을 통째로 종료해 버린다(히스토리 항목이 하나뿐이라서).
// 그래서 첫 화면(허브)보다 안쪽에 있을 때는 '되돌아갈 자리'를 히스토리에 하나 얹어 둔다.
// 뒤로가기를 누르면 그 자리가 소비되면서 popstate 가 오고, 화면을 딱 한 단계만 되돌린다.
// 이걸 반복하면 마지막에는 항상 허브에 도착하고, 허브에서 한 번 더 눌러야 앱이 종료된다.
let navBusy = false;   // 히스토리를 우리가 직접 건드리는 중 — popstate 재진입 방지

// 등록 오버레이는 쓸 사용자가 이미 있을 때만 닫을 수 있다(첫 실행 때 닫으면 쓸 사용자가 없어진다)
function regOpenCancelable() {
  const ov = document.getElementById('regOverlay');
  return !!ov && !ov.classList.contains('hidden') && state.users.length > 0 && !!getCurrentUser();
}
// 지금 첫 화면보다 안쪽인가?
function navDeep() { return currentView !== 'hub' || regOpenCancelable(); }
function navHasMark() { return !!(history.state && history.state.gw === 'in'); }

// 화면이 바뀔 때마다 '되돌아갈 자리'가 딱 하나 있도록 맞춘다
function navSync() {
  if (navBusy) return;
  const deep = navDeep();
  if (deep && !navHasMark()) history.pushState({ gw: 'in' }, '');
  else if (!deep && navHasMark()) { navBusy = true; history.back(); }   // 허브로 나왔으니 자리도 반납
}

// 뒤로가기 한 번 = 화면 한 단계
function navBack() {
  // ① 게임이 띄운 확인창이 열려 있으면 그것부터 닫는다
  const quitNo = document.querySelector('.kbo-quit #qNo');
  if (quitNo) { quitNo.click(); return; }
  // ② 사용자 전환 화면
  if (regOpenCancelable()) { document.getElementById('regOverlay').classList.add('hidden'); return; }
  // ③ 게임 안 — 게임이 정의해 둔 '‹ 뒤로'를 그대로 쓴다.
  //    레벨 선택·모드 선택 같은 중간 화면도 그 덕에 한 단계씩 자연스럽게 되돌아간다.
  if (currentView === 'game') {
    const b = document.getElementById('gameBack');
    if (b && b.onclick) b.onclick(); else showView('hub');
    return;
  }
  // ④ 기록·프로필 → 첫 화면
  if (currentView !== 'hub') showView('hub');
}

function navInit() {
  // 새로고침으로 남았을 수 있는 옛 표시를 지우고 이 항목을 '첫 화면'으로 삼는다
  try { history.replaceState({ gw: 'base' }, ''); } catch {}
  addEventListener('popstate', () => {
    if (navBusy) { navBusy = false; return; }   // 우리가 반납한 자리 — 화면은 이미 맞다
    navBusy = true;
    try { navBack(); } finally { navBusy = false; }
    navSync();   // 아직 안쪽이면(중간 화면으로 되돌아간 것) 되돌아갈 자리를 다시 만들어 둔다
  });
  navSync();
}

// ── 기록(게임별 순위) ─────────────────────────────────
function renderBoard() {
  const wrap = document.getElementById('boardWrap'); if (!wrap) return;
  const cur = getCurrentUser();
  const info = `<p class="board-info">등록 사용자 ${state.users.length}명 · 현재 ${cur ? escapeHtml(cur.name) : '없음 ⚠️'}</p>`;
  wrap.innerHTML = info + boardGames().map(g => {
    // 기록이 있는 사용자만 추림 → 게임별 정렬 기준으로 순위
    const rows = state.users
      .map(u => ({ u, s: getStat(g.id, u) }))
      .filter(x => x.s && x.s.plays > 0)
      .sort((a, b) => boardCmp(g, a.s, b.s));
    const list = rows.length ? rows.map((x, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
      const me = cur && x.u.id === cur.id ? ' me' : '';
      return `<div class="board-row${me}"><span class="rank">${medal}</span>${avatarInner(x.u)}<span class="bname">${escapeHtml(x.u.name)}</span><span class="bstat">${g.fmtStat(x.s)}</span></div>`;
    }).join('') : '<div class="board-empty">아직 기록이 없어요</div>';
    return `<div class="board"><h3 class="board-title">${g.emoji} ${escapeHtml(g.name)}</h3>${list}</div>`;
  }).join('');
}
// 게임별 순위 정렬: 1순위 best(높을수록/낮을수록 좋음), 2순위 승수, 3순위 판수
function boardCmp(g, a, b) {
  const av = a.best, bv = b.best;
  if (av != null || bv != null) {
    if (av == null) return 1; if (bv == null) return -1;
    if (av !== bv) return g.best === 'high' ? bv - av : av - bv;
  }
  if (b.wins !== a.wins) return b.wins - a.wins;
  return b.plays - a.plays;
}
function openGame(id) {
  const g = GAMES.find(x => x.id === id); if (!g) return;
  if (ybRunning) { ybRunning(); ybRunning = null; }
  if (gpRunning) { gpRunning(); gpRunning = null; }
  if (typeof ftLeave === 'function') ftLeave();
  if (typeof ddLeave === 'function') ddLeave();
  if (typeof kbLeave === 'function') kbLeave();
  if (!getCurrentUser()) { showReg(); return; }   // 사용자 없으면 기록이 안 쌓이므로 먼저 선택
  document.getElementById('gameTitle').textContent = g.emoji + ' ' + g.name;
  document.getElementById('gameBest').textContent = g.fmtStat(getStat(id));
  document.getElementById('gameBack').onclick = () => showView('hub');   // 기본 뒤로가기(게임이 필요시 자체 오버라이드)
  // 배경화면: body[data-game] 으로 게임별 배경, --gc 로 그 게임 테마색을 CSS 에 넘긴다
  currentGameId = id;
  document.body.dataset.game = id;
  document.body.style.setProperty('--gc', g.color);
  // 음악이 없는 게임(10초 맞추기)에서는 토글 버튼도 숨긴다 — 켜도 소리가 안 나면 헷갈린다
  const song = bgmForGame(id);
  const bgmBtn = document.getElementById('bgmBtn');
  if (bgmBtn) bgmBtn.classList.toggle('hidden', !song);
  showView('game');
  g.start(document.getElementById('gameScreen'));
  if (song) bgmPlay(song); else bgmStop();   // 음악 없는 게임으로 바로 넘어가도 앞 곡이 남지 않게
}

// ── 미니게임: 가위바위보 ──────────────────────────────
function startRPS(el) {
  let streak = 0, busy = false;
  const R = [['✊', '바위'], ['✌️', '가위'], ['🖐', '보']];   // 0바위 1가위 2보
  el.innerHTML = `<div class="mg rps">
    <div class="mg-msg" id="rpsMsg">준비!</div>
    <div class="mg-vs" id="rpsVs">　</div>
    <div class="rps-choices">${R.map((r, i) => `<button data-i="${i}">${r[0]}</button>`).join('')}</div>
    <div class="mg-score">연승 <b id="rpsStreak">0</b></div>
  </div>`;
  const choices = [...el.querySelectorAll('.rps-choices button')];
  const alive = () => !!el.querySelector('.rps');   // 다른 화면으로 이동하면 중단
  const setEnabled = (on) => choices.forEach(b => b.disabled = !on);

  const pick = (me) => {
    if (busy) return; busy = true; setEnabled(false);
    const cpu = Math.floor(Math.random() * 3);
    const r = (me === cpu) ? '무' : ((me + 1) % 3 === cpu ? '승' : '패');   // me가 (me+1)%3 을 이김
    document.getElementById('rpsVs').textContent = `나 ${R[me][0]}  vs  ${R[cpu][0]} 컴퓨터`;
    const msg = document.getElementById('rpsMsg');
    if (r === '승') { streak++; msg.textContent = '이겼다! 🎉'; recordStat('rps', { result: 'win', best: streak }); }
    else if (r === '패') { streak = 0; msg.textContent = '졌어요 😢'; recordStat('rps', { result: 'loss' }); }
    else { msg.textContent = '비겼네요 😐'; recordStat('rps', { result: 'draw' }); }
    document.getElementById('rpsStreak').textContent = streak;
    setTimeout(() => { if (alive()) countdown(); }, 1400);   // 결과 보여준 뒤 다음 라운드
  };

  const countdown = () => {
    if (!alive()) return;
    busy = true; setEnabled(false);
    const vs = document.getElementById('rpsVs'), msg = document.getElementById('rpsMsg');
    let n = 3;
    const tick = () => {
      if (!alive()) return;
      if (n > 0) {
        msg.textContent = '가위바위보…';
        vs.innerHTML = `<span class="rps-count">${n}</span>`;
        n--; setTimeout(tick, 700);
      } else {
        vs.textContent = '　'; msg.textContent = '지금 골라요!';
        busy = false; setEnabled(true);
      }
    };
    tick();
  };

  choices.forEach(b => b.onclick = () => pick(+b.dataset.i));
  countdown();
}

// ── 미니게임: 숫자 맞히기 ─────────────────────────────
function startGuess(el) {
  let target = 1 + Math.floor(Math.random() * 100), tries = 0, done = false;
  el.innerHTML = `<div class="mg guess">
    <div class="mg-msg" id="gMsg">1~100 사이 숫자를 맞혀보세요!</div>
    <div class="guess-in"><input type="number" id="gIn" min="1" max="100" inputmode="numeric" placeholder="?" /><button id="gBtn">확인</button></div>
    <div class="mg-score">시도 <b id="gTries">0</b></div>
    <button class="btn ghost small" id="gReset" hidden>다시 하기</button>
  </div>`;
  const go = () => {
    if (done) return;
    const v = parseInt(document.getElementById('gIn').value, 10);
    if (!(v >= 1 && v <= 100)) return;
    tries++; document.getElementById('gTries').textContent = tries;
    const m = document.getElementById('gMsg');
    if (v === target) { done = true; m.textContent = `정답! 🎉 ${tries}번 만에 맞혔어요`; recordStat('guess', { result: 'win', best: tries }); document.getElementById('gReset').hidden = false; }
    else m.textContent = v < target ? '⬆️ 더 큰 수예요' : '⬇️ 더 작은 수예요';
    const inp = document.getElementById('gIn'); inp.value = ''; inp.focus();
  };
  document.getElementById('gBtn').onclick = go;
  document.getElementById('gIn').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  document.getElementById('gReset').onclick = () => startGuess(el);
}

// ── 미니게임: 스도쿠 (1~5단계) ─────────────────────────
// 1·2단계 4×4, 3~5단계 9×9(주어진 숫자 수로 난이도). 문제는 매번 새로 만들고 답이 하나뿐인지 확인한다.
const SUDOKU_LEVELS = [
  { key: 'sudoku_1', label: '1단계', desc: '4×4 · 아주 쉬움',  n: 4, br: 2, bc: 2, clues: 8 },
  { key: 'sudoku_2x', label: '2단계', desc: '4×4 · 쉬움',     n: 4, br: 2, bc: 2, clues: 5 },   // 예전 2단계(6×6, sudoku_2)와 기록을 섞지 않게 키를 바꿈
  { key: 'sudoku_3', label: '3단계', desc: '9×9 · 보통',      n: 9, br: 3, bc: 3, clues: 40 },
  { key: 'sudoku_4', label: '4단계', desc: '9×9 · 어려움',    n: 9, br: 3, bc: 3, clues: 32 },
  { key: 'sudoku_5', label: '5단계', desc: '9×9 · 아주 어려움', n: 9, br: 3, bc: 3, clues: 26 },
];
const sudokuTime = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const sudokuFmt = s => s ? `${s.plays}판 · 최고 ${s.best != null ? sudokuTime(s.best) : '-'}` : '아직 기록 없음';
function sudokuAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = SUDOKU_LEVELS.map(l => { const s = getStat(l.key, u); return s && s.plays ? `${l.label} ${sudokuTime(s.best)}` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 풀이기 — 빈칸(0)을 후보가 가장 적은 칸부터 채운다. limit 개 해를 찾으면 멈춤(유일해 검사용 limit=2)
function sudokuSolve(grid, L, limit, shuffle) {
  const { n, br, bc } = L, g = grid.slice(), FULL = (1 << (n + 1)) - 2;
  const row = Array(n).fill(0), col = Array(n).fill(0), box = Array(n).fill(0);
  const bi = (r, c) => Math.floor(r / br) * (n / bc) + Math.floor(c / bc);
  for (let i = 0; i < n * n; i++) if (g[i]) { const r = Math.floor(i / n), c = i % n, b = 1 << g[i]; row[r] |= b; col[c] |= b; box[bi(r, c)] |= b; }
  let count = 0, first = null;
  const rec = () => {
    let best = -1, bestM = 0, bestCnt = 99;
    for (let i = 0; i < n * n; i++) if (!g[i]) {
      const r = Math.floor(i / n), c = i % n, m = FULL & ~(row[r] | col[c] | box[bi(r, c)]);
      let k = 0; for (let x = m; x; x &= x - 1) k++;
      if (k === 0) return false;
      if (k < bestCnt) { best = i; bestM = m; bestCnt = k; if (k === 1) break; }
    }
    if (best < 0) { count++; if (!first) first = g.slice(); return count >= limit; }
    const r = Math.floor(best / n), c = best % n, b2 = bi(r, c);
    const vals = []; for (let v = 1; v <= n; v++) if (bestM & (1 << v)) vals.push(v);
    if (shuffle) for (let i = vals.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [vals[i], vals[j]] = [vals[j], vals[i]]; }
    for (const v of vals) {
      const b = 1 << v; g[best] = v; row[r] |= b; col[c] |= b; box[b2] |= b;
      if (rec()) return true;
      g[best] = 0; row[r] &= ~b; col[c] &= ~b; box[b2] &= ~b;
    }
    return false;
  };
  rec();
  return { count, solution: first };
}
// 문제 만들기 — 꽉 찬 답판을 만든 뒤, 답이 하나로 남는 동안 숫자를 지운다. 목표 개수까지 못 지우면 몇 번 다시 시도
function sudokuMake(L) {
  const N2 = L.n * L.n;
  let bestP = null, bestSol = null, bestClues = N2;
  const t0 = Date.now();
  for (let attempt = 0; attempt < 12 && Date.now() - t0 < 2500; attempt++) {
    const sol = sudokuSolve(Array(N2).fill(0), L, 1, true).solution;
    const p = sol.slice();
    const order = [...Array(N2).keys()];
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    let clues = N2;
    for (const i of order) {
      if (clues <= L.clues) break;
      const keep = p[i]; p[i] = 0;
      if (sudokuSolve(p, L, 2, false).count !== 1) p[i] = keep; else clues--;
    }
    if (clues < bestClues) { bestP = p; bestSol = sol; bestClues = clues; }
    if (clues <= L.clues) break;
  }
  return { puzzle: bestP, solution: bestSol };
}
const SUDOKU_SAVE = 'gw-sudoku-cur';
function sudokuSaved() {
  try { const s = JSON.parse(localStorage.getItem(SUDOKU_SAVE) || 'null'); const u = getCurrentUser();
    return s && u && s.uid === u.id && SUDOKU_LEVELS.find(l => l.key === s.key) ? s : null; } catch { return null; }
}
function startSudoku(el) {
  document.getElementById('gameBack').onclick = () => showView('hub');
  const saved = sudokuSaved();
  el.innerHTML = `<div class="mg omok-pick">
    <div class="mg-msg">단계를 골라요 🔢</div>
    <div class="omok-levels">
      ${saved ? `<button data-resume="1" class="sd-resume">이어 하기<small>${SUDOKU_LEVELS.find(l => l.key === saved.key).label} · ${sudokuTime(saved.time || 0)}</small></button>` : ''}
      ${SUDOKU_LEVELS.map(l => `<button data-k="${l.key}">${l.label}<small>${l.desc} · ${escapeHtml(sudokuFmt(getStat(l.key)))}</small></button>`).join('')}
    </div>
    <div class="sd-help">가로줄·세로줄·굵은 선 칸 안에 같은 숫자가 두 번 들어가지 않게 채워요.</div>
  </div>`;
  el.querySelectorAll('.omok-levels button').forEach(b => b.onclick = () => {
    if (b.dataset.resume) { runSudoku(el, SUDOKU_LEVELS.find(l => l.key === saved.key), saved); return; }
    const L = SUDOKU_LEVELS.find(l => l.key === b.dataset.k);
    b.innerHTML = `${L.label}<small>문제를 만드는 중…</small>`;
    setTimeout(() => runSudoku(el, L, null), 30);   // 글자가 먼저 바뀌어 보이게
  });
}
function runSudoku(el, L, saved) {
  const { n, br, bc } = L;
  let puzzle, solution, cur, notes, time = 0, hints = 0, mistakes = 0;
  if (saved) ({ puzzle, solution, cur, notes, time, hints, mistakes } = { hints: 0, mistakes: 0, ...saved });
  else { const m = sudokuMake(L); puzzle = m.puzzle; solution = m.solution; cur = puzzle.slice(); notes = Array(n * n).fill(0); }
  let sel = cur.findIndex(v => !v), noteMode = false, done = false, timer = null;
  // 알려주기: 켜면 틀린 숫자를 빨갛게 표시하고 바로 알려 준다. 끄면 맞는지 틀린지 말하지 않는다(기본). 기기에 기억
  let check = false; try { check = localStorage.getItem('gw-sudoku-check') === '1'; } catch {}
  const u = getCurrentUser();
  const persist = () => { try { if (done) localStorage.removeItem(SUDOKU_SAVE);
    else localStorage.setItem(SUDOKU_SAVE, JSON.stringify({ uid: u && u.id, key: L.key, puzzle, solution, cur, notes, time, hints, mistakes })); } catch {} };
  el.innerHTML = `<div class="mg sudoku">
    <div class="sd-top"><span>${L.label} <small>${L.desc}</small></span><span>⏱ <b id="sdTime">${sudokuTime(time)}</b></span></div>
    <div class="mg-msg" id="sdMsg">칸을 누르고 아래 숫자를 골라요</div>
    <div class="sd-grid n${n}" id="sdGrid" style="grid-template-columns:repeat(${n},1fr);grid-template-rows:repeat(${n},1fr);--n:${n}"></div>
    <div class="sd-pad" id="sdPad" style="grid-template-columns:repeat(${n + 1},1fr)">
      ${Array.from({ length: n }, (_, i) => `<button data-v="${i + 1}">${i + 1}</button>`).join('')}
      <button data-v="0" class="sd-erase">⌫</button>
    </div>
    <div class="omok-btns sd-btns">
      <button class="btn ghost small" id="sdNote">✏️ 메모 끔</button>
      <button class="btn ghost small${check ? ' on' : ''}" id="sdCheck">${check ? '✅ 알려주기 켬' : '☑️ 알려주기 끔'}</button>
      <button class="btn ghost small" id="sdHint">💡 힌트</button>
      <button class="btn ghost small" id="sdNew">새 문제</button>
    </div>
    <div class="sd-stat" id="sdStat"></div>
  </div>`;
  const grid = el.querySelector('#sdGrid'), msg = el.querySelector('#sdMsg');
  const alive = () => !!el.querySelector('.sudoku');
  const rc = i => [Math.floor(i / n), i % n];
  const sameBox = (a, b) => { const [r1, c1] = rc(a), [r2, c2] = rc(b); return Math.floor(r1 / br) === Math.floor(r2 / br) && Math.floor(c1 / bc) === Math.floor(c2 / bc); };
  const draw = () => {
    const sv = sel >= 0 ? cur[sel] : 0;
    grid.innerHTML = cur.map((v, i) => {
      const [r, c] = rc(i), given = !!puzzle[i];
      const cls = ['sd-c'];
      if (given) cls.push('given'); else if (check && v && v !== solution[i]) cls.push('wrong'); else if (v) cls.push('mine');
      if (i === sel) cls.push('sel');
      else if (sel >= 0 && (rc(sel)[0] === r || rc(sel)[1] === c || sameBox(sel, i))) cls.push('rel');
      if (sv && v === sv && i !== sel) cls.push('same');
      if ((c + 1) % bc === 0 && c < n - 1) cls.push('br');
      if ((r + 1) % br === 0 && r < n - 1) cls.push('bb');
      const inner = v ? v : notes[i] ? `<span class="sd-notes" style="grid-template-columns:repeat(${n <= 4 ? 2 : 3},1fr)">${Array.from({ length: n }, (_, k) => `<i>${notes[i] & (1 << (k + 1)) ? k + 1 : ''}</i>`).join('')}</span>` : '';
      return `<button class="${cls.join(' ')}" data-i="${i}">${inner}</button>`;
    }).join('');
    // 숫자 버튼에 남은 개수가 0이면 흐리게
    el.querySelectorAll('#sdPad button[data-v]').forEach(b => { const v = +b.dataset.v; if (!v) return;
      const used = cur.filter((x, i) => x === v && (!check || x === solution[i])).length; b.classList.toggle('full', used >= n); });
    el.querySelector('#sdStat').textContent = `힌트 ${hints}번` + (check ? ` · 틀린 입력 ${mistakes}번` : '');
  };
  const finish = () => {
    done = true; clearInterval(timer); persist();
    recordStat(L.key, { result: 'win', best: time });
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = sudokuAggFmt();   // 단계별 키라 refreshStat 이 못 찾는다
    msg.textContent = `완성! 🎉 ${sudokuTime(time)}${hints ? ` (힌트 ${hints}번)` : ''}`;
    grid.classList.add('solved');
  };
  const put = v => {
    if (done || sel < 0 || puzzle[sel]) return;
    if (noteMode && v) { if (!cur[sel]) notes[sel] ^= (1 << v); draw(); persist(); return; }
    cur[sel] = v; notes[sel] = 0;
    const ok = v === solution[sel];
    if (v && check && !ok) { mistakes++; msg.textContent = '앗, 그 숫자는 아니에요 (빨간색)'; }
    else if (v) {
      msg.textContent = check ? '좋아요!' : '　';
      // 같은 줄·칸의 메모에서 이 숫자를 지워 준다(알려주기를 끈 상태에선 맞고 틀림과 상관없이)
      if (ok || !check) for (let i = 0; i < n * n; i++) { const [r, c] = rc(i), [sr, scc] = rc(sel); if (r === sr || c === scc || sameBox(sel, i)) notes[i] &= ~(1 << v); }
    } else msg.textContent = '　';
    draw(); persist();
    if (cur.every((x, i) => x === solution[i])) finish();
    else if (!check && cur.every(x => x)) msg.textContent = '다 채웠는데 틀린 칸이 있어요 — 알려주기를 켜면 보여요';
  };
  grid.onclick = e => { const b = e.target.closest('.sd-c'); if (!b) return; sel = +b.dataset.i; draw(); };
  el.querySelector('#sdPad').onclick = e => { const b = e.target.closest('button'); if (b) put(+b.dataset.v); };
  el.querySelector('#sdNote').onclick = e => { noteMode = !noteMode; e.target.textContent = noteMode ? '✏️ 메모 켬' : '✏️ 메모 끔'; e.target.classList.toggle('on', noteMode); };
  el.querySelector('#sdCheck').onclick = e => {
    check = !check; try { localStorage.setItem('gw-sudoku-check', check ? '1' : '0'); } catch {}
    e.target.textContent = check ? '✅ 알려주기 켬' : '☑️ 알려주기 끔'; e.target.classList.toggle('on', check);
    if (!done) msg.textContent = check ? (cur.some((x, i) => x && !puzzle[i] && x !== solution[i]) ? '빨간 칸이 틀린 숫자예요' : '지금까지 틀린 숫자는 없어요') : '맞는지 알려 주지 않아요';
    draw();
  };
  el.querySelector('#sdHint').onclick = () => {
    if (done) return;
    let i = sel >= 0 && !puzzle[sel] && cur[sel] !== solution[sel] ? sel : cur.findIndex((v, k) => v !== solution[k]);
    if (i < 0) return;
    hints++; sel = i; const keep = noteMode; noteMode = false; put(solution[i]); noteMode = keep;
    if (!done) msg.textContent = '💡 한 칸을 채웠어요';
  };
  el.querySelector('#sdNew').onclick = () => { clearInterval(timer); try { localStorage.removeItem(SUDOKU_SAVE); } catch {} msg.textContent = '문제를 만드는 중…'; setTimeout(() => runSudoku(el, L, null), 30); };
  // ‹ 뒤로(기기 뒤로가기 포함) = 단계 선택 화면. 진행 중인 판은 저장돼 '이어 하기'로 돌아올 수 있다
  document.getElementById('gameBack').onclick = () => { clearInterval(timer); persist(); startSudoku(el); };
  // 키보드(맥·태블릿): 숫자·방향키·백스페이스
  const onKey = e => {
    if (!alive()) { document.removeEventListener('keydown', onKey); return; }
    if (/^[1-9]$/.test(e.key) && +e.key <= n) put(+e.key);
    else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') put(0);
    else if (e.key.startsWith('Arrow') && sel >= 0) {
      const [r, c] = rc(sel), d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      sel = ((r + d[0] + n) % n) * n + ((c + d[1] + n) % n); draw(); e.preventDefault();
    }
  };
  document.addEventListener('keydown', onKey);
  timer = setInterval(() => {
    if (!alive()) { clearInterval(timer); return; }
    if (document.hidden || done) return;
    time++; const t = el.querySelector('#sdTime'); if (t) t.textContent = sudokuTime(time);
    if (time % 5 === 0) persist();
  }, 1000);
  draw(); persist();
}

// ── 미니게임: 낱말퍼즐 (가로세로) ──────────────────────
// 판은 tools/crossword/build.mjs 가 미리 만든 고정 판(assets/crossword-data.js 의 CW_DATA).
// 한 칸 = 한 음절. 폰에서 칸마다 한글을 치면 조합 중에 칸이 넘어가 버리므로, 낱말을 고르고 입력창에 통째로 쓴다.
// 맞힌 낱말만 칸에 채워진다. 기록은 수준별 키(cw_k1 …)에 단계별 별(stars[0..9])로 — 앞 단계 별이 있어야 다음 단계가 열린다.
const CW_SAVE = 'gw-cw-cur';
const cwKey = tid => 'cw_' + tid;
const cwSum = a => (a || []).reduce((t, x) => t + (x || 0), 0);
function cwStarsOf(tid, u) { const s = getStat(cwKey(tid), u), a = s && Array.isArray(s.stars) ? s.stars : []; return Array.from({ length: 10 }, (_, i) => a[i] || 0); }
const cwFmt = s => s && Array.isArray(s.stars) && cwSum(s.stars) ? `${s.stars.filter(x => x > 0).length}/10단계 · ★${cwSum(s.stars)}` : '아직 기록 없음';
function cwAggFmt() {
  const u = getCurrentUser(); if (!u || typeof CW_DATA === 'undefined') return '아직 기록 없음';
  // 머리글 자리가 좁아 수준별로 늘어놓지 않고 합계만 — 수준별 기록은 수준 고르기 화면에
  let c = 0, st = 0; for (const T of CW_DATA.tiers) { const a = cwStarsOf(T.id, u); c += a.filter(x => x > 0).length; st += cwSum(a); }
  return c ? `${c}단계 · ★${st}` : '아직 기록 없음';
}
const cwStarStr = k => '★'.repeat(k) + '☆'.repeat(3 - k);
function cwSaved() {
  try { const s = JSON.parse(localStorage.getItem(CW_SAVE) || 'null'), u = getCurrentUser();
    const T = s && CW_DATA.tiers.find(t => t.id === s.t);
    return s && u && s.uid === u.id && T && T.puzzles[s.i] ? s : null; } catch { return null; }
}
function startCrossword(el) {
  document.getElementById('gameBack').onclick = () => showView('hub');
  const saved = cwSaved(), sT = saved && CW_DATA.tiers.find(t => t.id === saved.t);
  el.innerHTML = `<div class="mg omok-pick">
    <div class="mg-msg">수준을 골라요 📝</div>
    <div class="omok-levels">
      ${saved ? `<button data-resume="1" class="sd-resume">이어 하기<small>${sT.label} ${saved.i + 1}단계 · ${sudokuTime(saved.time || 0)}</small></button>` : ''}
      ${CW_DATA.tiers.map(T => T.puzzles.length
        ? `<button data-t="${T.id}">${T.label}<small>${T.desc} · ${escapeHtml(cwFmt(getStat(cwKey(T.id))))}</small></button>`
        : `<button disabled class="cw-soon">${T.label}<small>준비 중이에요</small></button>`).join('')}
    </div>
    <div class="sd-help">열쇠를 보고 낱말을 맞혀 칸을 채워요. 가로 낱말과 세로 낱말이 만나는 칸은 같은 글자예요.</div>
  </div>`;
  el.querySelectorAll('.omok-levels button[data-t], .omok-levels button[data-resume]').forEach(b => b.onclick = () => {
    if (b.dataset.resume) runCrossword(el, sT, saved.i, saved);
    else cwPickLevel(el, CW_DATA.tiers.find(t => t.id === b.dataset.t));
  });
}
function cwPickLevel(el, T) {
  document.getElementById('gameBack').onclick = () => startCrossword(el);
  const st = cwStarsOf(T.id);
  el.innerHTML = `<div class="mg omok-pick">
    <div class="mg-msg">${T.label} — 단계를 골라요</div>
    <div class="cw-levels">
      ${T.puzzles.map((p, i) => { const open = i === 0 || st[i - 1] > 0;
        return `<button data-i="${i}"${open ? '' : ' disabled'} class="${st[i] ? 'clear' : ''}"><b>${open ? i + 1 : '🔒'}</b><small>${open ? cwStarStr(st[i]) : `${i + 1}단계`}</small></button>`; }).join('')}
    </div>
    <div class="sd-help">앞 단계를 깨면 다음 단계가 열려요.<br>힌트 없이 풀면 ★3, 힌트 1~2번 ★2, 그보다 많으면 ★1</div>
  </div>`;
  el.querySelectorAll('.cw-levels button:not([disabled])').forEach(b => b.onclick = () => runCrossword(el, T, +b.dataset.i, null));
}
function runCrossword(el, T, li, saved) {
  const P = T.puzzles[li], n = P.w, sol = [...P.grid], u = getCurrentUser();   // n = 가로 칸 수(판은 w×h)
  const words = P.words.map(w => ({ ...w, cells: [...w.w].map((_, j) => (w.r + (w.d === 'd' ? j : 0)) * n + w.c + (w.d === 'a' ? j : 0)) }));
  const given = new Set(P.given);
  let solved = new Set(saved ? saved.solved : []), revealed = new Set(saved ? saved.revealed : []);
  let hints = saved ? saved.hints || 0 : 0, time = saved ? saved.time || 0 : 0, done = false, timer = null;
  // 내가 칸에 써 넣은 글자(아직 낱말을 다 맞히기 전). 칸번호 → 글자
  let entry = new Map(saved && Array.isArray(saved.entry) ? saved.entry : []);
  let bad = new Set();   // 틀렸다고 알려 준 칸(빨간 글자) — 다시 쓰면 지워진다
  const shown = i => given.has(i) || revealed.has(i) || words.some((w, k) => solved.has(k) && w.cells.includes(i));
  const nextUnsolved = from => { for (let s = 1; s <= words.length; s++) { const k = ((from < 0 ? -1 : from) + s) % words.length; if (!solved.has(k)) return k; } return -1; };
  let sel = nextUnsolved(-1);
  const starsNow = () => hints === 0 ? 3 : hints <= 2 ? 2 : 1;
  const persist = () => { try { if (done) localStorage.removeItem(CW_SAVE);
    else localStorage.setItem(CW_SAVE, JSON.stringify({ uid: u && u.id, t: T.id, i: li, solved: [...solved], revealed: [...revealed], entry: [...entry], hints, time })); } catch {} };
  el.innerHTML = `<div class="mg cw">
    <div class="sd-top"><span>${T.label} <small>${li + 1}단계</small></span><span>⏱ <b id="cwTime">${sudokuTime(time)}</b></span></div>
    <div class="cw-clue" id="cwClue"></div>
    <div class="cw-form" id="cwForm"></div>
    <div class="mg-msg cw-msg" id="cwMsg">칸을 누르고 한 글자씩 써요 ✏️</div>
    <div class="cw-gridwrap">
      <input id="cwIn" class="cw-hidden-in" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="next" aria-label="글자 입력" />
      <div class="cw-grid" id="cwGrid" style="grid-template-columns:repeat(${P.w},1fr);grid-template-rows:repeat(${P.h},1fr);aspect-ratio:${P.w}/${P.h};width:min(100%, ${P.w * 76}px, ${(50 * P.w / P.h).toFixed(1)}vh);--n:${P.w}"></div>
    </div>
    <div class="omok-btns sd-btns">
      <button class="btn ghost small" id="cwHint1">💡 글자 열기</button>
      <button class="btn ghost small" id="cwHint2">🔑 낱말 열기</button>
    </div>
    <div class="sd-stat" id="cwStat"></div>
    <div class="cw-lists" id="cwLists"></div>
  </div>`;
  const grid = el.querySelector('#cwGrid'), msg = el.querySelector('#cwMsg'), inp = el.querySelector('#cwIn'), form = el.querySelector('#cwForm');
  const alive = () => !!el.querySelector('.cw');
  const dirName = d => d === 'a' ? '가로' : '세로';
  // 입력 한 번(칸을 누른 뒤 치는 동안): 시작 위치 pos 와 그때의 칸 글자(base).
  // 숨은 입력창의 글자를 매번 처음부터 칸에 나눠 놓는다 — 한글 조합(거→검→거미) 중에도 칸이 자연스럽게 바뀐다.
  let pos = 0, base = new Map(entry), cur = -1, composing = false, badTimer = null, skip = 0;
  const typed = () => [...inp.value.normalize('NFC').replace(/\s+/g, '')];
  const firstEmpty = W => { const j = W.cells.findIndex(i => !shown(i) && !entry.has(i)); return j < 0 ? 0 : j; };
  // 한글 조합 중에 입력창을 비우면 마지막 글자가 엉뚱한 칸에 다시 들어가는 키보드가 있어, 조합 중이면 비우지 않고 앞 글자 수(skip)만 건너뛴다
  const startSession = (p) => { pos = p; base = new Map(entry); if (composing) skip = typed().length; else { inp.value = ''; skip = 0; } };
  const applyInput = () => {
    if (done || sel < 0) return;
    const W = words[sel], L = W.cells.length; let v = typed(); if (v.length < skip) skip = v.length; v = v.slice(skip);
    entry = new Map(base);
    let p = pos;
    for (const c of v) {
      // 이미 보이는 글자 칸: 같은 글자를 치면 그 칸을 지나가고, 다른 글자면 건너뛰어 다음 빈칸에 쓴다
      while (p < L && shown(W.cells[p]) && sol[W.cells[p]] !== c) p++;
      if (p >= L) break;
      const i = W.cells[p];
      if (!shown(i)) { entry.set(i, c); bad.delete(i); }
      p++;
    }
    while (p < L && shown(W.cells[p])) p++;
    cur = p < L ? W.cells[p] : -1;
    if (!bad.size && msg.textContent.startsWith('아쉬워요')) msg.textContent = '칸을 누르고 한 글자씩 써요 ✏️';
    evaluate(false);
  };
  const filled = W => W.cells.every(i => shown(i) || entry.has(i));
  const right = W => W.cells.every(i => shown(i) || entry.get(i) === sol[i]);
  // 다 채워진 낱말을 맞춰 본다. 맞으면 바로 풀림. 틀린 건 조합이 끝나거나 잠깐 멈추면(또는 엔터) 알려 준다
  const evaluate = (now) => {
    clearTimeout(badTimer);
    let got = 0;
    words.forEach((w, k) => { if (!solved.has(k) && filled(w) && right(w)) { solved.add(k); got++; } });
    if (got) {
      msg.textContent = '딩동댕! ⭕';
      afterChange(true);
      return;
    }
    persist(); draw();
    const W = words[sel];
    if (W && filled(W) && !right(W)) {
      if (now) showBad(); else badTimer = setTimeout(() => { if (alive() && !composing) showBad(); }, 1100);
    }
  };
  const showBad = () => {
    const W = words[sel]; if (!W || !filled(W) || right(W)) return;
    W.cells.forEach(i => { if (!shown(i) && entry.get(i) !== sol[i]) bad.add(i); });
    msg.textContent = '아쉬워요, 빨간 글자를 다시 생각해 봐요 🤔';
    try { navigator.vibrate && navigator.vibrate(60); } catch {}
    grid.classList.remove('shake'); void grid.offsetWidth; grid.classList.add('shake');
    setTimeout(() => grid.classList.remove('shake'), 450);
    draw();
  };
  const draw = () => {
    const W = words[sel];
    const starts = new Map(); for (const w of words) starts.set(w.cells[0], w.num);
    grid.innerHTML = sol.map((ch, i) => {
      if (ch === '.') return '<div class="cw-c blk"></div>';
      const cls = ['cw-c'], show = shown(i);
      if (given.has(i)) cls.push('given'); else if (revealed.has(i) && !words.some((w, k) => solved.has(k) && w.cells.includes(i))) cls.push('hint');
      else if (show) cls.push('ok');
      else if (entry.has(i)) cls.push(bad.has(i) ? 'bad' : 'ent');
      if (W && W.cells.includes(i)) cls.push('inw');
      if (!done && i === cur) cls.push('cur');
      return `<button class="${cls.join(' ')}" data-i="${i}">${starts.has(i) ? `<i>${starts.get(i)}</i>` : ''}${show ? ch : escapeHtml(entry.get(i) || '')}</button>`;
    }).join('');
    const clue = el.querySelector('#cwClue');
    if (W && !done) {
      const pat = W.cells.map(i => shown(i) ? sol[i] : entry.get(i) || '○').join('');
      clue.innerHTML = `<span class="cw-tag">${dirName(W.d)} ${W.num}</span>${W.e ? `<span class="cw-emo">${W.e}</span>` : ''}<span class="cw-txt">${escapeHtml(W.clue)}</span><span class="cw-pat">${escapeHtml(pat)}</span>`;
    }
    const li2 = d => words.map((w, k) => w.d !== d ? '' : `<li data-k="${k}" class="${solved.has(k) ? 'done' : ''}${k === sel ? ' on' : ''}"><b>${w.num}</b>${w.e ? `<span>${w.e}</span>` : ''}${escapeHtml(w.clue)}${solved.has(k) ? ` <em>${w.w}</em>` : ''}</li>`).join('');
    el.querySelector('#cwLists').innerHTML = `<div><h4>가로 →</h4><ul>${li2('a')}</ul></div><div><h4>세로 ↓</h4><ul>${li2('d')}</ul></div>`;
    el.querySelector('#cwStat').textContent = `${solved.size}/${words.length} 낱말 · 힌트 ${hints}번 · 지금이면 ${cwStarStr(starsNow())}`;
  };
  // 힌트·교차로 낱말의 모든 칸이 드러나면 맞힌 것으로 친다
  const autoSolve = () => { words.forEach((w, k) => { if (!solved.has(k) && w.cells.every(shown)) solved.add(k); }); };
  const finish = () => {
    done = true; clearInterval(timer); clearTimeout(badTimer); persist(); sel = -1; cur = -1; inp.blur();
    const stars = starsNow(), key = cwKey(T.id);
    if (u) {
      const a = cwStarsOf(T.id, u); a[li] = Math.max(a[li], stars);
      state.scores[u.id] = state.scores[u.id] || {};
      state.scores[u.id][key] = normStat(state.scores[u.id][key]); state.scores[u.id][key].stars = a;
      recordStat(key, { result: 'win', best: cwSum(a) });
    }
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = cwAggFmt();
    grid.classList.add('solved');
    el.querySelector('#cwClue').innerHTML = `<span class="cw-win">완성! 🎉 <b>${cwStarStr(stars)}</b> · ${sudokuTime(time)}</span>`;
    form.innerHTML = `${li < T.puzzles.length - 1 ? '<button class="btn" type="button" id="cwNext">다음 단계 ▶</button>' : ''}<button class="btn ghost" type="button" id="cwLv">단계 고르기</button>`;
    msg.textContent = li < T.puzzles.length - 1 ? `${li + 2}단계가 열렸어요` : `${T.label} 10단계를 모두 깼어요! 👏`;
    const nx = el.querySelector('#cwNext'); if (nx) nx.onclick = () => runCrossword(el, T, li + 1, null);
    el.querySelector('#cwLv').onclick = () => cwPickLevel(el, T);
    draw();
  };
  // 낱말이 풀렸거나 힌트로 글자가 열린 뒤: 드러난 칸의 내 글자는 지우고, 풀린 낱말이면 다음 낱말 빈칸으로
  const afterChange = (fromTyping) => {
    autoSolve();
    for (const i of [...entry.keys()]) if (shown(i)) { entry.delete(i); bad.delete(i); }
    if (solved.size === words.length) { finish(); return; }
    if (solved.has(sel)) { sel = nextUnsolved(sel); startSession(firstEmpty(words[sel])); cur = words[sel].cells[pos]; }
    else if (fromTyping) { /* 같은 낱말 계속 */ }
    else { startSession(firstEmpty(words[sel])); cur = words[sel].cells[pos]; }
    persist(); draw();
  };
  const choose = (k, p) => {
    if (done) return;
    sel = k; const W = words[k];
    startSession(p == null ? firstEmpty(W) : p);
    let q = pos; while (q < W.cells.length && shown(W.cells[q])) q++;
    cur = q < W.cells.length ? W.cells[q] : -1;
    draw(); inp.focus();
  };
  // 칸을 눌러도 숨은 입력창의 포커스(키보드)가 빠지지 않게
  let lastTap = -1;   // 같은 칸을 두 번 눌러야 가로↔세로가 바뀐다
  grid.addEventListener('mousedown', e => e.preventDefault());
  grid.onclick = e => {
    const b = e.target.closest('.cw-c[data-i]'); if (!b || done) return; const i = +b.dataset.i;
    const ks = words.map((w, k) => w.cells.includes(i) ? k : -1).filter(k => k >= 0);
    if (!ks.length) return;
    // 방금 누른 칸을 또 누르면 가로↔세로를 바꾼다. 아니면 지금 낱말 → 아직 못 푼 낱말 순
    const k = i === lastTap && ks.includes(sel) && ks.length > 1 ? ks.find(x => x !== sel)
      : ks.includes(sel) && !solved.has(sel) ? sel : (ks.find(x => !solved.has(x)) ?? ks[0]);
    lastTap = i; choose(k, words[k].cells.indexOf(i));
  };
  el.querySelector('#cwLists').onclick = e => { const li3 = e.target.closest('li[data-k]'); if (li3) { lastTap = -1; choose(+li3.dataset.k); } };
  inp.addEventListener('compositionstart', () => { composing = true; });
  inp.addEventListener('compositionend', () => { composing = false; setTimeout(applyInput, 0); });
  inp.addEventListener('input', applyInput);
  inp.addEventListener('keydown', e => {
    if (done || sel < 0 || e.isComposing) return;
    const W = words[sel];
    if (e.key === 'Enter') {
      e.preventDefault();
      setTimeout(() => {   // 조합 중인 마지막 글자가 들어온 뒤에 본다
        applyInput();
        if (solved.has(sel) || done) return;
        if (!filled(W)) { msg.textContent = '아직 빈칸이 있어요'; return; }
        showBad();
      }, 0);
      return;
    }
    if (e.key === 'Backspace' && typed().length <= skip) {
      // 친 글자가 없을 때 지우기: 지금 칸에 글자가 있으면 그것을, 없으면 앞 칸 글자를 지운다
      e.preventDefault();
      const here = W.cells[pos];
      if (here != null && !shown(here) && entry.has(here)) entry.delete(here);
      else {
        let q = pos - 1; while (q >= 0 && shown(W.cells[q])) q--;
        if (q < 0) return;
        entry.delete(W.cells[q]); pos = q;
      }
      bad.delete(W.cells[pos]); startSession(pos); cur = W.cells[pos];
      persist(); draw();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (typed().length > skip) return;
      e.preventDefault();
      const fwd = e.key === (W.d === 'a' ? 'ArrowRight' : 'ArrowDown'), back = e.key === (W.d === 'a' ? 'ArrowLeft' : 'ArrowUp');
      if (!fwd && !back) return;
      let q = pos + (fwd ? 1 : -1); while (q >= 0 && q < W.cells.length && shown(W.cells[q])) q += fwd ? 1 : -1;
      if (q < 0 || q >= W.cells.length) return;
      startSession(q); cur = W.cells[q]; draw();
    }
  });
  el.querySelector('#cwHint1').onclick = () => {
    if (done || sel < 0) return;
    const W = words[sel];
    // 지금 글자 칸부터 — 그 칸이 이미 맞았거나 보이면 낱말에서 아직 안 맞은 첫 칸
    const i = (cur >= 0 && !shown(cur) && entry.get(cur) !== sol[cur]) ? cur : W.cells.find(x => !shown(x) && entry.get(x) !== sol[x]) ?? W.cells.find(x => !shown(x));
    if (i == null) return;
    revealed.add(i); hints++; msg.textContent = '💡 한 글자를 열었어요'; afterChange(false);
    if (!done) inp.focus();
  };
  el.querySelector('#cwHint2').onclick = () => {
    if (done || sel < 0) return;
    const hid = words[sel].cells.filter(x => !shown(x)); if (!hid.length) return;
    hid.forEach(i => revealed.add(i)); hints += 2; msg.textContent = `🔑 '${words[sel].w}' — 낱말 열기는 힌트 2번이에요`; afterChange(false);
  };
  // ‹ 뒤로 = 단계 고르기. 하던 판(써 넣은 글자 포함)은 저장돼 '이어 하기'로 돌아온다
  document.getElementById('gameBack').onclick = () => { clearInterval(timer); clearTimeout(badTimer); persist(); cwPickLevel(el, T); };
  timer = setInterval(() => {
    if (!alive()) { clearInterval(timer); return; }
    if (document.hidden || done) return;
    time++; const t = el.querySelector('#cwTime'); if (t) t.textContent = sudokuTime(time);
    if (time % 5 === 0) persist();
  }, 1000);
  autoSolve();
  if (sel >= 0) { startSession(firstEmpty(words[sel])); cur = words[sel].cells[pos]; }
  draw(); persist();
}

// ── 미니게임: 소나기 (타자 연습) ── (내부 id·기록 키는 처음 이름 yeoubi 그대로)─────────────────────
// 한메타자교사 '베네치아'·한컴 '산성비'처럼 떨어지는 낱말을 쳐서 없애 우리 문화재를 지킨다.
// 한글·영어·섞어 3가지, 1~5단계(낱말 20개마다 한 단계씩 올라감). 기록은 갈래별 최고 점수.
const YB_MODES = [
  { key: 'yeoubi_ko',  id: 'ko',  label: '한글',  desc: '낱말 → 속담' },
  { key: 'yeoubi_en',  id: 'en',  label: '영어',  desc: '교육부 기본 어휘' },
  { key: 'yeoubi_mix', id: 'mix', label: '섞어',  desc: '한글·영어 번갈아' },
];
const YB_STAGE = [   // 떨어지는 빠르기(화면 높이/초) · 새 낱말 간격(초)
  { fall: 0.055, gap: 2.6, desc: '아주 느림' },
  { fall: 0.070, gap: 2.3, desc: '느림' },
  { fall: 0.085, gap: 2.0, desc: '보통' },
  { fall: 0.090, gap: 2.4, desc: '빠름' },
  { fall: 0.070, gap: 3.4, desc: '긴 문장' },
];
const YB_STAGE_DESC = { ko: ['두 글자', '세 글자', '네 글자까지', '두 낱말', '속담'], en: ['2~3글자', '4글자', '5~6글자', '6~8글자', '9글자 이상'] };
const ybFmt = s => s ? `${s.plays}판 · 최고 ${(s.best || 0).toLocaleString('ko-KR')}점` : '아직 기록 없음';
function yeoubiAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = YB_MODES.map(m => { const s = getStat(m.key, u); return s && s.plays ? `${m.label} ${(s.best || 0).toLocaleString('ko-KR')}` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 타수 — 한글은 자모를 하나씩 누르는 수로 센다(ㅘ·ㅢ 같은 겹모음, ㄳ·ㄺ 같은 겹받침은 2타)
function ybStrokes(t) {
  const VV = new Set([9, 10, 11, 14, 15, 16, 19]);                 // 중성 인덱스: ㅘㅙㅚㅝㅞㅟㅢ
  const JJ = new Set([3, 5, 6, 9, 10, 11, 12, 13, 14, 15, 18]);    // 종성 인덱스: ㄳㄵㄶㄺㄻㄼㄽㄾㄿㅀㅄ
  let n = 0;
  for (const ch of t) {
    const c = ch.codePointAt(0) - 0xAC00;
    if (c >= 0 && c < 11172) { const jung = Math.floor((c % 588) / 28), jong = c % 28; n += 1 + (VV.has(jung) ? 2 : 1) + (jong ? (JJ.has(jong) ? 2 : 1) : 0); }
    else n += 1;
  }
  return n;
}
// 지켜야 할 우리 문화재 8곳 — 작은 크기에서도 알아보게 실루엣 위주
const YB_SITES = [
  { name: '경회루', svg: '<rect x="4" y="44" width="52" height="6" fill="#9ca3af"/><g fill="#b91c1c"><rect x="8" y="27" width="3" height="17"/><rect x="18" y="27" width="3" height="17"/><rect x="28.5" y="27" width="3" height="17"/><rect x="39" y="27" width="3" height="17"/><rect x="49" y="27" width="3" height="17"/></g><rect x="6" y="25" width="48" height="3" fill="#7c2d12"/><path d="M2 25 Q30 4 58 25 Q30 18 2 25Z" fill="#475569"/><path d="M14 14 Q30 4 46 14" stroke="#334155" stroke-width="2" fill="none"/>' },
  { name: '숭례문', svg: '<rect x="6" y="36" width="48" height="14" fill="#a8a29e"/><path d="M24 50 V42 Q30 34 36 42 V50Z" fill="#1f2937"/><rect x="12" y="27" width="36" height="9" fill="#b91c1c"/><path d="M4 28 Q30 16 56 28 Q30 23 4 28Z" fill="#475569"/><rect x="16" y="15" width="28" height="7" fill="#b91c1c"/><path d="M8 16 Q30 2 52 16 Q30 10 8 16Z" fill="#475569"/>' },
  { name: '첨성대', svg: '<rect x="14" y="46" width="32" height="4" fill="#a8a29e"/><path d="M18 46 Q14 30 22 14 H38 Q46 30 42 46Z" fill="#d6c7a1"/><g stroke="#a8946a" stroke-width="1"><line x1="17" y1="40" x2="43" y2="40"/><line x1="17" y1="34" x2="43" y2="34"/><line x1="19" y1="28" x2="41" y2="28"/><line x1="20" y1="22" x2="40" y2="22"/></g><rect x="27" y="26" width="6" height="6" fill="#3f3f46"/><rect x="20" y="10" width="20" height="4" fill="#a8946a"/>' },
  { name: '다보탑', svg: '<rect x="12" y="44" width="36" height="6" fill="#a8a29e"/><rect x="18" y="34" width="24" height="10" fill="#d6d3d1"/><rect x="21" y="36" width="3" height="8" fill="#a8a29e"/><rect x="36" y="36" width="3" height="8" fill="#a8a29e"/><rect x="14" y="31" width="32" height="3" fill="#a8a29e"/><path d="M20 31 L24 22 H36 L40 31Z" fill="#d6d3d1"/><path d="M22 22 L26 15 H34 L38 22Z" fill="#c4c0bb"/><rect x="25" y="11" width="10" height="4" fill="#a8a29e"/><rect x="29" y="3" width="2" height="8" fill="#78716c"/>' },
  { name: '대웅전', svg: '<rect x="4" y="44" width="52" height="6" fill="#a8a29e"/><rect x="8" y="28" width="44" height="16" fill="#e7d4b5"/><g fill="#b45309"><rect x="10" y="28" width="3" height="16"/><rect x="21" y="28" width="3" height="16"/><rect x="36" y="28" width="3" height="16"/><rect x="47" y="28" width="3" height="16"/></g><rect x="26" y="32" width="8" height="12" fill="#7c2d12"/><path d="M1 29 Q30 8 59 29 Q30 22 1 29Z" fill="#475569"/><rect x="26" y="20" width="8" height="4" fill="#fbbf24"/>' },
  { name: '청와대', svg: '<rect x="4" y="46" width="52" height="4" fill="#9ca3af"/><rect x="8" y="30" width="44" height="16" fill="#f5f5f4"/><g fill="#d6d3d1"><rect x="12" y="32" width="3" height="14"/><rect x="21" y="32" width="3" height="14"/><rect x="36" y="32" width="3" height="14"/><rect x="45" y="32" width="3" height="14"/></g><rect x="27" y="35" width="6" height="11" fill="#78716c"/><path d="M2 31 Q30 10 58 31 Q30 24 2 31Z" fill="#2563eb"/><path d="M12 22 Q30 12 48 22" stroke="#1d4ed8" stroke-width="2" fill="none"/>' },
  { name: '석가탑', svg: '<rect x="14" y="44" width="32" height="6" fill="#a8a29e"/><rect x="18" y="36" width="24" height="8" fill="#d6d3d1"/><rect x="15" y="33" width="30" height="3" fill="#a8a29e"/><rect x="21" y="27" width="18" height="6" fill="#d6d3d1"/><rect x="18" y="24" width="24" height="3" fill="#a8a29e"/><rect x="23" y="19" width="14" height="5" fill="#d6d3d1"/><rect x="20" y="16" width="20" height="3" fill="#a8a29e"/><rect x="25" y="12" width="10" height="4" fill="#d6d3d1"/><rect x="29" y="4" width="2" height="8" fill="#78716c"/>' },
  { name: '화성 팔달문', svg: '<rect x="2" y="34" width="56" height="16" fill="#b8a98f"/><g fill="#9c8b70"><rect x="2" y="30" width="6" height="4"/><rect x="12" y="30" width="6" height="4"/><rect x="42" y="30" width="6" height="4"/><rect x="52" y="30" width="6" height="4"/></g><path d="M24 50 V42 Q30 35 36 42 V50Z" fill="#1f2937"/><rect x="18" y="22" width="24" height="12" fill="#b91c1c"/><path d="M12 23 Q30 10 48 23 Q30 18 12 23Z" fill="#475569"/>' },
];
let ybRunning = null;   // 진행 중인 판의 정리 함수(다른 화면으로 나가면 멈춤)
function startYeoubi(el) {
  if (ybRunning) { ybRunning(); ybRunning = null; }
  document.body.classList.remove('yb-playing');
  document.getElementById('gameBack').onclick = () => showView('hub');
  let mode = 'ko'; try { mode = localStorage.getItem('gw-yb-mode') || 'ko'; } catch {}
  const draw = () => {
    const md = YB_MODES.find(m => m.id === mode) || YB_MODES[0];
    el.innerHTML = `<div class="mg omok-pick yb-pick">
      <div class="mg-msg">🌧️ 소나기 — 떨어지는 낱말을 쳐서 문화재를 지켜요</div>
      <div class="yb-modes">${YB_MODES.map(m => `<button class="chip-btn${m.id === mode ? ' on' : ''}" data-m="${m.id}">${m.label}<small>${m.desc}</small></button>`).join('')}</div>
      <div class="sd-help">${escapeHtml(md.label)} 최고 기록: ${escapeHtml(ybFmt(getStat(md.key)))}</div>
      <div class="omok-levels">
        ${YB_STAGE.map((s, i) => `<button data-lv="${i}">${i + 1}단계부터<small>${(mode === 'en' ? YB_STAGE_DESC.en : YB_STAGE_DESC.ko)[i]} · ${s.desc}</small></button>`).join('')}
      </div>
      <div class="sd-help">낱말을 치고 <b>엔터</b>(또는 스페이스)를 누르면 사라져요. 노란 낱말은 행운 또는 장난이 숨어 있어요.<br>폰보다 <b>PC·노트북 키보드</b>로 하면 더 좋아요.</div>
    </div>`;
    el.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { mode = b.dataset.m; try { localStorage.setItem('gw-yb-mode', mode); } catch {} draw(); });
    el.querySelectorAll('[data-lv]').forEach(b => b.onclick = () => runYeoubi(el, mode, +b.dataset.lv));
  };
  draw();
}
function runYeoubi(el, mode, startLv) {
  const md = YB_MODES.find(m => m.id === mode);
  const S = { lv: startLv, cleared: 0, score: 0, strokes: 0, tries: 0, hits: 0, t: 0, nextSpawn: 0.6, words: [], hp: YB_SITES.map(() => 2),
              slowT: 0, fastT: 0, freezeT: 0, hideT: 0, over: false, paused: false, extra: 1, seq: 0 };
  document.body.classList.add('yb-playing');
  el.innerHTML = `<div class="mg yeoubi">
    <div class="yb-hud">
      <button class="yb-quit" id="ybQuit">‹ 그만</button>
      <span>🌧️ <b id="ybLv"></b></span><span>★ <b id="ybScore">0</b></span><span>⌨ <b id="ybSpm">0</b>타</span>
      <span class="yb-fx" id="ybFx"></span>
    </div>
    <div class="yb-stage" id="ybStage">
      <div class="yb-sun">⛅</div>
      <div class="yb-sites" id="ybSites">${YB_SITES.map((s, i) => `<div class="yb-site" data-i="${i}" title="${s.name}"><svg viewBox="0 0 60 50">${s.svg}</svg><small>${s.name}</small></div>`).join('')}</div>
      <div class="yb-water"></div>
      <div class="yb-msg" id="ybMsg"></div>
    </div>
    <form class="yb-input" id="ybForm" autocomplete="off">
      <input id="ybIn" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="${mode === 'en' ? 'type here' : '여기에 입력'}">
      <button type="submit">⏎</button>
    </form>
  </div>`;
  const stage = el.querySelector('#ybStage'), sitesEl = el.querySelector('#ybSites'), inp = el.querySelector('#ybIn');
  const $ = id => el.querySelector('#' + id);
  // 폰 화면 키보드가 올라오면 보이는 영역(visualViewport)에 맞춰 게임판 크기를 다시 잡는다
  const fit = () => {
    const vv = window.visualViewport;
    document.body.style.setProperty('--yb-top', (vv ? vv.offsetTop : 0) + 'px');
    document.body.style.setProperty('--yb-h', (vv ? vv.height : innerHeight) + 'px');
  };
  fit();
  window.visualViewport && visualViewport.addEventListener('resize', fit);
  window.visualViewport && visualViewport.addEventListener('scroll', fit);
  const pickWord = () => {
    const lang = mode === 'mix' ? (S.seq++ % 2 ? 'en' : 'ko') : mode;
    const list = YB_WORDS[lang][Math.min(S.lv, 4)];
    let w; for (let k = 0; k < 8; k++) { w = list[Math.floor(Math.random() * list.length)]; if (!S.words.some(x => x.text === w)) break; }
    return w;
  };
  const spawn = (special) => {
    const text = pickWord(); const W = stage.clientWidth;
    const lane = Math.floor(Math.random() * YB_SITES.length);
    const span = document.createElement('div');
    span.className = 'yb-word' + (special ? ' special' : '');
    span.textContent = text;
    stage.appendChild(span);
    const w = span.offsetWidth;
    let x = (lane + 0.5) * W / YB_SITES.length - w / 2; x = Math.max(4, Math.min(W - w - 4, x));
    S.words.push({ text, lane, x, y: -28, el: span, special: !!special, w });
  };
  const siteTop = () => sitesEl.offsetTop + 8;
  const drawSites = () => sitesEl.querySelectorAll('.yb-site').forEach((d, i) => { d.classList.toggle('cracked', S.hp[i] === 1); d.classList.toggle('ruin', S.hp[i] <= 0); });
  const flash = (t, cls) => { const m = $('ybMsg'); m.textContent = t; m.className = 'yb-msg show ' + (cls || ''); clearTimeout(flash.t); flash.t = setTimeout(() => { m.className = 'yb-msg'; }, 1400); };
  const beep = (f, d, type) => { try { if (!sfxEnabled()) return; const c = sfxCtx(); if (!c) return; const o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.6, t + d);
    g.gain.setValueAtTime(0.08, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(g).connect(sfx.master); o.start(t); o.stop(t + d + 0.02); } catch {} };
  const hud = () => {
    $('ybLv').textContent = `${Math.min(S.lv, 4) + 1}단계${S.lv > 4 ? '+' + (S.lv - 4) : ''}`;
    $('ybScore').textContent = S.score.toLocaleString('ko-KR');
    $('ybSpm').textContent = S.t > 3 ? Math.round(S.strokes / (S.t / 60)) : 0;
    const fx = [S.freezeT > 0 && '❄️ 얼음', S.slowT > 0 && '🐢 거북이', S.fastT > 0 && '⚡ 번개', S.hideT > 0 && '🙈 숨바꼭질'].filter(Boolean);
    $('ybFx').textContent = fx.join(' ');
  };
  const SPECIALS = [
    ['🌊 싹쓸이! 낱말이 모두 씻겨 갔어요', () => { S.words.forEach(w => { S.score += 5; w.el.remove(); }); S.words = []; }],
    ['❄️ 얼음! 5초 동안 멈춰요', () => { S.freezeT = 5; }],
    ['🧱 재건! 문화재 하나를 고쳤어요', () => { const i = S.hp.findIndex(h => h < 2 && h >= 0); const j = S.hp.indexOf(0); const k = j >= 0 ? j : i; if (k >= 0) S.hp[k] = 2; drawSites(); }],
    ['🐢 거북이! 6초 동안 느려져요', () => { S.slowT = 6; }],
    ['⚡ 번개! 5초 동안 빨라져요', () => { S.fastT = 5; }],
    ['🙈 숨바꼭질! 3초 동안 글자가 숨어요', () => { S.hideT = 3; }],
    ['🐝 벌떼! 낱말이 한꺼번에 쏟아져요', () => { for (let k = 0; k < 4; k++) setTimeout(() => !S.over && spawn(false), k * 250); }],
  ];
  const submit = (raw) => {
    if (S.over) return;
    const t = raw.replace(/\s+/g, ' ').trim(); if (!t) return;
    S.tries++;
    const norm = s => s.toLowerCase();
    const cands = S.words.filter(w => norm(w.text) === norm(t));
    if (!cands.length) { inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake'); beep(140, 0.12, 'sawtooth'); return; }
    const w = cands.reduce((a, b) => (b.y > a.y ? b : a));
    S.words.splice(S.words.indexOf(w), 1);
    const H = stage.clientHeight, stk = ybStrokes(w.text);
    const gain = stk * (Math.min(S.lv, 4) + 1) + Math.max(0, Math.round((1 - w.y / H) * 10 * (Math.min(S.lv, 4) + 1)));
    S.score += gain; S.strokes += stk; S.hits++; S.cleared++;
    w.el.classList.add('pop'); setTimeout(() => w.el.remove(), 250);
    beep(520 + Math.min(stk, 20) * 20, 0.08);
    if (w.special) { const sp = SPECIALS[Math.floor(Math.random() * SPECIALS.length)]; sp[1](); flash(sp[0], 'special'); }
    if (S.cleared % 20 === 0) { S.lv++; flash(S.lv <= 4 ? `🌦️ ${S.lv + 1}단계!` : '🌦️ 더 빨라져요!', 'up'); }
    hud();
  };
  el.querySelector('#ybForm').onsubmit = (e) => { e.preventDefault(); setTimeout(() => { submit(inp.value); inp.value = ''; }, 0); };
  inp.addEventListener('input', (e) => {
    if (e.isComposing) return;
    const v = inp.value;
    if (/\s$/.test(v) && S.words.some(w => w.text.toLowerCase() === v.trim().replace(/\s+/g, ' ').toLowerCase())) { submit(v); inp.value = ''; }
  });
  const gameOver = () => {
    S.over = true;
    const spm = S.t > 3 ? Math.round(S.strokes / (S.t / 60)) : 0, acc = S.tries ? Math.round(S.hits / S.tries * 100) : 0;
    recordStat(md.key, { best: S.score });
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = yeoubiAggFmt();
    inp.blur();
    const box = document.createElement('div'); box.className = 'yb-over';
    box.innerHTML = `<b>문화재가 모두 무너졌어요 🌧️</b>
      <div>점수 <b>${S.score.toLocaleString('ko-KR')}</b> · ${Math.min(S.lv, 4) + 1}단계${S.lv > 4 ? '+' + (S.lv - 4) : ''}까지</div>
      <div>분당 <b>${spm}</b>타 · 정확도 <b>${acc}%</b> · 없앤 낱말 ${S.hits}개</div>
      <div class="yb-over-btns"><button class="btn primary" id="ybAgain">다시 하기</button><button class="btn ghost" id="ybBack">단계 선택</button></div>`;
    stage.appendChild(box);
    box.querySelector('#ybAgain').onclick = () => { cleanup(); runYeoubi(el, mode, startLv); };
    box.querySelector('#ybBack').onclick = () => startYeoubi(el);
  };
  let raf = 0, last = performance.now();
  const loop = (now) => {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (S.over || document.hidden || !el.querySelector('.yeoubi')) return;
    S.t += dt;
    ['slowT', 'fastT', 'freezeT', 'hideT'].forEach(k => { if (S[k] > 0) S[k] = Math.max(0, S[k] - dt); });
    stage.classList.toggle('hidewords', S.hideT > 0);
    const H = stage.clientHeight, cfg = YB_STAGE[Math.min(S.lv, 4)], boost = 1 + Math.max(0, S.lv - 4) * 0.1;
    const mul = (S.freezeT > 0 ? 0 : 1) * (S.slowT > 0 ? 0.5 : 1) * (S.fastT > 0 ? 1.6 : 1) * boost;
    S.nextSpawn -= dt * (S.freezeT > 0 ? 0 : 1);
    if (S.nextSpawn <= 0) { spawn(Math.random() < 0.1); S.nextSpawn = cfg.gap / boost * (0.8 + Math.random() * 0.4); }
    const top = siteTop();
    for (const w of [...S.words]) {
      w.y += cfg.fall * H * mul * dt;
      w.el.style.transform = `translate(${w.x}px, ${w.y}px)`;
      if (w.y + 22 >= top) {
        S.words.splice(S.words.indexOf(w), 1); w.el.classList.add('splash'); setTimeout(() => w.el.remove(), 300);
        if (!w.special && S.hp[w.lane] > 0) { S.hp[w.lane]--; drawSites(); beep(90, 0.2, 'triangle'); if (S.hp[w.lane] === 0) flash(`💥 ${YB_SITES[w.lane].name}이(가) 무너졌어요`, 'bad'); }
        if (S.hp.every(h => h <= 0)) { gameOver(); return; }
      }
    }
    if (Math.floor(S.t * 4) !== Math.floor((S.t - dt) * 4)) hud();
  };
  const cleanup = () => {
    cancelAnimationFrame(raf); S.over = true;
    window.visualViewport && visualViewport.removeEventListener('resize', fit);
    window.visualViewport && visualViewport.removeEventListener('scroll', fit);
    document.body.classList.remove('yb-playing');
  };
  ybRunning = cleanup;
  const quit = () => { if (!S.over && S.score > 0) recordStat(md.key, { best: S.score }); cleanup(); startYeoubi(el); };
  $('ybQuit').onclick = quit;
  document.getElementById('gameBack').onclick = quit;
  hud(); drawSites();
  raf = requestAnimationFrame((t) => { last = t; loop(t); });
  inp.focus();
}

// ── 미니게임: 그랑프리 (탑다운 F1 — 실제 모양 서킷, 화면이 내 차를 따라 회전) ─────────────
// 위에서 내려다본 도트 F1. 12대 중 꼴찌에서 출발해 4바퀴 동안 추월한다.
// 쉬움 = 가속 자동 + 핸들만 · 보통 = 가속·브레이크 직접. 기록은 모드별 최고 순위(낮을수록 좋음) + 최고 랩 타임.
const GP_MODES = [
  { key: 'gp_easy',   label: '쉬움', desc: '가속 자동 · 핸들만', auto: true,  amp: 0.6, steer: 90, ai: [0.78, 0.92] },
  { key: 'gp_normal', label: '보통', desc: '가속·브레이크 직접', auto: false, amp: 1.0, steer: 96, ai: [0.86, 0.98] },
];
const GP_LAPS = 4, GP_LEN = 7200, GP_VMAX = 300, GP_HALF = 46;   // 한 바퀴 길이·최고 속도(km/h로 표시)·도로 반폭(세계 단위)
// 출전국 — 내 차는 태극기, AI 11대는 아래 14개국 중 매 경기 무작위. color = 차체 색
const GP_ME = { code: 'kr', name: '대한민국', flag: '🇰🇷', color: '#f8fafc' };
const GP_NATIONS = [
  { code: 'jp', name: '일본', flag: '🇯🇵', color: '#dc2626' }, { code: 'us', name: '미국', flag: '🇺🇸', color: '#1e3a8a' },
  { code: 'gb', name: '영국', flag: '🇬🇧', color: '#0f766e' }, { code: 'fr', name: '프랑스', flag: '🇫🇷', color: '#2563eb' },
  { code: 'es', name: '스페인', flag: '🇪🇸', color: '#f59e0b' }, { code: 'cn', name: '중국', flag: '🇨🇳', color: '#b91c1c' },
  { code: 'au', name: '호주', flag: '🇦🇺', color: '#eab308' }, { code: 'vn', name: '베트남', flag: '🇻🇳', color: '#f97316' },
  { code: 'ng', name: '나이지리아', flag: '🇳🇬', color: '#15803d' }, { code: 'in', name: '인도', flag: '🇮🇳', color: '#0ea5e9' },
  { code: 'th', name: '태국', flag: '🇹🇭', color: '#7c3aed' }, { code: 'eg', name: '이집트', flag: '🇪🇬', color: '#334155' },
  { code: 'il', name: '이스라엘', flag: '🇮🇱', color: '#60a5fa' }, { code: 'tr', name: '튀르키예', flag: '🇹🇷', color: '#e11d48' },
];
// 차 위에 얹는 작은 국기(가로 w × 세로 h 픽셀) — 작은 크기에서도 알아보게 단순화
function gpFlag(g, code, x, y, w, h) {
  const F = (c, a, b, ww, hh) => { g.fillStyle = c; g.fillRect(x + a * w, y + b * h, ww * w, hh * h); };
  const circ = (c, cx, cy, r) => { g.fillStyle = c; g.beginPath(); g.arc(x + cx * w, y + cy * h, r * h, 0, Math.PI * 2); g.fill(); };
  const star = (c, cx, cy, r) => { g.fillStyle = c; g.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; g.lineTo(x + cx * w + Math.cos(a) * rr * h, y + cy * h + Math.sin(a) * rr * h); } g.closePath(); g.fill(); };
  switch (code) {
    case 'kr': F('#fff', 0, 0, 1, 1);
      g.fillStyle = '#cd2e3a'; g.beginPath(); g.arc(x + .5 * w, y + .5 * h, .26 * h, Math.PI, 0); g.fill();
      g.fillStyle = '#0047a0'; g.beginPath(); g.arc(x + .5 * w, y + .5 * h, .26 * h, 0, Math.PI); g.fill();
      [[.14, .16], [.78, .16], [.14, .72], [.78, .72]].forEach(([a, b]) => F('#111', a, b, .1, .14)); break;
    case 'jp': F('#fff', 0, 0, 1, 1); circ('#bc002d', .5, .5, .3); break;
    case 'us': for (let i = 0; i < 7; i++) F(i % 2 ? '#fff' : '#b22234', 0, i / 7, 1, 1 / 7); F('#3c3b6e', 0, 0, .45, 4 / 7); break;
    case 'gb': F('#012169', 0, 0, 1, 1);
      g.strokeStyle = '#fff'; g.lineWidth = h * .22; g.beginPath(); g.moveTo(x, y); g.lineTo(x + w, y + h); g.moveTo(x + w, y); g.lineTo(x, y + h); g.stroke();
      g.strokeStyle = '#c8102e'; g.lineWidth = h * .08; g.stroke();
      F('#fff', .4, 0, .2, 1); F('#fff', 0, .36, 1, .28); F('#c8102e', .45, 0, .1, 1); F('#c8102e', 0, .42, 1, .16); break;
    case 'fr': F('#0055a4', 0, 0, 1 / 3, 1); F('#fff', 1 / 3, 0, 1 / 3, 1); F('#ef4135', 2 / 3, 0, 1 / 3, 1); break;
    case 'es': F('#aa151b', 0, 0, 1, 1); F('#f1bf00', 0, .25, 1, .5); break;
    case 'cn': F('#de2910', 0, 0, 1, 1); star('#ffde00', .2, .3, .22); break;
    case 'au': F('#012169', 0, 0, 1, 1); F('#fff', 0, .2, .45, .1); F('#fff', .18, 0, .1, .45); F('#c8102e', 0, .22, .45, .05); F('#c8102e', .2, 0, .05, .45); star('#fff', .72, .55, .16); star('#fff', .25, .75, .18); break;
    case 'vn': F('#da251d', 0, 0, 1, 1); star('#ffff00', .5, .52, .34); break;
    case 'ng': F('#008751', 0, 0, 1 / 3, 1); F('#fff', 1 / 3, 0, 1 / 3, 1); F('#008751', 2 / 3, 0, 1 / 3, 1); break;
    case 'in': F('#ff9933', 0, 0, 1, 1 / 3); F('#fff', 0, 1 / 3, 1, 1 / 3); F('#138808', 0, 2 / 3, 1, 1 / 3); circ('#000080', .5, .5, .11); break;
    case 'th': F('#a51931', 0, 0, 1, 1); F('#f4f5f8', 0, 1 / 6, 1, 4 / 6); F('#2d2a4a', 0, 2 / 6, 1, 2 / 6); break;
    case 'eg': F('#ce1126', 0, 0, 1, 1 / 3); F('#fff', 0, 1 / 3, 1, 1 / 3); F('#000', 0, 2 / 3, 1, 1 / 3); circ('#c09300', .5, .5, .1); break;
    case 'il': F('#fff', 0, 0, 1, 1); F('#0038b8', 0, .1, 1, .14); F('#0038b8', 0, .76, 1, .14);
      g.strokeStyle = '#0038b8'; g.lineWidth = Math.max(1, h * .06); [[-1], [1]].forEach(([sg]) => { g.beginPath(); for (let i = 0; i < 3; i++) { const a = -Math.PI / 2 * sg + i * Math.PI * 2 / 3; g.lineTo(x + .5 * w + Math.cos(a) * .2 * h, y + .5 * h + Math.sin(a) * .2 * h * sg); } g.closePath(); g.stroke(); }); break;
    case 'tr': F('#e30a17', 0, 0, 1, 1); circ('#fff', .38, .5, .26); circ('#e30a17', .44, .5, .21); star('#fff', .62, .5, .14); break;
  }
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1; g.strokeRect(x + .5, y + .5, w - 1, h - 1);
}
const GP_ADS = ['한빛타이어', '거북오일', '무궁화모터스', '소나기음료', '다보은행', '첨성텔레콤', '백두라면', '한라전자'];
const gpTime = ms => { const s = ms / 1000; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`; };
const gpFmt = s => s ? `${s.plays}경기 · 최고 ${s.best != null ? s.best + '위' : '-'}${s.lap ? ' · 랩 ' + gpTime(s.lap) : ''}` : '아직 기록 없음';
function gpAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = GP_MODES.map(m => { const s = getStat(m.key, u); return s && s.plays ? `${m.label} ${s.best}위` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 레이스 단계 = 14개국 수도 코스(나라 이름 가나다순). shape: 서킷 모양(꼭짓점 다각형 p + 코너 반지름 r) — 단계가 오를수록 꺾임이 많고 헤어핀이 좁아지며 도로도 좁아진다.
// ground: 잔디 두 줄 색 · scene: 길가 풍경 · half: 도로 반폭 · ai: AI 속도 가산
const GP_TRACKS = [
  { code: 'ng', country: '나이지리아', city: '아부자',      shape: { r: 230, p: [[10,62],[90,62],[96,30],[60,8],[20,10],[4,36]] }, half: 48, ground: ['#9bbf5a', '#a9c968'], scene: 'savanna' },
  { code: 'us', country: '미국',       city: '워싱턴 D.C.', shape: { r: 170, p: [[8,64],[92,64],[92,14],[60,6],[40,24],[8,20]] }, half: 47, ground: ['#3f8f3a', '#4aa443'], scene: 'tree' },
  { code: 'vn', country: '베트남',     city: '하노이',      shape: { r: 130, p: [[8,64],[80,64],[96,44],[80,10],[54,10],[48,30],[30,30],[22,8],[6,16]] }, half: 46, ground: ['#57a63c', '#66b548'], scene: 'palm' },
  { code: 'es', country: '스페인',     city: '마드리드',    shape: { r: 120, p: [[6,64],[50,64],[56,60],[62,64],[80,64],[94,50],[94,30],[66,30],[60,8],[22,6],[6,30]] }, half: 46, ground: ['#c9b47a', '#d4c08a'], scene: 'olive' },
  { code: 'gb', country: '영국',       city: '런던',        shape: { r: 105, p: [[6,64],[90,64],[96,40],[60,38],[54,28],[90,22],[88,6],[20,4],[6,24]] }, half: 45, ground: ['#2f6f35', '#37803d'], scene: 'tree' },
  { code: 'il', country: '이스라엘',   city: '예루살렘',    shape: { r: 95, p: [[6,64],[84,64],[96,48],[76,40],[96,24],[84,6],[54,12],[44,32],[26,12],[6,14]] }, half: 44, ground: ['#d6c9a8', '#e0d4b4'], scene: 'stone' },
  { code: 'eg', country: '이집트',     city: '카이로',      shape: { r: 90, p: [[4,64],[96,64],[96,46],[30,42],[24,32],[30,26],[96,22],[92,4],[8,4],[4,30]] }, half: 44, ground: ['#e2c27a', '#e9cc8a'], scene: 'pyramid' },
  { code: 'in', country: '인도',       city: '뉴델리',      shape: { r: 85, p: [[6,64],[90,64],[96,50],[70,46],[62,34],[84,24],[96,8],[60,6],[46,24],[30,8],[6,10],[14,36],[4,46]] }, half: 43, ground: ['#a3b86c', '#b0c47a'], scene: 'tree' },
  { code: 'jp', country: '일본',       city: '도쿄',        shape: { r: 78, p: [[6,66],[60,66],[70,58],[94,62],[96,40],[78,36],[78,22],[96,16],[88,2],[50,4],[44,22],[30,30],[18,18],[22,4],[4,8],[4,40]] }, half: 42, ground: ['#6b8f71', '#77997c'], scene: 'building' },
  { code: 'cn', country: '중국',       city: '베이징',      shape: { r: 70, p: [[6,66],[92,66],[92,46],[72,46],[72,30],[92,30],[92,6],[50,6],[50,22],[30,22],[30,6],[6,6],[6,36]] }, half: 42, ground: ['#8fa86a', '#9bb376'], scene: 'wall' },
  { code: 'th', country: '태국',       city: '방콕',        shape: { r: 70, p: [[6,66],[86,66],[96,54],[80,44],[96,34],[96,10],[74,4],[66,22],[52,30],[44,12],[20,4],[6,18],[22,34],[6,48]] }, half: 41, ground: ['#4c9a4a', '#58a656'], scene: 'palm' },
  { code: 'tr', country: '튀르키예',   city: '앙카라',      shape: { r: 65, p: [[6,66],[66,66],[76,56],[96,60],[96,30],[78,34],[70,20],[94,12],[84,2],[46,4],[50,24],[34,36],[22,20],[28,4],[6,6],[4,40]] }, half: 40, ground: ['#b8ad7a', '#c3b886'], scene: 'stone' },
  { code: 'fr', country: '프랑스',     city: '파리',        shape: { r: 60, p: [[6,66],[50,66],[58,58],[66,66],[96,66],[96,44],[74,48],[64,36],[88,28],[96,8],[64,4],[54,20],[40,30],[34,10],[16,4],[4,14],[18,32],[4,46]] }, half: 39, ground: ['#3f8f3a', '#4aa443'], scene: 'tree' },
  { code: 'au', country: '호주',       city: '캔버라',      shape: { r: 58, p: [[4,66],[70,66],[96,62],[96,48],[76,50],[70,40],[94,34],[90,20],[70,24],[64,6],[40,4],[46,20],[32,34],[22,16],[6,10],[16,30],[4,46]] }, half: 38, ground: ['#8a9a4a', '#97a756'], scene: 'eucalyptus' },
  // 마지막(15단계)은 우리나라 — 가장 어려운 코스
  { code: 'kr', country: '대한민국',   city: '서울',        shape: { r: 55, p: [[6,68],[60,68],[66,62],[72,68],[96,68],[96,52],[74,52],[70,40],[96,36],[96,14],[80,4],[66,18],[58,6],[38,4],[44,22],[34,36],[22,26],[26,8],[6,6],[4,28],[18,40],[4,54]] }, half: 37, ground: ['#4f7f4a', '#5a8b54'], scene: 'seoul' },
].map((t, i) => ({ ...t, lv: i + 1, ai: i * 0.004, flag: ([GP_ME, ...GP_NATIONS].find(n => n.code === t.code) || {}).flag || '' }));
// 코스 모양 — 꼭짓점 다각형(격자 0~100, 아래로 갈수록 y 증가)의 모서리를 반지름 r(세계 단위)로 둥글게 깎은 닫힌 서킷.
// 둘레를 GP_LEN 에 맞추고 GP_STEP 간격으로 표본을 뜬다. 차는 '코스 좌표'(d = 달린 거리, x = 가로 0~200·가운데 100)로 움직이고
// 그릴 때만 실제 2D 위치로 바꾼다 — 화면은 내 차를 따라 돌아서 늘 진행 방향이 위.
const GP_STEP = 6, GP_RUN = 18, GP_DRIFT = 16500;   // 표본 간격 · 길 가장자리~가드레일 여유 · 커브 원심력 세기
function gpFillet(P, r) {   // 모서리마다 둥근 호, 사이는 직선. 변이 짧으면 그 모서리 반지름만 줄인다
  const n = P.length, out = [];
  const cs = P.map((p, i) => {
    const a = P[(i - 1 + n) % n], b = P[(i + 1) % n];
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]), l2 = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const e1 = [(p[0] - a[0]) / l1, (p[1] - a[1]) / l1], e2 = [(b[0] - p[0]) / l2, (b[1] - p[1]) / l2];
    const th = Math.acos(Math.max(-1, Math.min(1, e1[0] * e2[0] + e1[1] * e2[1]))), dir = e1[0] * e2[1] - e1[1] * e2[0] > 0 ? 1 : -1;
    let rr = r, t = rr * Math.tan(th / 2); const tm = Math.min(l1, l2) * 0.48; if (t > tm) { t = tm; rr = t / Math.tan(th / 2); }
    const s = [p[0] - e1[0] * t, p[1] - e1[1] * t], f = [p[0] + e2[0] * t, p[1] + e2[1] * t], c = [s[0] - e1[1] * dir * rr, s[1] + e1[0] * dir * rr];
    return { s, f, c, rr, th, dir, a0: Math.atan2(s[1] - c[1], s[0] - c[0]) };
  });
  const ds = 0.05;
  cs.forEach((k, i) => {
    const m = Math.max(1, Math.ceil(k.rr * k.th / ds)); for (let j = 0; j < m; j++) { const a = k.a0 + k.dir * k.th * j / m; out.push([k.c[0] + Math.cos(a) * k.rr, k.c[1] + Math.sin(a) * k.rr]); }
    const b = cs[(i + 1) % n].s, L = Math.hypot(b[0] - k.f[0], b[1] - k.f[1]), m2 = Math.max(1, Math.ceil(L / ds));
    for (let j = 0; j < m2; j++) out.push([k.f[0] + (b[0] - k.f[0]) * j / m2, k.f[1] + (b[1] - k.f[1]) * j / m2]);
  });
  return out;
}
function gpGeo(T) {
  if (T._geo) return T._geo;
  const P = T.shape.p; let sc = 25, dense, cum, per;
  for (let it = 0; it < 6; it++) {   // 반지름은 세계 단위 — 둘레가 GP_LEN 이 되는 배율을 몇 번 되풀이해 찾는다
    dense = gpFillet(P, T.shape.r / sc); cum = [0]; per = 0;
    for (let i = 0; i < dense.length; i++) { const a = dense[i], b = dense[(i + 1) % dense.length]; per += Math.hypot(b[0] - a[0], b[1] - a[1]); cum.push(per); }
    sc = GP_LEN / per;
  }
  const mid = [(P[0][0] + P[1][0]) / 2, (P[0][1] + P[1][1]) / 2];   // 출발선 = 첫 변(직선) 가운데
  let bi = 0, bd = 1e9; dense.forEach((q, i) => { const d = Math.hypot(q[0] - mid[0], q[1] - mid[1]); if (d < bd) { bd = d; bi = i; } });
  const N = GP_LEN / GP_STEP, xs = new Float32Array(N), ys = new Float32Array(N), ang = new Float32Array(N), kap = new Float32Array(N);
  for (let i = 0, j = bi; i < N; i++) {
    const tg = (i * GP_STEP / sc + cum[bi]) % per;
    while (!(cum[j] <= tg && tg <= cum[j + 1])) j = (j + 1) % dense.length;
    const a = dense[j], b = dense[(j + 1) % dense.length], f = (tg - cum[j]) / (cum[j + 1] - cum[j] || 1);
    xs[i] = (a[0] + (b[0] - a[0]) * f) * sc; ys[i] = (a[1] + (b[1] - a[1]) * f) * sc;
  }
  for (let i = 0; i < N; i++) { const a = (i - 1 + N) % N, b = (i + 1) % N; ang[i] = Math.atan2(ys[b] - ys[a], xs[b] - xs[a]); }
  let turn = 0;
  for (let i = 0; i < N; i++) { let da = ang[(i + 2) % N] - ang[(i - 2 + N) % N]; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; kap[i] = da / (4 * GP_STEP); turn += kap[i]; }
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (let i = 0; i < N; i++) { x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]); y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]); }
  // inSide: 코스 안쪽(잔디밭 한가운데)이 진행 방향 오른쪽(+1)인지 왼쪽(-1)인지
  return (T._geo = { N, xs, ys, ang, kap, inSide: turn > 0 ? 1 : -1, box: [x0, y0, x1, y1] });
}
// 거리 d 의 표본(보간) — 위치·방향·곡률. 곡률 양수 = 오른쪽으로 꺾임
function gpAt(G, d) {
  const u = (((d % GP_LEN) + GP_LEN) % GP_LEN) / GP_STEP, i = Math.floor(u) % G.N, j = (i + 1) % G.N, f = u - Math.floor(u);
  let da = G.ang[j] - G.ang[i]; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
  return { x: G.xs[i] + (G.xs[j] - G.xs[i]) * f, y: G.ys[i] + (G.ys[j] - G.ys[i]) * f, a: G.ang[i] + da * f, k: G.kap[i] + (G.kap[j] - G.kap[i]) * f };
}
// 코스 좌표 → 세계 위치 (lat = 가운데에서 오른쪽으로 떨어진 거리)
const gpPos = (G, d, lat) => { const s = gpAt(G, d); return [s.x - Math.sin(s.a) * lat, s.y + Math.cos(s.a) * lat, s.a]; };
// 단계별 코스 요소 — 코스마다 같은 자리에 오도록 나라 코드로 씨앗을 정한 난수로 배치한다.
//  급커브(표지·자갈밭·타이어 방벽): 코스 모양에서 찾음 · 좁은 구간: 4단계부터 · 기름 웅덩이: 5단계부터
function gpTrackFx(T) {
  if (T._fx) return T._fx;
  let seed = [...T.code].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const lv = T.lv, used = { n: [], o: [] }, G = gpGeo(T);
  const place = (len, kind) => { const U = used[kind]; for (let k = 0; k < 60; k++) { const d = 450 + rnd() * (GP_LEN - 900 - len); if (U.every(([a, b]) => d + len < a - 120 || d > b + 120)) { U.push([d, d + len]); return d; } } return null; };
  const narrow = [], oil = [], corners = [];
  const nN = lv >= 4 ? Math.floor((lv - 1) / 3) : 0;
  for (let i = 0; i < nN; i++) { const len = 600 + rnd() * 400, d = place(len, 'n'); if (d != null) narrow.push({ d, len, dw: 6 + lv * 0.55 }); }
  const nO = lv >= 5 ? lv - 4 : 0;
  for (let i = 0; i < nO; i++) { const d = place(60, 'o'); if (d != null) oil.push({ d: d + 30, o: (rnd() * 2 - 1) * (T.half - 14), r: 9 }); }
  // 커브 구간 찾기 — 곡률이 1/400 넘는 곳(연석), 그중 1/170 넘으면 급커브(표지·자갈밭)
  { const N = G.N, K = 1 / 400; let i0 = 0; while (Math.abs(G.kap[i0]) > K) i0 = (i0 + 1) % N;
    let cur = null;
    for (let s = 1; s <= N; s++) { const i = (i0 + s) % N, k = G.kap[i];
      if (Math.abs(k) > K && (!cur || Math.sign(k) === cur.dir)) { if (!cur) cur = { a: (i0 + s) * GP_STEP, b: 0, dir: Math.sign(k), kmax: 0 }; cur.b = (i0 + s) * GP_STEP; cur.kmax = Math.max(cur.kmax, Math.abs(k)); }
      else if (cur) { corners.push(cur); cur = Math.abs(k) > K ? { a: (i0 + s) * GP_STEP, b: (i0 + s) * GP_STEP, dir: Math.sign(k), kmax: Math.abs(k) } : null; } }
    if (cur) corners.push(cur);
    corners.forEach(c => { c.a %= GP_LEN; c.b %= GP_LEN; if (c.b < c.a) c.b += GP_LEN; c.sharp = c.kmax > 1 / 170; c.hair = c.kmax > 1 / 100; }); }
  // 자갈밭 — 급커브 바깥(표본마다 +1 오른쪽 · -1 왼쪽 · 0 없음). 그리기(gpPaths)와 같은 범위
  const gravel = new Int8Array(G.N);
  for (const c of corners) if (c.sharp) for (let d = c.a - 30; d < c.b + 60; d += GP_STEP) gravel[Math.floor((((d % GP_LEN) + GP_LEN) % GP_LEN) / GP_STEP) % G.N] = -c.dir;
  return (T._fx = { narrow, oil, corners, gravel });
}
const gpWrap = (m) => { m %= GP_LEN; if (m > GP_LEN / 2) m -= GP_LEN; if (m < -GP_LEN / 2) m += GP_LEN; return m; };
function gpHalf(d, T) {
  const fx = gpTrackFx(T), m = ((d % GP_LEN) + GP_LEN) % GP_LEN; let h = T.half;
  for (const n of fx.narrow) { const x = m - n.d; if (x > -150 && x < n.len + 150) h -= n.dw * Math.min(1, Math.max(0, Math.min(x + 150, n.len + 150 - x) / 150)); }
  return h;
}
// 길가 구조물 배치(세계 좌표) — 관중석·피트 건물·관제탑·광고 현수막·타이어 방벽·육교·호수·주차장·텐트·헬기장·잔디 아트·나라 풍경
// 모든 물체는 코스 어디서든(다른 쪽 길까지 포함) 가드레일 밖에 오도록 '길까지 거리'를 재서 놓는다.
function gpLayout(T) {
  if (T._lay) return T._lay;
  const G = gpGeo(T), FX = gpTrackFx(T), N = G.N, half = d => gpHalf(d, T);
  let seed = [...T.code].reduce((a, c) => a * 17 + c.charCodeAt(0), 3) >>> 0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  // 길까지 거리(가장자리 기준) — 표본을 120 칸 격자에 담아 가까운 칸만 본다
  const CELL = 120, grid = new Map(), key = (a, b) => a * 100003 + b;
  for (let i = 0; i < N; i += 2) { const k = key(Math.floor(G.xs[i] / CELL), Math.floor(G.ys[i] / CELL)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  const clear = (x, y) => { const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL); let m = 400;
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) { const L = grid.get(key(cx + a, cy + b)); if (L) for (const i of L) m = Math.min(m, Math.hypot(G.xs[i] - x, G.ys[i] - y) - half(i * GP_STEP)); }
    return m; };
  const objs = [], over = [], RAIL = GP_RUN + 2;
  const free = (x, y, r) => objs.every(o => Math.hypot(o.x - x, o.y - y) > o.rad + r);
  // side: +1 오른쪽, -1 왼쪽 · gap: 가드레일 밖으로 띄울 거리 · rad: 차지하는 반지름 · depth: 길 쪽에서 본 깊이
  const put = (type, d, side, gap, rad, extra) => {
    const h = half(d), [x, y, a] = gpPos(G, d, side * (h + RAIL + gap));
    if (clear(x, y) < Math.max(4, RAIL + gap - 3)) return null;            // 다른 쪽 길이 제 길보다 가까우면 안 됨
    const [bx, by] = gpPos(G, d, side * (h + RAIL + gap + rad)); if (clear(bx, by) < RAIL + 4) return null;   // 뒤쪽이 다른 길에 걸치면 안 됨
    if (!free(x, y, rad)) return null;
    const o = { type, x, y, a, side, rad, seed: Math.floor(rnd() * 1e6), ...extra }; objs.push(o); return o;
  };
  const out = -G.inSide, inn = G.inSide;
  // 출발 직선 — 바깥쪽에 관중석, 안쪽에 피트 건물과 관제탑
  let sA = 0, sB = 0; while (sA > -1500 && Math.abs(gpAt(G, sA - 30).k) < 1 / 900) sA -= 30; while (sB < 1500 && Math.abs(gpAt(G, sB + 30).k) < 1 / 900) sB += 30;
  for (let d = sA + 70; d < sB - 70; d += 128) put('stand', d, out, 16, 64, { len: 120, deep: 30 });
  put('tower', 60, inn, 70, 22, {});
  for (let d = sA + 60; d < sB - 60; d += 70) put('pit', d, inn, 14, 34, { len: 66, deep: 26, team: Math.floor(rnd() * 99) });
  // 급커브 — 바깥에 자갈밭(그리기에서)·타이어 방벽·작은 관중석, 앞에는 화살표 표지(헤어핀은 3·2·1 제동 표지)
  for (const c of FX.corners) {
    if (!c.sharp) continue; const o = -c.dir, mid = (c.a + c.b) / 2;
    for (let d = c.a - 20; d <= c.b + 40; d += 26) put('tyre', d, o, 2, 10, {});
    if (rnd() < 0.7) put('stand', mid, o, 40, 54, { len: 96, deep: 26 });
    if (c.hair) [3, 2, 1].forEach(n => put('board', c.a - 40 - n * 55, o, -12, 6, { n }));
    else put('sign', c.a - 120, o, -10, 7, { dir: c.dir });
  }
  // 직선 가드레일에 광고 현수막
  for (let d = 200; d < GP_LEN - 100; d += 170) { const s = (Math.floor(d / 170) % 2) ? 1 : -1; if (Math.abs(gpAt(G, d).k) < 1 / 600) put('ad', d, s, 4, 36, { len: 64, txt: GP_ADS[Math.floor(rnd() * GP_ADS.length)] }); }
  // 육교(차 위로 지나감) — 출발선에서 먼 직선 2곳
  let nb = 0;
  for (let t = 0; t < 40 && nb < 2; t++) { const d = 900 + rnd() * (GP_LEN - 1800); if (Math.abs(gpAt(G, d).k) > 1 / 900 || Math.abs(gpAt(G, d + 60).k) > 1 / 900 || over.some(b => Math.abs(gpWrap(b.d - d)) < 1200)) continue;
    const [x, y, a] = gpPos(G, d, 0); over.push({ type: 'bridge', d, x, y, a, span: half(d) + RAIL + 14, txt: GP_ADS[Math.floor(rnd() * GP_ADS.length)] }); nb++; }
  // 넓은 빈터에 큰 구조물 — 호수·주차장·텐트·헬기장·잔디 아트
  const [bx0, by0, bx1, by1] = G.box, big = [['lake', 90], ['park', 70], ['emblem', 62], ['tent', 46], ['heli', 34], ['lake', 70], ['emblem', 62], ['park', 60], ['tent', 46], ['emblem', 62]];
  for (const [type, rad] of big) for (let t = 0; t < 80; t++) {
    const x = bx0 - 150 + rnd() * (bx1 - bx0 + 300), y = by0 - 150 + rnd() * (by1 - by0 + 300);
    if (clear(x, y) > RAIL + rad + 20 && free(x, y, rad + 10)) { objs.push({ type, x, y, a: Math.floor(rnd() * 4) * Math.PI / 2 + (type === 'lake' ? rnd() : 0), rad, seed: Math.floor(rnd() * 1e6) }); break; }
  }
  // 나라 풍경 — 길을 따라 양쪽 바깥에 촘촘히(겹치면 건너뜀)
  for (let d = 0; d < GP_LEN; d += 46) for (const s of [-1, 1]) if (rnd() < 0.75) put('scene', d + rnd() * 30, s, 14 + rnd() * 90, 12, {});
  for (let k = 0; k < 140; k++) { const x = bx0 - 200 + rnd() * (bx1 - bx0 + 400), y = by0 - 200 + rnd() * (by1 - by0 + 400); if (clear(x, y) > RAIL + 14 && free(x, y, 12)) objs.push({ type: 'scene', x, y, a: 0, rad: 12, seed: Math.floor(rnd() * 1e6) }); }
  // 큰 것을 먼저(아래에) 그리도록
  const order = { lake: 0, park: 1, emblem: 1, heli: 2, scene: 3, tent: 4, pit: 5, tower: 6, stand: 6, ad: 7, tyre: 8, sign: 8, board: 8 };
  objs.sort((a, b) => order[a.type] - order[b.type]);
  return (T._lay = { objs, over });
}
// 코스 바닥 그림(세계 좌표 Path2D) — 도로·연석·자갈밭·가드레일·가장자리 선
function gpPaths(T) {
  if (T._paths) return T._paths;
  const G = gpGeo(T), FX = gpTrackFx(T), N = G.N, half = d => gpHalf(d, T), RL = GP_RUN + 2;
  const road = new Path2D(), L = [], R = [];
  for (let i = 0; i < N; i++) { const d = i * GP_STEP, h = half(d); L.push(gpPos(G, d, -h)); R.push(gpPos(G, d, h)); }
  L.forEach((p, i) => i ? road.lineTo(p[0], p[1]) : road.moveTo(p[0], p[1])); road.closePath();
  R.forEach((p, i) => i ? road.lineTo(p[0], p[1]) : road.moveTo(p[0], p[1])); road.closePath();   // 두 고리를 evenodd 로 채우면 길만 남는다
  const edge = new Path2D(); for (const s of [-1, 1]) { for (let i = 0; i <= N; i++) { const d = (i % N) * GP_STEP, p = gpPos(G, d, s * (half(d) - 2.5)); i ? edge.lineTo(p[0], p[1]) : edge.moveTo(p[0], p[1]); } }
  // 연석 — 커브 구간 양쪽 가장자리에 12 간격으로 빨강·흰 줄
  const kerbA = new Path2D(), kerbB = new Path2D(), gravel = new Path2D();
  const quad = (P, d0, d1, l0, l1) => { const a = gpPos(G, d0, l0), b = gpPos(G, d1, l0), c = gpPos(G, d1, l1), e = gpPos(G, d0, l1); P.moveTo(a[0], a[1]); P.lineTo(b[0], b[1]); P.lineTo(c[0], c[1]); P.lineTo(e[0], e[1]); P.closePath(); };
  for (const c of FX.corners) {
    for (let d = c.a - 24; d < c.b + 24; d += 12) for (const s of [-1, 1]) { const h0 = half(d), h1 = half(d + 12); quad(Math.floor(d / 12) % 2 ? kerbA : kerbB, d, d + 12, s * (h0 - 1), s * (h1 + 5)); }
    if (c.sharp) { const s = -c.dir; for (let d = c.a - 30; d < c.b + 60; d += GP_STEP) quad(gravel, d, d + GP_STEP + 0.5, s * (half(d) + 5), s * (half(d) + GP_RUN)); }
  }
  // 가드레일 — 안쪽이 급히 꺾이는 곳(오프셋이 꼬이는 곳)은 끊는다
  const rail = new Path2D();
  for (const s of [-1, 1]) { let on = false;
    for (let i = 0; i <= N; i++) { const d = (i % N) * GP_STEP, k = G.kap[i % N], off = half(d) + RL;
      if (s * k > 0 && Math.abs(k) * off > 0.7) { on = false; continue; }
      const p = gpPos(G, d, s * off); on ? rail.lineTo(p[0], p[1]) : rail.moveTo(p[0], p[1]); on = true; } }
  // 출발 그리드 칸
  const grid = new Path2D();
  for (let i = 0; i < 12; i++) { const d = 300 - i * 26 - 6, lat = (i % 2 ? 1 : -1) * Math.min(16, T.half - 14);
    const a = gpPos(G, d + 14, lat - 8), b = gpPos(G, d + 14, lat + 8), c = gpPos(G, d + 10, lat + 8), e = gpPos(G, d + 10, lat - 8);
    grid.moveTo(a[0], a[1]); grid.lineTo(b[0], b[1]); grid.lineTo(c[0], c[1]); grid.lineTo(e[0], e[1]); grid.closePath(); }
  return (T._paths = { road, edge, kerbA, kerbB, gravel, rail, grid });
}
// 코스 윤곽 그림(코스 선택·미니맵) — 노란 선 + 출발점. cars: [{d, color, me}]
function gpOutline(g, T, x, y, w, h, opt) {
  const G = gpGeo(T), [x0, y0, x1, y1] = G.box, s = Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.86;
  const ox = x + (w - (x1 - x0) * s) / 2 - x0 * s, oy = y + (h - (y1 - y0) * s) / 2 - y0 * s;
  g.beginPath(); for (let i = 0; i <= G.N; i += 3) { const j = i % G.N; i ? g.lineTo(ox + G.xs[j] * s, oy + G.ys[j] * s) : g.moveTo(ox + G.xs[j] * s, oy + G.ys[j] * s); } g.closePath();
  g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = (opt && opt.lw || 3) + 2; g.stroke();
  g.strokeStyle = '#fde047'; g.lineWidth = opt && opt.lw || 3; g.stroke();
  const st = gpAt(G, 14); g.fillStyle = '#ef4444'; g.fillRect(ox + st.x * s - 2, oy + st.y * s - 2, 4, 4);
  return (d) => { const p = gpAt(G, d); return [ox + p.x * s, oy + p.y * s]; };
}
// 단계 열림 — 바로 앞 단계를 3위 안에 들면 다음 단계가 열린다(사용자별, 기기 간 동기화되는 기록 키 gp_unlock.best)
const gpUnlocked = () => { const s = getStat('gp_unlock'); return Math.max(1, (s && s.best) || 1); };
function gpSetUnlocked(n) {
  const u = getCurrentUser(); if (!u) return;
  state.scores[u.id] = state.scores[u.id] || {};
  const s = state.scores[u.id].gp_unlock = normStat(state.scores[u.id].gp_unlock);
  if (n > (s.best || 1)) { s.best = Math.min(GP_TRACKS.length, n); save(); }
}
// 도트 F1 한 대(세계 12×22) — 팀 색으로 몸체·날개, 검은 타이어, 헬멧
function gpCarSprite(color, scale, code) {
  const c = document.createElement('canvas'), w = 14, h = 24, s = Math.max(2, Math.round(scale * 2));
  c.width = w * s; c.height = h * s; const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
  const R = (x, y, ww, hh, col) => { g.fillStyle = col; g.fillRect(x * s, y * s, ww * s, hh * s); };
  R(1, 1, 12, 2, color);                 // 앞날개
  R(6, 0, 2, 3, color);
  R(0, 4, 3, 5, '#111'); R(11, 4, 3, 5, '#111');     // 앞바퀴
  R(5, 3, 4, 8, color);                  // 코
  R(3, 10, 8, 8, color);                 // 몸통
  R(6, 11, 2, 3, '#facc15');             // 헬멧
  R(5, 14, 4, 1, '#111');
  R(0, 15, 3, 6, '#111'); R(11, 15, 3, 6, '#111');   // 뒷바퀴
  R(1, 21, 12, 3, '#1f2937'); R(2, 21, 10, 1, color); // 뒷날개
  if (code) gpFlag(g, code, 3 * s, 14.5 * s, 8 * s, 5.5 * s);   // 엔진 덮개 위 국기
  return c;
}
function startGrandprix(el, mi) {
  if (gpRunning) { gpRunning(); gpRunning = null; }
  document.getElementById('gameBack').onclick = () => (mi == null ? showView('hub') : startGrandprix(el));
  if (mi == null) {
    el.innerHTML = `<div class="mg omok-pick">
      <div class="mg-msg">🏎️ 그랑프리 — 🇰🇷 태극기를 단 내 차로 12대 중 꼴찌에서 출발! 4바퀴 동안 추월하세요</div>
      <div class="omok-levels">
        ${GP_MODES.map((m, i) => `<button data-i="${i}">${m.label}<small>${m.desc} · ${escapeHtml(gpFmt(getStat(m.key)))}</small></button>`).join('')}
      </div>
      <div class="sd-help">폰: 화면 아래 ◀ ▶ 로 핸들, 보통은 오른쪽 가속·브레이크.<br>PC: ← → 핸들, ↑ 가속, ↓ 브레이크.<br>커브를 빨리 돌면 바깥으로 밀려요 — 미리 속도를 줄이세요. 잔디로 나가면 느려지고, 가드레일·다른 차에 부딪히면 속도가 떨어져요.</div>
    </div>`;
    el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => startGrandprix(el, +b.dataset.i));
    return;
  }
  const M = GP_MODES[mi], open = gpUnlocked();
  el.innerHTML = `<div class="mg omok-pick">
    <div class="mg-msg">🏁 코스 선택 <small class="gp-mode-tag">${M.label}</small></div>
    <div class="sd-help">세계 14개국 수도를 돌고 마지막 15단계는 🇰🇷 서울 · 코스마다 모양이 달라요. 단계가 오를수록 급커브·헤어핀(노란 화살표·3·2·1 표지)·좁은 길·기름 웅덩이가 늘고 상대 차도 영리해져요.<br>바로 앞 단계에서 <b>3위 안</b>에 들면 다음 단계가 열려요. (${open}/${GP_TRACKS.length} 열림)</div>
    <div class="gp-tracks">${GP_TRACKS.map(t => `<button data-lv="${t.lv}" ${t.lv > open ? 'disabled' : ''}>
      <canvas class="gp-th" data-th="${t.lv}"></canvas><span class="gp-lv">${t.lv}</span><span class="gp-fl">${t.flag}</span><b>${escapeHtml(t.city)}</b><small>${escapeHtml(t.country)}${t.lv > open ? ' · 🔒' : ''}</small></button>`).join('')}</div>
  </div>`;
  el.querySelectorAll('[data-lv]').forEach(b => b.onclick = () => runGrandprix(el, M, GP_TRACKS[+b.dataset.lv - 1], mi));
  // 코스 윤곽 그림(파란 바탕에 노란 선)
  el.querySelectorAll('.gp-th').forEach(cv => { const r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1); cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    const g = cv.getContext('2d'); g.scale(dpr, dpr); g.fillStyle = '#1e3a8a'; g.fillRect(0, 0, r.width, r.height); gpOutline(g, GP_TRACKS[+cv.dataset.th - 1], 0, 0, r.width, r.height, { lw: 2.5 }); });
}
let gpRunning = null;
// 코스별 길가 풍경(세계 좌표 SC 배율) — 단순한 실루엣
function gpScene(g, type, x, y, SC, seed) {
  const C = (c, cx, cy, r) => { g.fillStyle = c; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill(); };
  switch (type) {
    case 'savanna': g.fillStyle = '#6b4f2a'; g.fillRect(x - 1 * SC, y - 2 * SC, 2 * SC, 8 * SC); g.fillStyle = '#4d7c0f'; g.beginPath(); g.ellipse(x, y - 4 * SC, 9 * SC, 3.5 * SC, 0, 0, Math.PI * 2); g.fill(); break;
    case 'palm': g.fillStyle = '#8b5a2b'; g.fillRect(x - 1 * SC, y - 4 * SC, 2 * SC, 10 * SC); g.fillStyle = '#15803d';
      for (let k = 0; k < 5; k++) { g.save(); g.translate(x, y - 4 * SC); g.rotate(k * Math.PI * 2 / 5 + seed); g.beginPath(); g.ellipse(4 * SC, 0, 5 * SC, 1.6 * SC, 0, 0, Math.PI * 2); g.fill(); g.restore(); } break;
    case 'olive': C('#6b8e23', x, y, 6 * SC); C('#7fa33a', x + 2 * SC, y - 2 * SC, 3 * SC); break;
    case 'stone': g.fillStyle = '#cbbf9a'; g.fillRect(x - 6 * SC, y - 10 * SC, 12 * SC, 20 * SC); g.strokeStyle = '#a89a72'; g.lineWidth = 1; for (let k = -10; k < 10; k += 5) { g.beginPath(); g.moveTo(x - 6 * SC, y + k * SC); g.lineTo(x + 6 * SC, y + k * SC); g.stroke(); } break;
    case 'pyramid': g.fillStyle = '#d4a94f'; g.beginPath(); g.moveTo(x, y - 9 * SC); g.lineTo(x + 9 * SC, y + 6 * SC); g.lineTo(x - 9 * SC, y + 6 * SC); g.closePath(); g.fill();
      g.fillStyle = '#b88a35'; g.beginPath(); g.moveTo(x, y - 9 * SC); g.lineTo(x + 9 * SC, y + 6 * SC); g.lineTo(x + 2 * SC, y + 6 * SC); g.closePath(); g.fill(); break;
    case 'building': g.fillStyle = ['#94a3b8', '#64748b', '#cbd5e1'][seed % 3]; g.fillRect(x - 6 * SC, y - 12 * SC, 12 * SC, 24 * SC); g.fillStyle = '#fde68a';
      for (let r = -10; r < 10; r += 4) for (let c = -4; c < 5; c += 4) if ((r + c + seed) % 3) g.fillRect(x + c * SC - SC, y + r * SC, 2 * SC, 2 * SC); break;
    case 'wall': g.fillStyle = '#a8a29e'; g.fillRect(x - 4 * SC, y - 14 * SC, 8 * SC, 28 * SC); g.fillStyle = '#78716c'; for (let r = -14; r < 14; r += 4) g.fillRect(x + 4 * SC, y + r * SC, 2 * SC, 2 * SC); break;
    case 'seoul':   // 빌딩숲 사이로 남산서울타워·한옥 지붕
      if (seed % 5 === 0) { g.fillStyle = '#e5e7eb'; g.fillRect(x - 1 * SC, y - 16 * SC, 2 * SC, 26 * SC); g.fillStyle = '#94a3b8'; g.fillRect(x - 4 * SC, y - 10 * SC, 8 * SC, 4 * SC); g.fillStyle = '#ef4444'; g.fillRect(x - .6 * SC, y - 20 * SC, 1.2 * SC, 4 * SC); C('#166534', x, y + 10 * SC, 7 * SC); }
      else if (seed % 5 === 1) { g.fillStyle = '#e7d4b5'; g.fillRect(x - 7 * SC, y - 2 * SC, 14 * SC, 8 * SC); g.fillStyle = '#475569'; g.beginPath(); g.moveTo(x - 10 * SC, y - 1 * SC); g.quadraticCurveTo(x, y - 10 * SC, x + 10 * SC, y - 1 * SC); g.closePath(); g.fill(); }
      else gpScene(g, 'building', x, y, SC, seed);
      break;
    case 'eucalyptus': C('#7c9a6b', x, y, 6 * SC); C('#9fb98d', x - 2 * SC, y - 2 * SC, 3 * SC); break;
    default: C('#166534', x, y, 7 * SC); C('#1f7a3f', x + 2 * SC, y - 2 * SC, 3.5 * SC);
  }
}
// 잔디 아트 — 나라별 대표 그림을 잔디에 깎아 새긴 것처럼(밝은 결 + 옅은 그림자). 100×100 칸에 흰 실루엣, 구멍은 지워서 표현
function gpEmblemDraw(g, code) {
  const poly = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill(); };
  const circ = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
  const ell = (x, y, rx, ry, a = 0) => { g.beginPath(); g.ellipse(x, y, rx, ry, a, 0, Math.PI * 2); g.fill(); };
  const rect = (x, y, w, h) => g.fillRect(x, y, w, h);
  const cut = (f) => { g.save(); g.globalCompositeOperation = 'destination-out'; g.fillStyle = g.strokeStyle = '#000'; f(); g.restore(); };
  const line = (pts, w) => { g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
  g.fillStyle = g.strokeStyle = '#fff';
  switch (code) {
    case 'kr':   // 무궁화
      for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * Math.PI * 2 / 5; ell(50 + Math.cos(a) * 22, 50 + Math.sin(a) * 22, 22, 15, a); }
      cut(() => { circ(50, 50, 11); for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + (i + .5) * Math.PI * 2 / 5; line([[50 + Math.cos(a) * 14, 50 + Math.sin(a) * 14], [50 + Math.cos(a) * 46, 50 + Math.sin(a) * 46]], 2.5); } });
      circ(50, 50, 5); break;
    case 'ng':   // 독수리(국장)
      circ(50, 22, 8); poly([[56, 20], [64, 24], [56, 26]]);
      ell(50, 48, 11, 22);
      poly([[44, 36], [6, 16], [12, 30], [4, 36], [14, 44], [6, 52], [44, 58]]);
      poly([[56, 36], [94, 16], [88, 30], [96, 36], [86, 44], [94, 52], [56, 58]]);
      poly([[42, 66], [58, 66], [66, 90], [50, 84], [34, 90]]);
      cut(() => { circ(52, 20, 2); }); break;
    case 'us':   // 국회의사당
      rect(6, 74, 88, 14); rect(14, 64, 72, 10); rect(32, 48, 36, 16);
      g.beginPath(); g.ellipse(50, 48, 20, 22, 0, Math.PI, 0); g.fill();
      rect(46, 16, 8, 12); circ(50, 14, 4);
      cut(() => { for (let x = 36; x < 66; x += 6) rect(x, 52, 2.5, 10); for (let x = 12; x < 90; x += 6) rect(x, 77, 2.5, 9); }); break;
    case 'vn':   // 논라(삿갓)
      g.beginPath(); g.moveTo(50, 12); g.lineTo(94, 66); g.quadraticCurveTo(50, 80, 6, 66); g.closePath(); g.fill();
      cut(() => { [.4, .62, .82].forEach(t => { const y = 12 + 54 * t, hw = 44 * t; g.lineWidth = 2.5; g.beginPath(); g.moveTo(50 - hw, y); g.quadraticCurveTo(50, y + 10 * t, 50 + hw, y); g.stroke(); }); });
      g.lineWidth = 2.5; g.beginPath(); g.moveTo(30, 72); g.quadraticCurveTo(50, 96, 70, 72); g.stroke(); break;
    case 'es':   // 황소(양쪽 뿔)
      poly([[18, 30], [30, 28], [44, 30], [62, 34], [82, 34], [88, 38], [94, 62], [90, 63], [85, 44], [83, 48],
        [84, 66], [82, 88], [75, 88], [74, 68], [68, 66], [66, 86], [60, 86], [58, 64], [44, 64], [42, 86], [36, 86], [34, 64], [30, 86], [24, 86], [24, 60], [14, 54], [9, 46], [12, 36]]);
      line([[16, 31], [8, 24], [8, 13]], 3.6); line([[24, 29], [26, 20], [33, 13]], 3.6);
      cut(() => circ(17, 39, 2)); break;
    case 'gb':   // 빅벤
      poly([[36, 30], [50, 4], [64, 30]]); rect(37, 30, 26, 64); rect(33, 88, 34, 8); rect(34, 32, 32, 24);
      cut(() => { circ(50, 44, 9); for (let y = 62; y < 86; y += 8) { rect(42, y, 3, 5); rect(48.5, y, 3, 5); rect(55, y, 3, 5); } });
      circ(50, 44, 2.5); line([[50, 44], [50, 38]], 1.6); line([[50, 44], [55, 46]], 1.6); break;
    case 'il':   // 메노라(일곱 가지 촛대)
      g.lineWidth = 5; g.lineCap = 'round';
      [12, 24, 36].forEach(r => { g.beginPath(); g.arc(50, 34, r, 0, Math.PI); g.stroke(); line([[50 - r, 34], [50 - r, 22]], 5); line([[50 + r, 34], [50 + r, 22]], 5); });
      line([[50, 18], [50, 82]], 6); poly([[38, 92], [62, 92], [56, 80], [44, 80]]);
      [-36, -24, -12, 0, 12, 24, 36].forEach(dx => ell(50 + dx, dx ? 15 : 11, 2.6, 4.2)); break;
    case 'eg':   // 피라미드 + 태양
      poly([[6, 86], [38, 26], [70, 86]]); poly([[52, 86], [74, 46], [96, 86]]);
      circ(80, 18, 9);
      cut(() => { line([[38, 26], [46, 86]], 2.5); line([[74, 46], [78, 86]], 2.2); [50, 62, 74].forEach(y => line([[38 - (y - 26) * .53, y], [38 + (y - 26) * .53, y]], 1.4)); }); break;
    case 'in':   // 타지마할
      rect(4, 82, 92, 8); rect(24, 50, 52, 32);
      g.beginPath(); g.moveTo(32, 50); g.bezierCurveTo(22, 34, 44, 28, 50, 14); g.bezierCurveTo(56, 28, 78, 34, 68, 50); g.closePath(); g.fill();
      rect(49, 6, 2, 10); circ(30, 48, 6); circ(70, 48, 6);
      [9, 87].forEach(x => { rect(x - 2.5, 34, 5, 48); circ(x, 32, 4); });
      cut(() => { g.beginPath(); g.moveTo(43, 82); g.lineTo(43, 66); g.arc(50, 66, 7, Math.PI, 0); g.lineTo(57, 82); g.fill(); rect(29, 60, 6, 10); rect(65, 60, 6, 10); }); break;
    case 'jp':   // 후지산 + 해
      poly([[4, 88], [38, 30], [62, 30], [96, 88]]); circ(80, 16, 10);
      cut(() => line([[31, 42], [38, 48], [44, 42], [50, 49], [56, 42], [62, 48], [69, 42]], 2.6)); break;
    case 'cn':   // 판다
      circ(24, 24, 12); circ(76, 24, 12); ell(50, 54, 36, 32);
      cut(() => { ell(35, 50, 8, 11, .5); ell(65, 50, 8, 11, -.5); ell(50, 66, 5, 3.5); line([[42, 74], [50, 78], [58, 74]], 2.4); });
      circ(36, 48, 3); circ(64, 48, 3); break;
    case 'th':   // 코끼리
      ell(56, 48, 30, 20); circ(26, 40, 17);
      line([[14, 46], [10, 62], [10, 76], [16, 82]], 7);
      [[34, 58], [46, 60], [62, 60], [74, 58]].forEach(([x, y]) => rect(x, y, 10, 30 - (y - 58)));
      line([[86, 44], [92, 58]], 2.4);
      cut(() => { g.lineWidth = 2.4; g.beginPath(); g.ellipse(34, 40, 9, 13, 0, -Math.PI / 2, Math.PI / 2); g.stroke(); circ(20, 36, 2.2); line([[16, 52], [24, 56]], 2.4); }); break;
    case 'tr':   // 튤립
      line([[50, 92], [50, 54]], 4);
      ell(38, 74, 6, 18, -.6); ell(62, 76, 6, 16, .6);
      g.beginPath(); g.moveTo(28, 16); g.lineTo(40, 30); g.lineTo(50, 10); g.lineTo(60, 30); g.lineTo(72, 16); g.quadraticCurveTo(74, 58, 50, 58); g.quadraticCurveTo(26, 58, 28, 16); g.fill();
      cut(() => { line([[40, 32], [42, 54]], 2.2); line([[60, 32], [58, 54]], 2.2); }); break;
    case 'fr':   // 에펠탑
      g.beginPath(); g.moveTo(12, 94); g.lineTo(40, 48); g.lineTo(45, 20); g.lineTo(48.5, 8); g.lineTo(51.5, 8); g.lineTo(55, 20); g.lineTo(60, 48); g.lineTo(88, 94);
      g.lineTo(72, 94); g.quadraticCurveTo(50, 64, 28, 94); g.closePath(); g.fill();
      rect(30, 62, 40, 5); rect(37, 44, 26, 4); rect(49, 0, 2, 9);
      cut(() => { line([[44, 50], [48, 60]], 1.6); line([[56, 50], [52, 60]], 1.6); line([[47, 24], [50, 40], [53, 24]], 1.4); }); break;
    case 'au':   // 캥거루
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.lineWidth = 9; g.beginPath(); g.moveTo(46, 74); g.quadraticCurveTo(26, 86, 4, 90); g.stroke();   // 꼬리
      ell(56, 58, 15, 23, -.35); ell(52, 76, 14, 12);                                                     // 몸·허벅지
      g.beginPath(); g.moveTo(44, 84); g.lineTo(74, 86); g.lineTo(74, 92); g.lineTo(44, 92); g.fill();       // 발
      line([[62, 40], [66, 30]], 9);                                                                     // 목
      ell(70, 24, 10, 7, -.25); poly([[76, 20], [90, 24], [88, 30], [74, 30]]);                         // 머리·주둥이
      ell(64, 12, 3, 8, -.3); ell(70, 11, 3, 8, .1);                                                     // 귀
      line([[66, 46], [76, 52], [80, 50]], 3.5);                                                         // 앞발
      cut(() => circ(72, 22, 1.8)); break;
  }
}
// 그 나라 엠블럼 한 쌍(밝은 결 · 어두운 그림자) — 코스마다 한 번 만들어 둔다
const GP_EMB = {};
function gpEmblem(code) {
  if (GP_EMB[code]) return GP_EMB[code];
  const mk = (col) => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.scale(2.56, 2.56); gpEmblemDraw(g, code);
    if (col) { g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = col; g.fillRect(0, 0, 256, 256); } return c; };
  return (GP_EMB[code] = { lite: mk(null), dark: mk('#000') });
}
// 시상식 — 1~3위 선수가 걸어 나와 시상대에 올라 금·은·동 트로피를 들고 환호. 시상대 앞면에 국기
function gpPodiumAnim(cv, top3) {
  const g = cv.getContext('2d'); let raf = 0, t0 = performance.now(), dead = false;
  const dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth || 300, H = cv.clientHeight || 200;
  cv.width = W * dpr; cv.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const conf = Array.from({ length: 70 }, () => ({ x: Math.random() * W, y: -Math.random() * H, v: 40 + Math.random() * 60, c: ['#facc15', '#ef4444', '#3b82f6', '#22c55e', '#f8fafc', '#e879f9'][Math.floor(Math.random() * 6)], r: Math.random() * 6 }));
  const groundY = H * 0.94, bw = W * 0.24, fw = bw * 0.62, fh = fw * 0.62;
  // 3위 시상대도 국기 + 순위 숫자가 다 보이는 높이로 잡고, 2·1위는 그만큼 위로 더 쌓는다
  const base = fh + 30;
  const PODS = [{ rank: 2, x: W * 0.5 - bw * 1.02, h: base + H * 0.07 }, { rank: 1, x: W * 0.5, h: base + H * 0.16 }, { rank: 3, x: W * 0.5 + bw * 1.02, h: base }];
  const CUP = { 1: ['#facc15', '#a16207'], 2: ['#e5e7eb', '#6b7280'], 3: ['#d97706', '#78350f'] };
  const person = (x, feet, color, me, phase, arms, cup) => {
    const s = H * 0.0042, jump = arms ? Math.abs(Math.sin(phase * 6)) * 10 * s : 0, y = feet - jump;
    g.fillStyle = '#1f2937'; g.fillRect(x - 5 * s, y - 14 * s, 4 * s, 14 * s); g.fillRect(x + 1 * s, y - 14 * s, 4 * s, 14 * s);   // 다리
    g.fillStyle = color; g.fillRect(x - 7 * s, y - 32 * s, 14 * s, 19 * s);                                                       // 몸(레이싱 슈트)
    g.fillStyle = '#f2c79b'; g.beginPath(); g.arc(x, y - 38 * s, 6 * s, 0, Math.PI * 2); g.fill();                                // 얼굴
    g.fillStyle = me ? '#ef4444' : color; g.fillRect(x - 6 * s, y - 45 * s, 12 * s, 4 * s);                                        // 모자
    g.strokeStyle = color; g.lineWidth = 4 * s; g.lineCap = 'round';
    if (arms) {   // 두 팔 번쩍 + 트로피
      g.beginPath(); g.moveTo(x - 6 * s, y - 30 * s); g.lineTo(x - 9 * s, y - 50 * s); g.moveTo(x + 6 * s, y - 30 * s); g.lineTo(x + 9 * s, y - 50 * s); g.stroke();
      const [c1, c2] = CUP[cup]; const cy = y - 58 * s;
      g.fillStyle = c1; g.beginPath(); g.moveTo(x - 9 * s, cy - 8 * s); g.lineTo(x + 9 * s, cy - 8 * s); g.lineTo(x + 5 * s, cy + 3 * s); g.lineTo(x - 5 * s, cy + 3 * s); g.closePath(); g.fill();
      g.strokeStyle = c1; g.lineWidth = 2 * s; g.beginPath(); g.arc(x - 10 * s, cy - 4 * s, 3 * s, 0, Math.PI * 2); g.arc(x + 10 * s, cy - 4 * s, 3 * s, 0, Math.PI * 2); g.stroke();
      g.fillStyle = c2; g.fillRect(x - 2 * s, cy + 3 * s, 4 * s, 4 * s); g.fillRect(x - 5 * s, cy + 7 * s, 10 * s, 3 * s);
    } else {      // 걷는 팔
      const sw = Math.sin(phase * 10) * 5 * s;
      g.beginPath(); g.moveTo(x - 7 * s, y - 30 * s); g.lineTo(x - 9 * s + sw, y - 16 * s); g.moveTo(x + 7 * s, y - 30 * s); g.lineTo(x + 9 * s - sw, y - 16 * s); g.stroke();
    }
    if (me) { g.fillStyle = '#fff'; g.font = `900 ${Math.round(11 * s * 1.6)}px system-ui,sans-serif`; g.textAlign = 'center'; g.fillText('나', x, y - 66 * s - (arms ? 10 * s : 0)); }
  };
  const frame = now => {
    if (dead) return; raf = requestAnimationFrame(frame);
    const t = (now - t0) / 1000;
    const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#1e3a8a'); sky.addColorStop(1, '#312e81'); g.fillStyle = sky; g.fillRect(0, 0, W, H);
    // 관중(점) + 조명
    for (let i = 0; i < 60; i++) { g.fillStyle = `hsl(${(i * 47) % 360} 50% ${40 + (i % 3) * 8}%)`; g.beginPath(); g.arc((i * 37) % W, H * 0.22 + ((i * 13) % 20) - Math.abs(Math.sin(t * 5 + i)) * 3, 4, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#374151'; g.fillRect(0, groundY, W, H - groundY);
    // 시상대(국기)
    PODS.forEach((p, i) => {
      const c = top3[p.rank - 1]; if (!c) return;
      g.fillStyle = '#e5e7eb'; g.fillRect(p.x - bw / 2, groundY - p.h, bw, p.h);
      g.fillStyle = '#9ca3af'; g.fillRect(p.x - bw / 2, groundY - p.h, bw, 3);
      gpFlag(g, c.nat.code, p.x - fw / 2, groundY - p.h + 7, fw, fh);
      g.fillStyle = '#111827'; g.font = `900 ${Math.round(bw * 0.2)}px system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText(String(p.rank), p.x, groundY - 6);
    });
    // 선수: 0~1.6초 걸어 나옴 → 1.6~2.2초 올라섬 → 2.2초부터 트로피 들고 환호
    PODS.forEach((p, i) => {
      const c = top3[p.rank - 1]; if (!c) return;
      const delay = (p.rank - 1) * 0.25, k = Math.max(0, Math.min(1, (t - delay) / 1.6));
      const fromX = i === 0 ? -20 : i === 2 ? W + 20 : W * 0.5;
      let x = fromX + (p.x - fromX) * k, feet = groundY;
      if (i === 1 && k < 1) { x = p.x; feet = groundY + (1 - k) * 60; }   // 1위는 가운데 아래에서 올라옴
      const up = Math.max(0, Math.min(1, (t - delay - 1.6) / 0.6));
      feet = feet - p.h * up;
      person(x, feet, c.nat.color === '#f8fafc' ? '#e2e8f0' : c.nat.color, c.me, t, t - delay > 2.2, p.rank);
    });
    if (t > 2.2) conf.forEach(c => { c.y += c.v / 60; c.x += Math.sin(c.y / 20 + c.r) * 0.6; if (c.y > H) { c.y = -10; c.x = Math.random() * W; } g.fillStyle = c.c; g.fillRect(c.x, c.y, 4, 6); });
  };
  raf = requestAnimationFrame(frame);
  return () => { dead = true; cancelAnimationFrame(raf); };
}
function runGrandprix(el, M, T, mi) {
  T = T || GP_TRACKS[0];
  const HALF = T.half, cen = () => 100, half = d => gpHalf(d, T), FX = gpTrackFx(T), G = gpGeo(T), LAY = gpLayout(T), PATHS = gpPaths(T);
  // 커브를 버틸 수 있는 속도 — 원심력(GP_DRIFT·곡률·속도²)이 grip(초당 가로로 버티는 힘)과 같아지는 속도. 쉬움은 원심력이 약하다(amp)
  const vCorn = (k, grip) => k < 1e-5 ? GP_VMAX : GP_VMAX * Math.sqrt(grip / (GP_DRIFT * M.amp * k));
  // AI 실력(0~1) — 단계가 오를수록 코너를 미리 보고, 덜 실수하고, 추월·막기가 영리해진다. 쉬움 모드는 한 단계 낮춤
  const SK = Math.max(0, Math.min(1, (T.lv - 1) / 14 - (M.auto ? 0.2 : 0)));
  const oilAt = (d, x) => { const m = ((d % GP_LEN) + GP_LEN) % GP_LEN; return FX.oil.find(o => Math.abs(gpWrap(m - o.d)) < o.r * 1.4 && Math.abs(x - (cen(d) + o.o)) < o.r); };
  const inGravel = (d, x) => { const s = FX.gravel[Math.floor((((d % GP_LEN) + GP_LEN) % GP_LEN) / GP_STEP) % G.N]; return s !== 0 && Math.sign(x - 100) === s; };
  const curvMax = (d, look) => { let k = 0; for (let s = 0; s <= look; s += 12) k = Math.max(k, Math.abs(curv(d + s))); return k; };
  el.innerHTML = `<div class="mg gp">
    <canvas id="gpCv"></canvas>
    <div class="gp-pad ${M.auto ? 'easy' : 'normal'}">
      <div class="gp-steer"><button data-k="L">◀</button><button data-k="R">▶</button></div>
      ${M.auto ? '' : '<div class="gp-ped"><button data-k="B" class="brake">브레이크</button><button data-k="A" class="gas">가속</button></div>'}
    </div>
  </div>`;
  const cv = el.querySelector('#gpCv'), wrap = el.querySelector('.mg.gp');
  const g = cv.getContext('2d');
  let W = 0, H = 0, SC = 1, sprites = {};
  const resize = () => {
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    W = r.width; H = r.height; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.imageSmoothingEnabled = false;
    SC = W / 200;
    sprites = {}; [GP_ME, ...GP_NATIONS].forEach(n => { sprites[n.code] = gpCarSprite(n.color, SC, n.code); });
  };
  resize(); addEventListener('resize', resize);
  // 출발: 2열 그리드, 플레이어가 맨 뒤(12위)
  const cars = [];
  const [lo, hi] = M.ai.map(v => Math.min(0.97, v + T.ai));   // AI 최고 속도는 내 차(300)보다 조금 낮게 — 변별력은 코너·추월 실력(SK)으로
  const field = GP_NATIONS.slice().sort(() => Math.random() - 0.5).slice(0, 11);   // 이번 경기 출전국
  for (let i = 0; i < 11; i++) {
    const f = hi - (hi - lo) * (i / 10) + (Math.random() - 0.5) * 0.02;
    cars.push({ ai: true, nat: field[i], d: 300 - i * 26, lane: (i % 2 ? 1 : -1) * Math.min(16, T.half - 14), x: 0, v: 0, vmax: GP_VMAX * f, done: 0 });
  }
  const P = { ai: false, nat: GP_ME, d: 300 - 11 * 26, lane: 16, x: 0, v: 0, vmax: GP_VMAX, done: 0 };
  cars.push(P);
  cars.forEach(c => { c.x = cen(c.d) + c.lane; });
  const keys = { L: false, R: false, A: false, B: false };
  const st = { t: -3, lapStart: 0, lap: 0, best: null, last: null, over: false, bump: 0, finishOrder: [] };
  const startD = P.d;
  if (window.__gpTest) window.__gpTest({ P, cars, st, keys, G, T });   // 시험 페이지(gptest.html)용
  // 입력: 키보드 + 화면 버튼(누르고 있는 동안)
  const kmap = { ArrowLeft: 'L', ArrowRight: 'R', ArrowUp: 'A', ArrowDown: 'B', a: 'L', d: 'R', w: 'A', s: 'B' };
  const kd = e => { const k = kmap[e.key]; if (k) { keys[k] = true; e.preventDefault(); } };
  const ku = e => { const k = kmap[e.key]; if (k) { keys[k] = false; e.preventDefault(); } };
  addEventListener('keydown', kd); addEventListener('keyup', ku);
  el.querySelectorAll('.gp-pad button').forEach(b => {
    const on = e => { e.preventDefault(); keys[b.dataset.k] = true; b.classList.add('on'); };
    const off = e => { e.preventDefault(); keys[b.dataset.k] = false; b.classList.remove('on'); };
    b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off);
  });
  const curv = d => gpAt(G, d).k;   // 곡률(양수 = 오른쪽으로 꺾임)
  const rank = () => cars.slice().sort((a, b) => b.d - a.d).indexOf(P) + 1;
  const beep = (f, dur, type) => { try { if (!sfxEnabled()) return; const c = sfxCtx(); if (!c) return; const o = c.createOscillator(), gg = c.createGain(), t = c.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(f, t); gg.gain.setValueAtTime(0.07, t); gg.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(gg).connect(sfx.master); o.start(t); o.stop(t + dur + 0.02); } catch {} };
  let lastCount = 4;
  const step = (dt) => {
    st.t += dt;
    if (st.t < 0) { const n = Math.ceil(-st.t); if (n !== lastCount) { lastCount = n; beep(440, 0.15); } return; }
    if (lastCount !== 0) { lastCount = 0; beep(880, 0.35); st.lapStart = st.t; }
    // 플레이어
    const cP = cen(P.d), off = Math.abs(P.x - cP) > half(P.d) - 5, grav = off && inGravel(P.d, P.x);
    const vcap = grav ? GP_VMAX * 0.2 : off ? GP_VMAX * 0.38 : P.vmax;
    if (grav && !st.gravOn) { st.gravT = st.t; if (navigator.vibrate) try { navigator.vibrate([20, 30, 20, 30, 20]); } catch {} } st.gravOn = grav;
    if (M.auto) { const target = Math.min(vcap, vCorn(curvMax(P.d, 220), M.steer * 0.9)); P.v += Math.sign(target - P.v) * Math.min(Math.abs(target - P.v), (target > P.v ? 120 : grav ? 420 : 200) * dt); }
    else {
      if (keys.A) P.v += 115 * dt; else P.v -= 38 * dt;
      if (keys.B) P.v -= 270 * dt;
      if (P.v > vcap) P.v -= (grav ? 420 : off ? 260 : 60) * dt;
    }
    P.v = Math.max(0, Math.min(P.vmax, P.v));
    const steer = (keys.R ? 1 : 0) - (keys.L ? 1 : 0);
    P.x += steer * M.steer * Math.min(1, 0.35 + P.v / GP_VMAX) * dt;
    // 원심력 — 커브 바깥으로 밀린다(빠를수록 제곱으로 세짐). 핸들로 버티거나 미리 속도를 줄여야 한다
    P.x -= GP_DRIFT * M.amp * curv(P.d) * (P.v / GP_VMAX) ** 2 * dt;
    P.steerV = steer;
    // 기름 웅덩이 — 밟으면 잠깐 미끄러지며 감속
    // 밟는 순간 속도가 절반으로 뚝 떨어지고, 미끄러지는 0.8초 동안은 다시 속도를 내지 못한다
    if (oilAt(P.d, P.x) && !(P.slipT > 0)) { P.slipT = 0.8; P.slipDir = Math.random() < 0.5 ? -1 : 1; P.v *= 0.5; st.oilT = st.t; beep(200, 0.3, 'triangle'); if (navigator.vibrate) try { navigator.vibrate([30, 40, 30]); } catch {} }
    if (P.slipT > 0) { P.slipT -= dt; P.x += P.slipDir * 46 * dt; P.v = Math.min(P.v, GP_VMAX * 0.45); }
    // 가드레일 — 길 가장자리 밖 GP_RUN 에서 막히고 속도가 깎인다
    { const wl = half(P.d) + GP_RUN - 4, lat = P.x - 100; if (Math.abs(lat) > wl) { P.x = 100 + Math.sign(lat) * wl; if (st.t - (st.wallT || -9) > 0.35) { P.v *= 0.72; st.wallT = st.t; st.bump = st.t; beep(90, 0.2, 'sawtooth'); if (navigator.vibrate) try { navigator.vibrate(50); } catch {} } } }
    P.d += P.v * dt;
    // AI — 실력(SK)에 따라: 코너를 얼마나 앞서 보고 감속하는지, 줄을 얼마나 빨리 따라가는지, 실수·추월·막기
    for (const c of cars) {
      if (!c.ai) continue;
      const look = 60 + 150 * SK, hw = half(c.d), lim = hw - 12;
      let target = Math.min(c.vmax, vCorn(curvMax(c.d, look), M.steer * (0.55 + 0.55 * SK)));
      const offR = Math.abs(c.x - cen(c.d)) > hw - 5;
      if (offR) target = Math.min(target, GP_VMAX * (inGravel(c.d, c.x) ? 0.2 : 0.38));
      c.v += Math.sign(target - c.v) * Math.min(Math.abs(target - c.v), (target > c.v ? 80 + 40 * SK : 170) * dt);
      c.cool = (c.cool || 0) - dt; c.wobT = (c.wobT || 0) - dt;
      // 추월: 앞차가 막으면 옆 줄로 (실력이 높을수록 빨리 판단)
      const ahead = cars.find(o => o !== c && o.d > c.d && o.d - c.d < 50 + 50 * SK && Math.abs(o.x - c.x) < 15 && o.v < c.v + 5);
      if (ahead && c.cool <= 0) { c.cool = 1.6 - SK; const tryL = c.lane - 22, tryR = c.lane + 22; c.lane = Math.abs(tryL) <= lim && (Math.abs(tryR) > lim || Math.random() < 0.5) ? tryL : Math.max(-lim, Math.min(lim, tryR)); }
      // 기름 피하기(실력 0.35 이상)
      if (SK > 0.35 && c.cool <= 0) { const m = ((c.d % GP_LEN) + GP_LEN) % GP_LEN; const oil = FX.oil.find(o => { const dd = gpWrap(o.d - m); return dd > 0 && dd < look && Math.abs(o.o - c.lane) < 14; }); if (oil) { c.lane = oil.o > 0 ? Math.max(-lim, oil.o - 24) : Math.min(lim, oil.o + 24); c.cool = 0.8; } }
      // 막기(실력 0.55 이상): 바로 뒤에서 더 빠르게 오는 내 차 쪽으로 줄을 옮긴다
      const dP = c.d - P.d;
      if (SK > 0.55 && dP > 10 && dP < 55 && P.v > c.v && Math.abs(P.x - c.x) < 22 && c.cool <= 0 && Math.random() < SK * 0.6 * dt * 4) {
        c.lane = Math.max(-lim, Math.min(lim, P.x - cen(c.d))); c.cool = 1.4; }
      // 실수(실력이 낮을수록 자주): 잠깐 줄에서 벗어나 비틀거림
      if (c.wobT <= 0 && Math.random() < (1 - SK) * 0.22 * dt) { c.wobT = 0.9; c.wob = (Math.random() < 0.5 ? -1 : 1) * (10 + 16 * (1 - SK)); }
      c.lane = Math.max(-lim, Math.min(lim, c.lane));
      const tx = cen(c.d) + c.lane + (c.wobT > 0 ? c.wob : 0);
      c.x += Math.sign(tx - c.x) * Math.min(Math.abs(tx - c.x), (80 + 120 * SK) * dt);
      if (oilAt(c.d, c.x) && !(c.slipT > 0)) { c.slipT = 0.6; c.v *= 0.55; c.x += (Math.random() < 0.5 ? -1 : 1) * 6; }
      if (c.slipT > 0) c.slipT -= dt;
      c.d += c.v * dt;
    }
    // 충돌 — 겹치면 뒤차 감속·밀어내기
    for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j], dd = a.d - b.d, dx = a.x - b.x;
      if (Math.abs(dd) < 20 && Math.abs(dx) < 12) {
        const back = dd > 0 ? b : a, front = dd > 0 ? a : b;
        back.v = Math.min(back.v, front.v * 0.85); back.d = Math.min(back.d, front.d - 20);
        const push = dx >= 0 ? 1 : -1; a.x += push * 3; b.x -= push * 3;
        if (a === P || b === P) { if (st.t - st.bump > 0.4) { beep(120, 0.18, 'sawtooth'); if (navigator.vibrate) try { navigator.vibrate(40); } catch {} } st.bump = st.t; }
      }
    }
    // 랩
    const lapsDone = Math.floor((P.d - startD) / GP_LEN);
    if (lapsDone > st.lap) {
      const lt = (st.t - st.lapStart) * 1000; st.last = lt; if (st.best == null || lt < st.best) st.best = lt;
      st.lap = lapsDone; st.lapStart = st.t; beep(660, 0.2);
      if (st.lap >= GP_LAPS) finish();
    }
  };
  const finish = () => {
    st.over = true;
    const pos = rank();
    recordStat(M.key, { result: pos === 1 ? 'win' : pos <= 3 ? 'draw' : 'loss', best: pos });
    const s = getStat(M.key); if (s && st.best && (!s.lap || st.best < s.lap)) { s.lap = Math.round(st.best); save(); }
    const opened = pos <= 3 && T.lv < GP_TRACKS.length && gpUnlocked() <= T.lv;
    if (pos <= 3) gpSetUnlocked(T.lv + 1);
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = gpAggFmt();
    const top3 = cars.slice().sort((a, b) => b.d - a.d).slice(0, 3).map(c => ({ nat: c.nat, me: c === P }));
    const next = GP_TRACKS[T.lv];   // 다음 단계(없으면 undefined)
    const box = document.createElement('div'); box.className = 'gp-over gp-ceremony';
    box.innerHTML = `<canvas class="gp-pod-cv"></canvas>
      <b>${pos === 1 ? '🏆 우승!' : pos <= 3 ? `🏅 ${pos}위 시상대!` : `🏁 ${pos}위로 완주`} <small>${T.flag} ${escapeHtml(T.city)}</small></b>
      <div class="gp-podium">${top3.map((c, i) => `<span>${['🥇', '🥈', '🥉'][i]} ${c.nat.flag} ${escapeHtml(c.me ? '나 (대한민국)' : c.nat.name)}</span>`).join('')}</div>
      <div>총 시간 ${gpTime(st.t * 1000)} · 최고 랩 ${st.best ? gpTime(st.best) : '-'}</div>
      ${opened ? `<div class="gp-unlock">🔓 ${next.lv}단계 ${next.flag} ${escapeHtml(next.city)} 코스가 열렸어요!</div>` : ''}
      <div class="yb-over-btns">
        <button class="btn primary" id="gpAgain">다시 달리기</button>
        ${next && gpUnlocked() > T.lv ? `<button class="btn primary" id="gpNext">다음 코스 ▶</button>` : ''}
        <button class="btn ghost" id="gpBack">코스 선택</button></div>`;
    wrap.appendChild(box);
    const stopAnim = gpPodiumAnim(box.querySelector('.gp-pod-cv'), top3);
    const go = f => () => { stopAnim(); cleanup(); f(); };
    box.querySelector('#gpAgain').onclick = go(() => runGrandprix(el, M, T, mi));
    const nb = box.querySelector('#gpNext'); if (nb) nb.onclick = go(() => runGrandprix(el, M, next, mi));
    box.querySelector('#gpBack').onclick = go(() => startGrandprix(el, mi));
  };
  // ── 그리기 ── 화면은 내 차를 따라 돌아서 진행 방향이 늘 위. 세계 좌표(1 = 화면 SC px)로 그린다
  const cam = { a: null };
  const angLerp = (a, b, t) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * t; };
  const TEAM = ['#dc2626', '#2563eb', '#16a34a', '#f59e0b', '#7c3aed', '#0891b2', '#db2777', '#111827'];
  const CROWD = ['#ef4444', '#f8fafc', '#facc15', '#3b82f6', '#22c55e', '#f97316', '#a855f7', '#111827', '#fda4af'];
  // 구조물 하나 — (o.x, o.y)로 옮기고, 길 방향으로 돌려서 +y 가 길에서 먼 쪽이 되게 그린다
  const drawObj = (o) => {
    g.save(); g.translate(o.x, o.y); g.rotate(o.a + (o.side < 0 ? Math.PI : 0));
    const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
    const txt = (t, x, y, size, col, rot) => { g.save(); g.translate(x, y); if (rot) g.rotate(rot); g.fillStyle = col; g.font = `900 ${size}px system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 0, 0); g.restore(); };
    switch (o.type) {
      case 'stand': {   // 관중석 — 지붕 그림자, 계단식 좌석에 알록달록 관중
        const L = o.len, D = o.deep; R('rgba(0,0,0,.25)', -L / 2 + 3, -D / 2 + 3, L, D); R('#cbd5e1', -L / 2, -D / 2, L, D);
        for (let r = 0; r < 4; r++) { R(r % 2 ? '#94a3b8' : '#a3aebf', -L / 2 + 2, -D / 2 + 3 + r * 6, L - 4, 6);
          for (let x = -L / 2 + 4; x < L / 2 - 3; x += 3.6) { const h = (o.seed + r * 131 + Math.round(x * 7)) % 97; if (h < 80) { g.fillStyle = CROWD[h % CROWD.length]; g.beginPath(); g.arc(x, -D / 2 + 6 + r * 6, 1.3, 0, 6.283); g.fill(); } } }
        R('#475569', -L / 2, D / 2 - 4, L, 4); R('#f8fafc', -L / 2, -D / 2, L, 1.6); break; }
      case 'pit': {   // 피트 차고 — 팀 색 문, 지붕
        const L = o.len, D = o.deep; R('rgba(0,0,0,.25)', -L / 2 + 3, -D / 2 + 3, L, D); R('#e5e7eb', -L / 2, -D / 2, L, D); R('#cbd5e1', -L / 2, -D / 2 + 9, L, D - 9);
        for (let k = 0; k < 4; k++) { const x = -L / 2 + 2 + k * (L - 4) / 4; R(TEAM[(o.team + k) % TEAM.length], x + 1, -D / 2, (L - 4) / 4 - 2, 8); R('rgba(255,255,255,.55)', x + 1, -D / 2 + 1, (L - 4) / 4 - 2, 1); }
        txt('PIT', 0, 4, 7, '#64748b', 0); break; }
      case 'tower': {   // 관제탑 — 둥근 유리 꼭대기 + 도시 이름
        g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.arc(4, 4, 20, 0, 6.283); g.fill();
        g.fillStyle = '#e2e8f0'; g.beginPath(); g.arc(0, 0, 20, 0, 6.283); g.fill(); g.fillStyle = '#0ea5e9'; g.beginPath(); g.arc(0, 0, 15, 0, 6.283); g.fill();
        g.fillStyle = '#f8fafc'; g.beginPath(); g.arc(0, 0, 10, 0, 6.283); g.fill(); gpFlag(g, T.code, -6, -4, 12, 8); break; }
      case 'ad': {   // 가드레일에 단 광고 현수막
        const L = o.len; R(['#1d4ed8', '#b91c1c', '#f59e0b', '#0f766e'][o.seed % 4], -L / 2, -3, L, 7); R('#fff', -L / 2, -3, L, 1);
        txt(o.txt, 0, 0.6, 5, '#fff', o.side < 0 ? Math.PI : 0); break; }
      case 'tyre': {   // 타이어 방벽 — 빨강·흰 타이어 고리
        for (let k = -1; k <= 1; k++) for (let r = 0; r < 2; r++) { g.strokeStyle = (k + r + o.seed) % 2 ? '#ef4444' : '#f1f5f9'; g.lineWidth = 1.6; g.fillStyle = '#1f2937'; g.beginPath(); g.arc(k * 6, -2 + r * 6, 2.6, 0, 6.283); g.fill(); g.stroke(); } break; }
      case 'sign': {   // 급커브 화살표 표지
        R('#111827', -6, -5, 12, 10); R('#facc15', -5, -4, 10, 8); txt(o.dir > 0 ? '»' : '«', 0, 0, 9, '#111', o.side > 0 ? Math.PI / 2 : -Math.PI / 2); break; }
      case 'board': {   // 헤어핀 앞 3·2·1 제동 표지
        R('#111827', -5, -5, 10, 10); R('#f8fafc', -4, -4, 8, 8); for (let k = 0; k < o.n; k++) R('#dc2626', -3 + k * 2.4, -2.5, 1.4, 5); break; }
      case 'tent': {   // 손님 천막 — 위에서 본 뾰족 지붕 3동
        for (let k = -1; k <= 1; k++) { const x = k * 26; R('rgba(0,0,0,.2)', x - 10, -8, 24, 24); R('#f8fafc', x - 12, -10, 24, 24); g.strokeStyle = '#cbd5e1'; g.lineWidth = 1; g.beginPath(); g.moveTo(x - 12, -10); g.lineTo(x + 12, 14); g.moveTo(x + 12, -10); g.lineTo(x - 12, 14); g.stroke(); R(TEAM[(o.seed + k + 1) % TEAM.length], x - 12, -10, 24, 2); } break; }
      case 'heli': { g.fillStyle = '#475569'; g.beginPath(); g.arc(0, 0, 26, 0, 6.283); g.fill(); g.strokeStyle = '#facc15'; g.lineWidth = 2; g.beginPath(); g.arc(0, 0, 20, 0, 6.283); g.stroke(); txt('H', 0, 1, 24, '#fff', 0); break; }
      case 'lake': {   // 호수 — 물결 줄과 작은 보트
        g.fillStyle = '#c2b280'; g.beginPath(); g.ellipse(0, 0, o.rad + 4, o.rad * 0.62 + 4, 0, 0, 6.283); g.fill();
        g.fillStyle = '#3b82f6'; g.beginPath(); g.ellipse(0, 0, o.rad, o.rad * 0.62, 0, 0, 6.283); g.fill();
        g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.2; for (let k = -2; k <= 2; k++) { g.beginPath(); g.moveTo(-o.rad * 0.5 + k * 9, k * 9); g.lineTo(-o.rad * 0.3 + k * 9, k * 9); g.stroke(); }
        R('#f8fafc', o.rad * 0.2, -4, 9, 4); R('#ef4444', o.rad * 0.2 + 3, -6, 2, 2); break; }
      case 'park': {   // 주차장 — 흰 칸에 알록달록 차
        const w = o.rad * 1.6, h = o.rad * 1.1; R('#6b7280', -w / 2, -h / 2, w, h); g.strokeStyle = '#e5e7eb'; g.lineWidth = 0.8;
        for (let r = 0; r < 3; r++) for (let x = -w / 2 + 3; x < w / 2 - 8; x += 9) { const y = -h / 2 + 4 + r * (h - 8) / 3; g.strokeRect(x, y, 8, (h - 8) / 3 - 3); if ((o.seed + r * 7 + Math.round(x)) % 5) R(CROWD[(o.seed + r + Math.round(x)) % CROWD.length], x + 1.5, y + 2, 5, (h - 8) / 3 - 7); } break; }
      case 'emblem': { const EM = gpEmblem(T.code), E = o.rad * 1.5; g.imageSmoothingEnabled = true; g.globalAlpha = 0.13; g.drawImage(EM.dark, -E / 2 + 1.2, -E / 2 + 1.2, E, E); g.globalAlpha = 0.24; g.drawImage(EM.lite, -E / 2, -E / 2, E, E); g.globalAlpha = 1; g.imageSmoothingEnabled = false; break; }
      case 'scene': g.restore(); gpScene(g, T.scene, o.x, o.y, 1, o.seed % 997); return;
    }
    g.restore();
  };
  // 위에 걸친 것(차 위로 지나감) — 육교·출발 게이트
  const drawOver = () => {
    for (const b of LAY.over) { g.save(); g.translate(b.x, b.y); g.rotate(b.a);
      g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(-4, -b.span + 6, 18, b.span * 2);
      g.fillStyle = '#334155'; g.fillRect(-9, -b.span, 18, b.span * 2); g.fillStyle = '#64748b'; g.fillRect(-9, -b.span, 3, b.span * 2); g.fillRect(6, -b.span, 3, b.span * 2);
      g.fillStyle = '#1e293b'; g.fillRect(-12, -b.span - 6, 24, 8); g.fillRect(-12, b.span - 2, 24, 8);
      g.rotate(Math.PI / 2); g.fillStyle = '#fde047'; g.font = '900 8px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(b.txt, 0, 0.5); g.restore(); }
    { const [x, y, a] = gpPos(G, startD + 27, 0), sp = half(startD) + GP_RUN + 6;   // 출발 게이트 — 내 차(맨 뒤)와 바로 앞 차 사이 g.save(); g.translate(x, y); g.rotate(a);
      g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(-2, -sp + 5, 12, sp * 2);
      g.fillStyle = 'rgba(15,23,42,.92)'; g.fillRect(-6, -sp, 12, sp * 2);
      for (let k = 0; k < 5; k++) { const on = st.t < 0 ? k < Math.min(5, Math.floor((st.t + 3) / 0.6) + 1) : false; g.fillStyle = on ? '#ef4444' : st.t >= 0 && st.t < 1.2 ? '#22c55e' : '#334155'; g.beginPath(); g.arc(-2, -12 + k * 6, 2.2, 0, 6.283); g.fill(); }
      g.rotate(Math.PI / 2); g.fillStyle = '#fde047'; g.font = '900 5.5px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(T.city + ' 그랑프리', -(sp + 15) / 2, 2.5); g.fillText(T.flag + ' ' + T.city, (sp + 15) / 2, 2.5); g.restore(); }
  };
  let mini = null;
  const draw = () => {
    const pY = H * 0.7, me = gpAt(G, P.d), ahead = gpAt(G, P.d + 30);
    cam.a = cam.a == null ? ahead.a : angLerp(cam.a, ahead.a, 0.12);
    const RV = Math.hypot(W, H) / SC;   // 화면에 보이는 세계 반경(넉넉히)
    g.save();
    g.fillStyle = T.ground[0]; g.fillRect(0, 0, W, H);
    g.translate(W / 2, pY); g.scale(SC, SC); g.rotate(-Math.PI / 2 - cam.a); g.translate(-me.x, -me.y);
    // 잔디 깎은 줄무늬(세계에 고정 — 돌 때 함께 돈다)
    g.fillStyle = T.ground[1]; for (let x = Math.floor((me.x - RV) / 80) * 80; x < me.x + RV; x += 80) g.fillRect(x, me.y - RV, 40, RV * 2);
    const near = o => Math.abs(o.x - me.x) < RV + o.rad && Math.abs(o.y - me.y) < RV + o.rad;
    for (const o of LAY.objs) if ((o.type === 'lake' || o.type === 'park' || o.type === 'emblem' || o.type === 'heli') && near(o)) drawObj(o);
    // 바닥: 자갈밭 → 도로 → 가장자리 선 → 연석 → 출발 그리드·결승선
    g.fillStyle = '#d9c38c'; g.fill(PATHS.gravel);
    g.fillStyle = '#5b5f66'; g.fill(PATHS.road, 'evenodd');
    g.strokeStyle = 'rgba(241,245,249,.75)'; g.lineWidth = 1.2; g.stroke(PATHS.edge);
    g.fillStyle = '#ef4444'; g.fill(PATHS.kerbA); g.fillStyle = '#f8fafc'; g.fill(PATHS.kerbB);
    g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 1; g.stroke(PATHS.grid);
    { const [x, y, a] = gpPos(G, startD, 0), h = half(startD); g.save(); g.translate(x, y); g.rotate(a);
      for (let yy = -h, i = 0; yy < h; yy += 4, i++) for (let c = 0; c < 2; c++) { g.fillStyle = (i + c) % 2 ? '#111' : '#fff'; g.fillRect(-4 + c * 4, yy, 4, Math.min(4, h - yy)); } g.restore(); }
    // 기름 웅덩이
    for (const o of FX.oil) { const [x, y] = gpPos(G, o.d, o.o); g.fillStyle = 'rgba(17,24,39,.85)'; g.beginPath(); g.ellipse(x, y, o.r, o.r * 0.7, 0, 0, 6.283); g.fill();
      g.fillStyle = 'rgba(147,51,234,.35)'; g.beginPath(); g.ellipse(x - 2, y - 1, o.r * .5, o.r * .3, 0, 0, 6.283); g.fill(); }
    // 가드레일 — 회색 띠 + 기둥 점
    g.lineJoin = 'round'; g.strokeStyle = '#6b7280'; g.lineWidth = 3.4; g.stroke(PATHS.rail);
    g.strokeStyle = '#e5e7eb'; g.lineWidth = 1.6; g.stroke(PATHS.rail);
    g.setLineDash([1.2, 7]); g.strokeStyle = '#374151'; g.lineWidth = 3.6; g.stroke(PATHS.rail); g.setLineDash([]);
    for (const o of LAY.objs) if (o.type !== 'lake' && o.type !== 'park' && o.type !== 'emblem' && o.type !== 'heli' && near(o)) drawObj(o);
    // 차 — 진행 방향으로 돌리고, 핸들을 꺾으면 살짝 기운다
    for (const c of cars) {
      const lat = c.x - 100;
      const [x, y, a] = gpPos(G, c.d, lat), dx = c.px == null ? 0 : c.x - c.px; c.px = c.x;
      c.yaw = (c.yaw || 0) * 0.8 + Math.max(-0.35, Math.min(0.35, dx * 0.25)) * 0.2;
      g.save(); g.translate(x, y); g.rotate(a + Math.PI / 2 + c.yaw); g.drawImage(sprites[c.nat.code], -7, -12, 14, 24); g.restore();
    }
    drawOver();
    g.restore();
    // 내 차 표시
    const [wx, wy] = gpPos(G, P.d, P.x - 100), rr = -Math.PI / 2 - cam.a, vx = wx - me.x, vy = wy - me.y;
    const px = W / 2 + (vx * Math.cos(rr) - vy * Math.sin(rr)) * SC, py = pY + (vx * Math.sin(rr) + vy * Math.cos(rr)) * SC;
    g.fillStyle = 'rgba(15,23,42,.75)'; g.font = `bold ${Math.max(10, 4.2 * SC)}px system-ui,sans-serif`; g.textAlign = 'right'; g.textBaseline = 'middle';
    const lw = g.measureText('나 ▶').width + 8; g.fillRect(px - 9 * SC - lw, py - 7, lw, 14); g.fillStyle = '#fff'; g.fillText('나 ▶', px - 9 * SC - 4, py);
    // 미니맵 — 오른쪽 위, 코스 윤곽 위에 모든 차를 점으로(내 차는 빨강 큰 점)
    { const mw = Math.round(Math.min(W * 0.36, 150)), mh = Math.round(mw * 0.72), mx = W - mw - 6, my = 50;
      if (!mini || mini.w !== mw) { const c = document.createElement('canvas'), dpr = Math.min(2, devicePixelRatio || 1); c.width = mw * dpr; c.height = mh * dpr; const gg = c.getContext('2d'); gg.scale(dpr, dpr);
        gg.fillStyle = 'rgba(15,23,42,.55)'; gg.beginPath(); gg.roundRect(0, 0, mw, mh, 8); gg.fill(); const map = gpOutline(gg, T, 4, 4, mw - 8, mh - 8, { lw: 2.2 }); mini = { w: mw, c, map }; }
      g.drawImage(mini.c, mx, my, mw, mh);
      for (const c of cars) { if (c === P) continue; const [x, y] = mini.map(c.d); g.fillStyle = c.nat.color; g.beginPath(); g.arc(mx + x, my + y, 2.6, 0, 6.283); g.fill(); g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 1; g.stroke(); }
      const [x, y] = mini.map(P.d); g.fillStyle = '#ef4444'; g.beginPath(); g.arc(mx + x, my + y, 4.2, 0, 6.283); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.6; g.stroke(); }
    // HUD
    const pos = rank();
    g.textBaseline = 'top'; g.textAlign = 'left'; g.fillStyle = 'rgba(15,23,42,.55)'; g.fillRect(0, 0, W, 44);
    g.fillStyle = '#f8fafc'; g.font = `900 ${Math.round(W * 0.075)}px ui-monospace,monospace`; g.fillText(`${pos}위`, 8, 4);
    g.font = `700 ${Math.round(W * 0.034)}px ui-monospace,monospace`; g.fillStyle = '#cbd5e1'; g.fillText(`${Math.round(P.v)} km/h`, 8 + W * 0.2, 8);
    const lapT = st.t > 0 && !st.over ? (st.t - st.lapStart) * 1000 : 0;
    g.textAlign = 'center'; g.fillStyle = '#f8fafc'; g.fillText(gpTime(lapT), W * 0.58, 8);
    if (st.best) { g.fillStyle = '#fde047'; g.font = `700 ${Math.round(W * 0.026)}px ui-monospace,monospace`; g.fillText('최고 ' + gpTime(st.best), W * 0.58, 26); }
    g.textAlign = 'right'; g.fillStyle = '#f8fafc'; g.font = `900 ${Math.round(W * 0.06)}px ui-monospace,monospace`; g.fillText(`${Math.min(st.lap + 1, GP_LAPS)}/${GP_LAPS}`, W - 8, 6);
    // 출발 신호
    if (st.t < 0.6) {
      const n = Math.ceil(-st.t); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `900 ${Math.round(W * 0.22)}px system-ui,sans-serif`;
      g.fillStyle = st.t < 0 ? '#ef4444' : '#22c55e'; g.fillText(st.t < 0 ? String(n) : 'GO!', W / 2, H * 0.38);
    }
    if (st.gravOn && st.t > 0) { g.fillStyle = `rgba(180,140,60,${0.12 + 0.08 * Math.sin(st.t * 40)})`; g.fillRect(0, 0, W, H); }
    if (st.t - st.bump < 0.25 && st.t > 0) { g.fillStyle = 'rgba(239,68,68,.18)'; g.fillRect(0, 0, W, H); }
    if (st.oilT != null && st.t - st.oilT < 0.9) {   // 기름 밟음 알림
      g.fillStyle = 'rgba(88,28,135,.22)'; g.fillRect(0, 0, W, H);
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `900 ${Math.round(W * 0.07)}px system-ui,sans-serif`; g.fillStyle = '#f5d0fe'; g.fillText('🛢️ 미끄러짐!', W / 2, H * 0.42); }
  };
  let raf = 0, last = performance.now();
  const loop = now => {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!el.querySelector('.mg.gp')) { cleanup(); return; }
    if (!document.hidden && !st.over) step(dt);
    draw();
  };
  const cleanup = () => { cancelAnimationFrame(raf); removeEventListener('resize', resize); removeEventListener('keydown', kd); removeEventListener('keyup', ku); st.over = true; };
  gpRunning = cleanup;
  document.getElementById('gameBack').onclick = () => { cleanup(); gpRunning = null; startGrandprix(el, mi); };
  raf = requestAnimationFrame(t => { last = t; loop(t); });
}

// ── 미니게임: 슬라이딩퍼즐 ────────────────────────────
// 그림 고르기(내 사진·기본 그림) → 정사각형 자를 부분 끌어서 고르기 → 크기(4×4~9×9) → 퍼즐.
// 섞기는 완성 상태에서 빈칸을 무작위로 움직여 만든다(항상 풀 수 있음). 그림은 폰 안(localStorage)에만, 기록은 동기화.
const SLIDE_SIZES = [4, 5];   // 2026-11-21 사용자 요청으로 4×4·5×5만(6×6~9×9 제외)
const SLIDE_SAVE = 'gw-slide-cur', SLIDE_RES = 720;
const slideTime = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const slideFmt = s => s ? `${s.plays}판 · 최고 ${s.best != null ? slideTime(s.best) : '-'}${s.moves ? ' · 최소 ' + s.moves + '번' : ''}` : '아직 기록 없음';
function slideAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = SLIDE_SIZES.map(n => { const s = getStat('slide_' + n, u); return s && s.plays ? `${n}×${n} ${slideTime(s.best)}` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}
// 기본 그림 — 색칠하기 밑그림에 색을 입혀 만든다(사진이 없어도 바로 해 볼 수 있게)
const SLIDE_SAMPLES = [
  { pic: '강아지', bg: '#bae6fd', cols: ['#d2a679', '#92400e', '#f5d0b5', '#000000', '#ef4444', '#f9a8d4'] },
  { pic: '로켓',   bg: '#1e3a8a', cols: ['#e5e7eb', '#ef4444', '#facc15', '#22d3ee', '#f97316', '#9ca3af'] },
  { pic: '공룡',   bg: '#fde68a', cols: ['#22c55e', '#4d7c0f', '#86efac', '#f97316', '#000000', '#ffffff'] },
  { pic: '문어',   bg: '#a5f3fc', cols: ['#ec4899', '#f9a8d4', '#c084fc', '#000000', '#ffffff', '#facc15'] },
  { pic: '펭귄',   bg: '#dbeafe', cols: ['#000000', '#ffffff', '#f97316', '#3b82f6', '#fde047', '#9ca3af'] },
];
function slideSampleUrl(i, done) {
  const smp = SLIDE_SAMPLES[i], cp = COLOR_PICS.find(p => p.name === smp.pic);
  if (!cp) { done(null); return; }
  const tmp = document.createElement('div');
  tmp.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="${smp.bg}"/>${cp.svg}</svg>`;
  const svg = tmp.firstElementChild;
  svg.querySelectorAll('.cregion').forEach((r, k) => r.setAttribute('fill', smp.cols[k % smp.cols.length]));
  svgToCanvas(svg, SLIDE_RES, smp.bg, c => done(c ? c.toDataURL('image/jpeg', 0.9) : null));
}
function slideSaved() {
  try { const s = JSON.parse(localStorage.getItem(SLIDE_SAVE) || 'null'); const u = getCurrentUser(); return s && u && s.uid === u.id && s.img && s.tiles ? s : null; } catch { return null; }
}
function startSlide(el) {
  document.getElementById('gameBack').onclick = () => showView('hub');
  const saved = slideSaved(), imgs = galleryGet();
  el.innerHTML = `<div class="mg omok-pick slide-pick">
    <div class="mg-msg">🧩 슬라이딩퍼즐 — 그림을 골라요</div>
    ${saved ? `<button class="btn primary" id="slResume">이어 하기 (${saved.n}×${saved.n} · ${saved.moves}번 · ${slideTime(saved.time || 0)})</button>` : ''}
    <div class="sl-sec">내 그림 <small>${imgs.length}장</small></div>
    <div class="sl-thumbs" id="slMine">
      <button class="sl-add" id="slAdd">＋<small>그림 추가</small></button>
      ${imgs.map((u, i) => `<button class="sl-th" data-g="${i}"><img src="${u}" alt=""></button>`).join('')}
    </div>
    <div class="sl-sec">기본 그림</div>
    <div class="sl-thumbs" id="slSmp">${SLIDE_SAMPLES.map((s, i) => `<button class="sl-th" data-s="${i}"><span>${escapeHtml(s.pic)}</span></button>`).join('')}</div>
    <div class="sd-help">고른 그림에서 퍼즐로 쓸 정사각형 부분을 직접 정할 수 있어요.<br>그림은 이 폰 안에만 저장돼요(색칠하기·붓칠하기·그림그리기와 같은 목록).</div>
    <input type="file" accept="image/*" multiple id="slFile" style="display:none">
  </div>`;
  if (saved) el.querySelector('#slResume').onclick = () => runSlide(el, saved.img, saved.n, saved);
  const fileEl = el.querySelector('#slFile');
  el.querySelector('#slAdd').onclick = () => fileEl.click();
  fileEl.onchange = () => addFilesToGallery(fileEl, (added) => { if (added == null) return; const g = galleryGet(); if (added && g.length) slideCrop(el, g[g.length - 1]); else startSlide(el); });
  el.querySelectorAll('[data-g]').forEach(b => b.onclick = () => slideCrop(el, galleryGet()[+b.dataset.g]));
  // 기본 그림 미리보기
  el.querySelectorAll('[data-s]').forEach(b => {
    slideSampleUrl(+b.dataset.s, url => { if (url) { b.dataset.url = url; b.innerHTML = `<img src="${url}" alt="">`; } });
    b.onclick = () => { if (b.dataset.url) slideCrop(el, b.dataset.url); };
  });
}
// 자를 부분 고르기 — 정사각형 틀을 끌어서 옮기고, 아래 막대로 크기를 정한다
function slideCrop(el, url) {
  document.getElementById('gameBack').onclick = () => startSlide(el);
  el.innerHTML = `<div class="mg omok-pick slide-crop">
    <div class="mg-msg">✂️ 퍼즐로 쓸 부분을 골라요</div>
    <div class="sl-cropwrap" id="slWrap"><img id="slImg" src="${url}" alt=""><div class="sl-box" id="slBox"><i></i></div></div>
    <label class="sl-zoom">작게 <input type="range" id="slZoom" min="30" max="100" value="100"> 크게</label>
    <div class="sd-help">사각형을 끌어서 옮기고, 막대로 크기를 바꿔요.</div>
    <div class="sl-sec">크기를 고르면 시작해요</div>
    <div class="sl-sizes">${SLIDE_SIZES.map(n => `<button data-n="${n}">${n}×${n}<small>${escapeHtml(slideFmt(getStat('slide_' + n)))}</small></button>`).join('')}</div>
  </div>`;
  const img = el.querySelector('#slImg'), box = el.querySelector('#slBox'), wrap = el.querySelector('#slWrap'), zoom = el.querySelector('#slZoom');
  let bx = 0, by = 0, bs = 0, iw = 0, ih = 0;   // 화면 좌표(표시된 그림 기준)
  const layout = () => {
    iw = img.clientWidth; ih = img.clientHeight; if (!iw || !ih) return;
    const max = Math.min(iw, ih); bs = max * (+zoom.value / 100);
    bx = Math.max(0, Math.min(iw - bs, bx || (iw - bs) / 2)); by = Math.max(0, Math.min(ih - bs, by || (ih - bs) / 2));
    box.style.cssText = `left:${bx}px;top:${by}px;width:${bs}px;height:${bs}px`;
  };
  img.onload = () => { bx = by = 0; layout(); };
  if (img.complete) layout();
  zoom.oninput = () => { const cx = bx + bs / 2, cy = by + bs / 2; const max = Math.min(iw, ih); bs = max * (+zoom.value / 100); bx = cx - bs / 2; by = cy - bs / 2; bx = Math.max(0, Math.min(iw - bs, bx)); by = Math.max(0, Math.min(ih - bs, by)); box.style.cssText = `left:${bx}px;top:${by}px;width:${bs}px;height:${bs}px`; };
  let drag = null;
  box.addEventListener('pointerdown', e => { e.preventDefault(); box.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, bx, by }; });
  box.addEventListener('pointermove', e => { if (!drag) return; bx = Math.max(0, Math.min(iw - bs, drag.bx + e.clientX - drag.x)); by = Math.max(0, Math.min(ih - bs, drag.by + e.clientY - drag.y)); box.style.left = bx + 'px'; box.style.top = by + 'px'; });
  const up = () => { drag = null; }; box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  el.querySelectorAll('[data-n]').forEach(b => b.onclick = () => {
    const k = img.naturalWidth / iw, c = document.createElement('canvas'); c.width = c.height = SLIDE_RES;
    c.getContext('2d').drawImage(img, bx * k, by * k, bs * k, bs * k, 0, 0, SLIDE_RES, SLIDE_RES);
    let out = ''; try { out = c.toDataURL('image/jpeg', 0.86); } catch {}
    if (out) runSlide(el, out, +b.dataset.n, null);
  });
}
function runSlide(el, img, n, saved) {
  const N = n * n, u = getCurrentUser();
  let tiles, moves = 0, time = 0, done = false, timer = null, showNum = n >= 7, peek = false;
  if (saved) ({ tiles, moves, time } = saved); else {
    tiles = [...Array(N).keys()];            // tiles[칸] = 조각 번호, N-1 = 빈칸
    let blank = N - 1, prev = -1;
    for (let k = 0; k < N * 40; k++) {         // 빈칸 무작위 이동(바로 되돌리기 금지) — 항상 풀 수 있는 배치
      const r = Math.floor(blank / n), c = blank % n, nb = [];
      if (r > 0) nb.push(blank - n); if (r < n - 1) nb.push(blank + n); if (c > 0) nb.push(blank - 1); if (c < n - 1) nb.push(blank + 1);
      const opts = nb.filter(x => x !== prev), t = opts[Math.floor(Math.random() * opts.length)];
      tiles[blank] = tiles[t]; tiles[t] = N - 1; prev = blank; blank = t;
    }
    if (tiles.every((v, i) => v === i)) return runSlide(el, img, n, null);
  }
  try { showNum = JSON.parse(localStorage.getItem('gw-slide-num-' + n)) ?? showNum; } catch {}
  const persist = () => { try { if (done) localStorage.removeItem(SLIDE_SAVE); else localStorage.setItem(SLIDE_SAVE, JSON.stringify({ uid: u && u.id, n, img, tiles, moves, time })); } catch {} };
  el.innerHTML = `<div class="mg slide">
    <div class="sd-top"><span>${n}×${n}</span><span>👣 <b id="slMoves">${moves}</b>번</span><span>⏱ <b id="slTime">${slideTime(time)}</b></span></div>
    <div class="sl-board" id="slBoard" style="--n:${n}"></div>
    <div class="omok-btns sd-btns">
      <button class="btn ghost small${showNum ? ' on' : ''}" id="slNum">🔢 숫자 ${showNum ? '켬' : '끔'}</button>
      <button class="btn ghost small" id="slPeek">👁 원본 보기</button>
      <button class="btn ghost small" id="slShuffle">🔀 새로 섞기</button>
    </div>
    <div class="sd-help" id="slMsg">빈칸 옆(같은 줄) 조각을 누르거나 밀면 움직여요</div>
  </div>`;
  const board = el.querySelector('#slBoard');
  board.style.backgroundImage = 'none';
  const tileEls = [];
  for (let p = 0; p < N - 1; p++) {
    const d = document.createElement('div'); d.className = 'sl-tile';
    d.style.backgroundImage = `url(${img})`; d.style.backgroundSize = `${n * 100}% ${n * 100}%`;
    d.style.backgroundPosition = `${(p % n) / (n - 1) * 100}% ${Math.floor(p / n) / (n - 1) * 100}%`;
    d.innerHTML = `<b>${p + 1}</b>`; board.appendChild(d); tileEls[p] = d;
  }
  const place = () => {
    tiles.forEach((p, i) => { if (p === N - 1) return; const d = tileEls[p]; d.style.transform = `translate(${(i % n) * 100}%, ${Math.floor(i / n) * 100}%)`; d.classList.toggle('ok', p === i); });
    board.classList.toggle('nums', showNum); board.classList.toggle('peek', peek);
    el.querySelector('#slMoves').textContent = moves;
  };
  const blankIdx = () => tiles.indexOf(N - 1);
  // idx 칸의 조각을 빈칸 쪽으로 — 같은 줄이면 사이의 조각까지 한꺼번에
  const moveFrom = (idx) => {
    if (done) return false;
    const b = blankIdx(), br = Math.floor(b / n), bc = b % n, r = Math.floor(idx / n), c = idx % n;
    if (idx === b || (r !== br && c !== bc)) return false;
    const step = r === br ? (c > bc ? 1 : -1) : (r > br ? n : -n);
    let cur = b; while (cur !== idx) { const nx = cur + step; tiles[cur] = tiles[nx]; tiles[nx] = N - 1; cur = nx; moves++; }
    place(); persist();
    if (tiles.every((v, i) => v === i)) win();
    return true;
  };
  const win = () => {
    done = true; clearInterval(timer); persist();
    recordStat('slide_' + n, { result: 'win', best: time });
    const s = getStat('slide_' + n); if (s && (!s.moves || moves < s.moves)) { s.moves = moves; save(); }
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = slideAggFmt();
    board.classList.add('solved');
    el.querySelector('#slMsg').innerHTML = `<b>완성! 🎉 ${moves}번 · ${slideTime(time)}</b>`;
    el.querySelector('#slShuffle').textContent = '🔀 다시 하기';
  };
  // 누르기 / 밀기(스와이프)
  let start = null;
  board.addEventListener('pointerdown', e => { const r = board.getBoundingClientRect(); start = { x: e.clientX, y: e.clientY, idx: Math.floor((e.clientY - r.top) / r.height * n) * n + Math.floor((e.clientX - r.left) / r.width * n) }; });
  board.addEventListener('pointerup', e => {
    if (!start) return; const dx = e.clientX - start.x, dy = e.clientY - start.y, idx = start.idx; start = null;
    if (Math.hypot(dx, dy) > 18) {   // 민 방향의 반대편에 빈칸이 있으면 그쪽 줄을 민다
      const b = blankIdx(), br = Math.floor(b / n), bc = b % n;
      if (Math.abs(dx) > Math.abs(dy)) { const c = bc + (dx > 0 ? -1 : 1); if (c >= 0 && c < n) moveFrom(br * n + c); }
      else { const r = br + (dy > 0 ? -1 : 1); if (r >= 0 && r < n) moveFrom(r * n + bc); }
    } else if (idx >= 0 && idx < N) moveFrom(idx);
  });
  const onKey = e => {
    if (!el.querySelector('.mg.slide')) { removeEventListener('keydown', onKey); return; }
    const b = blankIdx(), br = Math.floor(b / n), bc = b % n;
    const m = { ArrowLeft: [0, 1], ArrowRight: [0, -1], ArrowUp: [1, 0], ArrowDown: [-1, 0] }[e.key];
    if (!m) return; e.preventDefault(); const r = br + m[0], c = bc + m[1]; if (r >= 0 && r < n && c >= 0 && c < n) moveFrom(r * n + c);
  };
  addEventListener('keydown', onKey);
  el.querySelector('#slNum').onclick = e => { showNum = !showNum; try { localStorage.setItem('gw-slide-num-' + n, JSON.stringify(showNum)); } catch {} e.target.textContent = `🔢 숫자 ${showNum ? '켬' : '끔'}`; e.target.classList.toggle('on', showNum); place(); };
  const pk = el.querySelector('#slPeek');
  const setPeek = v => { peek = v; place(); };
  pk.addEventListener('pointerdown', e => { e.preventDefault(); setPeek(true); }); ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => pk.addEventListener(t, () => setPeek(false)));
  el.querySelector('#slShuffle').onclick = () => { clearInterval(timer); try { localStorage.removeItem(SLIDE_SAVE); } catch {} runSlide(el, img, n, null); };
  document.getElementById('gameBack').onclick = () => { clearInterval(timer); persist(); startSlide(el); };
  board.style.setProperty('--img', `url(${img})`);
  timer = setInterval(() => {
    if (!el.querySelector('.mg.slide')) { clearInterval(timer); return; }
    if (document.hidden || done || moves === 0) return;
    time++; const t = el.querySelector('#slTime'); if (t) t.textContent = slideTime(time);
    if (time % 5 === 0) persist();
  }, 1000);
  place(); persist();
}

// ── 미니게임: 틱택토 ──────────────────────────────────
function startTTT(el) {
  let b = Array(9).fill(''), over = false;
  el.innerHTML = `<div class="mg ttt">
    <div class="mg-msg" id="tMsg">당신(O) 차례</div>
    <div class="ttt-grid" id="tGrid"></div>
    <button class="btn ghost small" id="tReset">다시 하기</button>
  </div>`;
  const grid = document.getElementById('tGrid');
  const winner = bd => { const L = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]]; for (const [a,c,d] of L) if (bd[a] && bd[a] === bd[c] && bd[a] === bd[d]) return bd[a]; return null; };
  const findMove = (bd, p) => { for (let i = 0; i < 9; i++) if (!bd[i]) { const t = bd.slice(); t[i] = p; if (winner(t) === p) return i; } return null; };
  const draw = () => {
    grid.innerHTML = b.map((c, i) => `<button data-i="${i}" ${(c || over) ? 'disabled' : ''}>${c}</button>`).join('');
    grid.querySelectorAll('button').forEach(btn => btn.onclick = () => play(+btn.dataset.i));
  };
  const play = i => {
    if (over || b[i]) return;
    b[i] = 'O'; let w = winner(b);
    if (!w && b.includes('')) {                              // CPU: 이기는수→막는수→중앙/모서리
      let m = findMove(b, 'X'); if (m == null) m = findMove(b, 'O');
      if (m == null) m = [4,0,2,6,8,1,3,5,7].find(x => !b[x]);
      if (m != null) b[m] = 'X'; w = winner(b);
    }
    over = !!w || !b.includes('');
    document.getElementById('tMsg').textContent = w === 'O' ? '이겼어요! 🎉' : w === 'X' ? '졌어요 😢' : over ? '무승부 😐' : '당신(O) 차례';
    if (over) recordStat('ttt', { result: w === 'O' ? 'win' : w === 'X' ? 'loss' : 'draw' });
    draw();
  };
  document.getElementById('tReset').onclick = () => startTTT(el);
  draw();
}

// ── 미니게임: 국기 맞히기 ─────────────────────────────
// 공통 국가 DB: [국기, 나라, 수도, 난이도티어(1쉬움 ~ 3어려움)] — 국기·수도 게임이 공유
const COUNTRY_DB = [
  // tier 1 — 아주 익숙한 나라
  ['🇰🇷','대한민국','서울',1],['🇯🇵','일본','도쿄',1],['🇨🇳','중국','베이징',1],['🇺🇸','미국','워싱턴 D.C.',1],['🇬🇧','영국','런던',1],
  ['🇫🇷','프랑스','파리',1],['🇩🇪','독일','베를린',1],['🇮🇹','이탈리아','로마',1],['🇪🇸','스페인','마드리드',1],['🇨🇦','캐나다','오타와',1],
  ['🇧🇷','브라질','브라질리아',1],['🇦🇺','호주','캔버라',1],['🇮🇳','인도','뉴델리',1],['🇷🇺','러시아','모스크바',1],['🇪🇬','이집트','카이로',1],
  // tier 2 — 중간
  ['🇵🇹','포르투갈','리스본',2],['🇦🇷','아르헨티나','부에노스아이레스',2],['🇲🇽','멕시코','멕시코시티',2],['🇹🇭','태국','방콕',2],['🇻🇳','베트남','하노이',2],
  ['🇮🇩','인도네시아','자카르타',2],['🇵🇭','필리핀','마닐라',2],['🇸🇬','싱가포르','싱가포르',2],['🇹🇷','튀르키예','앙카라',2],['🇿🇦','남아공','프리토리아',2],
  ['🇳🇱','네덜란드','암스테르담',2],['🇸🇪','스웨덴','스톡홀름',2],['🇳🇴','노르웨이','오슬로',2],['🇨🇭','스위스','베른',2],['🇬🇷','그리스','아테네',2],
  ['🇵🇱','폴란드','바르샤바',2],['🇦🇹','오스트리아','빈',2],['🇮🇪','아일랜드','더블린',2],['🇳🇿','뉴질랜드','웰링턴',2],
  // tier 3 — 어려움
  ['🇫🇮','핀란드','헬싱키',3],['🇩🇰','덴마크','코펜하겐',3],['🇨🇿','체코','프라하',3],['🇭🇺','헝가리','부다페스트',3],['🇺🇦','우크라이나','키이우',3],
  ['🇸🇦','사우디아라비아','리야드',3],['🇦🇪','아랍에미리트','아부다비',3],['🇲🇾','말레이시아','쿠알라룸푸르',3],['🇵🇰','파키스탄','이슬라마바드',3],['🇳🇬','나이지리아','아부자',3],
  ['🇲🇦','모로코','라바트',3],['🇨🇱','칠레','산티아고',3],['🇵🇪','페루','리마',3],['🇨🇴','콜롬비아','보고타',3],['🇮🇸','아이슬란드','레이캬비크',3],['🇰🇪','케냐','나이로비',3],
  // ── 추가 국가 ──
  ['🇹🇼','대만','타이베이',2],['🇧🇪','벨기에','브뤼셀',2],['🇮🇷','이란','테헤란',2],['🇮🇱','이스라엘','예루살렘',2],['🇻🇪','베네수엘라','카라카스',2],['🇨🇺','쿠바','아바나',2],['🇷🇴','루마니아','부쿠레슈티',2],['🇲🇳','몽골','울란바토르',2],['🇰🇿','카자흐스탄','아스타나',2],['🇶🇦','카타르','도하',2],['🇮🇶','이라크','바그다드',2],['🇧🇩','방글라데시','다카',2],['🇳🇵','네팔','카트만두',2],['🇰🇭','캄보디아','프놈펜',2],
  ['🇷🇸','세르비아','베오그라드',3],['🇭🇷','크로아티아','자그레브',3],['🇧🇬','불가리아','소피아',3],['🇸🇰','슬로바키아','브라티슬라바',3],['🇸🇮','슬로베니아','류블랴나',3],['🇪🇪','에스토니아','탈린',3],['🇱🇻','라트비아','리가',3],['🇱🇹','리투아니아','빌뉴스',3],['🇦🇿','아제르바이잔','바쿠',3],['🇬🇪','조지아','트빌리시',3],['🇺🇿','우즈베키스탄','타슈켄트',3],['🇪🇹','에티오피아','아디스아바바',3],['🇬🇭','가나','아크라',3],['🇩🇿','알제리','알제',3],['🇹🇳','튀니지','튀니스',3],['🇺🇾','우루과이','몬테비데오',3],['🇪🇨','에콰도르','키토',3],['🇵🇾','파라과이','아순시온',3],['🇵🇦','파나마','파나마시티',3],['🇨🇷','코스타리카','산호세',3],['🇱🇺','룩셈부르크','룩셈부르크',3],['🇲🇲','미얀마','네피도',3],
];
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// 연속 정답(streak) 기반 레벨 구간 — 위로 갈수록 어려운 나라가 출제 풀에 추가됨
function levelFor(streak) {
  if (streak < 7)  return { lv: 1, label: '입문', maxTier: 1 };   // 0~6 (7)
  if (streak < 14) return { lv: 2, label: '초급', maxTier: 2 };   // 7~13 (7)
  if (streak < 24) return { lv: 3, label: '중급', maxTier: 3 };   // 14~23 (10)
  return { lv: 4, label: '고급', maxTier: 3, hardOnly: true };    // 24~ : 쉬운 1티어 제외
}
function quizPool(lv) {
  return lv.hardOnly ? COUNTRY_DB.filter(c => c[3] >= 2) : COUNTRY_DB.filter(c => c[3] <= lv.maxTier);
}

function startFlags(el) {
  let streak = 0;
  const round = () => {
    const lv = levelFor(streak), pool = quizPool(lv);
    const correct = pool[Math.floor(Math.random() * pool.length)];
    const opts = shuffle([correct, ...shuffle(pool.filter(c => c !== correct)).slice(0, 3)]);
    el.innerHTML = `<div class="mg flags">
      <div class="mg-msg" id="fMsg">이 국기는 어느 나라일까요?</div>
      <div class="flag-big">${correct[0]}</div>
      <div class="flag-opts">${opts.map(o => `<button data-name="${escapeHtml(o[1])}">${escapeHtml(o[1])}</button>`).join('')}</div>
      <div class="mg-score">Lv.${lv.lv} ${lv.label} · 연속 <b id="fStreak">${streak}</b></div>
    </div>`;
    const msg = document.getElementById('fMsg');
    el.querySelectorAll('.flag-opts button').forEach(b => b.onclick = () => {
      el.querySelectorAll('.flag-opts button').forEach(x => { x.disabled = true; if (x.dataset.name === correct[1]) x.classList.add('correct'); });
      if (b.dataset.name === correct[1]) {
        streak++; msg.textContent = '정답! 🎉'; recordStat('flags', { result: 'win', best: streak });
      } else {
        b.classList.add('wrong'); msg.textContent = `아쉬워요 😢 정답은 ${correct[1]}`; streak = 0; recordStat('flags', { result: 'loss' });
      }
      document.getElementById('fStreak').textContent = streak;
      setTimeout(round, 1100);
    });
  };
  round();
}

// ── 미니게임: 수도 맞히기 ─────────────────────────────
function startCapital(el) {
  let streak = 0;
  const round = () => {
    const lv = levelFor(streak), pool = quizPool(lv);
    const correct = pool[Math.floor(Math.random() * pool.length)];
    const opts = shuffle([correct, ...shuffle(pool.filter(c => c[2] !== correct[2])).slice(0, 3)]);
    el.innerHTML = `<div class="mg flags">
      <div class="mg-msg" id="cMsg">이 나라의 수도는?</div>
      <div class="quiz-country">${correct[0]} ${escapeHtml(correct[1])}</div>
      <div class="flag-opts">${opts.map(o => `<button data-cap="${escapeHtml(o[2])}">${escapeHtml(o[2])}</button>`).join('')}</div>
      <div class="mg-score">Lv.${lv.lv} ${lv.label} · 연속 <b id="cStreak">${streak}</b></div>
    </div>`;
    const msg = document.getElementById('cMsg');
    el.querySelectorAll('.flag-opts button').forEach(b => b.onclick = () => {
      el.querySelectorAll('.flag-opts button').forEach(x => { x.disabled = true; if (x.dataset.cap === correct[2]) x.classList.add('correct'); });
      if (b.dataset.cap === correct[2]) {
        streak++; msg.textContent = '정답! 🎉'; recordStat('capital', { result: 'win', best: streak });
      } else {
        b.classList.add('wrong'); msg.textContent = `아쉬워요 😢 정답은 ${correct[2]}`; streak = 0; recordStat('capital', { result: 'loss' });
      }
      document.getElementById('cStreak').textContent = streak;
      setTimeout(round, 1100);
    });
  };
  round();
}

// ── 미니게임: 지도 맞히기 ─────────────────────────────
// 국가 실루엣(mapsicon)을 가져와 회색으로 재색칠해 표시 → 4지선다
// [코드, 나라, 실루엣 식별 난이도(1쉬움 ~ 3어려움)]
const MAPS = [
  // tier 1 — 모양이 또렷
  ['kr','대한민국',1],['jp','일본',1],['it','이탈리아',1],['us','미국',1],['au','호주',1],
  ['in','인도',1],['gb','영국',1],['br','브라질',1],
  // tier 2 — 중간
  ['fr','프랑스',2],['de','독일',2],['es','스페인',2],['cn','중국',2],['ru','러시아',2],
  ['ca','캐나다',2],['eg','이집트',2],['mx','멕시코',2],['th','태국',2],['vn','베트남',2],['id','인도네시아',2],['ph','필리핀',2],
  // tier 3 — 작거나 밋밋해 어려움
  ['pt','포르투갈',3],['tr','튀르키예',3],['za','남아공',3],['nl','네덜란드',3],['se','스웨덴',3],
  ['no','노르웨이',3],['ch','스위스',3],['gr','그리스',3],['ar','아르헨티나',3],
  // ── 추가 지도 ──
  ['cl','칠레',1],['nz','뉴질랜드',1],
  ['ie','아일랜드',2],['is','아이슬란드',2],['sa','사우디아라비아',2],['ir','이란',2],['pk','파키스탄',2],['my','말레이시아',2],['mn','몽골',2],['ua','우크라이나',2],['pl','폴란드',2],['pe','페루',2],['co','콜롬비아',2],['ng','나이지리아',2],['ma','모로코',2],['fi','핀란드',2],['kz','카자흐스탄',2],['ve','베네수엘라',2],
  ['cu','쿠바',3],['ke','케냐',3],['dk','덴마크',3],['at','오스트리아',3],['ae','아랍에미리트',3],['sg','싱가포르',3],['lk','스리랑카',3],['kh','캄보디아',3],['np','네팔',3],['il','이스라엘',3],['be','벨기에',3],['cz','체코',3],['ro','루마니아',3],['hu','헝가리',3],
];
const mapPool = lv => lv.hardOnly ? MAPS.filter(c => c[2] >= 2) : MAPS.filter(c => c[2] <= lv.maxTier);
const _mapCache = {};
async function loadMapSVG(code) {
  if (_mapCache[code]) return _mapCache[code];
  // 동봉된 로컬 실루엣(SW가 프리캐시) → 완전 오프라인 동작
  const r = await fetch(`./assets/maps/${code}.svg`);
  if (!r.ok) throw new Error('map fetch failed');
  const t = await r.text();
  _mapCache[code] = t;
  return t;
}
function startMap(el) {
  let streak = 0;
  const round = async () => {
    const lv = levelFor(streak), pool = mapPool(lv);
    const correct = pool[Math.floor(Math.random() * pool.length)];
    const opts = shuffle([correct, ...shuffle(pool.filter(c => c[0] !== correct[0])).slice(0, 3)]);
    el.innerHTML = `<div class="mg flags">
      <div class="mg-msg" id="mMsg">이 지도는 어느 나라일까요?</div>
      <div class="map-shape" id="mShape">불러오는 중…</div>
      <div class="flag-opts">${opts.map(o => `<button data-code="${o[0]}">${escapeHtml(o[1])}</button>`).join('')}</div>
      <div class="mg-score">Lv.${lv.lv} ${lv.label} · 연속 <b id="mStreak">${streak}</b></div>
    </div>`;
    const msg = document.getElementById('mMsg');
    el.querySelectorAll('.flag-opts button').forEach(b => b.onclick = () => {
      el.querySelectorAll('.flag-opts button').forEach(x => { x.disabled = true; if (x.dataset.code === correct[0]) x.classList.add('correct'); });
      if (b.dataset.code === correct[0]) {
        streak++; msg.textContent = '정답! 🎉'; recordStat('mapq', { result: 'win', best: streak });
      } else {
        b.classList.add('wrong'); msg.textContent = `아쉬워요 😢 정답은 ${correct[1]}`; streak = 0; recordStat('mapq', { result: 'loss' });
      }
      document.getElementById('mStreak').textContent = streak;
      setTimeout(round, 1200);
    });
    try {
      const svg = await loadMapSVG(correct[0]);
      const shape = document.getElementById('mShape'); if (shape) shape.innerHTML = svg;
    } catch {
      const shape = document.getElementById('mShape'); if (shape) shape.textContent = '지도를 불러오지 못했어요';
    }
  };
  round();
}

// ── 미니게임: 3아웃 야구 (숫자야구) ───────────────────
// 컴퓨터가 정한 서로 다른 3자리 숫자 맞히기. S=숫자·자리 일치, B=숫자만 일치, 0S0B=아웃, 3아웃이면 패배.
function startBaseball(el) {
  const genSecret = () => shuffle(['0','1','2','3','4','5','6','7','8','9']).slice(0, 3);
  let secret = genSecret(), tries = 0, outs = 0, over = false;
  el.innerHTML = `<div class="mg bb">
    <div class="mg-msg" id="bbMsg">서로 다른 3자리 숫자를 맞혀봐요!</div>
    <div class="bb-outs" id="bbOuts"></div>
    <div class="bb-in">
      <input type="text" id="bbIn" inputmode="numeric" maxlength="3" placeholder="예: 381" autocomplete="off" />
      <button id="bbBtn">확인</button>
    </div>
    <div class="bb-log" id="bbLog"></div>
    <button class="btn ghost small" id="bbReset" hidden>새 게임</button>
  </div>`;
  const inp = el.querySelector('#bbIn'), msg = el.querySelector('#bbMsg');
  const outsEl = el.querySelector('#bbOuts'), log = el.querySelector('#bbLog');
  const btn = el.querySelector('#bbBtn'), resetBtn = el.querySelector('#bbReset');
  const drawOuts = () => { outsEl.innerHTML = '아웃 ' + '<span class="o-on">●</span>'.repeat(outs) + '<span class="o-off">○</span>'.repeat(3 - outs); };

  const endGame = (win) => {
    over = true; inp.disabled = true; btn.disabled = true; resetBtn.hidden = false;
    if (win) { msg.textContent = `정답! 🎉 ${tries}번 만에 맞혔어요`; recordStat('baseball', { result: 'win', best: tries }); }
    else { msg.textContent = `쓰리아웃! 😢 정답은 ${secret.join('')}`; recordStat('baseball', { result: 'loss' }); }
  };

  const guess = () => {
    if (over) return;
    const v = (inp.value || '').trim();
    if (!/^\d{3}$/.test(v)) { msg.textContent = '3자리 숫자를 입력하세요'; return; }
    const arr = v.split('');
    if (new Set(arr).size !== 3) { msg.textContent = '서로 다른 숫자 3개여야 해요'; return; }
    tries++;
    let strike = 0, ball = 0;
    for (let i = 0; i < 3; i++) {
      if (arr[i] === secret[i]) strike++;
      else if (secret.includes(arr[i])) ball++;
    }
    const out = strike === 0 && ball === 0;
    if (out) outs++;
    const label = strike === 3 ? '3S' : out ? '아웃' : `${strike}S ${ball}B`;
    const row = document.createElement('div');
    row.className = 'bb-row';
    row.innerHTML = `<span class="bb-g">${escapeHtml(v)}</span><span class="bb-r ${strike === 3 ? 'win' : out ? 'out' : ''}">${label}</span>`;
    log.prepend(row);
    drawOuts();
    inp.value = ''; inp.focus();
    if (strike === 3) endGame(true);
    else if (outs >= 3) endGame(false);
    else msg.textContent = out ? '아웃! 하나도 안 맞았어요' : '계속 도전!';
  };

  btn.onclick = guess;
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') guess(); });
  resetBtn.onclick = () => startBaseball(el);
  drawOuts(); inp.focus();
}

// ── 미니게임: 오목 (5목, vs 컴퓨터) ───────────────────
function startOmok(el) {
  // 1) 난이도 선택 화면
  el.innerHTML = `<div class="mg omok-pick">
    <div class="mg-msg">난이도를 골라요 ⚫</div>
    <div class="omok-levels">
      ${OMOK_LEVELS.map(l => `<button data-k="${l.key}">${l.label}<small>${l.desc}</small></button>`).join('')}
    </div>
  </div>`;
  el.querySelectorAll('.omok-levels button').forEach(b =>
    b.onclick = () => runOmok(el, OMOK_LEVELS.find(l => l.key === b.dataset.k)));
}

function runOmok(el, level) {
  const N = 20, EMPTY = 0, ME = 1, CPU = 2;
  let board = Array(N * N).fill(EMPTY), over = false, busy = false;
  const history = [];   // 수순 기록 — 무르기용
  let recorded = false;   // 한 게임당 결과는 1회만 기록(무르기→재승리 중복 카운트 방지)
  const idx = (r, c) => r * N + c;
  const inb = (r, c) => r >= 0 && r < N && c >= 0 && c < N;
  el.innerHTML = `<div class="mg omok">
    <div class="mg-msg" id="omMsg">[${level.label}] 당신(⚫) 차례 — 5개 먼저!</div>
    <div class="omok-grid" id="omGrid" style="grid-template-columns:repeat(${N},1fr)"></div>
    <div class="omok-btns">
      <button class="btn ghost small" id="omUndo">한 수 무르기</button>
      <button class="btn ghost small" id="omReset">새 게임</button>
      <button class="btn ghost small" id="omLevel">난이도 변경</button>
    </div>
  </div>`;
  const grid = el.querySelector('#omGrid'), msg = el.querySelector('#omMsg');

  const draw = () => {
    grid.innerHTML = board.map((v, i) => {
      const cls = v === ME ? 'me' : v === CPU ? 'cpu' : '';
      return `<button class="om-cell ${cls}" data-i="${i}" ${(v || over || busy) ? 'disabled' : ''}><span class="stone"></span></button>`;
    }).join('');
    grid.querySelectorAll('.om-cell').forEach(b => b.onclick = () => play(+b.dataset.i));
    const ub = el.querySelector('#omUndo'); if (ub) ub.disabled = busy || history.length === 0;
  };

  const fiveAt = (b, i, p) => {
    const r = (i / N | 0), c = i % N;
    for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]) {
      let cnt = 1;
      for (let s = 1; s < 5; s++) { const nr = r+dr*s, nc = c+dc*s; if (inb(nr,nc) && b[idx(nr,nc)] === p) cnt++; else break; }
      for (let s = 1; s < 5; s++) { const nr = r-dr*s, nc = c-dc*s; if (inb(nr,nc) && b[idx(nr,nc)] === p) cnt++; else break; }
      if (cnt >= 5) return true;
    }
    return false;
  };

  const finish = (result) => {
    over = true;
    const label = { win: '이겼어요! 🎉', loss: '졌어요 😢', draw: '무승부 😐' }[result];
    msg.textContent = `[${level.label}] ${label}`;
    if (!recorded) { recorded = true; recordStat(level.key, { result }); }   // 1회만 기록
    draw();
  };

  const patternScore = (cnt, open) => {
    if (cnt >= 5) return 1e6;
    if (open === 0) return 0;
    if (cnt === 4) return open === 2 ? 5e5 : 15000;
    if (cnt === 3) return open === 2 ? 6000 : 600;
    if (cnt === 2) return open === 2 ? 250 : 40;
    return open === 2 ? 12 : 3;
  };
  const scoreAt = (b, i, p) => {
    const r = (i / N | 0), c = i % N; let total = 0;
    for (const [dr, dc] of [[0,1],[1,0],[1,1],[1,-1]]) {
      let cnt = 1, open = 0, s = 1;
      for (; s < 5; s++) { const nr = r+dr*s, nc = c+dc*s; if (inb(nr,nc) && b[idx(nr,nc)] === p) cnt++; else break; }
      { const nr = r+dr*s, nc = c+dc*s; if (inb(nr,nc) && b[idx(nr,nc)] === EMPTY) open++; }
      let s2 = 1;
      for (; s2 < 5; s2++) { const nr = r-dr*s2, nc = c-dc*s2; if (inb(nr,nc) && b[idx(nr,nc)] === p) cnt++; else break; }
      { const nr = r-dr*s2, nc = c-dc*s2; if (inb(nr,nc) && b[idx(nr,nc)] === EMPTY) open++; }
      total += patternScore(cnt, open);
    }
    return total;
  };
  const center = (N - 1) / 2;
  const bias = i => (Math.abs((i / N | 0) - center) + Math.abs((i % N) - center)) * 1.2;
  // 돌 주변 빈 칸 후보(없으면 중앙)
  const candidates = (b) => {
    const set = new Set(); let any = false;
    for (let i = 0; i < N * N; i++) {
      if (!b[i]) continue; any = true;
      const r = i / N | 0, c = i % N;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) { const nr = r+dr, nc = c+dc; if (inb(nr,nc) && !b[idx(nr,nc)]) set.add(idx(nr,nc)); }
    }
    return any ? [...set] : [idx(center | 0, center | 0)];
  };
  const bestBy = (cands, fn) => {
    let best = cands[0], bv = -Infinity;
    for (const i of cands) { const v = fn(i); if (v > bv) { bv = v; best = i; } }
    return best;
  };
  // 급수별 AI
  const chooseMove = () => {
    const cands = candidates(board);
    if (level.key === 'omok_easy') {
      // 초급: 절반은 랜덤, 나머지는 공격만(방어 약함) → 이기기 쉬움
      if (Math.random() < 0.5) return cands[Math.random() * cands.length | 0];
      return bestBy(cands, i => scoreAt(board, i, CPU) - bias(i));
    }
    if (level.key === 'omok_hard') {
      // 상급: 1수 앞 — 내가 둔 뒤 상대 최선 위협까지 차감
      return bestBy(cands, i => {
        const off = scoreAt(board, i, CPU); if (off >= 1e6) return 1e9;
        board[i] = CPU; let oppBest = 0;
        for (const j of candidates(board)) { const v = scoreAt(board, j, ME); if (v > oppBest) oppBest = v; }
        board[i] = EMPTY;
        return off + scoreAt(board, i, ME) * 1.1 - oppBest * 0.9 - bias(i);
      });
    }
    if (level.key === 'omok_pro') {
      // 프로: 2수 앞 — 내 수 → 상대 최선 응수 → 내 최선 후속까지. 위협 차단·연계 공격 강화.
      return bestBy(cands, i => {
        const off = scoreAt(board, i, CPU); if (off >= 1e6) return 1e9;     // 즉승
        const def = scoreAt(board, i, ME);
        board[i] = CPU;
        let oppBest = 0, jb = -1;
        for (const j of candidates(board)) { const v = scoreAt(board, j, ME); if (v > oppBest) { oppBest = v; jb = j; } }
        let follow = 0;
        if (jb >= 0) {
          board[jb] = ME;
          for (const k of candidates(board)) { const v = scoreAt(board, k, CPU); if (v > follow) follow = v; }
          board[jb] = EMPTY;
        }
        board[i] = EMPTY;
        return off + def * 1.15 + follow * 0.6 - oppBest * 1.0 - bias(i);
      });
    }
    // 중급: 공격 + 방어 (1수)
    return bestBy(cands, i => scoreAt(board, i, CPU) + scoreAt(board, i, ME) * 1.05 - bias(i));
  };

  const play = (i) => {
    if (over || busy || board[i]) return;
    board[i] = ME; history.push({ i, who: ME }); sfxPlace('stone');
    if (fiveAt(board, i, ME)) { finish('win'); return; }
    if (!board.includes(EMPTY)) { finish('draw'); return; }
    busy = true; msg.textContent = '컴퓨터 생각 중…'; draw();
    setTimeout(() => {
      if (!el.querySelector('.omok')) return;   // 화면 이탈 시 중단
      const mv = chooseMove(); board[mv] = CPU; history.push({ i: mv, who: CPU }); sfxPlace('stone'); busy = false;
      if (fiveAt(board, mv, CPU)) { finish('loss'); return; }
      if (!board.includes(EMPTY)) { finish('draw'); return; }
      msg.textContent = `[${level.label}] 당신(⚫) 차례`; draw();
    }, 350);
  };

  // 한 수 무르기 — 내 수 + 컴퓨터 응수를 함께 되돌려 다시 내 차례로
  const undo = () => {
    if (busy || !history.length) return;
    const last = history.pop(); board[last.i] = EMPTY;
    if (last.who === CPU && history.length) { const prev = history.pop(); board[prev.i] = EMPTY; }
    over = false; msg.textContent = `[${level.label}] 당신(⚫) 차례`; draw();
  };
  el.querySelector('#omUndo').onclick = undo;
  el.querySelector('#omReset').onclick = () => runOmok(el, level);
  el.querySelector('#omLevel').onclick = () => startOmok(el);
  draw();
}

// ── 미니게임: 틀린그림찾기 (이모지 그리드) ────────────
function startSpot(el) {
  const POOL = ['🌳','🐶','🍎','🌸','🚗','🐱','🌼','🏠','☁️','🦋','🍄','🐰','🌻','⚽','🎈','🐢','🌈','🍩','🚀','⭐','🐝','🍉','🎁','🐧','🌵','🍦','🎩','🐠'];
  const COLS = 5, ROWS = 5, N = COLS * ROWS, MISS_LIMIT = 3;
  let streak = 0;
  const round = () => {
    const K = Math.min(3 + Math.floor(streak / 2), 7);   // 연속 늘면 차이 개수 증가
    const base = Array.from({ length: N }, () => POOL[Math.random() * POOL.length | 0]);
    const mod = base.slice(), diffSet = new Set();
    while (diffSet.size < K) diffSet.add(Math.random() * N | 0);
    for (const i of diffSet) { let e; do { e = POOL[Math.random() * POOL.length | 0]; } while (e === base[i]); mod[i] = e; }
    const found = new Set(); let misses = 0;
    el.innerHTML = `<div class="mg spot">
      <div class="mg-msg" id="spMsg">아래 그림에서 다른 곳 ${K}군데를 찾아요!</div>
      <div class="spot-grids">
        <div class="spot-grid" id="spA" style="grid-template-columns:repeat(${COLS},1fr)"></div>
        <div class="spot-tag">↑ 원본 · ↓ 여기서 다른 곳 탭</div>
        <div class="spot-grid" id="spB" style="grid-template-columns:repeat(${COLS},1fr)"></div>
      </div>
      <div class="mg-score">연속 <b id="spStreak">${streak}</b> · 남은 오답 <b id="spMiss">${MISS_LIMIT}</b></div>
    </div>`;
    const A = el.querySelector('#spA'), B = el.querySelector('#spB'), msg = el.querySelector('#spMsg');
    A.innerHTML = base.map(e => `<div class="sp-cell">${e}</div>`).join('');
    B.innerHTML = mod.map((e, i) => `<button class="sp-cell" data-i="${i}">${e}</button>`).join('');
    const next = (ms) => setTimeout(() => { if (el.querySelector('.spot')) round(); }, ms);   // 화면 이탈 시 중단
    B.querySelectorAll('.sp-cell').forEach(b => b.onclick = () => {
      const i = +b.dataset.i;
      if (found.has(i) || b.disabled) return;
      if (diffSet.has(i)) {
        found.add(i); b.classList.add('found'); A.children[i].classList.add('found');
        if (found.size === K) {
          streak++; recordStat('spot', { result: 'win', best: streak });
          msg.textContent = '다 찾았다! 🎉'; el.querySelector('#spStreak').textContent = streak;
          B.querySelectorAll('.sp-cell').forEach(x => x.disabled = true); next(1000);
        } else msg.textContent = `좋아요! ${K - found.size}군데 남음`;
      } else {
        misses++; b.classList.add('miss'); setTimeout(() => b.classList.remove('miss'), 400);
        const left = MISS_LIMIT - misses; el.querySelector('#spMiss').textContent = Math.max(0, left);
        if (misses >= MISS_LIMIT) {
          recordStat('spot', { result: 'loss' }); streak = 0;
          msg.textContent = '오답 초과 😢 다시 시작!'; el.querySelector('#spStreak').textContent = streak;
          B.querySelectorAll('.sp-cell').forEach(x => x.disabled = true); next(1200);
        } else msg.textContent = `아니에요! (남은 오답 ${left})`;
      }
    });
  };
  round();
}

// ── 미니게임: 색칠하기 (SVG 도안, 기록 없음) ──────────
const COLOR_PICS = [
  { name: '꽃', svg: `
    <rect class="cregion" x="96" y="95" width="8" height="85" rx="4" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="78" cy="138" rx="22" ry="11" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(-25 78 138)"/>
    <ellipse class="cregion" cx="122" cy="155" rx="22" ry="11" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(25 122 155)"/>
    <circle class="cregion" cx="100" cy="48" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="138" cy="72" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="124" cy="112" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="76" cy="112" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="62" cy="72" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="80" r="22" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '집', svg: `
    <circle class="cregion" cx="165" cy="35" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="45" y="90" width="110" height="90" fill="#fff" stroke="#333" stroke-width="2"/>
    <polygon class="cregion" points="36,90 100,44 164,90" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="88" y="130" width="28" height="50" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="58" y="108" width="26" height="26" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="120" y="108" width="26" height="26" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '물고기', svg: `
    <circle class="cregion" cx="40" cy="52" r="8" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="56" cy="36" r="6" fill="#fff" stroke="#333" stroke-width="2"/>
    <polygon class="cregion" points="150,100 186,74 186,126" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="100" rx="55" ry="35" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M92 66 Q110 50 128 68 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="74" cy="92" r="6" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="74" cy="92" r="2.5" fill="#333"/>` },
  { name: '나비', svg: `
    <path d="M100 70 Q92 50 84 46" fill="none" stroke="#333" stroke-width="2"/>
    <path d="M100 70 Q108 50 116 46" fill="none" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="68" cy="84" rx="31" ry="25" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="132" cy="84" rx="31" ry="25" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="76" cy="132" rx="24" ry="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="124" cy="132" rx="24" ry="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="105" rx="9" ry="44" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '자동차', svg: `
    <circle class="cregion" cx="62" cy="142" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="140" cy="142" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="28" y="102" width="146" height="38" rx="12" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M60 102 L80 72 L126 72 L146 102 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="84" y="78" width="18" height="22" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="106" y="78" width="18" height="22" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '강아지', svg: `
    <ellipse class="cregion" cx="54" cy="76" rx="16" ry="30" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(-20 54 76)"/>
    <ellipse class="cregion" cx="146" cy="76" rx="16" ry="30" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(20 146 76)"/>
    <circle class="cregion" cx="100" cy="106" r="54" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="126" rx="34" ry="26" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="80" cy="96" r="5" fill="#333"/>
    <circle cx="120" cy="96" r="5" fill="#333"/>
    <ellipse class="cregion" cx="100" cy="116" rx="9" ry="7" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M100 123 V135 M100 135 Q88 141 82 133 M100 135 Q112 141 118 133" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '고양이', svg: `
    <path class="cregion" d="M58 72 L52 34 L88 60 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M142 72 L148 34 L112 60 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="112" r="52" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse cx="80" cy="104" rx="6" ry="9" fill="#333"/>
    <ellipse cx="120" cy="104" rx="6" ry="9" fill="#333"/>
    <path class="cregion" d="M94 120 L106 120 L100 128 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M100 124 V132 M70 116 H40 M70 126 H42 M130 116 H160 M130 126 H158" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '케이크', svg: `
    <ellipse class="cregion" cx="100" cy="162" rx="70" ry="10" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="44" y="112" width="112" height="46" rx="6" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="60" y="80" width="80" height="34" rx="6" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="96" y="56" width="8" height="24" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M100 38 Q109 50 100 56 Q91 50 100 38 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '로켓', svg: `
    <path class="cregion" d="M100 28 Q130 60 130 122 L70 122 Q70 60 100 28 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="80" r="14" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M70 102 L48 142 L70 124 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M130 102 L152 142 L130 124 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="70" y="122" width="60" height="14" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M84 136 Q100 182 116 136 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '나무', svg: `
    <rect class="cregion" x="90" y="118" width="20" height="62" rx="4" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="66" cy="100" r="30" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="134" cy="100" r="30" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="70" r="36" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '공룡', svg: `
    <rect class="cregion" x="80" y="142" width="16" height="34" rx="4" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="116" y="142" width="16" height="34" rx="4" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="106" cy="120" rx="48" ry="28" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M72 112 Q40 102 46 64 Q48 48 64 50 Q76 52 72 68 Q68 94 98 106 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M150 120 Q182 110 190 134 Q172 128 150 132 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="58" cy="64" r="3.5" fill="#333"/>` },
  { name: '별', svg: `
    <polygon class="cregion" points="100,28 118,78 172,78 128,110 146,162 100,130 54,162 72,110 28,78 82,78" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '하트', svg: `
    <path class="cregion" d="M100 158 C50 118 44 74 72 62 C88 55 100 70 100 84 C100 70 112 55 128 62 C156 74 150 118 100 158 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '사과', svg: `
    <rect class="cregion" x="97" y="40" width="6" height="26" rx="3" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M103 54 Q128 40 134 60 Q112 64 103 54 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M100 64 C120 46 150 54 150 94 C150 132 124 162 100 162 C76 162 50 132 50 94 C50 54 80 46 100 64 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '돛단배', svg: `
    <path class="cregion" d="M40 142 L160 142 L140 170 L60 170 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="97" y="46" width="6" height="96" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M104 52 L152 134 L104 134 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M92 62 L50 134 L92 134 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '곰', svg: `
    <circle class="cregion" cx="60" cy="58" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="140" cy="58" r="20" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="108" r="58" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="126" rx="30" ry="24" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="82" cy="98" r="5" fill="#333"/>
    <circle cx="118" cy="98" r="5" fill="#333"/>
    <ellipse class="cregion" cx="100" cy="118" rx="9" ry="7" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '눈사람', svg: `
    <circle class="cregion" cx="100" cy="130" r="42" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="66" r="30" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="72" y="30" width="56" height="8" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="84" y="8" width="32" height="24" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="90" cy="62" r="3.5" fill="#333"/>
    <circle cx="110" cy="62" r="3.5" fill="#333"/>
    <polygon class="cregion" points="100,70 120,74 100,78" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '태양', svg: `
    <circle class="cregion" cx="100" cy="100" r="42" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M100 28 V52 M100 148 V172 M28 100 H52 M148 100 H172 M49 49 L66 66 M151 49 L134 66 M49 151 L66 134 M151 151 L134 134" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '아이스크림', svg: `
    <circle class="cregion" cx="100" cy="60" r="28" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="78" cy="76" r="22" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="122" cy="76" r="22" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M62 92 L100 178 L138 92 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '로봇', svg: `
    <line x1="100" y1="50" x2="100" y2="30" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="26" r="7" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="60" y="50" width="80" height="64" rx="10" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="82" cy="78" r="7" fill="#333"/>
    <circle cx="118" cy="78" r="7" fill="#333"/>
    <rect class="cregion" x="80" y="96" width="40" height="8" rx="4" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="66" y="120" width="68" height="50" rx="8" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="40" y="128" width="18" height="40" rx="6" fill="#fff" stroke="#333" stroke-width="2"/>
    <rect class="cregion" x="142" y="128" width="18" height="40" rx="6" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '펭귄', svg: `
    <ellipse class="cregion" cx="100" cy="112" rx="46" ry="58" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="120" rx="28" ry="42" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="60" cy="120" rx="10" ry="26" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(20 60 120)"/>
    <ellipse class="cregion" cx="140" cy="120" rx="10" ry="26" fill="#fff" stroke="#333" stroke-width="2" transform="rotate(-20 140 120)"/>
    <circle cx="88" cy="86" r="5" fill="#333"/>
    <circle cx="112" cy="86" r="5" fill="#333"/>
    <polygon class="cregion" points="92,98 108,98 100,110" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="86" cy="174" rx="14" ry="7" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="114" cy="174" rx="14" ry="7" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '토끼', svg: `
    <ellipse class="cregion" cx="82" cy="52" rx="14" ry="36" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="118" cy="52" rx="14" ry="36" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="114" r="50" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="84" cy="106" r="5" fill="#333"/>
    <circle cx="116" cy="106" r="5" fill="#333"/>
    <ellipse class="cregion" cx="100" cy="122" rx="7" ry="5" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M100 127 V135 M100 135 Q90 141 84 134 M100 135 Q110 141 116 134" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '병아리', svg: `
    <circle class="cregion" cx="100" cy="114" r="50" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M84 64 Q100 46 116 64" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="86" cy="106" r="5" fill="#333"/>
    <circle cx="114" cy="106" r="5" fill="#333"/>
    <polygon class="cregion" points="92,118 108,118 100,130" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M82 160 L76 172 M96 162 L96 174 M104 162 L104 174 M118 160 L124 172" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '부엉이', svg: `
    <path class="cregion" d="M52 66 L64 42 L82 60 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M148 66 L136 42 L118 60 Z" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="100" cy="110" rx="52" ry="60" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="80" cy="94" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="120" cy="94" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="80" cy="94" r="6" fill="#333"/>
    <circle cx="120" cy="94" r="6" fill="#333"/>
    <polygon class="cregion" points="92,106 108,106 100,120" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M66 142 Q100 158 134 142" fill="none" stroke="#333" stroke-width="2"/>` },
  { name: '문어', svg: `
    <ellipse class="cregion" cx="100" cy="82" rx="46" ry="44" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="86" cy="78" r="5" fill="#333"/>
    <circle cx="114" cy="78" r="5" fill="#333"/>
    <path d="M84 98 Q100 110 116 98" fill="none" stroke="#333" stroke-width="2"/>
    <path class="cregion" d="M56 104 Q54 152 42 164 Q64 160 68 132 Q74 158 84 162 Q92 154 88 128 Q98 158 100 162 Q102 158 112 128 Q116 154 116 162 Q126 158 132 132 Q136 160 158 164 Q146 152 144 104 Z" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '개구리', svg: `
    <circle class="cregion" cx="72" cy="64" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="128" cy="64" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="72" cy="64" r="6" fill="#333"/>
    <circle cx="128" cy="64" r="6" fill="#333"/>
    <ellipse class="cregion" cx="100" cy="118" rx="60" ry="48" fill="#fff" stroke="#333" stroke-width="2"/>
    <path d="M74 126 Q100 148 126 126" fill="none" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="52" cy="162" rx="20" ry="10" fill="#fff" stroke="#333" stroke-width="2"/>
    <ellipse class="cregion" cx="148" cy="162" rx="20" ry="10" fill="#fff" stroke="#333" stroke-width="2"/>` },
  { name: '무당벌레', svg: `
    <ellipse class="cregion" cx="100" cy="114" rx="54" ry="46" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="100" cy="72" r="18" fill="#fff" stroke="#333" stroke-width="2"/>
    <line x1="100" y1="74" x2="100" y2="160" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="78" cy="102" r="9" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="122" cy="102" r="9" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="76" cy="130" r="9" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle class="cregion" cx="124" cy="130" r="9" fill="#fff" stroke="#333" stroke-width="2"/>
    <circle cx="92" cy="68" r="3" fill="#333"/>
    <circle cx="108" cy="68" r="3" fill="#333"/>` },
];
const COLOR_PALETTE = [
  // 빨강·분홍
  '#7f1d1d', '#ef4444', '#f87171', '#ec4899', '#f9a8d4',
  // 주황·노랑
  '#c2410c', '#f97316', '#fdba74', '#eab308', '#facc15', '#fde047',
  // 초록
  '#4d7c0f', '#22c55e', '#86efac',
  // 청록·파랑
  '#0d9488', '#22d3ee', '#a5f3fc', '#1e40af', '#3b82f6', '#93c5fd',
  // 보라
  '#6d28d9', '#a78bfa', '#c084fc',
  // 갈색·살구
  '#92400e', '#b45309', '#d2a679', '#f5d0b5',
  // 무채색
  '#000000', '#9ca3af', '#e5e7eb', '#ffffff'
];

// #hex → [r,g,b]
function hexToRgb(hex) {
  hex = String(hex).replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// 캔버스 플러드필(물통) — 탭 지점의 색 영역을 fill 색으로. 어두운 선에서 멈춤.
function floodFill(ctx, w, h, x, y, fill, tol) {
  const image = ctx.getImageData(0, 0, w, h), data = image.data;
  const idx = (px, py) => (py * w + px) * 4;
  const si = idx(x, y);
  const tr = data[si], tg = data[si + 1], tb = data[si + 2], ta = data[si + 3];
  if (tr + tg + tb < 150) return;                                        // 어두운 선은 채우지 않음
  const [fr, fg, fb] = fill;
  if (Math.abs(tr - fr) + Math.abs(tg - fg) + Math.abs(tb - fb) < 8) return;
  const match = (i) => (Math.abs(data[i] - tr) + Math.abs(data[i + 1] - tg) + Math.abs(data[i + 2] - tb) + Math.abs(data[i + 3] - ta)) <= tol;
  const stack = [[x, y]];
  while (stack.length) {
    const [cx0, cy] = stack.pop();
    let nx = cx0;
    while (nx >= 0 && match(idx(nx, cy))) nx--;
    nx++;
    let up = false, down = false;
    while (nx < w && match(idx(nx, cy))) {
      const i = idx(nx, cy);
      data[i] = fr; data[i + 1] = fg; data[i + 2] = fb; data[i + 3] = 255;
      if (cy > 0) { if (match(idx(nx, cy - 1))) { if (!up) { stack.push([nx, cy - 1]); up = true; } } else up = false; }
      if (cy < h - 1) { if (match(idx(nx, cy + 1))) { if (!down) { stack.push([nx, cy + 1]); down = true; } } else down = false; }
      nx++;
    }
  }
  ctx.putImageData(image, 0, 0);
}
function startColor(el) {
  let pic = 0, selected = COLOR_PALETTE[0];
  const render = () => {
    const imgs = galleryGet();
    const total = COLOR_PICS.length + imgs.length;
    if (pic >= total) pic = 0;
    const ci = pic - COLOR_PICS.length;          // ≥0이면 커스텀 사진 인덱스
    const custom = ci >= 0;
    const name = custom ? `내 그림 ${ci + 1}/${imgs.length}` : COLOR_PICS[pic].name;
    const stage = custom
      ? `<div class="color-canvas"><canvas id="colorCv"></canvas></div>`
      : `<div class="color-canvas"><svg viewBox="0 0 200 200" id="colorSvg">${COLOR_PICS[pic].svg}</svg></div>`;
    el.innerHTML = `<div class="mg color">
      <div class="mg-msg">${name} — 색을 고르고 ${custom ? '선 안쪽을' : '영역을'} 탭! 🎨</div>
      ${stage}
      <div class="color-palette" id="colorPal">${COLOR_PALETTE.map(c => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('')}</div>
      <div class="color-btns">
        <button class="btn ghost small" id="colorPrev">◀ 이전</button>
        <button class="btn ghost small" id="colorUndo">지우기</button>
        <button class="btn ghost small" id="colorClear">전부삭제</button>
        <button class="btn ghost small" id="colorNext">다음 ▶</button>
      </div>
      <div class="color-btns">
        <button class="btn ghost small" id="colorLoad">🖼️ 내 사진 추가</button>
        <button class="btn ghost small" id="colorSave" title="사진첩(갤러리)에 저장">💾 저장하기</button>
        ${custom ? `<button class="btn ghost small" id="colorDelImg">🗑 이 사진 삭제</button>` : ''}
      </div>
      <input type="file" accept="image/*" multiple id="colorFile" style="display:none">
    </div>`;
    const pal = el.querySelector('#colorPal'), history = [];
    const marks = () => pal.querySelectorAll('.sw').forEach(s => s.classList.toggle('sel', s.dataset.c === selected));
    pal.querySelectorAll('.sw').forEach(s => s.onclick = () => { selected = s.dataset.c; marks(); });
    marks();
    if (custom) {
      const cv = el.querySelector('#colorCv');
      const cx = cv.getContext('2d', { willReadFrequently: true });
      let base = null;
      const im = new Image();
      im.onload = () => {
        const S = Math.max(im.naturalWidth, im.naturalHeight) || 600;   // 정사각 캔버스(왜곡·좌표오차 방지)
        cv.width = S; cv.height = S;
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, S, S);
        cx.drawImage(im, Math.round((S - im.naturalWidth) / 2), Math.round((S - im.naturalHeight) / 2));
        try { base = cx.getImageData(0, 0, S, S); } catch (e) {}
      };
      im.src = imgs[ci];
      cv.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!cv.width) return;
        const r = cv.getBoundingClientRect();
        const x = Math.round((e.clientX - r.left) * (cv.width / r.width));
        const y = Math.round((e.clientY - r.top) * (cv.height / r.height));
        if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) return;
        try { history.push(cx.getImageData(0, 0, cv.width, cv.height)); if (history.length > 10) history.shift(); } catch (e2) {}
        floodFill(cx, cv.width, cv.height, x, y, hexToRgb(selected), 50);
      });
      el.querySelector('#colorUndo').onclick = () => { const s = history.pop(); if (s) cx.putImageData(s, 0, 0); };
      el.querySelector('#colorClear').onclick = () => { if (base) cx.putImageData(base, 0, 0); history.length = 0; };
    } else {
      const svg = el.querySelector('#colorSvg');
      svg.querySelectorAll('.cregion').forEach(r => r.addEventListener('click', () => {
        history.push({ el: r, fill: r.getAttribute('fill') });
        r.setAttribute('fill', selected);
      }));
      el.querySelector('#colorUndo').onclick = () => { const last = history.pop(); if (last) last.el.setAttribute('fill', last.fill); };
      el.querySelector('#colorClear').onclick = () => { svg.querySelectorAll('.cregion').forEach(r => r.setAttribute('fill', '#ffffff')); history.length = 0; };
    }
    const n = total;
    el.querySelector('#colorPrev').onclick = () => { pic = (pic - 1 + n) % n; render(); };
    el.querySelector('#colorNext').onclick = () => { pic = (pic + 1) % n; render(); };
    const fileEl = el.querySelector('#colorFile');
    el.querySelector('#colorLoad').onclick = () => fileEl.click();
    fileEl.onchange = () => addFilesToGallery(fileEl, (added) => {
      if (added == null) return;                     // 취소
      const g = galleryGet();
      if (g.length) pic = COLOR_PICS.length + g.length - 1;   // 방금 추가한 마지막 사진으로 이동
      render();
    });
    const delImg = el.querySelector('#colorDelImg');
    if (delImg) delImg.onclick = () => { if (!confirm('이 사진을 삭제할까요?')) return; galleryRemoveAt(ci); pic = 0; render(); };
    // 저장하기 — 색칠 결과를 한 장으로 만들어 사진첩에 저장
    el.querySelector('#colorSave').onclick = () => {
      if (custom) saveCanvasToGallery(el.querySelector('#colorCv'), artFilename());
      else svgToCanvas(el.querySelector('#colorSvg'), 800, '#fff', (c) => saveCanvasToGallery(c, artFilename()));
    };
  };
  render();
}

// ── 미니게임: 붓칠하기 (자유 드로잉, 기록 없음) ───────
// 색칠하기와 같은 밑그림에 canvas로 자유롭게 붓칠. 외곽선은 위에 겹쳐 보이게(채움 없음).
// 붓칠하기 '내 사진' — 흰 배경에 다운스케일 후 dataURL (multiply 오버레이용)
function loadBrushImage(file, cb, errCb) {
  const fail = (msg) => { if (errCb) errCb(); else alert(msg); };
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const MAX = 1100;
    let w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, MAX / Math.max(w, h));
    w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const cx = c.getContext('2d');
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h);   // 투명 배경 → 흰색(멀티플라이 중립)
    cx.drawImage(img, 0, 0, w, h);
    let durl = '';
    try { durl = c.toDataURL('image/jpeg', 0.88); } catch (e) {}
    durl ? cb(durl) : fail('이미지 처리에 실패했어요.');
  };
  img.onerror = () => { URL.revokeObjectURL(url); fail('이미지를 열 수 없어요.'); };
  img.src = url;
}
// '내 사진' 갤러리 — 여러 장 보관. 붓칠하기·색칠하기가 공유. localStorage 배열(dataURL).
const GALLERY_KEY = 'gw-imgs', GALLERY_OLD = 'gw-brush-img';
function galleryGet() {
  try {
    const raw = localStorage.getItem(GALLERY_KEY);
    if (raw) { const a = JSON.parse(raw); if (Array.isArray(a)) return a.filter(x => typeof x === 'string' && x); }
  } catch (e) {}
  try { const old = localStorage.getItem(GALLERY_OLD); if (old) return [old]; } catch (e) {}   // 구버전 단일 사진 이관
  return [];
}
function gallerySave(arr) {
  localStorage.setItem(GALLERY_KEY, JSON.stringify(arr));   // 용량초과 시 예외 → 호출부 처리
  try { localStorage.removeItem(GALLERY_OLD); } catch (e) {}
}
function galleryAdd(durl) {   // true=성공, false=용량초과
  const arr = galleryGet(); arr.push(durl);
  try { gallerySave(arr); return true; } catch (e) { return false; }
}
function galleryRemoveAt(i) {
  const arr = galleryGet();
  if (i >= 0 && i < arr.length) { arr.splice(i, 1); try { gallerySave(arr); } catch (e) {} }
  return galleryGet();
}
// 파일 여러 개를 순차로 갤러리에 추가. done(added|null) — null=취소. 열기 실패 파일은 건너뜀.
function addFilesToGallery(fileEl, done) {
  const files = Array.from(fileEl.files || []); fileEl.value = '';
  if (!files.length) { done(null); return; }
  let added = 0, full = false;
  const step = (i) => {
    if (i >= files.length) {
      if (full) alert('저장 공간이 부족해 일부 사진은 추가하지 못했어요. 사진을 몇 장 삭제한 뒤 다시 시도해주세요.');
      done(added);
      return;
    }
    loadBrushImage(files[i], (durl) => {
      if (!full) { if (galleryAdd(durl)) added++; else full = true; }
      step(i + 1);
    }, () => step(i + 1));
  };
  step(0);
}
// SVG 요소를 캔버스로 래스터화. bg=null이면 투명 배경. done(canvas|null).
function svgToCanvas(svgEl, size, bg, done) {
  const clone = svgEl.cloneNode(true);
  clone.setAttribute('width', size);
  clone.setAttribute('height', size);
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', '0 0 200 200');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const xml = new XMLSerializer().serializeToString(clone);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = size; c.height = size;
    const cx = c.getContext('2d');
    if (bg) { cx.fillStyle = bg; cx.fillRect(0, 0, size, size); }
    cx.drawImage(img, 0, 0, size, size);
    done(c);
  };
  img.onerror = () => done(null);
  img.src = url;
}
function artFilename() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `내그림_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
}
// 캔버스를 사진첩에 저장. 모바일은 공유시트('이미지 저장')로 사진 앱(갤러리)에 저장,
// 공유가 안 되거나 실패하면 PNG 파일 다운로드로 대체.
// ※ 웹앱은 저장 폴더(예: 스크린샷 폴더)를 지정할 수 없음 — OS가 위치를 결정.
function saveCanvasToGallery(canvas, filename) {
  if (!canvas) { alert('저장할 그림을 만들지 못했어요.'); return; }
  canvas.toBlob((blob) => {
    if (!blob) { alert('저장할 그림을 만들지 못했어요.'); return; }
    const download = () => {   // 폴백: 파일 다운로드
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: '내 그림' }).catch((err) => {
        if (err && err.name === 'AbortError') return;   // 사용자가 취소 → 그대로 둠
        download();                                      // 공유 실패(권한/제스처) → 다운로드로 저장
      });
      return;
    }
    download();
  }, 'image/png');
}
function startBrush(el) {
  const SIZES = [6, 14, 26], RES = 600, SCALE = RES / 200;
  let pic = 0, color = COLOR_PALETTE[0], size = SIZES[1];
  const render = () => {
    const imgs = galleryGet();
    const total = COLOR_PICS.length + imgs.length;
    if (pic >= total) pic = 0;
    const ci = pic - COLOR_PICS.length;          // ≥0이면 커스텀 사진 인덱스
    const custom = ci >= 0;
    const name = custom ? `내 그림 ${ci + 1}/${imgs.length}` : COLOR_PICS[pic].name;
    const overlay = custom
      ? `<img class="brush-outline brush-img" src="${imgs[ci]}" alt="내 그림">`
      : `<svg class="brush-outline" viewBox="0 0 200 200">${COLOR_PICS[pic].svg}</svg>`;
    el.innerHTML = `<div class="mg brush">
      <div class="mg-msg">${name} — 붓으로 칠해요 🖌️</div>
      <div class="brush-stage">
        <canvas id="brushCv"></canvas>
        ${overlay}
      </div>
      <div class="color-palette" id="brushPal">${COLOR_PALETTE.map(c => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('')}</div>
      <div class="brush-sizes" id="brushSizes">${SIZES.map(s => `<button class="bsz" data-s="${s}"><span style="width:${s}px;height:${s}px"></span></button>`).join('')}</div>
      <div class="color-btns">
        <button class="btn ghost small" id="brushPrev">◀ 이전</button>
        <button class="btn ghost small" id="brushUndo">지우기</button>
        <button class="btn ghost small" id="brushClear">전부삭제</button>
        <button class="btn ghost small" id="brushNext">다음 ▶</button>
      </div>
      <div class="color-btns">
        <button class="btn ghost small" id="brushLoad">🖼️ 내 사진 추가</button>
        <button class="btn ghost small" id="brushSave" title="사진첩(갤러리)에 저장">💾 저장하기</button>
        ${custom ? `<button class="btn ghost small" id="brushDelImg">🗑 이 사진 삭제</button>` : ''}
      </div>
      <input type="file" accept="image/*" multiple id="brushFile" style="display:none">
    </div>`;
    const cv = el.querySelector('#brushCv');
    cv.width = RES; cv.height = RES;
    const ctx = cv.getContext('2d');
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    let drawing = false, lastX = 0, lastY = 0;
    const history = [], HMAX = 20;   // 붓질 단위 되돌리기(스냅샷)
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * (cv.width / r.width), y: (e.clientY - r.top) * (cv.height / r.height) }; };
    cv.addEventListener('pointerdown', (e) => {
      e.preventDefault(); drawing = true; cv.setPointerCapture(e.pointerId);
      history.push(ctx.getImageData(0, 0, RES, RES)); if (history.length > HMAX) history.shift();   // 붓질 직전 상태 저장
      const p = pos(e); lastX = p.x; lastY = p.y;
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, size * SCALE / 2, 0, Math.PI * 2); ctx.fill();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return; e.preventDefault(); const p = pos(e);
      ctx.strokeStyle = color; ctx.lineWidth = size * SCALE;
      ctx.beginPath(); ctx.moveTo(lastX, lastY); ctx.lineTo(p.x, p.y); ctx.stroke();
      lastX = p.x; lastY = p.y;
    });
    const end = () => { drawing = false; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    const pal = el.querySelector('#brushPal');
    const markC = () => pal.querySelectorAll('.sw').forEach(s => s.classList.toggle('sel', s.dataset.c === color));
    pal.querySelectorAll('.sw').forEach(s => s.onclick = () => { color = s.dataset.c; markC(); });
    markC();
    const szEl = el.querySelector('#brushSizes');
    const markS = () => szEl.querySelectorAll('.bsz').forEach(b => b.classList.toggle('sel', +b.dataset.s === size));
    szEl.querySelectorAll('.bsz').forEach(b => b.onclick = () => { size = +b.dataset.s; markS(); });
    markS();
    const n = total;
    el.querySelector('#brushPrev').onclick = () => { pic = (pic - 1 + n) % n; render(); };
    el.querySelector('#brushNext').onclick = () => { pic = (pic + 1) % n; render(); };
    el.querySelector('#brushUndo').onclick = () => { const s = history.pop(); if (s) ctx.putImageData(s, 0, 0); };
    el.querySelector('#brushClear').onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); history.length = 0; };
    const fileEl = el.querySelector('#brushFile');
    el.querySelector('#brushLoad').onclick = () => fileEl.click();
    fileEl.onchange = () => addFilesToGallery(fileEl, (added) => {
      if (added == null) return;                     // 취소
      const g = galleryGet();
      if (g.length) pic = COLOR_PICS.length + g.length - 1;   // 방금 추가한 마지막 사진으로 이동
      render();
    });
    const delImg = el.querySelector('#brushDelImg');
    if (delImg) delImg.onclick = () => { if (!confirm('이 사진을 삭제할까요?')) return; galleryRemoveAt(ci); pic = 0; render(); };
    // 저장하기 — 붓칠(캔버스)과 외곽선을 한 장으로 합성해 사진첩에 저장
    el.querySelector('#brushSave').onclick = () => {
      const out = document.createElement('canvas'); out.width = RES; out.height = RES;
      const oc = out.getContext('2d');
      oc.fillStyle = '#fff'; oc.fillRect(0, 0, RES, RES);
      oc.drawImage(cv, 0, 0);   // 붓칠 획
      if (custom) {
        const im2 = new Image();
        im2.onload = () => {
          const s = Math.min(RES / im2.naturalWidth, RES / im2.naturalHeight);   // contain 배치
          const w = im2.naturalWidth * s, h = im2.naturalHeight * s;
          oc.globalCompositeOperation = 'multiply';   // 화면과 동일하게 외곽선을 곱하기 합성
          oc.drawImage(im2, (RES - w) / 2, (RES - h) / 2, w, h);
          oc.globalCompositeOperation = 'source-over';
          saveCanvasToGallery(out, artFilename());
        };
        im2.onerror = () => saveCanvasToGallery(out, artFilename());
        im2.src = imgs[ci];
      } else {
        const clone = el.querySelector('.brush-outline').cloneNode(true);
        clone.querySelectorAll('.cregion').forEach(r => r.setAttribute('fill', 'none'));   // 외곽선만(채움 제거)
        svgToCanvas(clone, RES, null, (sc) => { if (sc) oc.drawImage(sc, 0, 0); saveCanvasToGallery(out, artFilename()); });
      }
    };
  };
  render();
}

// ── 그림그리기 (기록 없음) ───────────────────────────
// 붓칠하기와 같은 틀(밑그림·내 사진·저장)에 빈 종이를 더하고, 도구 4종을 고른다. 처음엔 빈 종이 + 검은 연필.
//  연필: 가늘고 살짝 연한 결 · 볼펜: 또렷하고 가늘게 · 붓: 굵고 빠르게 그으면 가늘어짐 · 형광펜: 반투명 납작 촉(겹쳐도 한 획 안에선 진해지지 않음)
const DRAW_TOOLS = [
  { id: 'pencil', label: '✏️ 연필',   sizes: [2, 4, 7] },
  { id: 'pen',    label: '🖊️ 볼펜',   sizes: [1.5, 3, 5] },
  { id: 'brush',  label: '🖌️ 붓',     sizes: [10, 20, 34] },
  { id: 'marker', label: '🖍️ 형광펜', sizes: [12, 22, 34] },
];
// 그림판 크기 — 기본(폰, 지금과 같음) / 태블릿(크게·고해상도). 고른 값은 이 기기에 기억.
const DRAW_SIZES = { phone: { label: '📱 기본', res: 600 }, tablet: { label: '📲 태블릿', res: 1200 } };
function startDraw(el) {
  let padSize = 'phone';
  try { if (localStorage.getItem('gw-draw-size') === 'tablet') padSize = 'tablet'; } catch {}
  let RES = DRAW_SIZES[padSize].res, SCALE = RES / 200;
  let pic = -1, color = '#000000', tool = DRAW_TOOLS[0], sizeIdx = 1;   // pic -1 = 빈 종이
  let keep = null;   // 크기 바꿀 때 지금까지 그린 그림을 옮겨 담는 임시 캔버스
  const render = () => {
    RES = DRAW_SIZES[padSize].res; SCALE = RES / 200;
    const imgs = galleryGet();
    const total = COLOR_PICS.length + imgs.length;
    if (pic >= total) pic = -1;
    const blank = pic < 0, ci = pic - COLOR_PICS.length, custom = !blank && ci >= 0;
    const name = blank ? '빈 종이' : custom ? `내 그림 ${ci + 1}/${imgs.length}` : COLOR_PICS[pic].name;
    const overlay = blank ? '' : custom
      ? `<img class="brush-outline brush-img" src="${imgs[ci]}" alt="내 그림">`
      : `<svg class="brush-outline" viewBox="0 0 200 200">${COLOR_PICS[pic].svg}</svg>`;
    el.innerHTML = `<div class="mg brush draw${padSize === 'tablet' ? ' tablet' : ''}">
      <div class="draw-padsize" id="drawPad">${Object.entries(DRAW_SIZES).map(([k, v]) => `<button data-s="${k}" class="${k === padSize ? 'sel' : ''}">${v.label}</button>`).join('')}</div>
      <div class="mg-msg">${name} — 자유롭게 그려요 ✏️</div>
      <div class="draw-tools" id="drawTools">${DRAW_TOOLS.map(t => `<button data-t="${t.id}">${t.label}</button>`).join('')}</div>
      <div class="brush-stage">
        <canvas id="drawCv"></canvas>
        ${overlay}
      </div>
      <div class="color-palette" id="drawPal">${COLOR_PALETTE.map(c => `<button class="sw" data-c="${c}" style="background:${c}"></button>`).join('')}</div>
      <div class="brush-sizes" id="drawSizes"></div>
      <div class="color-btns">
        <button class="btn ghost small" id="drawPrev">◀ 이전</button>
        <button class="btn ghost small" id="drawUndo">되돌리기</button>
        <button class="btn ghost small" id="drawClear">전부삭제</button>
        <button class="btn ghost small" id="drawNext">다음 ▶</button>
      </div>
      <div class="color-btns">
        <button class="btn ghost small" id="drawLoad">🖼️ 내 사진 추가</button>
        <button class="btn ghost small" id="drawSave" title="사진첩(갤러리)에 저장">💾 저장하기</button>
        ${custom ? `<button class="btn ghost small" id="drawDelImg">🗑 이 사진 삭제</button>` : ''}
      </div>
      <input type="file" accept="image/*" multiple id="drawFile" style="display:none">
    </div>`;
    const cv = el.querySelector('#drawCv');
    cv.width = RES; cv.height = RES;
    const ctx = cv.getContext('2d');
    if (keep) { ctx.drawImage(keep, 0, 0, RES, RES); keep = null; }
    el.querySelectorAll('#drawPad button').forEach(b => b.onclick = () => {
      if (b.dataset.s === padSize) return;
      keep = document.createElement('canvas'); keep.width = cv.width; keep.height = cv.height; keep.getContext('2d').drawImage(cv, 0, 0);
      padSize = b.dataset.s; try { localStorage.setItem('gw-draw-size', padSize); } catch {}
      render();
    });
    let drawing = false, pts = [], base = null, lastT = 0, lastW = 0;
    const history = [], HMAX = 25;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * (cv.width / r.width), y: (e.clientY - r.top) * (cv.height / r.height), t: performance.now() }; };
    const W = () => tool.sizes[sizeIdx] * SCALE;
    const seg = (a, b, w) => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineWidth = w; ctx.stroke(); };
    const setStyle = () => {
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.shadowBlur = 0;
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (tool.id === 'pencil') ctx.globalAlpha = 0.82;
      if (tool.id === 'brush') { ctx.shadowColor = color; ctx.shadowBlur = W() * 0.25; }
    };
    // 형광펜 — 획 시작 화면(base) 위에 지금까지의 획 전체를 한 번에 반투명으로 다시 그린다(겹친 부분이 진해지지 않게)
    const drawMarker = () => {
      ctx.putImageData(base, 0, 0);
      ctx.save(); ctx.globalAlpha = 0.38; ctx.globalCompositeOperation = 'multiply'; ctx.strokeStyle = color; ctx.lineCap = 'butt'; ctx.lineJoin = 'round'; ctx.lineWidth = W();
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); if (pts.length === 1) ctx.lineTo(pts[0].x + 0.1, pts[0].y); ctx.stroke(); ctx.restore();
    };
    cv.addEventListener('pointerdown', (e) => {
      e.preventDefault(); drawing = true; cv.setPointerCapture(e.pointerId);
      base = ctx.getImageData(0, 0, RES, RES);
      history.push(base); if (history.length > HMAX) history.shift();
      const p = pos(e); pts = [p]; lastT = p.t; lastW = W();
      if (tool.id === 'marker') { drawMarker(); return; }
      setStyle(); ctx.beginPath(); ctx.arc(p.x, p.y, (tool.id === 'brush' ? W() * 0.45 : W() / 2), 0, Math.PI * 2); ctx.fill();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return; e.preventDefault();
      let list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if (!list || !list.length) list = [e];   // 빈 목록을 주는 브라우저도 있다
      for (const ev of list) {
        const p = pos(ev), a = pts[pts.length - 1]; pts.push(p);
        if (tool.id === 'marker') continue;
        setStyle();
        if (tool.id === 'brush') {   // 빠르게 그을수록 가늘게(붓 느낌), 굵기 변화는 부드럽게
          const dist = Math.hypot(p.x - a.x, p.y - a.y), dt = Math.max(1, p.t - lastT), v = dist / dt;
          const target = W() * Math.max(0.35, Math.min(1.1, 1.15 - v * 0.35));
          lastW = lastW + (target - lastW) * 0.3; lastT = p.t; seg(a, p, lastW);
        } else if (tool.id === 'pencil') {   // 연필 결 — 아주 살짝 흔들린 가는 선을 겹쳐 그린다
          seg(a, p, W());
          ctx.globalAlpha = 0.25; const j = W() * 0.35; seg({ x: a.x + j, y: a.y - j }, { x: p.x + j, y: p.y - j }, Math.max(1, W() * 0.4));
        } else seg(a, p, W());
      }
      if (tool.id === 'marker') drawMarker();
    });
    const end = () => { drawing = false; ctx.globalAlpha = 1; ctx.shadowBlur = 0; ctx.globalCompositeOperation = 'source-over'; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    // 도구·색·굵기
    const toolsEl = el.querySelector('#drawTools'), szEl = el.querySelector('#drawSizes'), pal = el.querySelector('#drawPal');
    const drawSizes = () => {
      szEl.innerHTML = tool.sizes.map((s, i) => { const px = Math.max(3, Math.min(30, s * (tool.id === 'pen' ? 3 : tool.id === 'pencil' ? 2.2 : 0.9)));
        return `<button class="bsz${i === sizeIdx ? ' sel' : ''}" data-i="${i}" title="${['가늘게', '보통', '굵게'][i]}"><span style="width:${px}px;height:${px}px;${tool.id === 'marker' ? 'border-radius:2px;opacity:.5;' : ''}background:${color === '#ffffff' ? '#cbd5e1' : color}"></span></button>`; }).join('');
      szEl.querySelectorAll('.bsz').forEach(b => b.onclick = () => { sizeIdx = +b.dataset.i; drawSizes(); });
    };
    const markT = () => toolsEl.querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.t === tool.id));
    toolsEl.querySelectorAll('button').forEach(b => b.onclick = () => { tool = DRAW_TOOLS.find(t => t.id === b.dataset.t); markT(); drawSizes(); });
    const markC = () => pal.querySelectorAll('.sw').forEach(s => s.classList.toggle('sel', s.dataset.c === color));
    pal.querySelectorAll('.sw').forEach(s => s.onclick = () => { color = s.dataset.c; markC(); drawSizes(); });
    markT(); markC(); drawSizes();
    // 그림 넘기기(빈 종이 → 밑그림들 → 내 사진들)
    const n = total + 1;
    el.querySelector('#drawPrev').onclick = () => { pic = ((pic + 1 - 1 + n) % n) - 1; render(); };
    el.querySelector('#drawNext').onclick = () => { pic = ((pic + 1 + 1) % n) - 1; render(); };
    el.querySelector('#drawUndo').onclick = () => { const s = history.pop(); if (s) ctx.putImageData(s, 0, 0); };
    el.querySelector('#drawClear').onclick = () => { if (!confirm('그린 것을 모두 지울까요?')) return; ctx.clearRect(0, 0, RES, RES); history.length = 0; };
    const fileEl = el.querySelector('#drawFile');
    el.querySelector('#drawLoad').onclick = () => fileEl.click();
    fileEl.onchange = () => addFilesToGallery(fileEl, (added) => { if (added == null) return; const g = galleryGet(); if (g.length) pic = COLOR_PICS.length + g.length - 1; render(); });
    const delImg = el.querySelector('#drawDelImg');
    if (delImg) delImg.onclick = () => { if (!confirm('이 사진을 삭제할까요?')) return; galleryRemoveAt(ci); pic = -1; render(); };
    // 저장하기 — 흰 바탕 + 그림 + (밑그림/사진 외곽선)
    el.querySelector('#drawSave').onclick = () => {
      const out = document.createElement('canvas'); out.width = RES; out.height = RES;
      const oc = out.getContext('2d'); oc.fillStyle = '#fff'; oc.fillRect(0, 0, RES, RES); oc.drawImage(cv, 0, 0);
      if (blank) { saveCanvasToGallery(out, artFilename()); return; }
      if (custom) {
        const im2 = new Image();
        im2.onload = () => { const s = Math.min(RES / im2.naturalWidth, RES / im2.naturalHeight), w = im2.naturalWidth * s, h = im2.naturalHeight * s;
          oc.globalCompositeOperation = 'multiply'; oc.drawImage(im2, (RES - w) / 2, (RES - h) / 2, w, h); oc.globalCompositeOperation = 'source-over'; saveCanvasToGallery(out, artFilename()); };
        im2.onerror = () => saveCanvasToGallery(out, artFilename());
        im2.src = imgs[ci];
      } else {
        const clone = el.querySelector('.brush-outline').cloneNode(true);
        clone.querySelectorAll('.cregion').forEach(r => r.setAttribute('fill', 'none'));
        svgToCanvas(clone, RES, null, (sc) => { if (sc) oc.drawImage(sc, 0, 0); saveCanvasToGallery(out, artFilename()); });
      }
    };
  };
  render();
}

// ── 미니게임: 룰렛 (기록 없음) ───────────────────────
// 항목 수(2~8) 선택 + 각 항목 글자 입력. 가운데 '시작' 버튼을 누르는 동안 돌아가고, 놓으면 천천히 멈춤.
function startRoulette(el) {
  const COLORS = ['#f43f5e', '#fb923c', '#fbbf24', '#34d399', '#22d3ee', '#60a5fa', '#a78bfa', '#f472b6'];
  const MINN = 2, MAXN = 8;
  let n = 6;
  let labels = ['1', '2', '3', '4', '5', '6'];
  let angle = 0, vel = 0, holding = false, raf = null, spinning = false;

  el.innerHTML = `<div class="mg roulette">
    <div class="rl-count">
      <span>항목 수</span>
      <button class="btn ghost small" id="rlMinus">−</button>
      <b id="rlN">${n}</b>
      <button class="btn ghost small" id="rlPlus">＋</button>
    </div>
    <div class="rl-items" id="rlItems"></div>
    <div class="rl-wheelwrap">
      <div class="rl-pointer"></div>
      <canvas id="rlCanvas" width="320" height="320"></canvas>
      <button class="rl-spin" id="rlSpin">시작</button>
    </div>
    <div class="mg-msg rl-result" id="rlResult">가운데 <b>시작</b>을 꾹 누르면 돌아가요!</div>
  </div>`;

  const cv = el.querySelector('#rlCanvas'), ctx = cv.getContext('2d');
  const alive = () => !!el.querySelector('.roulette');
  const label = i => (labels[i] && labels[i].trim()) ? labels[i].trim() : String(i + 1);

  const draw = () => {
    const W = cv.width, cx = W / 2, cy = W / 2, R = W / 2 - 6, seg = 2 * Math.PI / n;
    ctx.clearRect(0, 0, W, W);
    for (let i = 0; i < n; i++) {
      const a0 = angle + i * seg, a1 = a0 + seg;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
      ctx.fillStyle = COLORS[i % COLORS.length]; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.stroke();
      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(a0 + seg / 2);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(12, 24 - n)}px sans-serif`;
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 3;
      ctx.fillText(label(i).slice(0, 8), R - 12, 0);
      ctx.restore();
    }
    ctx.beginPath(); ctx.arc(cx, cy, 30, 0, 2 * Math.PI); ctx.fillStyle = '#fff'; ctx.fill();
  };

  const winnerIndex = () => {
    const seg = 2 * Math.PI / n;
    const p = (((1.5 * Math.PI - angle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);  // 포인터=위쪽(12시)
    return Math.floor(p / seg) % n;
  };

  const loop = () => {
    if (!alive()) { raf = null; return; }
    if (holding) { vel = Math.min(0.42, vel + 0.028); }        // 누르는 동안 가속
    else {
      vel = vel * 0.985 - 0.0009;                              // 놓으면 서서히 감속
      if (vel <= 0) {
        vel = 0; spinning = false; draw();
        el.querySelector('#rlResult').innerHTML = `🎉 결과 — <b>${label(winnerIndex())}</b>`;
        raf = null; return;
      }
    }
    angle = (angle + vel) % (2 * Math.PI);
    draw();
    raf = requestAnimationFrame(loop);
  };

  const startSpin = () => {
    holding = true; spinning = true;
    el.querySelector('#rlResult').textContent = '돌리는 중… 놓으면 멈춰요';
    if (!raf) raf = requestAnimationFrame(loop);
  };
  const releaseSpin = () => { holding = false; };
  const spin = el.querySelector('#rlSpin');
  spin.addEventListener('pointerdown', (e) => { e.preventDefault(); try { spin.setPointerCapture(e.pointerId); } catch {} startSpin(); });
  spin.addEventListener('pointerup', releaseSpin);
  spin.addEventListener('pointercancel', releaseSpin);
  spin.addEventListener('contextmenu', (e) => e.preventDefault());

  const renderItems = () => {
    const box = el.querySelector('#rlItems');
    box.innerHTML = Array.from({ length: n }, (_, i) => `<input class="rl-inp" data-i="${i}" placeholder="항목 ${i + 1}" maxlength="8">`).join('');
    box.querySelectorAll('.rl-inp').forEach(inp => {
      const i = +inp.dataset.i;
      inp.value = labels[i] || '';
      inp.oninput = () => { labels[i] = inp.value; if (!spinning) draw(); };
    });
  };
  const setN = (nn) => {
    if (spinning) return;
    n = Math.max(MINN, Math.min(MAXN, nn));
    while (labels.length < n) labels.push(String(labels.length + 1));
    el.querySelector('#rlN').textContent = n;
    renderItems(); draw();
  };
  el.querySelector('#rlMinus').onclick = () => setN(n - 1);
  el.querySelector('#rlPlus').onclick = () => setN(n + 1);

  renderItems(); draw();
}

// ── 미니게임: 테트리스 (보드) ─────────────────────────
// 10x20 보드, 7종 블록(7-bag), 이동/회전(월킥)/소프트·하드드롭, 라인클리어·점수·레벨. 최고 점수 기록.
// 온라인 배틀: 방 통신(Worker+KV 폴링). 공정성 위해 시드 PRNG로 양쪽 블록 순서를 동일하게.
const tetSleep = ms => new Promise(r => setTimeout(r, ms));
function tetGenCode() { const s = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let c = ''; for (let i = 0; i < 4; i++) c += s[Math.floor(Math.random() * s.length)]; return c; }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function roomPutMeta(code, meta) { return fetch(`${API_BASE}/api/room/${code}/meta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) }); }
async function roomGetMeta(code) { const r = await fetch(`${API_BASE}/api/room/${code}/meta`, { cache: 'no-store' }); if (r.status === 404) return null; if (!r.ok) throw new Error('net'); return r.json(); }
function roomPut(code, slot, data) { return fetch(`${API_BASE}/api/room/${code}/${slot}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).catch(() => {}); }
async function roomGet(code) { try { const r = await fetch(`${API_BASE}/api/room/${code}`, { cache: 'no-store' }); if (r.ok) return r.json(); } catch (_) {} return null; }
const myTetName = () => { const u = getCurrentUser(); return (u && u.name) || '나'; };

function startTetris(el) {
  const back = document.getElementById('gameBack'); if (back) back.onclick = () => showView('hub');
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">테트리스 🟦</div>
    <div class="omok-levels">
      <button data-m="solo">혼자 하기<small>최고 점수 도전 · 기록 저장</small></button>
      <button data-m="create">배틀 · 방 만들기<small>다른 폰과 대결 · 코드 공유</small></button>
      <button data-m="join">배틀 · 참가하기<small>받은 방 코드로 입장</small></button>
    </div>
  </div>`;
  el.querySelector('[data-m="solo"]').onclick = () => runTetris(el, { online: false });
  el.querySelector('[data-m="create"]').onclick = () => tetPickMode(el);
  el.querySelector('[data-m="join"]').onclick = () => tetJoin(el);
}
function tetPickMode(el) {
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">배틀 방식을 골라요</div>
    <div class="omok-levels">
      <button data-b="attack">⚔️ 라인 공격전<small>2줄 이상 지우면 상대에게 방해줄 · 먼저 무너지면 패</small></button>
      <button data-b="race">🏁 점수 레이스<small>같은 블록으로 2분간 · 점수 높은 사람 승</small></button>
    </div>
    <button class="btn ghost" id="tBack">◀ 뒤로</button>
  </div>`;
  el.querySelectorAll('[data-b]').forEach(b => b.onclick = () => tetHost(el, b.dataset.b));
  el.querySelector('#tBack').onclick = () => startTetris(el);
}
async function tetHost(el, mode) {
  const code = tetGenCode(), seed = (Math.random() * 4294967296) >>> 0, name = myTetName();
  el.innerHTML = `<div class="mg jg-pick tet-lobby"><div class="mg-msg">방 만드는 중…</div></div>`;
  try {
    const r = await roomPutMeta(code, { mode, seed, host: name, at: Date.now() });
    if (!r.ok) throw new Error('net');
    await roomPut(code, 'a', { name, alive: true, lines: 0, score: 0, garbage: 0, ended: false, at: Date.now() });
  } catch (_) {
    el.innerHTML = `<div class="mg jg-pick tet-lobby"><div class="mg-msg">연결 실패 😥<br><small>인터넷을 확인하고 다시 시도해 주세요</small></div><button class="btn ghost" id="tBack">◀ 뒤로</button></div>`;
    el.querySelector('#tBack').onclick = () => startTetris(el); return;
  }
  el.innerHTML = `<div class="mg jg-pick tet-lobby">
    <div class="mg-msg">방이 열렸어요</div>
    <div class="tet-code">${code}</div>
    <p class="tet-lobtip">상대에게 이 <b>코드</b>를 알려주세요<br><span class="tet-modechip">${mode === 'attack' ? '⚔️ 라인 공격전' : '🏁 점수 레이스'}</span></p>
    <div class="tet-wait">상대를 기다리는 중…</div>
    <button class="btn ghost" id="tCancel">취소</button>
  </div>`;
  let stop = false;
  el.querySelector('#tCancel').onclick = () => { stop = true; startTetris(el); };
  (async function wait() {
    while (!stop && el.querySelector('.tet-lobby')) {
      const room = await roomGet(code);
      if (room && room.b && room.b.name) { runTetris(el, { online: true, code, slot: 'a', mode, seed, myName: name, oppName: room.b.name }); return; }
      await tetSleep(700);
    }
  })();
}
function tetJoin(el) {
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">방 코드를 입력하세요</div>
    <input id="tCodeIn" class="tet-codein" maxlength="4" autocapitalize="characters" placeholder="ABCD" />
    <div id="tJoinMsg" class="tet-lobtip"></div>
    <div class="tet-joinbtns">
      <button class="btn primary" id="tJoinGo">참가</button>
      <button class="btn ghost" id="tBack">◀ 뒤로</button>
    </div>
  </div>`;
  const inp = el.querySelector('#tCodeIn');
  inp.oninput = () => { inp.value = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); };
  el.querySelector('#tBack').onclick = () => startTetris(el);
  el.querySelector('#tJoinGo').onclick = async () => {
    const code = inp.value.trim(), msg = el.querySelector('#tJoinMsg');
    if (code.length < 3) { msg.textContent = '코드를 정확히 입력해 주세요'; return; }
    msg.textContent = '방을 찾는 중…';
    let meta; try { meta = await roomGetMeta(code); } catch (_) { msg.textContent = '연결 실패 — 다시 시도해 주세요'; return; }
    if (!meta) { msg.textContent = '그런 방이 없어요. 코드를 확인해 주세요'; return; }
    const name = myTetName();
    await roomPut(code, 'b', { name, alive: true, lines: 0, score: 0, garbage: 0, ended: false, at: Date.now() });
    runTetris(el, { online: true, code, slot: 'b', mode: meta.mode, seed: meta.seed, myName: name, oppName: meta.host || '상대' });
  };
}

// 솔로/배틀 공용 엔진 — cfg.online 이면 상대 패널·방해줄·타이머가 붙는다
function runTetris(el, cfg) {
  const online = !!cfg.online, race = online && cfg.mode === 'race', attack = online && cfg.mode === 'attack';
  const RACE_SECONDS = 120;
  const COLS = 10, ROWS = 20, CELL = 30;
  const COLORS = { I: '#22d3ee', O: '#facc15', T: '#a78bfa', S: '#34d399', Z: '#f87171', J: '#60a5fa', L: '#fb923c' };
  const SHAPES = { I: [[1, 1, 1, 1]], O: [[1, 1], [1, 1]], T: [[0, 1, 0], [1, 1, 1]], S: [[0, 1, 1], [1, 1, 0]], Z: [[1, 1, 0], [0, 1, 1]], J: [[1, 0, 0], [1, 1, 1]], L: [[0, 0, 1], [1, 1, 1]] };
  const KEYS = Object.keys(SHAPES);
  const LINE_SCORE = [0, 100, 300, 500, 800];
  const ATTACK = [0, 0, 1, 2, 4];        // 지운 줄 수 → 상대에게 보내는 방해줄 수
  const GARB = '#64748b';                // 방해줄 색
  const rnd = online ? mulberry32(cfg.seed >>> 0) : Math.random;   // 배틀은 시드 공유(같은 순서)

  const oppPanel = online ? `<div class="tet-opp">
        <div class="tet-opp-h"><b id="tOppName">${escapeHtml(cfg.oppName || '상대')}</b><span id="tOppInfo"></span></div>
        <canvas id="tOppCv" width="${COLS * 6}" height="${ROWS * 6}"></canvas>
        <div class="tet-incoming hidden" id="tIncoming"></div>
      </div>` : '';
  const midHud = race ? '<span>남은 <b id="tTimer">2:00</b></span>' : '<span>레벨 <b id="tLevel">1</b></span>';
  const tip = online
    ? (attack ? '2줄 이상 지우면 상대에게 방해줄! 먼저 무너지면 패' : '2분 동안 더 높은 점수를 내면 승!')
    : '⟳ 모양바꾸기 · ◀▶ 이동 · ▼ 천천히 내리기 · ⤓ 빨리 내리기 · ⏸ 일시멈춤 (키보드 ↑←→↓·Space·P)';

  el.innerHTML = `<div class="mg tetris ${online ? 'tet-online' : ''}">
    <div class="tet-hud">
      <span>점수 <b id="tScore">0</b></span>
      <span>라인 <b id="tLines">0</b></span>
      ${midHud}
      <span class="tet-next">다음 <canvas id="tNext" width="40" height="22"></canvas></span>
    </div>
    <div class="tet-stagewrap">
      <div class="tet-stage">
        <canvas id="tCv" width="${COLS * CELL}" height="${ROWS * CELL}"></canvas>
        <div class="tet-msg hidden" id="tMsg"></div>
        <div class="tet-count hidden" id="tCount"></div>
      </div>
      ${oppPanel}
    </div>
    <div class="tet-ctrl">
      <button class="btn tet-up" id="tRot">⟳</button>
      <button class="btn tet-pause" id="tPause">⏸</button>
      <button class="btn tet-left" id="tLeft">◀</button>
      <button class="btn tet-right" id="tRight">▶</button>
      <button class="btn tet-drop" id="tDrop">⤓</button>
      <button class="btn tet-down" id="tDown">▼</button>
    </div>
    <div class="tet-tip">${tip}</div>
  </div>`;

  const cv = el.querySelector('#tCv'), ctx = cv.getContext('2d');
  const ncv = el.querySelector('#tNext'), nctx = ncv.getContext('2d');
  const $score = el.querySelector('#tScore'), $lines = el.querySelector('#tLines'), $level = el.querySelector('#tLevel'), $msg = el.querySelector('#tMsg');
  const $pause = el.querySelector('#tPause'), $timer = el.querySelector('#tTimer'), $count = el.querySelector('#tCount');
  const oppCv = el.querySelector('#tOppCv'), octx = oppCv ? oppCv.getContext('2d') : null;
  const $oppInfo = el.querySelector('#tOppInfo'), $incoming = el.querySelector('#tIncoming');
  const alive = () => !!el.querySelector('.tetris');

  let grid, cur, bag, nextKey, score, lines, level, over, paused, dropAcc, lastT;
  let started = !online, ended = false, toppedOut = false, battleDone = false;
  let garbageSent = 0, appliedGarbage = 0, pendingGarbage = 0, raceEnd = 0, netIv = null, pushBusy = false;

  function refillBag() { const b = KEYS.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } bag.push(...b); }
  function fromBag() { if (bag.length < 1) refillBag(); return bag.shift(); }
  function collide(shape, x, y) {
    for (let r = 0; r < shape.length; r++) for (let c = 0; c < shape[r].length; c++) {
      if (!shape[r][c]) continue;
      const nx = x + c, ny = y + r;
      if (nx < 0 || nx >= COLS || ny >= ROWS) return true;
      if (ny >= 0 && grid[ny][nx]) return true;
    }
    return false;
  }
  function rotateCW(m) { const R = m.length, C = m[0].length; const n = Array.from({ length: C }, () => Array(R).fill(0)); for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) n[c][R - 1 - r] = m[r][c]; return n; }
  function spawn() {
    const k = nextKey; nextKey = fromBag();
    const shape = SHAPES[k].map(r => r.slice());
    cur = { color: COLORS[k], shape, x: Math.floor((COLS - shape[0].length) / 2), y: 0 };
    drawNext();
    if (collide(cur.shape, cur.x, cur.y)) gameOver();
  }
  function merge() { for (let r = 0; r < cur.shape.length; r++) for (let c = 0; c < cur.shape[r].length; c++) { if (cur.shape[r][c]) { const ny = cur.y + r; if (ny >= 0) grid[ny][cur.x + c] = cur.color; } } }
  function clearLines() {
    let n = 0;
    for (let r = ROWS - 1; r >= 0; r--) { if (grid[r].every(c => c)) { grid.splice(r, 1); grid.unshift(Array(COLS).fill(0)); n++; r++; } }
    if (n) { lines += n; score += LINE_SCORE[n] * level; level = Math.min(10, Math.floor(lines / 10) + 1); updateHud(); }
    return n;
  }
  function addGarbage(nRows) {   // 바닥에서 방해줄을 밀어올린다. 천장을 넘기면 true(=게임오버)
    for (let k = 0; k < nRows; k++) {
      if (grid[0].some(c => c)) return true;
      grid.shift();
      const hole = Math.floor(Math.random() * COLS), row = Array(COLS).fill(GARB); row[hole] = 0;
      grid.push(row);
    }
    return false;
  }
  function lock() {
    merge(); const cleared = clearLines();
    if (attack) {
      if (cleared >= 1) garbageSent += ATTACK[cleared];
      if (pendingGarbage > 0) { const n = pendingGarbage; pendingGarbage = 0; updateIncoming(); if (addGarbage(n)) { gameOver(); return; } }
      if (cleared >= 2) pushNow();   // 공격은 곧바로 상대에게 반영
    }
    if (!over) spawn();
  }
  function move(dx) { if (over || paused || !started) return; if (!collide(cur.shape, cur.x + dx, cur.y)) { cur.x += dx; draw(); } }
  function gravity() { if (!collide(cur.shape, cur.x, cur.y + 1)) cur.y++; else lock(); }
  function softDrop() { if (over || paused || !started) return; if (!collide(cur.shape, cur.x, cur.y + 1)) { cur.y++; score += 1; updateHud(); } else lock(); draw(); }
  function hardDrop() { if (over || paused || !started) return; let d = 0; while (!collide(cur.shape, cur.x, cur.y + 1)) { cur.y++; d++; } score += d * 2; updateHud(); lock(); draw(); }
  function rotate() { if (over || paused || !started) return; const nr = rotateCW(cur.shape); for (const off of [0, -1, 1, -2, 2]) { if (!collide(nr, cur.x + off, cur.y)) { cur.shape = nr; cur.x += off; draw(); return; } } }
  function ghostY() { let y = cur.y; while (!collide(cur.shape, cur.x, y + 1)) y++; return y; }

  function cell(g, x, y, color) { g.fillStyle = color; g.fillRect(x * CELL + 1, y * CELL + 1, CELL - 2, CELL - 2); g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x * CELL + 1, y * CELL + 1, CELL - 2, 4); }
  function draw() {
    ctx.fillStyle = '#0b1220'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = 'rgba(148,163,184,.08)'; ctx.lineWidth = 1;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { if (grid[r][c]) cell(ctx, c, r, grid[r][c]); }
    if (cur && !over) {
      const gy = ghostY();
      for (let r = 0; r < cur.shape.length; r++) for (let c = 0; c < cur.shape[r].length; c++) {
        if (!cur.shape[r][c]) continue;
        if (gy !== cur.y) { ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.fillRect((cur.x + c) * CELL + 1, (gy + r) * CELL + 1, CELL - 2, CELL - 2); }
        if (cur.y + r >= 0) cell(ctx, cur.x + c, cur.y + r, cur.color);
      }
    }
  }
  function drawNext() {
    nctx.clearRect(0, 0, ncv.width, ncv.height);
    // 캔버스가 HUD 한 줄 높이(납작)라 칸 크기를 폭·높이 양쪽에 맞춰 잡는다
    const s = SHAPES[nextKey];
    const u = Math.min(9, Math.floor(ncv.width / s[0].length), Math.floor(ncv.height / s.length));
    const ox = (ncv.width - s[0].length * u) / 2, oy = (ncv.height - s.length * u) / 2;
    nctx.fillStyle = COLORS[nextKey];
    for (let r = 0; r < s.length; r++) for (let c = 0; c < s[r].length; c++) if (s[r][c]) nctx.fillRect(ox + c * u + 1, oy + r * u + 1, u - 2, u - 2);
  }
  function updateHud() { $score.textContent = score.toLocaleString('ko-KR'); $lines.textContent = lines; if ($level) $level.textContent = level; }
  function dropInterval() { return Math.max(120, 800 - (level - 1) * 70); }
  // ── 온라인: 내 보드 인코딩 / 상대 그리기 / 상태 교환 ──
  function boardStr() {
    const g = grid.map(r => r.slice());
    if (cur && !over) for (let r = 0; r < cur.shape.length; r++) for (let c = 0; c < cur.shape[r].length; c++) {
      if (cur.shape[r][c]) { const y = cur.y + r, x = cur.x + c; if (y >= 0 && y < ROWS && x >= 0 && x < COLS) g[y][x] = cur.color; }
    }
    let s = ''; for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) s += g[r][c] ? '1' : '0';
    return s;
  }
  function updateIncoming() { if (!$incoming) return; if (pendingGarbage > 0) { $incoming.textContent = `⚠ 방해줄 +${pendingGarbage}`; $incoming.classList.remove('hidden'); } else $incoming.classList.add('hidden'); }
  function renderOpp(o) {
    if (!octx) return;
    octx.fillStyle = '#0b1220'; octx.fillRect(0, 0, oppCv.width, oppCv.height);
    const b = o.board || '', u = 6, ko = o.alive === false;
    for (let i = 0; i < b.length && i < ROWS * COLS; i++) { if (b[i] === '1') { octx.fillStyle = ko ? '#475569' : '#38bdf8'; octx.fillRect((i % COLS) * u, ((i / COLS) | 0) * u, u - 1, u - 1); } }
    if ($oppInfo) $oppInfo.textContent = ko ? ' KO' : (race ? ` ${(o.score || 0).toLocaleString('ko-KR')}점` : ` ${o.lines || 0}줄`);
  }
  function myPayload() { return { name: cfg.myName, alive: !toppedOut, lines, score, level, board: boardStr(), garbage: garbageSent, ended, at: Date.now() }; }
  function pushNow() { if (online) roomPut(cfg.code, cfg.slot, myPayload()); }
  async function netTick() {
    if (!online || battleDone || !alive()) return;
    if (!pushBusy) { pushBusy = true; try { await roomPut(cfg.code, cfg.slot, myPayload()); } finally { pushBusy = false; } }
    const room = await roomGet(cfg.code); if (!room) return;
    const o = cfg.slot === 'a' ? room.b : room.a; if (!o) return;
    renderOpp(o);
    const stale = Date.now() - (o.at || 0) > 12000;
    if (attack) {
      if (typeof o.garbage === 'number' && o.garbage > appliedGarbage) { pendingGarbage += (o.garbage - appliedGarbage); appliedGarbage = o.garbage; updateIncoming(); }
      if (!over) { if (o.ended && o.alive === false) return finishAttack('win', '상대가 먼저 무너졌어요! 🎉'); if (stale) return finishAttack('win', '상대 연결이 끊겼어요'); }
    } else if (race) {
      if (over && (o.ended || stale)) return settleRace(o);
    }
  }
  function stopNet() { if (netIv) { clearInterval(netIv); netIv = null; } }
  function showResult(title, sub) {
    $msg.innerHTML = `${title}<br><span class="tet-sub">${sub}</span><br><button class="btn" id="tAgain">처음으로</button>`;
    $msg.classList.remove('hidden');
    const a = el.querySelector('#tAgain'); if (a) a.onclick = () => startTetris(el);
  }
  function finishAttack(result, why) {
    if (battleDone) return; battleDone = true; over = true; ended = true; stopNet(); pushNow();
    recordStat('tetris', { best: score, result: result === 'win' ? 'win' : undefined });
    showResult(result === 'win' ? '🎉 승리!' : '패배', `${why}<br><small>내 ${lines}줄 · ${score.toLocaleString('ko-KR')}점</small>`);
  }
  function finishRace() {
    if (ended) return; ended = true; over = true; pushNow();
    $msg.innerHTML = `시간 종료 ⏱<br><b>${score.toLocaleString('ko-KR')}점 · ${lines}줄</b><br><span class="tet-waitres">상대 결과 기다리는 중…</span>`;
    $msg.classList.remove('hidden');
  }
  function settleRace(o) {
    if (battleDone) return; battleDone = true; stopNet();
    const mine = score, theirs = o.score || 0, draw = mine === theirs, win = mine > theirs;
    recordStat('tetris', { best: score, result: win ? 'win' : undefined });
    showResult(draw ? '무승부' : (win ? '🎉 승리!' : '패배'), `나 ${mine.toLocaleString('ko-KR')}점 · 상대 ${theirs.toLocaleString('ko-KR')}점`);
  }
  function gameOver() {
    over = true; toppedOut = true; paused = false; syncPauseBtn();
    if (race) return finishRace();
    if (attack) { pushNow(); return finishAttack('lose', '꼭대기까지 쌓였어요 😥'); }
    ended = true; recordStat('tetris', { best: score, result: score > 0 ? 'win' : undefined });
    $msg.innerHTML = `게임 오버<br><b>${score.toLocaleString('ko-KR')}점</b><br><button class="btn" id="tAgain">다시하기</button>`;
    $msg.classList.remove('hidden');
    const a = el.querySelector('#tAgain'); if (a) a.onclick = reset;
  }
  function syncPauseBtn() { $pause.textContent = paused ? '▶' : '⏸'; $pause.setAttribute('aria-label', paused ? '계속하기' : '일시멈춤'); }
  function setPaused(p) {
    if (over || paused === p || online) return;   // 배틀은 일시정지 없음(상대는 계속 진행)
    paused = p; syncPauseBtn();
    if (paused) {
      $msg.innerHTML = `일시정지<br><button class="btn" id="tResume">계속하기</button>`;
      $msg.classList.remove('hidden');
      const r = el.querySelector('#tResume'); if (r) r.onclick = () => setPaused(false);
    } else {
      $msg.classList.add('hidden'); dropAcc = 0; lastT = 0;
    }
  }
  function reset() {
    grid = Array.from({ length: ROWS }, () => Array(COLS).fill(0));
    bag = []; nextKey = fromBag(); score = 0; lines = 0; level = 1; over = false; paused = false; dropAcc = 0; lastT = 0;
    ended = false; toppedOut = false;
    $msg.classList.add('hidden'); syncPauseBtn(); updateHud(); spawn(); draw();
  }

  function fmtClock(ms) { const s = Math.ceil(ms / 1000); return `${(s / 60) | 0}:${String(s % 60).padStart(2, '0')}`; }
  function cleanup() { window.removeEventListener('keydown', onKey); document.removeEventListener('visibilitychange', onHide); stopNet(); }
  function loop(t) {
    if (!alive()) { cleanup(); return; }
    if (race && started && !ended) { const rem = Math.max(0, raceEnd - performance.now()); if ($timer) $timer.textContent = fmtClock(rem); if (rem <= 0) finishRace(); }
    if (!over && !paused && started) {
      if (!lastT) lastT = t;
      dropAcc += Math.min(t - lastT, 100); lastT = t;
      const iv = dropInterval();
      while (dropAcc >= iv && !over) { dropAcc -= iv; gravity(); }
      draw();
    } else lastT = t;
    requestAnimationFrame(loop);
  }

  // 입력
  const holdBtn = (id, fn) => { const b = el.querySelector(id); let iv = null; const stop = () => { if (iv) { clearInterval(iv); iv = null; } }; b.addEventListener('pointerdown', e => { e.preventDefault(); fn(); iv = setInterval(fn, 130); }); b.addEventListener('pointerup', stop); b.addEventListener('pointerleave', stop); b.addEventListener('pointercancel', stop); };
  const tapBtn = (id, fn) => el.querySelector(id).addEventListener('pointerdown', e => { e.preventDefault(); fn(); });
  holdBtn('#tLeft', () => move(-1)); holdBtn('#tRight', () => move(1)); holdBtn('#tDown', softDrop);
  tapBtn('#tRot', rotate); tapBtn('#tDrop', hardDrop); tapBtn('#tPause', () => setPaused(!paused));
  function onKey(e) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); softDrop(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (!e.repeat) rotate(); }
    else if (e.key === ' ') { e.preventDefault(); if (!e.repeat) hardDrop(); }
    else if (e.code === 'KeyP' || e.key === 'Escape') { e.preventDefault(); if (!e.repeat) setPaused(!paused); }
  }
  // 다른 탭·앱으로 전환하면 자동으로 일시정지
  function onHide() { if (document.hidden && !online) setPaused(true); }
  window.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onHide);

  // 배틀은 3·2·1 카운트다운 뒤 동시에 시작(초기 지연을 가림), 그때부터 상태 교환
  function startBattle() {
    if ($pause) $pause.classList.add('hidden');
    let n = 3; $count.classList.remove('hidden'); $count.textContent = n;
    const iv = setInterval(() => {
      if (!alive()) { clearInterval(iv); return; }
      n--;
      if (n > 0) $count.textContent = n;
      else if (n === 0) $count.textContent = '시작!';
      else { clearInterval(iv); $count.classList.add('hidden'); started = true; lastT = 0; raceEnd = performance.now() + RACE_SECONDS * 1000; netIv = setInterval(netTick, 500); netTick(); }
    }, 800);
  }

  reset();
  if (online) startBattle();
  requestAnimationFrame(loop);
}

// ── 미니게임: 10초 맞추기 ─────────────────────────────
// 시작 후 시간이 흐르는 동안(숨김) 기다렸다가 멈추기 → 10초에 가까울수록 좋은 기록
function startTimer10(el) {
  let startT = 0, phase = 'idle', raf = 0;
  el.innerHTML = `<div class="mg timer10">
    <div class="mg-msg" id="t10Msg">시작을 누르고 10초에 멈춰보세요!</div>
    <div class="t10-display" id="t10Disp">0.00초</div>
    <button class="btn primary" id="t10Btn">시작</button>
    <div class="mg-score">내 최고 ±<b id="t10Best">-</b>초</div>
  </div>`;
  const disp = el.querySelector('#t10Disp'), btn = el.querySelector('#t10Btn'), msg = el.querySelector('#t10Msg');
  const showBest = () => { const s = getStat('timer10'); el.querySelector('#t10Best').textContent = s && s.best != null ? (s.best / 1000).toFixed(2) : '-'; };
  const tick = () => {
    if (phase !== 'running') return;
    if (!el.querySelector('.timer10')) { phase = 'done'; return; }   // 화면 이탈 시 중단
    disp.textContent = ((performance.now() - startT) / 1000).toFixed(2) + '초';
    raf = requestAnimationFrame(tick);
  };
  btn.onclick = () => {
    if (phase === 'idle' || phase === 'done') {
      phase = 'running'; startT = performance.now();
      disp.classList.remove('reveal'); disp.textContent = '0.00초';
      msg.textContent = '10초에 멈춰요!'; btn.textContent = '멈추기!';
      raf = requestAnimationFrame(tick);
    } else {   // running → stop
      cancelAnimationFrame(raf); phase = 'done';
      const elapsed = performance.now() - startT, diff = Math.abs(elapsed - 10000);
      disp.classList.add('reveal'); disp.textContent = (elapsed / 1000).toFixed(2) + '초';
      msg.textContent = `10초에서 ${(diff / 1000).toFixed(2)}초 ${elapsed > 10000 ? '초과' : '부족'} ${diff < 300 ? '🎉' : diff < 1000 ? '👍' : '😅'}`;
      recordStat('timer10', { best: Math.round(diff) });
      showBest(); btn.textContent = '다시';
    }
  };
  showBest();
}

// ── 미니게임: 장기 (vs 컴퓨터 / 2인) ──────────────────
// 판 10행×9열(교차점). side 'T'=초(위·초록), 'B'=한(아래·빨강). B 선수.
// 단순화: 차·포의 궁성 대각선 이동, 빅장(장 대면) 룰은 미구현.
const JG_VALUE = { cha: 13, po: 7, ma: 5, sang: 3, sa: 3, jol: 2, jang: 1000 };
const JG_ORTH = [[-1,0],[1,0],[0,-1],[0,1]];
function jgInit() {
  const b = Array.from({ length: 10 }, () => Array(9).fill(null));
  const back = ['cha','ma','sang','sa',null,'sa','sang','ma','cha'];
  for (let c = 0; c < 9; c++) if (back[c]) { b[0][c] = { side:'T', type:back[c] }; b[9][c] = { side:'B', type:back[c] }; }
  b[1][4] = { side:'T', type:'jang' }; b[8][4] = { side:'B', type:'jang' };
  b[2][1] = { side:'T', type:'po' }; b[2][7] = { side:'T', type:'po' };
  b[7][1] = { side:'B', type:'po' }; b[7][7] = { side:'B', type:'po' };
  for (const c of [0,2,4,6,8]) { b[3][c] = { side:'T', type:'jol' }; b[6][c] = { side:'B', type:'jol' }; }
  return b;
}
function jgGlyph(p) {
  // 전통 한자 — 진영별로 포(砲/包)·졸(卒/兵)·장(楚/漢) 글자가 다름
  const T = { jang:'楚', cha:'車', po:'砲', ma:'馬', sang:'象', sa:'士', jol:'卒' };
  const B = { jang:'漢', cha:'車', po:'包', ma:'馬', sang:'象', sa:'士', jol:'兵' };
  return (p.side === 'T' ? T : B)[p.type];
}
// 장기판 선(SVG) — 9열×10행 격자 + 궁성 대각선. viewBox 0..8 / 0..9 (점=정수좌표)
const JG_LINES = (() => {
  let s = '';
  for (let c = 0; c < 9; c++) s += `<line x1="${c}" y1="0" x2="${c}" y2="9"/>`;
  for (let r = 0; r < 10; r++) s += `<line x1="0" y1="${r}" x2="8" y2="${r}"/>`;
  s += '<line x1="3" y1="0" x2="5" y2="2"/><line x1="5" y1="0" x2="3" y2="2"/>';   // 위 궁성 X
  s += '<line x1="3" y1="7" x2="5" y2="9"/><line x1="5" y1="7" x2="3" y2="9"/>';   // 아래 궁성 X
  return `<svg class="jg-lines" viewBox="0 0 8 9" preserveAspectRatio="none">${s}</svg>`;
})();
const jgIn = (r,c) => r>=0 && r<10 && c>=0 && c<9;
const jgInPalace = (side,r,c) => c>=3 && c<=5 && (side==='T' ? r<=2 : r>=7);
function jgPalaceDiag(r,c) {
  if (r===1 && c===4) return [[0,3],[0,5],[2,3],[2,5]];
  if (r===8 && c===4) return [[7,3],[7,5],[9,3],[9,5]];
  if (c===3 || c===5) { if (r===0||r===2) return [[1,4]]; if (r===7||r===9) return [[8,4]]; }
  return [];
}
// 한 칸의 의사 이동(자기왕 장군 여부는 미고려)
function jgPseudo(board, r, c) {
  const p = board[r][c]; if (!p) return [];
  const side = p.side, res = [];
  const own = (tr,tc) => board[tr][tc] && board[tr][tc].side === side;
  const add = (tr,tc) => { if (jgIn(tr,tc) && !own(tr,tc)) res.push([tr,tc]); };
  if (p.type === 'jang' || p.type === 'sa') {
    for (const [dr,dc] of JG_ORTH) { const tr=r+dr, tc=c+dc; if (jgInPalace(side,tr,tc)) add(tr,tc); }
    for (const [tr,tc] of jgPalaceDiag(r,c)) if (jgInPalace(side,tr,tc)) add(tr,tc);
  } else if (p.type === 'jol') {
    const fwd = side === 'B' ? -1 : 1;
    add(r+fwd, c); add(r, c-1); add(r, c+1);
    const enemy = side === 'B' ? 'T' : 'B';
    if (jgInPalace(enemy, r, c)) for (const [tr,tc] of jgPalaceDiag(r,c))
      if (jgInPalace(enemy,tr,tc) && (side==='B' ? tr<r : tr>r)) add(tr,tc);
  } else if (p.type === 'ma') {
    for (const [mr,mc,lr,lc] of [[-2,-1,-1,0],[-2,1,-1,0],[2,-1,1,0],[2,1,1,0],[-1,-2,0,-1],[1,-2,0,-1],[-1,2,0,1],[1,2,0,1]]) {
      const l = [r+lr,c+lc]; if (jgIn(l[0],l[1]) && !board[l[0]][l[1]]) add(r+mr, c+mc);
    }
  } else if (p.type === 'sang') {
    for (const [tr,tc,a,b,d,e] of [[-3,-2,-1,0,-2,-1],[-3,2,-1,0,-2,1],[3,-2,1,0,2,-1],[3,2,1,0,2,1],[-2,-3,0,-1,-1,-2],[2,-3,0,-1,1,-2],[-2,3,0,1,-1,2],[2,3,0,1,1,2]]) {
      const l1=[r+a,c+b], l2=[r+d,c+e];
      if (jgIn(l1[0],l1[1]) && !board[l1[0]][l1[1]] && jgIn(l2[0],l2[1]) && !board[l2[0]][l2[1]]) add(r+tr, c+tc);
    }
  } else if (p.type === 'cha') {
    for (const [dr,dc] of JG_ORTH) { let tr=r+dr, tc=c+dc;
      while (jgIn(tr,tc)) { const q=board[tr][tc]; if (!q) res.push([tr,tc]); else { if (q.side!==side) res.push([tr,tc]); break; } tr+=dr; tc+=dc; } }
  } else if (p.type === 'po') {
    for (const [dr,dc] of JG_ORTH) { let tr=r+dr, tc=c+dc, screen=false;
      while (jgIn(tr,tc)) { const q=board[tr][tc];
        if (!screen) { if (q) { if (q.type==='po') break; screen=true; } }
        else { if (!q) res.push([tr,tc]); else { if (q.type!=='po' && q.side!==side) res.push([tr,tc]); break; } }
        tr+=dr; tc+=dc; } }
  }
  return res;
}
function jgGenPos(board, side) {
  for (let r=0;r<10;r++) for (let c=0;c<9;c++) { const p=board[r][c]; if (p && p.side===side && p.type==='jang') return [r,c]; }
  return null;
}
function jgInCheck(board, side) {
  const g = jgGenPos(board, side); if (!g) return true;
  const enemy = side==='B'?'T':'B';
  for (let r=0;r<10;r++) for (let c=0;c<9;c++) { const p=board[r][c];
    if (p && p.side===enemy) for (const [tr,tc] of jgPseudo(board,r,c)) if (tr===g[0] && tc===g[1]) return true; }
  return false;
}
function jgApply(board, fr,fc,tr,tc) { const cap=board[tr][tc]; board[tr][tc]=board[fr][fc]; board[fr][fc]=null; return cap; }
function jgUndo(board, fr,fc,tr,tc,cap) { board[fr][fc]=board[tr][tc]; board[tr][tc]=cap; }
function jgLegalFrom(board, r, c) {
  const p = board[r][c]; if (!p) return [];
  const out = [];
  for (const [tr,tc] of jgPseudo(board,r,c)) { const cap=jgApply(board,r,c,tr,tc); if (!jgInCheck(board,p.side)) out.push([tr,tc]); jgUndo(board,r,c,tr,tc,cap); }
  return out;
}
function jgAllLegal(board, side) {
  const out = [];
  for (let r=0;r<10;r++) for (let c=0;c<9;c++) { const p=board[r][c];
    if (p && p.side===side) for (const [tr,tc] of jgLegalFrom(board,r,c)) out.push({ fr:r, fc:c, tr, tc, cap:board[tr][tc] }); }
  return out;
}
// 간단 AI (T측): 잡기 가치 + 장군 - 상대 최선 반격
function jgEval(b) {   // T(컴퓨터) 관점 기물 가치 합
  let s = 0;
  for (let r=0;r<10;r++) for (let c=0;c<9;c++) { const p=b[r][c]; if (p) s += (p.side==='T' ? 1 : -1) * JG_VALUE[p.type]; }
  return s;
}
function jgNegamax(b, side, depth, alpha, beta) {
  if (depth === 0) return (side==='T' ? 1 : -1) * jgEval(b);
  const moves = jgAllLegal(b, side); if (!moves.length) return -100000;   // 둘 수 없음 = 자기 패배
  moves.sort((x,y) => (y.cap?JG_VALUE[y.cap.type]:0) - (x.cap?JG_VALUE[x.cap.type]:0));   // 잡기 우선(가지치기 효율)
  let best = -Infinity;
  for (const m of moves) {
    const cap = jgApply(b, m.fr, m.fc, m.tr, m.tc);
    const val = -jgNegamax(b, side==='T'?'B':'T', depth-1, -beta, -alpha);
    jgUndo(b, m.fr, m.fc, m.tr, m.tc, cap);
    if (val > best) best = val;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}
// 레벨별 AI (T측). ai: 'easy'|'mid'|'adv'|'pro'
function jgBestMove(board, ai) {
  const moves = jgAllLegal(board, 'T'); if (!moves.length) return null;
  if (ai === 'easy') {   // 초급: 절반 이상 랜덤 + 약한 잡기 선호
    if (Math.random() < 0.55) return moves[Math.random() * moves.length | 0];
    let best = null, bv = -Infinity;
    for (const m of moves) { const v = (m.cap ? JG_VALUE[m.cap.type] : 0) + Math.random()*0.5; if (v > bv) { bv = v; best = m; } }
    return best;
  }
  const depth = ai === 'pro' ? 4 : ai === 'adv' ? 3 : 2;   // 중급2·고급3·프로4 수 탐색
  moves.sort((x,y) => (y.cap?JG_VALUE[y.cap.type]:0) - (x.cap?JG_VALUE[x.cap.type]:0));
  let best = null, bv = -Infinity;
  for (const m of moves) {
    const cap = jgApply(board, m.fr, m.fc, m.tr, m.tc);
    const val = -jgNegamax(board, 'B', depth-1, -Infinity, Infinity) + Math.random()*0.01;
    jgUndo(board, m.fr, m.fc, m.tr, m.tc, cap);
    if (val > bv) { bv = val; best = m; }
  }
  return best;
}

function startJanggi(el) {
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">상대를 골라요 ♟️</div>
    <div class="omok-levels">
      ${JANGGI_LEVELS.map(l => `<button data-k="${l.key}">vs 컴퓨터 · ${l.label}<small>${l.desc}</small></button>`).join('')}
      <button data-k="two">2인 대국<small>번갈아 두기</small></button>
    </div>
  </div>`;
  el.querySelectorAll('.omok-levels button').forEach(b => b.onclick = () => {
    if (b.dataset.k === 'two') runJanggi(el, 'two', null);
    else runJanggi(el, 'cpu', JANGGI_LEVELS.find(l => l.key === b.dataset.k));
  });
}
function runJanggi(el, mode, level) {
  let board = jgInit(), turn = 'B', over = false, selR = null, selC = null, targets = [], resultMsg = '';
  const history = [];            // {fr,fc,tr,tc,cap,side} — 무르기용
  let recorded = false, busy = false;   // 결과 1회만 기록 / CPU 생각 중 입력 차단

  const updateMsg = () => {
    const m = el.querySelector('#jgMsg'); if (!m) return;
    if (over) { m.textContent = resultMsg; return; }
    const chk = jgInCheck(board, turn);
    if (mode === 'cpu') m.textContent = turn === 'B' ? (chk ? `⚠️ 장군! 내 차례 · ${level.label}` : `내 차례 (한·빨강) · ${level.label}`) : '컴퓨터 생각 중…';
    else m.textContent = (chk ? '⚠️ 장군! ' : '') + (turn === 'B' ? '한(아래·빨강)' : '초(위·초록)') + ' 차례';
  };
  const render = () => {
    el.innerHTML = `<div class="mg janggi">
      <div class="mg-msg" id="jgMsg"></div>
      <div class="jg-board"><div class="jg-inner" id="jgBoard"></div></div>
      <div class="omok-btns">
        <button class="btn ghost small" id="jgUndo">한 수 무르기</button>
        <button class="btn ghost small" id="jgNew">새 게임</button>
        <button class="btn ghost small" id="jgMode">상대 변경</button>
      </div>
    </div>`;
    let html = '';
    for (let r=0;r<10;r++) for (let c=0;c<9;c++) {
      const p = board[r][c];
      const sel = (r===selR && c===selC) ? ' sel' : '';
      const tgt = targets.some(t => t[0]===r && t[1]===c) ? ' tgt' : '';
      const piece = p ? `<span class="jg-piece ${p.side==='B'?'b':'t'}${p.type==='jang'?' gen':''}">${jgGlyph(p)}</span>` : '';
      // 교차점에 배치: 가로 8칸·세로 9칸 기준 % 좌표
      const left = (c / 8 * 100).toFixed(3), top = (r / 9 * 100).toFixed(3);
      html += `<button class="jg-pt${sel}${tgt}" style="left:${left}%;top:${top}%" data-r="${r}" data-c="${c}">${piece}</button>`;
    }
    const bd = el.querySelector('#jgBoard'); bd.innerHTML = JG_LINES + html;
    bd.querySelectorAll('.jg-pt').forEach(b => b.onclick = () => onTap(+b.dataset.r, +b.dataset.c));
    const ub = el.querySelector('#jgUndo'); ub.onclick = undo; ub.disabled = busy || history.length === 0;
    el.querySelector('#jgNew').onclick = () => runJanggi(el, mode, level);
    el.querySelector('#jgMode').onclick = () => startJanggi(el);
    updateMsg();
  };
  const afterMove = () => {
    turn = turn === 'B' ? 'T' : 'B';
    if (jgAllLegal(board, turn).length === 0) {     // 둘 수 없음 → 그 측 패배(외통)
      over = true; const winner = turn === 'B' ? 'T' : 'B';
      if (mode === 'cpu') {
        resultMsg = `[${level.label}] ` + (winner === 'B' ? '이겼어요! 🎉 (외통)' : '졌어요 😢 (외통)');
        if (!recorded) { recorded = true; recordStat(level.key, { result: winner === 'B' ? 'win' : 'loss' }); }   // 급수별 1회만
      } else resultMsg = (winner === 'B' ? '한(빨강)' : '초(초록)') + ' 승리! 🎉 (외통)';
      render(); return;
    }
    render();
    if (mode === 'cpu' && turn === 'T') { busy = true; setTimeout(() => {
      if (!el.querySelector('.janggi')) return;     // 화면 이탈
      const m = jgBestMove(board, level.ai);
      if (m) { const cap = jgApply(board, m.fr, m.fc, m.tr, m.tc); history.push({ fr:m.fr, fc:m.fc, tr:m.tr, tc:m.tc, cap, side:'T' }); sfxPlace('piece', !!cap); }
      busy = false; afterMove();
    }, 350); }
  };
  // 한 수 무르기 — 2인: 직전 1수 / vs컴퓨터: 컴퓨터 응수 + 내 수를 함께 되돌려 내 차례로
  const undo = () => {
    if (busy || !history.length) return;
    if (mode === 'cpu') {
      const m1 = history.pop(); jgUndo(board, m1.fr, m1.fc, m1.tr, m1.tc, m1.cap);
      if (m1.side === 'T' && history.length) { const m2 = history.pop(); jgUndo(board, m2.fr, m2.fc, m2.tr, m2.tc, m2.cap); }
      turn = 'B';
    } else {
      const m1 = history.pop(); jgUndo(board, m1.fr, m1.fc, m1.tr, m1.tc, m1.cap); turn = m1.side;
    }
    over = false; selR = selC = null; targets = []; render();
  };
  const onTap = (r, c) => {
    if (over || busy) return;
    if (mode === 'cpu' && turn === 'T') return;
    const p = board[r][c];
    if (selR !== null && targets.some(t => t[0]===r && t[1]===c)) {
      const cap = jgApply(board, selR, selC, r, c);
      history.push({ fr:selR, fc:selC, tr:r, tc:c, cap, side: turn }); sfxPlace('piece', !!cap);
      selR = selC = null; targets = []; afterMove(); return;
    }
    if (p && p.side === turn) { selR = r; selC = c; targets = jgLegalFrom(board, r, c); render(); }
    else { selR = selC = null; targets = []; render(); }
  };
  render();
}

// ══ 체스 ══════════════════════════════════════════════
// 좌표 r=0(위·흑)~7(아래·백). 사람=백(W, 아래), 컴퓨터=흑(B, 위).
const CH_GLYPH = { K:'♚', Q:'♛', R:'♜', B:'♝', N:'♞', P:'♟' };   // 흰/검은 색은 CSS로 구분
const CH_VAL = { P:100, N:320, B:330, R:500, Q:900, K:20000 };
const chIn = (r,c) => r>=0 && r<8 && c>=0 && c<8;
const chOpp = s => s==='W' ? 'B' : 'W';
function chInit() {
  const back = ['R','N','B','Q','K','B','N','R'];
  const b = Array.from({length:8}, () => Array(8).fill(null));
  for (let c=0;c<8;c++){ b[0][c]={side:'B',type:back[c]}; b[1][c]={side:'B',type:'P'}; b[6][c]={side:'W',type:'P'}; b[7][c]={side:'W',type:back[c]}; }
  return { board:b, turn:'W', castle:{WK:true,WQ:true,BK:true,BQ:true}, ep:null };
}
// by 측이 (r,c)를 공격하는가 (캐슬링 판정에도 사용)
function chAttacked(board, r, c, by) {
  const pd = by==='W' ? 1 : -1;   // by 폰이 있는 칸은 목표의 (앞) — 백 폰은 아래(row 큰)에서 위 공격
  for (const dc of [-1,1]){ const rr=r+pd, cc=c+dc; if(chIn(rr,cc)){ const p=board[rr][cc]; if(p&&p.side===by&&p.type==='P') return true; } }
  for (const [dr,dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]){ const rr=r+dr,cc=c+dc; if(chIn(rr,cc)){const p=board[rr][cc]; if(p&&p.side===by&&p.type==='N')return true;} }
  for (const [dr,dc] of [[-1,-1],[-1,1],[1,-1],[1,1]]){ let rr=r+dr,cc=c+dc; while(chIn(rr,cc)){const p=board[rr][cc]; if(p){ if(p.side===by&&(p.type==='B'||p.type==='Q'))return true; break;} rr+=dr;cc+=dc;} }
  for (const [dr,dc] of [[-1,0],[1,0],[0,-1],[0,1]]){ let rr=r+dr,cc=c+dc; while(chIn(rr,cc)){const p=board[rr][cc]; if(p){ if(p.side===by&&(p.type==='R'||p.type==='Q'))return true; break;} rr+=dr;cc+=dc;} }
  for (const [dr,dc] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]){ const rr=r+dr,cc=c+dc; if(chIn(rr,cc)){const p=board[rr][cc]; if(p&&p.side===by&&p.type==='K')return true;} }
  return false;
}
function chKing(board, side){ for(let r=0;r<8;r++)for(let c=0;c<8;c++){const p=board[r][c]; if(p&&p.side===side&&p.type==='K')return [r,c];} return null; }
function chInCheck(s, side){ const k=chKing(s.board, side); return k ? chAttacked(s.board,k[0],k[1],chOpp(side)) : false; }
// 유사합법 수 (킹 안전 미검증)
function chPseudo(s, side) {
  const b=s.board, mv=[]; const add=(fr,fc,tr,tc,ex)=>mv.push(Object.assign({fr,fc,tr,tc},ex||{}));
  for(let r=0;r<8;r++)for(let c=0;c<8;c++){ const p=b[r][c]; if(!p||p.side!==side)continue;
    if(p.type==='P'){ const dir=side==='W'?-1:1, start=side==='W'?6:1, last=side==='W'?0:7;
      if(chIn(r+dir,c)&&!b[r+dir][c]){ if(r+dir===last)for(const pr of ['Q','R','B','N'])add(r,c,r+dir,c,{promo:pr}); else add(r,c,r+dir,c);
        if(r===start&&!b[r+2*dir][c])add(r,c,r+2*dir,c,{dbl:true}); }
      for(const dc of [-1,1]){ const rr=r+dir,cc=c+dc; if(!chIn(rr,cc))continue; const t=b[rr][cc];
        if(t&&t.side!==side){ if(rr===last)for(const pr of ['Q','R','B','N'])add(r,c,rr,cc,{promo:pr}); else add(r,c,rr,cc); }
        else if(s.ep&&s.ep[0]===rr&&s.ep[1]===cc)add(r,c,rr,cc,{ep:true}); }
    } else if(p.type==='N'){ for(const [dr,dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]){const rr=r+dr,cc=c+dc; if(chIn(rr,cc)){const t=b[rr][cc]; if(!t||t.side!==side)add(r,c,rr,cc);}}
    } else if(p.type==='K'){ for(const [dr,dc] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]){const rr=r+dr,cc=c+dc; if(chIn(rr,cc)){const t=b[rr][cc]; if(!t||t.side!==side)add(r,c,rr,cc);}}
      const rank=side==='W'?7:0, opp=chOpp(side);
      if(s.castle[side+'K']&&!b[rank][5]&&!b[rank][6]&&b[rank][7]&&b[rank][7].type==='R'&&b[rank][7].side===side&&!chAttacked(b,rank,4,opp)&&!chAttacked(b,rank,5,opp)&&!chAttacked(b,rank,6,opp))add(rank,4,rank,6,{castle:'K'});
      if(s.castle[side+'Q']&&!b[rank][1]&&!b[rank][2]&&!b[rank][3]&&b[rank][0]&&b[rank][0].type==='R'&&b[rank][0].side===side&&!chAttacked(b,rank,4,opp)&&!chAttacked(b,rank,3,opp)&&!chAttacked(b,rank,2,opp))add(rank,4,rank,2,{castle:'Q'});
    } else { const dirs=p.type==='B'?[[-1,-1],[-1,1],[1,-1],[1,1]]:p.type==='R'?[[-1,0],[1,0],[0,-1],[0,1]]:[[-1,-1],[-1,1],[1,-1],[1,1],[-1,0],[1,0],[0,-1],[0,1]];
      for(const [dr,dc] of dirs){let rr=r+dr,cc=c+dc; while(chIn(rr,cc)){const t=b[rr][cc]; if(!t)add(r,c,rr,cc); else {if(t.side!==side)add(r,c,rr,cc); break;} rr+=dr;cc+=dc;}}
    }
  }
  return mv;
}
function chApply(s, m) {
  const b=s.board, p=b[m.fr][m.fc], side=p.side;
  const u={ m, cap:b[m.tr][m.tc], epPawn:null, castle:{...s.castle}, ep:s.ep };
  b[m.tr][m.tc]= m.promo ? {side,type:m.promo} : p; b[m.fr][m.fc]=null;
  if(m.ep){ u.epPawn={r:m.fr,c:m.tc,piece:b[m.fr][m.tc]}; b[m.fr][m.tc]=null; }
  if(m.castle){ const rk=m.fr; if(m.castle==='K'){b[rk][5]=b[rk][7]; b[rk][7]=null;} else {b[rk][3]=b[rk][0]; b[rk][0]=null;} }
  if(p.type==='K'){ s.castle[side+'K']=false; s.castle[side+'Q']=false; }
  if(p.type==='R'){ const rk=side==='W'?7:0; if(m.fr===rk&&m.fc===0)s.castle[side+'Q']=false; if(m.fr===rk&&m.fc===7)s.castle[side+'K']=false; }
  const ork=side==='W'?0:7, o=chOpp(side); if(m.tr===ork){ if(m.tc===0)s.castle[o+'Q']=false; if(m.tc===7)s.castle[o+'K']=false; }
  s.ep = m.dbl ? [(m.fr+m.tr)/2, m.fc] : null; s.turn=chOpp(side);
  return u;
}
function chUndoMove(s, u) {
  const m=u.m, b=s.board; s.turn=chOpp(s.turn); s.castle=u.castle; s.ep=u.ep;
  const moved=b[m.tr][m.tc]; b[m.fr][m.fc]= m.promo ? {side:moved.side,type:'P'} : moved; b[m.tr][m.tc]=u.cap;
  if(m.ep) b[u.epPawn.r][u.epPawn.c]=u.epPawn.piece;
  if(m.castle){ const rk=m.fr; if(m.castle==='K'){b[rk][7]=b[rk][5]; b[rk][5]=null;} else {b[rk][0]=b[rk][3]; b[rk][3]=null;} }
}
function chLegal(s, side){ const out=[]; for(const m of chPseudo(s,side)){ const u=chApply(s,m); if(!chInCheck(s,side))out.push(m); chUndoMove(s,u); } return out; }
function chLegalFrom(s, r, c){ const p=s.board[r][c]; if(!p)return []; return chLegal(s,p.side).filter(m=>m.fr===r&&m.fc===c); }
function chEval(s){ let sc=0; for(let r=0;r<8;r++)for(let c=0;c<8;c++){ const p=s.board[r][c]; if(!p)continue; let v=CH_VAL[p.type];
  if(p.type==='P'||p.type==='N'){ v += (3.5-Math.abs(3.5-c)) + (3.5-Math.abs(3.5-r)); } sc += p.side==='W'?v:-v; } return sc; }
function chSearch(s, side, depth, alpha, beta, bud){ bud.n++;
  if(depth===0 || bud.n>bud.max){ const e=chEval(s); return side==='W'?e:-e; }
  const moves=chLegal(s, side);
  if(!moves.length) return chInCheck(s,side) ? -100000-depth : 0;
  moves.sort((a,b)=>{const ca=s.board[a.tr][a.tc]?CH_VAL[s.board[a.tr][a.tc].type]:0; const cb=s.board[b.tr][b.tc]?CH_VAL[s.board[b.tr][b.tc].type]:0; return cb-ca;});
  let best=-1e9;
  for(const m of moves){ const u=chApply(s,m); const sc=-chSearch(s,chOpp(side),depth-1,-beta,-alpha,bud); chUndoMove(s,u); if(sc>best)best=sc; if(best>alpha)alpha=best; if(alpha>=beta)break; }
  return best;
}
function chBestMove(s, side, depth){ const moves=chLegal(s, side); if(!moves.length)return null;
  const bud={n:0, max: depth<=1?3000 : depth===2?40000 : depth===3?200000 : 600000};
  moves.sort((a,b)=>{const ca=s.board[a.tr][a.tc]?CH_VAL[s.board[a.tr][a.tc].type]:0; const cb=s.board[b.tr][b.tc]?CH_VAL[s.board[b.tr][b.tc].type]:0; return cb-ca;});
  let best=[], bestSc=-1e9;
  for(const m of moves){ const u=chApply(s,m); const sc=-chSearch(s,chOpp(side),depth-1,-1e9,1e9,bud); chUndoMove(s,u);
    if(sc>bestSc+1e-6){ bestSc=sc; best=[m]; } else if(Math.abs(sc-bestSc)<=1e-6) best.push(m); }
  return best[Math.floor(Math.random()*best.length)];   // 동점은 랜덤 → 다양성
}
function startChess(el){
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">상대를 골라요 ♞</div>
    <div class="omok-levels">
      ${CHESS_LEVELS.map(l=>`<button data-k="${l.key}">vs 컴퓨터 · ${l.label}<small>${l.desc}</small></button>`).join('')}
      <button data-k="two">2인 대국<small>번갈아 두기</small></button>
    </div>
    <button class="btn ghost small ch-guide-btn" id="chGuideBtn">♟ 기물 이동 설명</button>
    </div>`;
  el.querySelectorAll('.omok-levels button').forEach(b=>b.onclick=()=>{
    if(b.dataset.k==='two') runChess(el,'two',null);
    else runChess(el,'cpu',CHESS_LEVELS.find(l=>l.key===b.dataset.k));
  });
  el.querySelector('#chGuideBtn').onclick=()=>openChessGuide();
}
// 프로모션(승격) 기물 선택 팝업 — 사람 차례에서만 호출
function showPromo(el, side, cb){
  const cls = side==='W' ? 'w' : 'b';
  const ov=document.createElement('div'); ov.className='ch-promo';
  ov.innerHTML=`<div class="ch-promo-card"><div class="ch-promo-title">승격할 기물 선택</div>
    <div class="ch-promo-row">${['Q','R','B','N'].map(t=>`<button data-t="${t}"><span class="ch-pc ${cls}">${CH_GLYPH[t]}</span></button>`).join('')}</div></div>`;
  ov.querySelectorAll('button').forEach(b=>b.onclick=()=>{ ov.remove(); cb(b.dataset.t); });
  el.appendChild(ov);
}
// 기물 이동 설명 탭
// 기물 설명 — 오버레이(팝업). 시작화면·게임 중 어디서든 열고 닫아도 밑 화면(게임) 유지.
function openChessGuide(){
  const rows=[
    ['K','킹 (King)','상하·좌우·대각선으로 한 칸씩. 절대 잡히면 안 되는 말 (특수: 캐슬링).'],
    ['Q','퀸 (Queen)','상하·좌우·대각선 어느 방향이든 원하는 만큼. 가장 강력한 말.'],
    ['R','룩 (Rook)','상하·좌우 직선으로 원하는 만큼 (캐슬링에 참여).'],
    ['B','비숍 (Bishop)','대각선으로 원하는 만큼. 시작한 칸 색만 다님.'],
    ['N','나이트 (Knight)','L자(한 방향 2칸 + 옆 1칸)로 이동. 다른 말을 뛰어넘음.'],
    ['P','폰 (Pawn)','앞으로 한 칸(첫 수는 두 칸까지). 잡을 때만 대각 앞 한 칸. 끝 줄에 닿으면 승격.'],
  ];
  const ov=document.createElement('div'); ov.className='ch-guide-ov';
  ov.innerHTML=`<div class="ch-guide-card">
    <div class="ch-guide-head"><b>♟ 기물 이동 설명</b><button class="ch-guide-x" aria-label="닫기">×</button></div>
    <div class="ch-guide-list">${rows.map(([t,name,desc])=>
      `<div class="ch-guide-row"><span class="ch-guide-glyph">${CH_GLYPH[t]}</span><div class="ch-guide-txt"><b>${name}</b><small>${desc}</small></div></div>`).join('')}</div>
    <div class="ch-guide-note"><b>특수 규칙</b> · 캐슬링: 킹과 룩을 한 번에 이동해 킹을 안전하게 · 앙파상: 두 칸 전진한 상대 폰을 지나치며 잡기 · 프로모션: 폰이 끝 줄에 닿으면 원하는 기물로 승격 · 상대 킹을 피할 수 없게 공격하면 <b>체크메이트(승리)</b>.</div>
  </div>`;
  const close=()=>ov.remove();
  ov.querySelector('.ch-guide-x').onclick=close;
  ov.addEventListener('click', e=>{ if(e.target===ov) close(); });
  document.body.appendChild(ov);
}
function runChess(el, mode, level){
  let s=chInit(), over=false, sel=null, targets=[], resultMsg='', recorded=false, busy=false;
  const history=[]; const human='W';
  const updateMsg=()=>{ const m=el.querySelector('#chMsg'); if(!m)return;
    if(over){ m.textContent=resultMsg; return; }
    const chk=chInCheck(s,s.turn);
    if(mode==='cpu') m.textContent = s.turn===human ? (chk?`⚠️ 체크! 내 차례 · ${level.label}`:`내 차례 (백) · ${level.label}`) : '컴퓨터 생각 중…';
    else m.textContent=(chk?'⚠️ 체크! ':'')+(s.turn==='W'?'백(아래)':'흑(위)')+' 차례';
  };
  const render=()=>{
    el.innerHTML=`<div class="mg chess">
      <div class="mg-msg" id="chMsg"></div>
      <div class="chess-board" id="chBoard"></div>
      <div class="omok-btns">
        <button class="btn ghost small" id="chUndo">한 수 무르기</button>
        <button class="btn ghost small" id="chNew">새 게임</button>
        <button class="btn ghost small" id="chMode">상대 변경</button>
        <button class="btn ghost small" id="chGuide">❓ 설명</button>
      </div></div>`;
    let html='';
    for(let r=0;r<8;r++)for(let c=0;c<8;c++){ const p=s.board[r][c];
      const dark=(r+c)%2===1, se=(sel&&sel[0]===r&&sel[1]===c)?' sel':'', tg=targets.some(t=>t[0]===r&&t[1]===c)?' tgt':'';
      const pc=p?`<span class="ch-pc ${p.side==='W'?'w':'b'}">${CH_GLYPH[p.type]}</span>`:'';
      html+=`<button class="ch-sq ${dark?'d':'l'}${se}${tg}" data-r="${r}" data-c="${c}">${pc}</button>`;
    }
    const bd=el.querySelector('#chBoard'); bd.innerHTML=html;
    bd.querySelectorAll('.ch-sq').forEach(b=>b.onclick=()=>onTap(+b.dataset.r,+b.dataset.c));
    const ub=el.querySelector('#chUndo'); ub.onclick=undo; ub.disabled=busy||history.length===0;
    el.querySelector('#chNew').onclick=()=>runChess(el,mode,level);
    el.querySelector('#chMode').onclick=()=>startChess(el);
    el.querySelector('#chGuide').onclick=()=>openChessGuide();
    updateMsg();
  };
  const finishIfOver=()=>{
    if(chLegal(s, s.turn).length) return false;
    over=true; const loser=s.turn, winner=chOpp(loser);
    if(chInCheck(s,loser)){
      if(mode==='cpu'){ const win=winner===human; resultMsg=`[${level.label}] `+(win?'체크메이트! 이겼어요 🎉':'체크메이트… 졌어요 😢'); if(!recorded){recorded=true; recordStat(level.key,{result:win?'win':'loss'});} }
      else resultMsg=(winner==='W'?'백':'흑')+' 체크메이트 승리! 🎉';
    } else {
      if(mode==='cpu'){ resultMsg=`[${level.label}] 스테일메이트 · 무승부 🤝`; if(!recorded){recorded=true; recordStat(level.key,{result:'draw'});} }
      else resultMsg='스테일메이트 · 무승부 🤝';
    }
    return true;
  };
  const afterMove=()=>{
    if(finishIfOver()){ render(); return; }
    render();
    if(mode==='cpu' && s.turn!==human){ busy=true; setTimeout(()=>{
      if(!el.querySelector('.chess')) return;
      const m=chBestMove(s, s.turn, level.ai); if(m){ const u=chApply(s,m); history.push(u); sfxPlace('piece', !!(u.cap || u.epPawn)); }
      busy=false; finishIfOver(); render();
    }, 300); }
  };
  const undo=()=>{ if(busy||!history.length)return;
    if(mode==='cpu'){ chUndoMove(s, history.pop()); if(s.turn!==human && history.length) chUndoMove(s, history.pop()); }
    else chUndoMove(s, history.pop());
    over=false; sel=null; targets=[]; render();
  };
  const doMove=(mv)=>{ const u=chApply(s,mv); history.push(u); sfxPlace('piece', !!(u.cap || u.epPawn)); sel=null; targets=[]; afterMove(); };
  const onTap=(r,c)=>{ if(over||busy)return; if(mode==='cpu'&&s.turn!==human)return;
    if(sel && targets.some(t=>t[0]===r&&t[1]===c)){
      const cands=chLegalFrom(s, sel[0], sel[1]).filter(m=>m.tr===r&&m.tc===c);
      const promoCands=cands.filter(m=>m.promo);
      if(promoCands.length){ showPromo(el, s.turn, pt=>doMove(promoCands.find(m=>m.promo===pt)||promoCands[0])); return; }
      doMove(cands[0]); return;
    }
    const p=s.board[r][c];
    if(p&&p.side===s.turn){ sel=[r,c]; targets=chLegalFrom(s,r,c).map(m=>[m.tr,m.tc]); render(); }
    else { sel=null; targets=[]; render(); }
  };
  render();
}

// ── 프로필 ────────────────────────────────────────────
function renderProfile() {
  const u = getCurrentUser(); if (!u) { showReg(); return; }
  document.getElementById('profName').value = u.name;
  setAvatar('profAvatarImg', 'profAvatarFallback', u);
  document.getElementById('syncHint').textContent = getToken() ? '동기화 켜짐' : '동기화하려면 비밀번호 설정';
  const sb = document.getElementById('profSfx');
  if (sb) sb.textContent = sfxEnabled() ? '🔊 효과음 켜짐' : '🔇 효과음 꺼짐';
  renderRecords(u);
}

// ── 프로필: 이름별 누적 기록 ──────────────────────────
function renderRecords(u) {
  u = u || getCurrentUser();
  const nameEl = document.getElementById('recName'); if (nameEl) nameEl.textContent = u ? `· ${u.name}` : '';
  const box = document.getElementById('profRecords'); if (!box) return;
  box.innerHTML = GAMES.map(g => {
    const s = getStat(g.id, u);
    return `<div class="record-row"><span class="rec-game">${g.emoji} ${escapeHtml(g.name)}</span><span class="rec-stat">${g.fmtStat(s)}</span></div>`;
  }).join('');
}

// ── 사용자 등록/선택 오버레이 ─────────────────────────
let regPhotoData = '';
function showReg() {
  regPhotoData = '';
  const ov = document.getElementById('regOverlay');
  const ex = document.getElementById('regExisting');
  const divider = document.getElementById('regDivider');
  document.getElementById('regName').value = '';
  setAvatar('regAvatarImg', 'regAvatarFallback', null);
  if (state.users.length) {
    // 기존 사용자 카드 + 새 등록 폼을 처음부터 함께 노출
    document.getElementById('regTitle').textContent = '누구로 할까요?';
    document.getElementById('regSub').textContent = '기존 사용자를 고르거나 새로 등록하세요.';
    ex.classList.remove('hidden');
    ex.innerHTML = state.users.map(u => `<button class="reg-user" data-id="${u.id}">${avatarInner(u)}<span>${escapeHtml(u.name)}</span></button>`).join('');
    ex.querySelectorAll('.reg-user').forEach(b => b.onclick = () => { setCurrentUser(b.dataset.id); ov.classList.add('hidden'); showView('hub'); });
    divider.classList.remove('hidden');
  } else {
    document.getElementById('regTitle').textContent = '사용자 등록';
    document.getElementById('regSub').textContent = '이름을 입력하면 그 이름으로 게임을 즐길 수 있어요.';
    ex.classList.add('hidden'); ex.innerHTML = '';
    divider.classList.add('hidden');
  }
  ov.classList.remove('hidden');
  navSync();   // 사용자 전환으로 열린 거면 뒤로가기로 닫을 수 있게
}

// ── 부트 ──────────────────────────────────────────────
async function bootstrap() {
  const verEl = document.getElementById('ver'); if (verEl) verEl.textContent = BUILD;
  // 저장소가 비워지지 않도록 영구 저장 요청(지원 브라우저)
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}

  document.querySelectorAll('.tab-btn').forEach(b => b.onclick = () => showView(b.dataset.view));
  document.getElementById('gameBack').onclick = () => showView('hub');
  navInit();   // 기기 뒤로가기 — 화면을 만지기 전에 걸어 둔다

  // 배경음악 토글
  const bgmBtn = document.getElementById('bgmBtn');
  if (bgmBtn) bgmBtn.onclick = bgmToggle;
  bgmSyncBtn();

  // 프로필
  document.getElementById('profSave').onclick = () => {
    const u = getCurrentUser(); if (!u) return;
    const name = document.getElementById('profName').value.trim();
    if (!name) { alert('이름을 입력하세요.'); return; }
    u.name = name; save(); renderProfile(); setSync(getToken() ? '동기화 중…' : '저장됨');
  };
  document.getElementById('profPhoto').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const u = getCurrentUser(); u.photo = await resizePhoto(f); save(); setAvatar('profAvatarImg', 'profAvatarFallback', u); } catch {}
    e.target.value = '';
  };
  document.getElementById('profSwitch').onclick = showReg;
  document.getElementById('profDelete').onclick = () => {
    const u = getCurrentUser(); if (!u) return;
    const pw = prompt(`'${u.name}' 사용자를 삭제하려면 비밀번호를 입력하세요.`);
    if (pw === null) return;
    if (pw !== DELETE_PW) { alert('비밀번호가 올바르지 않습니다.'); return; }
    if (!confirm(`'${u.name}'와(과) 모든 기록이 삭제됩니다. 계속할까요?`)) return;
    deleteUser(u.id);
    showReg();   // 삭제 후 남은 사용자 선택/새 등록 화면으로
  };
  // 효과음 전역 토글 — 탭이 곧 사용자 제스처라 이 안에서 미리듣기까지 된다
  const sfxBtn = document.getElementById('profSfx');
  if (sfxBtn) sfxBtn.onclick = () => { sfxSet(!sfxEnabled()); renderProfile(); if (sfxEnabled()) sfxPlace('stone'); };
  document.getElementById('profToken').onclick = () => {
    const cur = getToken();
    const v = prompt('동기화 비밀번호 (여러 기기에서 같은 값 사용, 비우면 끄기):', cur);
    if (v === null) return;
    if (v.trim()) localStorage.setItem(TOKEN_KEY, v.trim()); else localStorage.removeItem(TOKEN_KEY);
    renderProfile(); pushToServer();
  };

  // 등록 오버레이
  document.getElementById('regPhoto').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { regPhotoData = await resizePhoto(f); document.getElementById('regAvatarImg').src = regPhotoData; document.getElementById('regAvatarImg').style.display = ''; document.getElementById('regAvatarFallback').style.display = 'none'; } catch {}
    e.target.value = '';
  };
  document.getElementById('regCreate').onclick = () => {
    const name = document.getElementById('regName').value.trim();
    if (!name) { alert('이름을 입력하세요.'); return; }
    // 같은 이름이 이미 있으면 새로 만들지 않고 그 사용자로 들어감(중복 방지)
    const existing = state.users.find(u => normName(u.name) === normName(name));
    if (existing) {
      if (!existing.photo && regPhotoData) { existing.photo = regPhotoData; save(); }
      setCurrentUser(existing.id);
      document.getElementById('regOverlay').classList.add('hidden');
      showView('hub');
      return;
    }
    const u = { id: uid(), name, photo: regPhotoData || '', created_at: new Date().toISOString() };
    state.users.push(u); setCurrentUser(u.id); save();
    document.getElementById('regOverlay').classList.add('hidden');
    showView('hub');
  };

  // 포그라운드 복귀 시 자동 재동기화 (다른 기기 기록 반영) + 배경음악 일시정지/재개
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (bgm.ctx) bgm.ctx.suspend().catch(() => {}); return; }
    resyncFromServer();
    if (currentView === 'game' && bgm.key) bgm.ctx.resume().catch(() => {});
  });
  window.addEventListener('focus', resyncFromServer);

  setSync('불러오는 중…');
  await loadInitial();
  if (!getCurrentUser()) showReg();
  renderHub();
}

// ── 미니게임: 프로야구 → assets/kbo.js (startKbo) ──────────────
// ══════════════════════════ 🎯 양궁 ══════════════════════════
function startArchery(el){
  const SW=300, SH=300, cx=150, cy=150, R=132;
  const OPP=[
    {n:'일본',f:'🇯🇵',player:'나카무라',city:'도쿄',age:32,team:'국가대표'},
    {n:'스페인',f:'🇪🇸',player:'토레스',city:'바르셀로나',age:28,team:'국가대표'},
    {n:'호주',f:'🇦🇺',player:'피어런',city:'멜버른',age:29,team:'국가대표'},
    {n:'프랑스',f:'🇫🇷',player:'뚜레',city:'마르세유',age:35,team:'국가대표'},
    {n:'우크라이나',f:'🇺🇦',player:'세브첸코',city:'키이우',age:21,team:'국가대표'},
    {n:'핀란드',f:'🇫🇮',player:'소피아',city:'헬싱키',age:48,team:'국가대표'},
    {n:'러시아',f:'🇷🇺',player:'알렉세이',city:'블라디보스톡',age:19,team:'국가대표'},
    {n:'중국',f:'🇨🇳',player:'자오즈밍',city:'상하이',age:29,team:'국가대표'},
    {n:'이탈리아',f:'🇮🇹',player:'크리스토퍼',city:'쏘렌토',age:31,team:'국가대표'},
    {n:'미국',f:'🇺🇸',player:'제임스',city:'애틀란타',age:22,team:'국가대표'},
  ];
  const ME={ '준영':{city:'마산',age:44,team:'국가대표'},
             '승호':{city:'청주',age:12,team:'청소년대표'},
             '승아':{city:'이천',age:7,team:'어린이대표'} };
  const u=getCurrentUser(); let uname=(u&&u.name)?u.name:'선수';
  for(const g of Object.keys(ME)){ if(uname.endsWith(g)){ uname=g; break; } }   // 성 제거 → 준영/승호/승아
  const me = ME[uname] || {city:'서울', age:'-', team:'국가대표'};

  // phase: aim(조준) → shot(쏘는 장면) → show(과녁 결과) → aim … 5발 뒤 cpu → result
  const G={ level:1, arrow:0, userScores:[], userMarks:[], cpuScores:[], cpuMarks:[],
            phase:'aim', reticle:{x:cx,y:cy}, over:false, msg:'', raf:null, cpuTimer:null,
            joy:{x:0,y:0}, key:{x:0,y:0}, drift:{x:0,y:0}, driftGoal:{x:0,y:0}, driftNext:0,
            aimStart:0, last:0, shot:null, ctx:null, cv:null, dpr:1 };

  const clampC = v => Math.max(8, Math.min(SW-8, v));
  const sum = a => a.reduce((x,y)=>x+y,0);
  const ease = p => p<0?0:p>1?1:(p<.5?2*p*p:1-Math.pow(-2*p+2,2)/2);
  const scoreAt = (x,y)=>{ const d=Math.hypot(x-cx,y-cy); if(d>R) return 0; return Math.max(0,10-Math.floor(d/(R/10))); };
  const alive = ()=> G.cv && document.body.contains(G.cv);
  const stopAnim = ()=>{ if(G.raf){ cancelAnimationFrame(G.raf); G.raf=null; } if(G.cpuTimer){ clearInterval(G.cpuTimer); G.cpuTimer=null; } };
  function gauss(){ const u1=Math.random()||1e-9, u2=Math.random(); return Math.sqrt(-2*Math.log(u1))*Math.cos(2*Math.PI*u2); }
  function cpuArrow(level){ let sd=R*(0.52-level*0.043); sd=Math.max(R*0.045,sd);
    const x=cx+gauss()*sd, y=cy+gauss()*sd; return { x, y, s:scoreAt(x,y) }; }

  // ── 과녁 가까이 보기(조준·결과 화면) ──
  const ringColor = s => s>=9?'#f6d21a' : s>=7?'#e23b3b' : s>=5?'#2b6fd6' : s>=3?'#151b26' : '#eef2f7';
  function drawHit(c,x,y,col,isUser){ c.save(); c.beginPath(); c.arc(x,y,4.3,0,7); c.fillStyle=col; c.fill();
    c.lineWidth=1.6; c.strokeStyle=isUser?'#fff':'#374151'; c.stroke(); c.restore(); }
  function drawReticle(c,x,y){ c.save(); c.strokeStyle='rgba(34,211,238,.95)'; c.lineWidth=2;
    c.beginPath(); c.arc(x,y,13,0,7); c.stroke(); c.beginPath(); c.arc(x,y,4,0,7); c.stroke();
    c.beginPath(); c.moveTo(x-18,y); c.lineTo(x-6,y); c.moveTo(x+6,y); c.lineTo(x+18,y);
    c.moveTo(x,y-18); c.lineTo(x,y-6); c.moveTo(x,y+6); c.lineTo(x,y+18); c.stroke();
    c.fillStyle='rgba(34,211,238,.95)'; c.beginPath(); c.arc(x,y,1.6,0,7); c.fill(); c.restore(); }
  function beginFrame(){ const c=G.ctx; c.setTransform(G.dpr,0,0,G.dpr,0,0); return c; }
  function drawFace(c){
    c.fillStyle='#0f1630'; c.fillRect(0,0,SW,SH);
    for(let s=1;s<=10;s++){ const rad=(11-s)/10*R; c.beginPath(); c.arc(cx,cy,rad,0,7); c.fillStyle=ringColor(s); c.fill(); }
    for(let s=1;s<=10;s++){ const rad=(11-s)/10*R; c.beginPath(); c.arc(cx,cy,rad,0,7);
      c.lineWidth=1; c.strokeStyle=(s>=3&&s<=4)?'rgba(255,255,255,.45)':'rgba(0,0,0,.28)'; c.stroke(); }
    c.strokeStyle='rgba(0,0,0,.55)'; c.lineWidth=1;                       // 중앙 X
    c.beginPath(); c.moveTo(cx-5,cy); c.lineTo(cx+5,cy); c.moveTo(cx,cy-5); c.lineTo(cx,cy+5); c.stroke();
    for(const m of G.cpuMarks) drawHit(c,clampC(m.x),clampC(m.y),'#c7ccd6',false);
    for(const m of G.userMarks) drawHit(c,m.x,m.y,'#16a34a',true);
  }
  function drawAimView(){ if(!G.ctx) return; const c=beginFrame(); drawFace(c);
    if(G.phase==='aim') drawReticle(c,G.reticle.x,G.reticle.y); }

  // ── 쏘는 장면: 선수 왼쪽 뒤(어깨 너머)에서 본 모습. 사진(준비→조준→발사 후) 한 칸의 좌표(555×555)를 그대로 쓰고 PK 배로 줄여 그림 ──
  const PK=SW/555;
  const TPX=476, TPY=305, TPR=40;                  // 과녁(사진 좌표)
  const TX=TPX*PK, TY=TPY*PK, TR=TPR*PK;           // 과녁(화면 좌표)
  const mix=(a,b,k)=>a+(b-a)*k;
  const mixCol=(a,b,k)=>{ const h=s=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16)), A=h(a), B=h(b);
    return `rgb(${A.map((v,i)=>Math.round(mix(v,B[i],k))).join(',')})`; };
  const mixHex=(a,b,k)=>'#'+[1,3,5].map(i=>Math.round(mix(parseInt(a.slice(i,i+2),16),parseInt(b.slice(i,i+2),16),k)).toString(16).padStart(2,'0')).join('');
  const ptsMix=(a,b,k)=>a.map((p,i)=>[mix(p[0],b[i][0],k),mix(p[1],b[i][1],k)]);
  const poseMix=(S,p)=>p<=1?ptsMix(S[0],S[1],Math.max(0,p)):ptsMix(S[1],S[2],Math.min(1,p-1));   // p: 0 준비 · 1 조준 · 2 발사 후
  function smooth(c,pts,closed){                   // 점들을 지나는 부드러운 곡선(현재 경로에 추가)
    const n=pts.length, at=i=>closed?pts[(i+n)%n]:pts[Math.max(0,Math.min(n-1,i))];
    c.moveTo(pts[0][0],pts[0][1]);
    for(let i=0;i<(closed?n:n-1);i++){ const a=at(i-1),b=at(i),d=at(i+1),e=at(i+2);
      c.bezierCurveTo(b[0]+(d[0]-a[0])/6,b[1]+(d[1]-a[1])/6,d[0]-(e[0]-b[0])/6,d[1]-(e[1]-b[1])/6,d[0],d[1]); }
    if(closed) c.closePath(); }
  const blob=(c,pts,fill)=>{ c.beginPath(); smooth(c,pts,true); c.fillStyle=fill; c.fill(); };
  const line=(c,pts,col,w)=>{ c.beginPath(); smooth(c,pts,false); c.strokeStyle=col; c.lineWidth=w; c.stroke(); };
  const poly=(c,pts,fill)=>{ c.beginPath(); pts.forEach((p,i)=>i?c.lineTo(p[0],p[1]):c.moveTo(p[0],p[1])); c.closePath(); c.fillStyle=fill; c.fill(); };

  // 배경(숲·파란 벽·잔디)은 작게 그렸다 늘려 초점이 나간 듯 흐리게 — 한 번만 만들어 둠
  let fieldBg=null;
  function makeField(){
    const D=6, off=document.createElement('canvas'); off.width=Math.ceil(640/D); off.height=576/D;
    const c=off.getContext('2d'); c.scale(1/D,1/D);
    let s=20261217; const rnd=()=>(s=(s*16807)%2147483647)/2147483647;
    const sky=c.createLinearGradient(0,0,0,60); sky.addColorStop(0,'#8fb4e0'); sky.addColorStop(1,'#b9cfe4'); c.fillStyle=sky; c.fillRect(0,0,640,80);
    const gr=['#6f7f55','#5d7048','#4a5f3d','#3b5134','#2d422b','#24382a'];
    c.fillStyle='#2d422b'; c.fillRect(0,88,640,92);
    for(let l=0;l<6;l++) for(let i=0;i<34;i++){ c.fillStyle=gr[Math.min(5,Math.max(0,l+(rnd()<.35?-1:0)))];
      c.beginPath(); c.arc(rnd()*660-10,24+l*28+rnd()*26+(l?0:14*Math.sin(i)),16+rnd()*18,0,7); c.fill(); }
    for(let i=0;i<60;i++){ c.fillStyle='rgba(170,180,120,.22)'; c.beginPath(); c.arc(rnd()*640,20+rnd()*110,5+rnd()*9,0,7); c.fill(); }
    const wall=c.createLinearGradient(0,176,0,380); wall.addColorStop(0,'#2a63b4'); wall.addColorStop(.5,'#1f56a6'); wall.addColorStop(1,'#1a4788');
    c.fillStyle=wall; c.fillRect(0,176,640,206); c.fillStyle='rgba(140,180,235,.5)'; c.fillRect(0,175,640,4);
    c.fillStyle='rgba(16,48,110,.35)'; c.fillRect(335,275,305,105); c.fillStyle='rgba(90,140,215,.22)'; poly(c,[[0,178],[70,178],[150,380],[0,380]],'rgba(90,140,215,.18)');
    const g=c.createLinearGradient(0,378,0,560); g.addColorStop(0,'#a9b565'); g.addColorStop(.35,'#b3bb72'); g.addColorStop(1,'#9fae60');
    c.fillStyle=g; c.fillRect(0,379,640,200);
    c.fillStyle='rgba(80,110,50,.35)'; c.fillRect(0,379,640,7);
    for(let y=400;y<560;y+=34){ c.fillStyle='rgba(255,255,220,.10)'; c.fillRect(0,y,640,15); }
    c.fillStyle='rgba(130,150,135,.6)'; c.fillRect(260,492,380,24);
    c.fillStyle='#2f6cc0'; c.fillRect(421,478,34,42); c.fillStyle='#8fb3e6'; c.fillRect(430,490,16,16);
    c.fillStyle='#d8c9b6'; c.beginPath(); c.moveTo(0,526); c.lineTo(110,515); c.lineTo(210,580); c.lineTo(0,580); c.fill();
    c.strokeStyle='#6d4a3c'; c.lineWidth=7; c.beginPath(); c.moveTo(52,340); c.lineTo(44,384); c.moveTo(84,340); c.lineTo(92,384); c.stroke();   // 옆 사로 과녁
    c.fillStyle='#d5d3cd'; c.fillRect(44,300,50,46); c.fillStyle='#b9a68b'; c.beginPath(); c.arc(69,323,11,0,7); c.fill();
    let cur=off; for(let k=0;k<4;k++){ const n=document.createElement('canvas'); n.width=cur.width*2; n.height=cur.height*2;
      const q=n.getContext('2d'); q.imageSmoothingEnabled=true; q.imageSmoothingQuality='high'; q.drawImage(cur,0,0,n.width,n.height); cur=n; }
    fieldBg=cur; }
  function drawField(c){ if(!fieldBg) makeField();
    c.drawImage(fieldBg,0,0,642,576);
    c.strokeStyle='#5b4236'; c.lineWidth=7; c.beginPath(); c.moveTo(TPX-28,350); c.lineTo(TPX-33,396); c.moveTo(TPX+28,350); c.lineTo(TPX+33,396); c.stroke();
    c.fillStyle='rgba(50,70,30,.28)'; c.beginPath(); c.ellipse(TPX,397,52,5,0,0,7); c.fill();
    c.fillStyle='#e9e6f2'; c.fillRect(TPX-49,257,98,96); c.fillStyle='#f7f5fb'; c.fillRect(TPX-46,260,92,90);
    for(let s=1;s<=10;s++){ c.beginPath(); c.arc(TPX,TPY,(11-s)/10*TPR,0,7); c.fillStyle=s<3?'#f4f4fa':s<5?'#2b3350':ringColor(s); c.fill(); }
  }
  function drawArrowShaft(c,x1,y1,x2,y2,w){      // (x1,y1)=꼬리 → (x2,y2)=촉
    c.save(); c.lineCap='round';
    c.strokeStyle='#20242f'; c.lineWidth=w; c.beginPath(); c.moveTo(x1,y1); c.lineTo(x2,y2); c.stroke();
    const dx=x2-x1, dy=y2-y1, d=Math.hypot(dx,dy)||1, ux=dx/d, uy=dy/d;
    c.strokeStyle='#c8e62a'; c.lineWidth=w*2.6;                            // 연두 깃
    c.beginPath(); c.moveTo(x1+ux*w*2,y1+uy*w*2); c.lineTo(x1+ux*Math.min(d*.2,9*w),y1+uy*Math.min(d*.2,9*w)); c.stroke();
    c.fillStyle='#cbd5e1'; c.beginPath(); c.arc(x2,y2,w*0.8,0,7); c.fill();  // 촉
    c.restore();
  }

  // ── 팔: 관절(어깨·팔꿈치·손목)과 마디별 굵기 [x,y,r]을 지나는 매끈한 곡선 살 ──
  function fillCaps(c,pts){                        // 굵기가 다른 둥근 원뿔들을 이어 칠함
    for(const P of pts){ c.beginPath(); c.arc(P.x,P.y,P.r,0,7); c.fill(); }
    for(let i=0;i<pts.length-1;i++){ const A=pts[i], B=pts[i+1], d=Math.hypot(B.x-A.x,B.y-A.y);
      if(d<=Math.abs(A.r-B.r)+0.01) continue;
      const th=Math.atan2(B.y-A.y,B.x-A.x), ph=Math.acos((A.r-B.r)/d);
      c.beginPath();
      c.moveTo(A.x+A.r*Math.cos(th+ph),A.y+A.r*Math.sin(th+ph)); c.lineTo(B.x+B.r*Math.cos(th+ph),B.y+B.r*Math.sin(th+ph));
      c.lineTo(B.x+B.r*Math.cos(th-ph),B.y+B.r*Math.sin(th-ph)); c.lineTo(A.x+A.r*Math.cos(th-ph),A.y+A.r*Math.sin(th-ph));
      c.closePath(); c.fill(); }
  }
  const crv=(a,b,d,e,t)=>0.5*((2*b)+(d-a)*t+(2*a-5*b+4*d-e)*t*t+(3*b-a-3*d+e)*t*t*t);
  function sampleLimb(keys,per){ const out=[], n=keys.length, at=i=>keys[Math.max(0,Math.min(n-1,i))];
    for(let i=0;i<n-1;i++) for(let k=0;k<per;k++){ const t=k/per, a=at(i-1),b=at(i),d=at(i+1),e=at(i+2);
      out.push({x:crv(a[0],b[0],d[0],e[0],t),y:crv(a[1],b[1],d[1],e[1],t),r:crv(a[2],b[2],d[2],e[2],t)}); }
    const z=keys[n-1]; out.push({x:z[0],y:z[1],r:z[2]}); return out; }
  const CLOTH=['#b4bbd8','#fdfdff'];
  function volume(c,pts,col,edge,edgeFrom,root){        // 테두리 → 그늘에서 밝은 쪽으로 겹겹이(햇빛은 왼쪽 위)
    if(edge){ c.fillStyle=edge; fillCaps(c,pts.slice(edgeFrom||0).map(p=>({x:p.x,y:p.y,r:p.r+1}))); }
    const N=7; for(let i=0;i<N;i++){ const k=i/(N-1); const base=[col[0],col[1],Math.pow(k,.6)];
      const L=pts.map(p=>({x:p.x-p.r*.20*k,y:p.y-p.r*.30*k,r:p.r*(1-.55*k)}));
      if(!root){ c.fillStyle=mixCol(...base); fillCaps(c,L); continue; }
      for(let j=0;j<L.length-1;j++){ const f=Math.max(0,Math.min(1,(j-2)/9));   // 어깨 쪽은 몸판 색으로 스며들게(공처럼 보이지 않게)
        c.fillStyle=mixCol(mixHex('#f3f4fc',col[0],f),mixHex('#f3f4fc',col[1],f),base[2]); fillCaps(c,[L[j],L[j+1]]); } } }
  // 당기는 팔 자세들: 0 준비(시위 아래를 잡음) 1 올리는 중 2 시위에 걺 3 당기는 중 4 조준(턱 밑) 5 놓는 순간 6 발사 후
  // 마디: 어깨, 위팔, 팔꿈치, 아래팔, 손목
  const ARM=[
    [[205,296,42],[236,338,30],[264,382,27],[290,398,20],[312,406,13]],
    [[198,292,42],[228,312,31],[254,334,27],[276,322,20],[296,310,13]],
    [[182,290,44],[212,276,33],[234,262,27],[260,256,20],[284,249,13]],
    [[164,294,47],[176,272,38],[176,250,32],[208,243,23],[243,243,14]],
    [[146,304,49],[128,274,42],[124,247,36],[166,238,25],[207,242,14]],
    [[140,306,46],[100,296,36],[74,288,32],[94,264,23],[122,252,14]],
    [[142,312,43],[90,334,31],[44,351,29],[35,318,23],[43,287,15]],
  ];
  // 손(사진 좌표를 손목 기준으로 바꿔 씀): p 손등·손바닥 윤곽 10점, d 손가락 [넷째(새끼)·셋째·둘째·첫째·엄지] — 각 4마디 [x,y,굵기]
  const handOf=(w,p,d)=>({p:p.map(q=>[q[0]-w[0],q[1]-w[1]]),d:d.map(f=>f.map(q=>[q[0]-w[0],q[1]-w[1],q[2]]))});
  const GRIP=handOf([312,406],[[306,394],[314,392],[324,394],[333,401],[337,411],[337,421],[331,428],[320,430],[309,426],[304,416]],
    [[[314,415,6],[317,426,5.4],[315,435,4.6],[311,441,3.6]],[[320,412,6.4],[326,424,5.8],[326,434,4.9],[321,441,3.8]],[[326,408,6.4],[333,420,5.8],[334,431,4.9],[329,438,3.8]],[[330,404,6],[338,415,5.4],[339,425,4.7],[335,432,3.7]],[[311,418,6.5],[306,427,5.6],[306,434,5],[310,439,4]]]);
  const HOOK=handOf([207,242],[[206,229],[215,227],[225,227],[232,232],[235,242],[235,253],[232,262],[224,265],[213,259],[206,256]],
    [[[224,258,6.3],[236,263,5.2],[243,267,4.4],[240,272,3.4]],[[227,251,6.3],[243,254,5.2],[251,260,4.5],[247,266,3.5]],[[227,242,6.4],[244,242,5.4],[254,248,4.7],[251,254,3.6]],[[224,233,6.2],[239,230,5.2],[249,234,4.5],[249,240,3.4]],[[211,255,6.8],[217,264,5.8],[226,270,4.9],[235,272,3.7]]]);
  const OPEN=handOf([43,287],[[29,283],[33,271],[40,257],[44,244],[54,240],[65,246],[72,258],[74,269],[62,287],[55,297]],
    [[[64,262,6.5],[70,257,5],[75,255,4.2],[79,254,3.2]],[[65,257,7.5],[73,247,5.6],[84,240,5.1],[95,238,3.7]],[[59,251,8],[66,238,6],[76,229,5.4],[88,222,3.5]],[[51,249,8.5],[55,234,6.8],[63,223,5.9],[74,214,3.4]],[[53,281,12],[69,276,8],[83,273,5.4],[98,271,3.9]]]);
  const handMix=(A,B,k)=>({p:ptsMix(A.p,B.p,k),d:A.d.map((f,i)=>f.map((q,j)=>q.map((v,n)=>mix(v,B.d[i][j][n],k))))});
  const HANDS=[GRIP,HOOK,HOOK,HOOK,HOOK,handMix(HOOK,OPEN,.55),OPEN];
  function armAt(u){                               // 자세 번호 u(소수)의 팔·손 — 자세 사이를 곡선으로 이어 관절이 호를 그림
    const i=Math.min(5,Math.floor(u)), t=u-i, at=(L,j)=>L[Math.max(0,Math.min(6,j))];
    const keys=ARM[0].map((_,j)=>[0,1,2].map(q=>crv(at(ARM,i-1)[j][q],at(ARM,i)[j][q],at(ARM,i+1)[j][q],at(ARM,i+2)[j][q],t)));
    return { keys, hand:handMix(HANDS[i],HANDS[i+1],t*t*(3-2*t)) }; }
  const SK={edge:'#b5775a',base:'#f0c2a2',lo:'#dfa283',hi:'#fbdcc5',tip:'#eda88c',line:'rgba(150,85,62,.42)'};
  // 손가락 하나: 뿌리는 손등에 스며들고(윤곽선 없음), 끝으로 갈수록 가늘고 붉게. 마디엔 얕은 주름
  function drawDigit(c,f,ox,oy,crease){
    const s=sampleLimb(f.map(q=>[q[0]+ox,q[1]+oy,q[2]]),5), n=s.length, cut=s.slice(6);
    c.fillStyle=SK.edge; fillCaps(c,cut.map(q=>({x:q.x,y:q.y,r:q.r+.55})));
    c.fillStyle=SK.base; fillCaps(c,s);
    c.save(); c.beginPath(); for(const q of s){ c.moveTo(q.x+q.r,q.y); c.arc(q.x,q.y,q.r,0,7); } c.clip();
    for(let i=5;i<n;i++){ const k=Math.min(1,(i-4)/5), q=s[i];                                    // 아래쪽 그늘 → 본색 덧칠(부드러운 둥근 느낌)
      c.globalAlpha=.5*k; c.fillStyle=SK.lo; c.beginPath(); c.arc(q.x+q.r*.35,q.y+q.r*.55,q.r*.75,0,7); c.fill(); }
    c.globalAlpha=1; c.fillStyle=SK.base; fillCaps(c,s.slice(3).map(q=>({x:q.x-q.r*.22,y:q.y-q.r*.3,r:q.r*.78})));
    const e=s[n-1], g=c.createRadialGradient(e.x,e.y,0,e.x,e.y,e.r*2.6); g.addColorStop(0,'rgba(232,140,112,.6)'); g.addColorStop(1,'rgba(232,140,112,0)'); c.fillStyle=g; c.fillRect(e.x-14,e.y-14,28,28);
    c.restore();
    if(crease) for(const i of [5,10]){ const q=s[i], a=s[i-1], b=s[i+1], d=Math.hypot(b.x-a.x,b.y-a.y)||1, nx=-(b.y-a.y)/d, ny=(b.x-a.x)/d, tx=ny, ty=-nx;
      c.beginPath(); c.moveTo(q.x-nx*q.r*.6,q.y-ny*q.r*.6); c.quadraticCurveTo(q.x+tx*1.5,q.y+ty*1.5,q.x+nx*q.r*.3,q.y+ny*q.r*.3); c.strokeStyle=SK.line; c.lineWidth=.65; c.stroke(); } }
  function palmFill(c,P,x0,y0,x1,y1){              // 손등·손바닥: 한 덩어리 + 은은한 명암
    blob(c,P,SK.base); c.save(); c.clip();
    const glow=(x,y,R,a,b)=>{ const g=c.createRadialGradient(x,y,0,x,y,R); g.addColorStop(0,a); g.addColorStop(1,b); c.fillStyle=g; c.fillRect(x-R,y-R,R*2,R*2); };
    glow(x0,y0,24,'rgba(255,232,214,.85)','rgba(255,232,214,0)'); glow(x1,y1,17,'rgba(205,135,102,.45)','rgba(205,135,102,0)'); c.restore(); }   // 경계 없이 번지는 빛과 그늘
  function drawHand(c,W,h,strap,open){
    const X=W[0], Y=W[1], P=h.p.map(q=>[q[0]+X,q[1]+Y]), wd=Math.hypot(P[4][0]-X,P[4][1]-Y)||1, wr={x:X+(P[4][0]-X)/wd*7,y:Y+(P[4][1]-Y)/wd*7,r:W[2]-2.5};
    // 전체 실루엣 테두리 한 번 → 손가락끼리·손등이 한 몸으로 보임
    c.beginPath(); smooth(c,P,true); c.strokeStyle=SK.edge; c.lineWidth=1.6; c.stroke();
    drawDigit(c,h.d[0],X,Y,false);
    if(strap>0){ const m=h.d[2]; c.globalAlpha=strap; c.fillStyle='#262833'; c.beginPath(); c.ellipse(X+m[1][0]+1,Y+m[1][1]+5,7,11,.15,0,7); c.fill(); c.globalAlpha=1; }   // 손가락 탭(가죽)
    for(const i of [1,2,3]) drawDigit(c,h.d[i],X,Y,true);
    c.fillStyle=SK.base; c.beginPath(); c.arc(wr.x,wr.y,wr.r,0,7); c.fill();
    palmFill(c,P,P[2][0],P[2][1],P[7][0]-2,P[7][1]+3);
    // 손가락 사이 골: 손등 쪽으로 스며드는 짧은 선 / 손등 관절의 옅은 그늘
    for(const [a,b] of [[1,2],[2,3]]){ const p0=h.d[a][0], q0=h.d[b][0], p1=h.d[a][1], q1=h.d[b][1];
      const m0=[X+(p0[0]+q0[0])/2,Y+(p0[1]+q0[1])/2], m1=[X+(p1[0]+q1[0])/2,Y+(p1[1]+q1[1])/2];
      line(c,[[mix(m0[0],m1[0],.35),mix(m0[1],m1[1],.35)],[mix(m0[0],m1[0],.75),mix(m0[1],m1[1],.75)]],'rgba(170,100,75,.4)',1.1); }
    if(open>0){ c.globalAlpha=open;                // 펼친 손: 손바닥 오목한 그늘과 엄지 두덩
const hx=X+24, hy=Y-28, hg=c.createRadialGradient(hx,hy,1,hx,hy,13); hg.addColorStop(0,'rgba(195,120,92,.5)'); hg.addColorStop(1,'rgba(195,120,92,0)'); c.fillStyle=hg; c.fillRect(hx-13,hy-13,26,26);
      line(c,[[16,-40],[13,-27],[18,-15],[14,-5]].map(q=>[q[0]+X,q[1]+Y]),'rgba(170,100,75,.5)',1.1); c.globalAlpha=1; }
    drawDigit(c,h.d[4],X,Y,open>.5);
    if(open>0){ const q=h.d[4][3]; c.globalAlpha=open; c.fillStyle='#fbe3d6'; c.beginPath(); c.ellipse(X+q[0]+.6,Y+q[1]-1.4,2.6,1.6,-.1,0,7); c.fill(); c.globalAlpha=1; } }   // 엄지 손톱

  // ── 몸·옷 윤곽(자세 셋이 같은 점 순서) ──
  const BODY=[
    [[168,226],[140,258],[120,300],[118,350],[124,400],[138,430],[134,465],[127,512],[200,516],[276,522],[277,470],[270,425],[285,358],[279,322],[258,286],[240,262],[218,242],[196,228]],
    [[160,236],[128,262],[100,292],[102,330],[118,385],[133,442],[126,470],[119,516],[195,524],[267,540],[267,470],[264,425],[277,362],[264,322],[248,292],[236,272],[222,260],[200,246]],
    [[148,244],[122,270],[102,300],[106,350],[119,395],[133,442],[125,470],[118,516],[195,526],[265,540],[265,470],[262,425],[269,366],[255,326],[237,292],[222,274],[210,262],[190,248]]];
  const GUARD=[                                    // 가슴보호대: 위쪽 곡선 6점 · 앞 끈 2점 · 앞면 4점 · 아래 4점 · 등쪽 1점
    [[121,322],[142,352],[170,368],[200,371],[238,362],[257,345],[251,312],[254,298],[268,312],[280,332],[285,355],[278,405],[262,410],[230,420],[190,427],[139,426],[125,380]],
    [[103,333],[122,370],[155,390],[195,385],[224,365],[237,342],[232,300],[236,281],[256,318],[272,342],[277,368],[270,418],[243,427],[200,440],[163,446],[133,444],[117,395]],
    [[108,360],[130,381],[155,390],[195,388],[224,368],[235,343],[223,298],[226,281],[250,322],[266,345],[269,368],[266,416],[243,427],[205,440],[175,447],[133,445],[119,410]]];
  const FARARM=[[[250,300,25],[282,307,22],[308,305,18],[340,297,12]],[[244,292,25],[280,292,22],[312,291,18],[346,284,12]],[[232,294,26],[268,297,22],[302,295,18],[338,289,12]]];
  const BOWP=[[[358,290]],[[364,282]],[[356,288]]];      // 활 쥔 자리
  const HEADP=[[[12,-8]],[[0,0]],[[-8,0]]];
  const NREL=[38,2];                               // 손목→시위에 건 손가락
  const ARW=122;                                   // 화살 길이

  // u: 팔 자세(0~6), rt: 놓은 뒤 지난 ms(-1=아직), now: 숨쉬기용
  function drawArcher(c,u,rt,now){
    const rel=rt>=0, es=k=>{ k=Math.max(0,Math.min(1,k)); return k*k*(3-2*k); };
    const p=u<4?es((u-0.8)/2.6):1+es((u-4)/2);
    const br=Math.sin(now/520)*.7;                 // 숨
    const arm=armAt(u); for(const q of arm.keys) q[1]+=br*.6;
    const W=arm.keys[4], bow=poseMix(BOWP,p)[0], hd=poseMix(HEADP,p)[0]; hd[1]+=br*.5;
    c.lineCap='round'; c.lineJoin='round';
    // ── 활(회전 중심 = 쥔 손). 놓으면 앞으로 살짝 기울며 흔들리다 멈춤 ──
    const roll=rel?.07*(1-Math.exp(-rt/140))+.05*Math.sin(rt/95)*Math.exp(-rt/260):0;
    const gx=bow[0]+(rel?3*(1-Math.exp(-rt/80)):0), gy=bow[1]+br*.3, cs=Math.cos(roll), sn=Math.sin(roll);
    const toW=(x,y)=>[gx+x*cs-y*sn, gy+x*sn+y*cs];
    const pull=rel?0:es((u-2)/2), fx=-14*pull;
    const tipT=toW(-30+fx,-360), tipB=toW(-48+fx,360);
    const onStr=y=>mix(tipT[0],tipB[0],(y-tipT[1])/(tipB[1]-tipT[1]));
    const restY=gy-43, n0=[onStr(restY),restY];
    let nock=n0;                                   // 시위에 건 자리
    if(!rel && u>=2) nock=[mix(n0[0],W[0]+NREL[0],es((u-2)*2.5)),mix(n0[1],W[1]+NREL[1],es((u-2)*2.5))];
    else if(rel){ const a=[ARM[4][4][0]+NREL[0],ARM[4][4][1]+NREL[1]], k=Math.min(1,rt/40), vib=rt>40?9*Math.exp(-(rt-40)/90)*Math.sin((rt-40)/8):0;
      nock=[mix(a[0],n0[0],k)+vib,mix(a[1],n0[1],k)]; }

    // ── 활 팔(먼 쪽): 소매 → 암가드 → 손 ──
    const fk=poseMix3(FARARM,p).map(q=>[q[0],q[1]+br*.4,q[2]]), fs=sampleLimb(fk,5);
    volume(c,fs,CLOTH,'#7d86ad');
    line(c,[[fk[1][0]-14,fk[1][1]+15],[fk[1][0]-4,fk[1][1]+6],[fk[1][0]-8,fk[1][1]-6]],'rgba(110,120,165,.45)',2);
    line(c,[[fk[1][0]+2,fk[1][1]+17],[fk[1][0]+8,fk[1][1]+8],[fk[1][0]+5,fk[1][1]-2]],'rgba(110,120,165,.35)',1.6);
    { const ag=fs.slice(9,14); c.fillStyle='#23262f'; fillCaps(c,ag.map(q=>({x:q.x,y:q.y,r:q.r+1.2})));
      c.fillStyle='#8e93a0'; fillCaps(c,ag.slice(1,4).map(q=>({x:q.x,y:q.y+1,r:q.r*.72})));
      c.fillStyle='#b9bdc8'; fillCaps(c,ag.slice(1,4).map(q=>({x:q.x,y:q.y-q.r*.3,r:q.r*.34}))); }
    const FW=fk[3], hx=gx, hy=gy;
    { const G=[[-27,-11],[-20,-22],[-10,-27],[1,-24],[7,-13],[6,4],[-3,15],[-14,18],[-26,10]].map(q=>[q[0]+hx,q[1]+hy]);   // 손등 → 엄지 두덩이 손잡이를 감쌈
      c.fillStyle=SK.edge; fillCaps(c,[{x:FW[0],y:FW[1],r:11},{x:hx-14,y:hy-3,r:13}]); c.fillStyle=SK.base; fillCaps(c,[{x:FW[0],y:FW[1],r:10.4},{x:hx-14,y:hy-3,r:12.4}]);
      palmFill(c,G,hx-18,hy-24,hx-6,hy+18); c.strokeStyle=SK.edge; c.lineWidth=1; c.beginPath(); smooth(c,G.slice(1,8),false); c.stroke();
      line(c,[[hx-16,hy-13],[hx-8,hy-9],[hx-3,hy-1]],'rgba(170,100,75,.4)',1.2); }

    // ── 활 몸통 ──
    c.save(); c.translate(gx,gy); c.rotate(roll);
    const limbW=(pts,w)=>{ line(c,pts,'#0d1330',w+2); line(c,pts,'#27345f',w-3); line(c,pts.map(q=>[q[0]-w*.22,q[1]]),'rgba(150,170,225,.45)',1.6); };
    line(c,[[0,30],[-38,33],[-66,36]],'#0f1428',7); line(c,[[-60,35],[-66,36]],'#3b4670',9);        // 옆 안정기
    limbW([[-10,-190],[-11,-240],[-14+fx*.5,-300],[-30+fx,-360]],15);
    limbW([[-2,150],[-4,200],[-14+fx*.4,262],[-48+fx,360]],17);
    c.fillStyle='#eef0f8'; c.save(); c.translate(-4,192); c.rotate(.06); c.fillRect(-6,-13,12,26); c.restore(); c.fillRect(-17,-246,11,24);
    c.fillStyle='#39456e'; for(let i=0;i<3;i++) c.fillRect(-15,-242+i*7,7,3); for(let i=0;i<3;i++) c.fillRect(-8,183+i*7,8,3);
    const riser=[[-9,-188],[-11,-140],[-8,-112],[2,-84],[5,-56],[0,-26],[1,8],[2,46],[-1,90],[-2,150]], rw=[21,20,16,13,12,13,13,14,18,23];
    const rs=sampleLimb(riser.map((q,i)=>[q[0],q[1],rw[i]/2]),5);
    c.fillStyle='#0b1027'; fillCaps(c,rs.map(q=>({x:q.x,y:q.y,r:q.r+1.2}))); c.fillStyle='#22306a'; fillCaps(c,rs);
    c.fillStyle='#4a5fae'; fillCaps(c,rs.map(q=>({x:q.x-q.r*.35,y:q.y,r:q.r*.28})));
    c.fillStyle='#141a38'; c.fillRect(-20,-200,22,44); c.fillRect(-13,104,23,50);                 // 날개 끼우는 자리
    c.fillStyle='#f0a92a'; poly(c,[[2,-206],[8,-204],[11,-158],[5,-154]],'#f0a92a'); poly(c,[[8,104],[14,108],[13,144],[8,150]],'#f0a92a');
    c.fillStyle='#c9ccd8'; for(const [x,y] of [[-9,-188],[-9,-168],[-2,118],[-2,138]]){ c.beginPath(); c.arc(x,y,2.6,0,7); c.fill(); }
    c.fillStyle='#0f1428'; c.fillRect(4,-91,34,6); c.fillRect(27,-113,7,48); c.beginPath(); c.arc(30.5,-88,8,0,7); c.fill();   // 조준기
    c.strokeStyle='#8d97b8'; c.lineWidth=1.6; c.beginPath(); c.arc(30.5,-88,5,0,7); c.stroke(); c.fillStyle='#0f1428'; c.fillRect(38,-90,8,4);
    c.fillRect(-6,-128,16,4); c.beginPath(); c.arc(11,-126,5,0,7); c.fill(); c.fillRect(5,-34,21,4); c.fillRect(5,-54,15,4);
    line(c,[[3,34],[38,42],[78,58]],'#0f1428',8); line(c,[[4,32],[38,40],[76,55]],'rgba(130,145,200,.6)',1.6); c.fillStyle='#0f1428'; c.beginPath(); c.arc(79,58,5.5,0,7); c.fill();   // 앞 안정기
    c.restore();
    // 활 쥔 손가락(손잡이 앞으로 감김) + 손가락 끈
    { const op=rel?Math.min(1,rt/200)*2.5:0; c.save(); c.beginPath(); c.rect(hx+6.2,hy-40,60,90); c.clip();   // 손잡이 뒤에서 감아 나온 부분만 보임
            // 아래 손가락부터 겹쳐 쌓고 검지가 맨 위
      for(const [f,o] of [[[[2,13,4.6],[8,13,4.6],[10,17,4.1],[6,20,3.2]],1.2],[[[2,6,5],[10,5,5],[13,10,4.5],[9,14,3.5]],1],[[[2,-2,5.2],[11,-4,5.3],[15,2,4.8],[11,7,3.7]],.8],[[[1,-11,5],[9,-14,5.2],[15,-9,4.9],[14,-2,3.8]],.6]])
        drawDigit(c,f.map((q,i)=>[q[0]+op*o*i/3,q[1],q[2]]),hx,hy,true);
      c.restore();
      line(c,[[hx-8,hy-10],[hx+8,hy-9],[hx+13,hy+2]],'#20232e',3); }

    // ── 바지·허리띠 ──
    const bd=poseMix(BODY,p), wl=bd[7], wr=bd[9];
    const pg=c.createLinearGradient(wl[0],0,wr[0],0); pg.addColorStop(0,'#16245c'); pg.addColorStop(.5,'#26398a'); pg.addColorStop(1,'#1b2a6c');
    poly(c,[[wl[0]-6,wl[1]-8],[wr[0]-1,wr[1]-14],[wr[0]+3,600],[wl[0]-24,600]],pg);
    // ── 흰 상의 ──
    const sg=c.createLinearGradient(105,250,285,400); sg.addColorStop(0,'#ffffff'); sg.addColorStop(.5,'#f1f2fb'); sg.addColorStop(1,'#cdd2e9');
    c.beginPath(); smooth(c,bd,true); c.fillStyle=sg; c.fill(); c.strokeStyle='#8a92b8'; c.lineWidth=1.4; c.stroke();
    c.save(); c.clip();
    const ox=mix(0,-10,Math.min(1,p));
    blob(c,[[140+ox,425],[200+ox,442],[275,424],[268,446],[205+ox,456],[140+ox,446]],'rgba(120,130,175,.28)');         // 보호대 아래 그늘
    for(const l of [[[150,455],[178,470],[190,498]],[[262,440],[240,462],[232,496]],[[140,480],[168,492],[180,515]],[[214,450],[218,480],[210,512]]]) line(c,l.map(q=>[q[0]+ox,q[1]]),'rgba(120,130,175,.32)',4);
    blob(c,[[254,458],[270,448],[278,470],[262,474],[252,490],[248,476]].map(q=>[q[0]+ox*.5,q[1]+4]),'#27346c');            // 옷자락 남색 무늬
    blob(c,[[170,498],[186,478],[183,496],[164,512]].map(q=>[q[0]+ox,q[1]+4]),'#27346c');
    blob(c,[[238,520],[248,494],[252,500],[244,530]].map(q=>[q[0]+ox,q[1]]),'#27346c');
    c.restore();
    line(c,[[wl[0]-2,wl[1]+2],[(wl[0]+wr[0])/2,(wl[1]+wr[1])/2-2],[wr[0]-2,wr[1]]],'#10183c',9);
    c.fillStyle='#d9d3d0'; c.beginPath(); c.ellipse(wl[0]+30,wl[1]+9,11,9,.2,0,7); c.fill(); c.strokeStyle='#2a2f48'; c.lineWidth=4; c.stroke();
    // ── 가슴보호대: 회색 그물 + 가운데 남색 판 + 검은 테 ──
    const gd=poseMix(GUARD,p); c.save(); c.beginPath(); smooth(c,gd,true); c.fillStyle='#b9bbc2'; c.fill(); c.save(); c.clip();
    c.strokeStyle='rgba(90,95,110,.28)'; c.lineWidth=1; for(let i=-60;i<90;i++){ c.beginPath(); c.moveTo(100+i*5,270); c.lineTo(200+i*5,450); c.moveTo(300+i*5-60,270); c.lineTo(200+i*5-60,450); c.stroke(); }
    const ng=c.createLinearGradient(gd[2][0],0,gd[12][0],0); ng.addColorStop(0,'#1a2247'); ng.addColorStop(.35,'#2a3566'); ng.addColorStop(1,'#151a33');
    poly(c,[[gd[2][0]+2,gd[2][1]-25],[gd[5][0]+4,gd[5][1]-10],[gd[4][0]+16,gd[4][1]+20],[gd[12][0],gd[12][1]+12],[gd[14][0],gd[14][1]+14]],ng);
    line(c,[[gd[3][0]-12,gd[3][1]],[(gd[3][0]+gd[13][0])/2-10,(gd[3][1]+gd[13][1])/2],[gd[13][0]-10,gd[13][1]]],'rgba(130,145,200,.35)',1.6);
    c.restore(); line(c,gd.slice(0,9),'#171b2e',5); line(c,gd.slice(11,17),'#171b2e',2.6); line(c,gd.slice(8,12),'#6f7484',2); c.restore();

    // ── 시위·화살(가슴 앞) ──
    c.lineWidth=1.8; c.strokeStyle='#d9dded'; c.beginPath(); c.moveTo(tipT[0],tipT[1]); c.lineTo(nock[0],nock[1]);
    if(!rel&&u<1.2){ const k=1-es(u/1.2), y=W[1]+6; c.lineTo(mix(onStr(y),W[0]+8,k*.6),y); }        // 준비: 손이 시위 아래를 가볍게 잡음
    c.lineTo(tipB[0],tipB[1]); c.stroke();
    c.strokeStyle='rgba(30,34,55,.75)'; c.lineWidth=.8; c.stroke();
    if(!rel){ const rx=gx+2, ry=gy-50, d=Math.hypot(rx-nock[0],ry-nock[1]);
      drawArrowShaft(c,nock[0],nock[1],nock[0]+(rx-nock[0])/d*ARW,nock[1]+(ry-nock[1])/d*ARW,3); }

    // ── 목·얼굴·머리카락·모자 ──
    const sway=rel?Math.sin(rt/150)*5*Math.exp(-rt/450):0;
    c.save(); c.translate(hd[0],hd[1]);
    blob(c,[[176,215],[222,222],[219,242],[222,262],[196,252],[172,240]],'#d9a27e');
    blob(c,[[196,196],[240,190],[240,207],[237,216],[235,229],[226,238],[212,237],[200,228]],'#f3c8a8');
    line(c,[[204,231],[214,239],[226,239]],'rgba(160,95,65,.5)',2);
    blob(c,[[206,203],[213,200],[216,207],[211,216],[206,212]],'#dc9c7a');
    blob(c,[[132,200],[170,196],[212,198],[206,212],[196,226],[180,235],[160,236],[142,222]],'#2a1a18');
    c.restore();
    // 옷깃
    { const L=[[158,234],[176,231],[200,243],[228,268],[220,276],[198,261],[170,252],[154,250]], o=[mix(10,0,Math.min(1,p))-(p>1?8*(p-1):0),mix(-7,0,Math.min(1,p))];
      const cp=L.map(q=>[q[0]+o[0],q[1]+o[1]]); line(c,cp.slice(4).map(q=>[q[0],q[1]+3]),'#27346c',2.4); blob(c,cp,'#f7f8fe'); c.strokeStyle='#a3abcb'; c.lineWidth=1.2; c.stroke(); }
    c.save(); c.translate(hd[0],hd[1]);
    const tail=[[142,206],[122,222],[104,262],[94+sway*.6,300],[104+sway,326],[122+sway,338],[134+sway*.8,318],[146,276],[154,246],[150,218]];
    const hg=c.createLinearGradient(96,0,152,0); hg.addColorStop(0,'#5d3426'); hg.addColorStop(.5,'#3a211b'); hg.addColorStop(1,'#231413');
    blob(c,tail,hg);
    for(let i=0;i<4;i++) line(c,[[140+i*2,216],[118+i*8,256],[104+i*9+sway*.6,300],[108+i*6+sway,322]],i%2?'rgba(20,10,10,.4)':'rgba(170,100,70,.35)',1.8);
    line(c,[[138,205],[150,214]],'#15100f',7);
    // 벙거지 모자: 챙 → 몸통 → 남색 띠
    const brim=[[101,199],[112,188],[124,178],[180,168],[236,149],[256,151],[265,162],[260,176],[240,192],[200,205],[150,210],[112,208]];
    c.fillStyle='rgba(30,15,20,.35)'; c.beginPath(); c.ellipse(190,206,48,7,-.14,0,7); c.fill();
    const bg=c.createLinearGradient(110,170,150,215); bg.addColorStop(0,'#ffffff'); bg.addColorStop(.6,'#f4f5fc'); bg.addColorStop(1,'#ccd1e8');
    blob(c,brim,bg); c.strokeStyle='#8f97ba'; c.lineWidth=1.4; c.stroke();
    line(c,[[110,201],[150,204],[200,199],[238,186],[258,170]],'rgba(130,140,180,.4)',1.2);
    const crown=[[123,190],[119,160],[122,137],[148,113],[186,105],[214,113],[229,136],[238,160],[200,178],[160,190]];
    const cg=c.createLinearGradient(120,110,238,180); cg.addColorStop(0,'#f3f4fb'); cg.addColorStop(.4,'#ffffff'); cg.addColorStop(1,'#cfd4ea');
    blob(c,crown,cg); c.stroke();
    line(c,[[122,145],[150,141],[195,134],[226,138]],'rgba(130,140,180,.35)',1.3);
    line(c,[[196,112],[206,128],[212,150]],'rgba(130,140,180,.35)',3); line(c,[[178,110],[182,124]],'rgba(130,140,180,.3)',3);
    { const t=[[122,178],[150,181],[198,170],[237,149]], b=[[239,164],[200,187],[150,196],[125,192]];
      c.beginPath(); smooth(c,t,false); c.lineTo(b[0][0],b[0][1]); c.bezierCurveTo(226,176,212,183,200,187); c.bezierCurveTo(184,192,164,196,150,196); c.bezierCurveTo(140,196,132,195,125,192); c.closePath(); c.fillStyle='#1b2450'; c.fill();
      c.fillStyle='#dfe3f3'; c.save(); c.translate(188,182); c.rotate(-.25); c.fillRect(-5,-4,10,8); c.restore(); }
    c.restore();

    // ── 당기는 팔(카메라 쪽): 긴 소매 → 반소매 단 → 손 ──
    const as=sampleLimb(arm.keys,6), K=arm.keys;
    const upL=Math.hypot(K[2][0]-K[0][0],K[2][1]-K[0][1]), hem=Math.max(0,Math.min(1,(upL-62)/30));   // 위팔이 카메라로 향하면 소매 단이 안 보임
    for(let i=4;i<9;i++) as[i].r+=2.6*hem;                                                          // 반소매는 팔보다 살짝 넉넉
    c.save(); c.beginPath(); smooth(c,bd,true); c.clip(); c.fillStyle='rgba(95,105,155,.13)';      // 몸에 드리운 그늘
    fillCaps(c,as.slice(7).map(q=>({x:q.x+5,y:q.y+9,r:q.r}))); fillCaps(c,as.slice(7).map(q=>({x:q.x+3,y:q.y+5,r:q.r}))); c.restore();
    volume(c,as,CLOTH,'#7d86ad',8,true);
    { const a=Math.min(1,p)*(1-hem), x=K[0][0]-146, y=K[0][1]-304; c.globalAlpha=a;                   // 팔을 들었을 때 겨드랑이 쪽 소매 주름
      line(c,[[103+x,328+y],[130+x,341+y],[158+x,336+y],[174+x,314+y]],'rgba(120,130,178,.45)',2);
      line(c,[[150+x,286+y],[168+x,306+y],[196+x,318+y]],'rgba(120,130,178,.35)',2.4); line(c,[[150+x,352+y],[172+x,356+y],[196+x,346+y]],'rgba(120,130,178,.25)',3); c.globalAlpha=1; }
    const nrm=i=>{ const a=as[i-1],b=as[i+1],d=Math.hypot(b.x-a.x,b.y-a.y)||1; return [-(b.y-a.y)/d,(b.x-a.x)/d]; };
    const across=(i,k1,k2,bul)=>{ const q=as[i],n=nrm(i),t=[n[1],-n[0]]; return [k1,(k1+k2)/2,k2].map((k,j)=>[q.x+n[0]*q.r*k+t[0]*(j===1?bul:0),q.y+n[1]*q.r*k+t[1]*(j===1?bul:0)]); };
    c.globalAlpha=hem; line(c,across(8,-1,1,5),'rgba(95,104,152,.85)',2.2); line(c,across(7,-.96,.96,5),'rgba(120,130,175,.35)',1.2); c.globalAlpha=1;                 // 반소매 단
    { // 팔꿈치 안쪽 주름: 굽은 쪽에서 부챗살로
      const E=K[2], a=[K[0][0]-E[0],K[0][1]-E[1]], b=[W[0]-E[0],W[1]-E[1]], la=Math.hypot(...a)||1, lb=Math.hypot(...b)||1;
      let m=[a[0]/la+b[0]/lb,a[1]/la+b[1]/lb]; const lm=Math.hypot(m[0],m[1]), bend=Math.min(1,lm/1.1); m=lm>.05?[m[0]/lm,m[1]/lm]:[0,1];
      const o=[E[0]+m[0]*E[2]*.98,E[1]+m[1]*E[2]*.98], ma=Math.atan2(-m[1],-m[0]);
      for(const [da,L] of [[-.75,.8],[-.3,1.05],[.2,1],[.7,.75]]){ const r=E[2]*L, x=ma+da;
        line(c,[o,[o[0]+Math.cos(x+.12)*r*.55,o[1]+Math.sin(x+.12)*r*.55],[o[0]+Math.cos(x)*r,o[1]+Math.sin(x)*r]],`rgba(110,120,168,${.38*bend})`,2); } }
    line(c,across(16,.15,.95,3),'rgba(110,120,168,.3)',1.6); line(c,across(19,.1,.95,3),'rgba(110,120,168,.3)',1.6);
    drawHand(c,W,arm.hand,u<1?es(u):rel?1-es((u-4.6)):1,u>5?es(u-5):0);
    { const q=across(23,-1.02,1.02,-2); line(c,q,'#20232e',7); line(c,across(23,-.5,.4,-2),'#7c8294',2); }                       // 손목 끈

    // ── 화살통(허리 왼쪽, 카메라 가까이) ──
    const qx=mix(0,-12,Math.min(1,p));
    c.save(); c.translate(qx,mix(0,12,Math.min(1,p)));
    for(const [x1,y1,x2,y2] of [[32,426,74,540],[42,422,82,540],[64,418,90,535],[68,417,96,535],[75,414,103,535]]){
      line(c,[[x1,y1],[x2,y2]],'#14161f',4); const dx=x2-x1, dy=y2-y1, d=Math.hypot(dx,dy), a=Math.atan2(dy,dx);
      c.save(); c.translate(x1+dx/d*26,y1+dy/d*26); c.rotate(a); c.fillStyle='#c3df2c'; c.beginPath(); c.ellipse(0,0,15,8,0,0,7); c.fill(); c.fillStyle='rgba(120,150,10,.5)'; c.beginPath(); c.ellipse(0,3,14,4,0,0,7); c.fill(); c.restore();
      line(c,[[x1+dx/d*8,y1+dy/d*8],[x1+dx/d*44,y1+dy/d*44]],'#14161f',2.2); line(c,[[x1,y1],[x1+dx/d*5,y1+dy/d*5]],'#f0803a',4.4); }
    poly(c,[[66,538],[112,520],[122,600],[78,600]],'#171a28'); line(c,[[66,538],[112,520]],'#3b4262',3);
    c.restore();
  }
  function poseMix3(S,p){ const a=p<=1?S[0]:S[1], b=p<=1?S[1]:S[2], k=p<=1?p:p-1; return a.map((q,i)=>q.map((v,j)=>mix(v,b[i][j],k))); }
  // 쏘는 장면 타임라인(ms): 준비 자세 → 손 올려 시위에 걺 → 당김 → 조준(버팀) → 발사 → 자세 유지 → 과녁으로 당겨짐
  const T_READY=350, T_RAISE=500, T_PULL=750, T_AIM=400, T_FLY=700, T_KEEP=1000, T_ZOOM=650, T_HOLD=550;
  const T_REL=T_READY+T_RAISE+T_PULL+T_AIM, T_FOLLOW=380;
  function poseU(t){                               // 시간 → 팔 자세 번호(0~6)
    if(t<T_READY) return 0; t-=T_READY;
    if(t<T_RAISE) return 2*ease(t/T_RAISE); t-=T_RAISE;
    if(t<T_PULL) return 2+2*ease(t/T_PULL); t-=T_PULL;
    if(t<T_AIM) return 4;
    return 4+2*(1-Math.pow(1-Math.min(1,(t-T_AIM)/T_FOLLOW),2.6)); }
  function drawShot(now){
    const S=G.shot, t=now-S.t0, c=beginFrame();
    const hit={x:TX+(S.x-cx)/R*TR, y:TY+(S.y-cy)/R*TR};
    const fp=Math.max(0,Math.min(1,(t-T_REL)/T_FLY));                   // 비행 진행
    const zp=ease(Math.max(0,Math.min(1,(t-T_REL-T_KEEP)/T_ZOOM)));    // 카메라 당겨오기(쏜 뒤 자세 유지를 보여준 뒤)
    const z=1+2.2*zp, fx=TX+(150-TX)*zp, fy=TY+(138-TY)*zp;
    c.fillStyle='#a9b565'; c.fillRect(0,0,SW,SH);
    c.save(); c.translate(fx,fy); c.scale(z,z); c.translate(-TX,-TY);
    const released=t>=T_REL;
    c.save(); c.scale(PK,PK); drawField(c); c.restore();
    const flying=()=>{
      const tip0={x:374*PK,y:232*PK}, L0=ARW*PK;
      if(fp<1){                                                         // 날아가는 화살(멀어질수록 작게)
        const pe=1-Math.pow(1-fp,2.2), sc=1-0.88*pe;
        const ax=tip0.x+(hit.x-tip0.x)*pe, ay=tip0.y+(hit.y-tip0.y)*pe-Math.sin(Math.PI*fp)*16*(1-pe*0.5);
        const L=L0*sc, an=-0.085+0.5*pe;                                // 쏜 방향 그대로 나가다 점점 과녁 쪽으로 숙음
        drawArrowShaft(c,ax-Math.cos(an)*L,ay-Math.sin(an)*L,ax,ay,Math.max(0.5,1.7*sc));
      } else {                                                          // 꽂힌 화살(살짝 흔들림)
        const k=(t-T_REL-T_FLY), wob=Math.sin(k/28)*Math.exp(-k/220)*1.2;
        drawArrowShaft(c,hit.x-7+wob,hit.y-4,hit.x,hit.y,0.8);
        if(k<260){ c.strokeStyle=`rgba(255,255,255,${1-k/260})`; c.lineWidth=0.8;
          c.beginPath(); c.arc(hit.x,hit.y,2+k/30,0,7); c.stroke(); }
      } };
    c.save(); c.scale(PK,PK); drawArcher(c,poseU(t),released?t-T_REL:-1,t); c.restore();
    if(released) flying();
    c.restore();
    const capA=released ? Math.max(0,Math.min(1,(T_REL+T_KEEP+120-t)/160)) : 1;   // 자막은 당겨질 때 사라짐
    if(capA>0){ c.globalAlpha=capA; c.fillStyle='rgba(10,20,50,.55)'; c.fillRect(0,SH-26,SW,26);
      c.fillStyle='#fff'; c.font='700 13px system-ui,sans-serif'; c.textAlign='center'; c.textBaseline='middle';
      c.fillText(t<T_READY+T_RAISE*.5?'① 준비 자세':t<T_REL-T_AIM?'② 시위를 당겨요':!released?'② 조준 자세':t<T_REL+260?'발사!':'③ 쏜 뒤 자세 유지',SW/2,SH-13);
      c.globalAlpha=1; }
    const end=T_REL+T_KEEP+T_ZOOM+T_HOLD;
    if(t>end-180){ c.fillStyle=`rgba(255,255,255,${Math.min(1,(t-(end-180))/180)})`; c.fillRect(0,0,SW,SH); }
    return t>=end;
  }
  function drawShow(now){                           // 과녁 가까이: 방금 맞힌 자리 + 점수
    const t=now-G.shot.tShow, c=beginFrame(); drawFace(c);
    const m=G.userMarks[G.userMarks.length-1], s=m.s;
    const pr=(t%700)/700;
    c.strokeStyle=`rgba(253,224,71,${1-pr})`; c.lineWidth=3; c.beginPath(); c.arc(m.x,m.y,6+pr*20,0,7); c.stroke();
    const pop=Math.min(1,t/220), sc=0.6+0.4*pop+(pop<1?0:0);
    c.save(); c.translate(SW/2,40); c.scale(sc,sc);
    c.font='900 34px system-ui,sans-serif'; c.textAlign='center'; c.textBaseline='middle';
    c.lineWidth=6; c.strokeStyle='rgba(15,22,48,.85)'; const txt=s>0?`${s}점!`:'빗나감';
    c.strokeText(txt,0,0); c.fillStyle=s>=9?'#fde047':s>=7?'#fca5a5':'#fff'; c.fillText(txt,0,0); c.restore();
    if(t<200){ c.fillStyle=`rgba(255,255,255,${1-t/200})`; c.fillRect(0,0,SW,SH); }
    return t>=1400;
  }

  // ── 조준: 조준점이 저절로 흔들림 + 스틱으로 바로잡기 ──
  const JOY_SPD=2.3;                               // 스틱 끝까지 밀었을 때 이동(px/프레임)
  function beginAim(){ G.phase='aim';
    const ang=Math.random()*Math.PI*2, rr=R*(0.45+Math.random()*0.35);
    G.reticle={ x:cx+Math.cos(ang)*rr, y:cy+Math.sin(ang)*rr };
    G.drift={x:0,y:0}; G.driftNext=0; G.aimStart=G.last=performance.now();
    setMsg(`화살 ${G.arrow+1}/5 · 스틱으로 조준점을 가운데로 → 🏹 쏘기`); refresh(); tick();
  }
  function stepAim(now){
    const f=Math.min(3,(now-G.last)/16.67); G.last=now;
    const sec=(now-G.aimStart)/1000;
    const sway=(1.0+G.level*0.06)*Math.min(2.2,1+Math.floor(sec/5)*0.3);   // 오래 버틸수록 팔이 떨림
    if(now>=G.driftNext){ const a=Math.random()*Math.PI*2, m=sway*(0.5+Math.random()*0.5);
      G.driftGoal={x:Math.cos(a)*m, y:Math.sin(a)*m}; G.driftNext=now+350+Math.random()*550; }
    G.drift.x+=(G.driftGoal.x-G.drift.x)*0.07*f; G.drift.y+=(G.driftGoal.y-G.drift.y)*0.07*f;
    let jx=G.joy.x+G.key.x, jy=G.joy.y+G.key.y; const jm=Math.hypot(jx,jy);
    if(jm>1){ jx/=jm; jy/=jm; }
    const tremor=0.25*sway;
    G.reticle.x+=(G.drift.x+jx*JOY_SPD+(Math.random()-0.5)*tremor)*f;
    G.reticle.y+=(G.drift.y+jy*JOY_SPD+(Math.random()-0.5)*tremor)*f;
    const lim=R*1.08, dx=G.reticle.x-cx, dy=G.reticle.y-cy, d=Math.hypot(dx,dy);
    if(d>lim){ G.reticle.x=cx+dx/d*lim; G.reticle.y=cy+dy/d*lim;      // 가장자리에서 안쪽으로 되밀기
      G.driftGoal.x=-dx/d*sway*0.6; G.driftGoal.y=-dy/d*sway*0.6; }
  }
  function tick(){ if(G.raf) cancelAnimationFrame(G.raf);
    G.raf=requestAnimationFrame(function loop(now){ G.raf=null;
      if(!alive()){ stopAnim(); return; }
      if(G.phase==='aim'){ stepAim(now); drawAimView(); }
      else if(G.phase==='shot'){ if(drawShot(now)){ G.phase='show'; G.shot.tShow=now;
          const S=G.shot, s=S.s;                   // 꽂힌 자리·점수를 이때 기록하고 합산
          G.userMarks.push({ x:clampC(S.x), y:clampC(S.y), s }); G.userScores.push(s);
          setMsg(s>0?`${s}점!`:'빗나갔어요'); refresh(); bumpScore(); } }
      else if(G.phase==='show'){ if(drawShow(now)){ afterShow(); return; } }
      else return;
      G.raf=requestAnimationFrame(loop);
    });
  }
  function shoot(){ if(G.phase!=='aim'||G.over) return;
    const x=G.reticle.x, y=G.reticle.y, s=scoreAt(x,y);
    G.arrow++;                                     // 점수는 화살이 꽂혀 과녁에 표시될 때 더함(drawShot 끝)
    G.shot={x,y,s,t0:performance.now()}; G.phase='shot'; resetJoy();
    setMsg('🏹 발사!'); refresh(); tick();
  }
  function afterShow(){ if(G.arrow>=5) startCpu(); else beginAim(); }

  function startCpu(){ const opp=OPP[G.level-1];
    G.phase='cpu'; setMsg(`${opp.n} 사격 중…`); refresh(); drawAimView();
    let i=0;
    G.cpuTimer=setInterval(()=>{
      if(!alive()){ stopAnim(); return; }
      if(i>=5){ stopAnim(); finishMatch(); return; }
      const m=cpuArrow(G.level); G.cpuMarks.push(m); G.cpuScores.push(m.s);
      setMsg(`${opp.n} ${i+1}번째 화살 · ${m.s}점`); refresh(); drawAimView(); i++;
    }, 520);
  }
  function finishMatch(){ const ut=sum(G.userScores), ct=sum(G.cpuScores), opp=OPP[G.level-1];
    let result = ut>ct ? 'win' : (ut<ct ? 'loss' : 'draw');
    G.result=result; G.over=(result==='win' && G.level>=10);
    recordStat('archery', result==='win' ? { result:'win', best:G.level } : { result });
    if(result==='win' && G.level>=10) G.msg=`🏆 ${ut} : ${ct}  세계 제패! 미국까지 꺾은 대한민국 국가대표!`;
    else if(result==='win') G.msg=`🎯 ${ut} : ${ct}  승리! ${opp.n} 격파 → 다음 상대 ${OPP[G.level].n}`;
    else if(result==='draw') G.msg=`${ut} : ${ct}  무승부 — 재경기`;
    else G.msg=`${ut} : ${ct}  아쉬운 패배 — ${opp.n}에게 재도전!`;
    G.phase='result'; render();
  }
  function archConfirm(msg, onYes){
    const ov=document.createElement('div'); ov.className='arch-modal';
    ov.innerHTML=`<div class="arch-modal-box"><p>${escapeHtml(msg)}</p>
      <div class="arch-modal-btns"><button class="am-no">아니오</button><button class="am-yes">예</button></div></div>`;
    document.body.appendChild(ov);
    const close=()=>ov.remove();
    ov.addEventListener('click',e=>{ if(e.target===ov) close(); });
    ov.querySelector('.am-no').onclick=close;
    ov.querySelector('.am-yes').onclick=()=>{ close(); onYes(); };
  }
  function newMatch(){ stopAnim(); G.arrow=0; G.userScores=[]; G.userMarks=[]; G.cpuScores=[]; G.cpuMarks=[];
    G.over=false; G.phase='aim'; G.msg=''; render(); beginAim(); }

  const setMsg = t => { G.msg=t; const m=el.querySelector('.arch-msg'); if(m) m.textContent=t; };
  function refresh(){                               // 다시 그리지 않고 점수·버튼 상태만 갱신(스틱 터치 유지)
    const opp=OPP[G.level-1], ut=sum(G.userScores), ct=sum(G.cpuScores);
    const sc=el.querySelector('.arch-sc');
    if(sc) sc.innerHTML=`<b>${escapeHtml(uname)}</b> ${ut} <span>vs</span> ${ct} <b>${escapeHtml(opp.n)}</b>`;
    const ar=el.querySelector('.arch-arrows');
    if(ar) ar.textContent=`화살 ${G.arrow}/5${G.userScores.length?' · '+G.userScores.join(' '):''}`;
    const on=G.phase==='aim';
    const pad=el.querySelector('.arch-pad'); if(pad) pad.classList.toggle('off',!on);
    const sb=el.querySelector('.arch-shot'); if(sb){ sb.disabled=!on;
      sb.textContent=G.phase==='cpu'?'상대 차례':on?'🏹 쏘기':'…'; }
  }
  function bumpScore(){                             // 합계가 바뀌는 순간 점수판이 톡 튀며 반짝
    const sc=el.querySelector('.arch-sc'); if(!sc||!sc.animate) return;
    sc.animate([{transform:'scale(1)',filter:'brightness(1)'},{transform:'scale(1.12)',filter:'brightness(1.6)'},{transform:'scale(1)',filter:'brightness(1)'}],{duration:450,easing:'ease-out'}); }
  function resetJoy(){ G.joy.x=G.joy.y=0; const k=el.querySelector('.arch-knob'); if(k) k.style.transform=''; }
  const profileCard = (flag, player, country, city, age, team, sub) => `<aside class="arch-profile">
      <div class="arch-flag">${flag}</div>
      <div class="arch-name">${escapeHtml(player)}</div>
      <dl>
        <div><dt>국가</dt><dd>${escapeHtml(country)}</dd></div>
        <div><dt>도시</dt><dd>${escapeHtml(city)}</dd></div>
        <div><dt>나이</dt><dd>${age}세</dd></div>
        <div><dt>소속</dt><dd>${escapeHtml(team)}</dd></div>
      </dl>
      <div class="arch-vs">${sub}</div>
    </aside>`;

  function render(){ const opp=OPP[G.level-1];
    let controls;
    if(G.phase==='result'){
      if(G.over) controls=`<div class="arch-controls"><button class="arch-btn pri" data-a="restart">🏆 처음부터</button></div>`;
      else if(G.result==='win') controls=`<div class="arch-controls"><button class="arch-btn pri" data-a="next">다음 상대 →</button></div>`;
      else controls=`<div class="arch-controls"><button class="arch-btn" data-a="skip">다음 단계 ▶</button><button class="arch-btn pri" data-a="retry">재도전</button><button class="arch-btn" data-a="restart">처음부터</button></div>`;
    } else {
      controls=`<div class="arch-pad"><div class="arch-joy" aria-label="조준 스틱"><div class="arch-knob"></div></div>
        <button class="arch-shot">🏹 쏘기</button></div>`;
    }
    el.innerHTML=`<div class="mg arch">
      <div class="arch-players">
        ${profileCard('🇰🇷', uname, '대한민국', me.city, me.age, me.team, 'HOME 🏹')}
        <div class="arch-vsbadge">VS</div>
        ${profileCard(opp.f, opp.player, opp.n, opp.city, opp.age, opp.team, `${G.level}단계 / 10`)}
      </div>
      <div class="arch-stage"><canvas class="arch-canvas"></canvas></div>
      <div class="arch-hud">
        <div class="arch-sc"></div>
        <div class="arch-arrows"></div>
        <div class="arch-msg">${escapeHtml(G.msg)}</div>
      </div>
      ${controls}
    </div>`;
    G.cv=el.querySelector('.arch-canvas'); G.dpr=Math.min(2,window.devicePixelRatio||1);
    G.cv.width=SW*G.dpr; G.cv.height=SH*G.dpr; G.ctx=G.cv.getContext('2d');
    G.cv.oncontextmenu=e=>{ e.preventDefault(); return false; };
    refresh(); drawAimView();

    // 스틱: 원 안을 누른 채 움직이면 그 방향으로 조준점 이동(가운데일수록 미세하게)
    const joy=el.querySelector('.arch-joy'), knob=el.querySelector('.arch-knob');
    if(joy){ let pid=null;
      const move=e=>{ const r=joy.getBoundingClientRect(), rad=r.width/2-knob.offsetWidth/4;
        let dx=e.clientX-(r.left+r.width/2), dy=e.clientY-(r.top+r.height/2); const d=Math.hypot(dx,dy);
        if(d>rad){ dx=dx/d*rad; dy=dy/d*rad; }
        knob.style.transform=`translate(${dx}px,${dy}px)`;
        const m=Math.min(1,d/rad), k=m<0.08?0:Math.pow(m,1.6)/(m||1);   // 데드존 + 미세조정 곡선
        G.joy.x=dx/rad*k; G.joy.y=dy/rad*k; };
      joy.onpointerdown=e=>{ e.preventDefault(); pid=e.pointerId; try{ joy.setPointerCapture(pid); }catch(_){} move(e); };
      joy.onpointermove=e=>{ if(e.pointerId===pid) move(e); };
      joy.onpointerup=joy.onpointercancel=e=>{ if(e.pointerId===pid){ pid=null; resetJoy(); } };
      joy.oncontextmenu=e=>{ e.preventDefault(); return false; };
    }
    const sb=el.querySelector('.arch-shot');
    if(sb){ sb.onpointerdown=e=>{ e.preventDefault(); shoot(); }; sb.oncontextmenu=e=>{ e.preventDefault(); return false; }; }
    el.querySelectorAll('.arch-controls .arch-btn').forEach(b=> b.onclick=()=>{
      const a=b.dataset.a;
      if(a==='restart'){ archConfirm('정말 처음부터 하시겠습니까?', ()=>{ G.level=1; newMatch(); }); return; }
      if(a==='next'||a==='skip') G.level=Math.min(10,G.level+1);   // skip=이번 판 건너뛰고 다음 단계
      newMatch();
    });
  }

  // 키보드(PC): 방향키/WASD = 스틱, 스페이스 = 쏘기
  const KEYS={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1],a:[-1,0],d:[1,0],w:[0,-1],s:[0,1]};
  const held=new Set();
  const keyCalc=()=>{ let x=0,y=0; for(const k of held){ x+=KEYS[k][0]; y+=KEYS[k][1]; } G.key.x=x*0.6; G.key.y=y*0.6; };
  function onKey(e){ if(!alive()){ window.removeEventListener('keydown',onKey); window.removeEventListener('keyup',onKey); return; }
    const k=e.key.length===1?e.key.toLowerCase():e.key;
    if(e.type==='keydown' && (k===' '||k==='Enter')){ if(G.phase==='aim'){ e.preventDefault(); shoot(); } return; }
    if(!KEYS[k]) return; e.preventDefault();
    if(e.type==='keydown') held.add(k); else held.delete(k); keyCalc(); }
  window.addEventListener('keydown',onKey); window.addEventListener('keyup',onKey);

  newMatch();
}

// ══════════════════════════ 🎱 포켓볼 ══════════════════════════
// 6포켓 테이블 · 공 16개(색공7·줄공7·검은8번 + 흰 큐볼) = 실제 규격.
// 진행: 조준(점선으로 방향 조절) → 파워(게이지가 최저↔최고 왕복) → 발사 → 공이 다 멈추면 다음 샷.
// 물리: 등질량 탄성충돌 + 구름마찰 + 쿠션 반발. 프레임당 서브스텝으로 통과(터널링) 방지.
// 규칙: 색공·줄공 14개를 먼저 모두 넣고 마지막에 8번(검은공) → 클리어. 8번을 먼저 넣으면 패배.
//       흰공이 빠지면(스크래치) 헤드스팟 복귀 + 벌타 1.
// TODO(다음 단계): 양궁처럼 컴퓨터와 번갈아 치는 대전 모드(색공/줄공 그룹 배정, CPU 조준 정확도 = 난이도).
function startPocket(el){
  const back = document.getElementById('gameBack'); if (back) back.onclick = () => showView('hub');
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">모드를 골라요 🎱</div>
    ${sfxOptHtml('pkSfxOpt')}
    <div class="omok-levels">
      <button data-m="solo">연습<small>혼자 최소타 도전 · 기록 저장</small></button>
      <button data-m="two">대결 · 2인<small>한 기기에서 번갈아 치기 · 많이 넣는 사람 승</small></button>
    </div>
  </div>`;
  sfxOptBind(el, 'pkSfxOpt');
  el.querySelectorAll('.omok-levels button').forEach(b => b.onclick = () => pickFormation(el, b.dataset.m));
}
// 모드 선택 뒤: 시작 전에 공 배치(랙 형태)를 고른다
function pickFormation(el, mode){
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">공 배치를 골라요 🎱</div>
    <div class="omok-levels pk-forms">
      <button data-f="triangle">▲ 삼각형<small>기본 15구 랙</small></button>
      <button data-f="diamond">◆ 다이아몬드<small>마름모꼴</small></button>
      <button data-f="ring">◎ 원형<small>가운데 8번 · 링 배치</small></button>
      <button data-f="grid">▦ 격자<small>5×3 바둑판</small></button>
      <button data-f="random">✦ 무작위<small>매판 다르게 흩뿌림</small></button>
    </div>
    <button class="btn ghost pk-backmode" id="pkBackMode">◀ 모드 다시 고르기</button>
  </div>`;
  el.querySelectorAll('.pk-forms button').forEach(b => b.onclick = () => runPocket(el, { mode, formation: b.dataset.f }));
  const bk = el.querySelector('#pkBackMode'); if(bk) bk.onclick = () => startPocket(el);
}
function runPocket(el, cfg){
  const two = cfg.mode === 'two';         // 2인 핫시트 대결
  const FORMATION = cfg.formation || 'triangle';   // 공 배치 형태
  const who = i => `${i + 1}P`;
  const W = 320, H = 568;                 // 캔버스 크기(세로형 테이블)
  const CU = 15;                          // 쿠션(레일) 두께
  const L = CU, T = CU, RT = W - CU, BT = H - CU;   // 플레이 영역 경계
  const R = 8.6;                          // 공 반지름
  const AIM_CONE = 0.6;                   // 쿠션에 닿을 때 이 정도로 포켓을 향하고 있으면 빨려든다(cos)
  const SUB = 8;                          // 프레임당 물리 서브스텝(최고 속도에서도 공을 통과하지 않게)
  const DECEL = 0.067;                    // 구름 마찰(프레임당 등감속) — 세게 칠수록 멀리(거리 ∝ 속도²)
  const STOP = 0.05;                      // 정지 임계 속도
  const CUSH_E = 0.72, BALL_E = 0.95;     // 쿠션/공 반발계수
  const PMIN = 3.2, PMAX = 21;            // 발사 속도(px/프레임) — 최대 파워면 브레이크로 랙이 확 흩어진다
  const PSPD = 0.022;                     // 파워 게이지 왕복 속도(프레임당)
  // 실제 당구공 색: 1·9=노랑, 2·10=파랑, 3·11=빨강, 4·12=보라, 5·13=주황, 6·14=초록, 7·15=밤색
  const HUES = ['#f5c518','#2563eb','#dc2626','#7c3aed','#ea580c','#15803d','#7f1d1d'];
  const SOLIDS  = HUES.map((c,i)=>({ n:i+1, c }));   // 색공 1~7
  const STRIPES = HUES.map((c,i)=>({ n:i+9, c }));   // 줄공 9~15
  // r=그리기 반지름 · grab=가만히 있어도 빨려드는 거리 · reach=쿠션에서 포켓으로 인정하는 자키 범위
  const POCKETS = [
    { x:L,     y:T,   r:15, grab:12, reach:42 },  { x:RT,     y:T,   r:15, grab:12, reach:42 },
    { x:L-4,   y:H/2, r:13, grab:11, reach:20 },  { x:RT+4,   y:H/2, r:13, grab:11, reach:20 },
    { x:L,     y:BT,  r:15, grab:12, reach:42 },  { x:RT,     y:BT,  r:15, grab:12, reach:42 },
  ];
  const CUE_SPOT = { x: W/2, y: T + (BT-T)*0.80 };

  const G = { balls:[], phase:'aim', angle:-Math.PI/2, power:0, pdir:1, shots:0,
              turn:0, score:[0,0], evt:null, over:false, raf:null };
  let cv, ctx, $shots, $left, $msg, $fill, $act, $cancel, $tip, $s0, $s1, $hud;
  function updateHud(){
    if(two){
      if($s0) $s0.textContent = G.score[0];
      if($s1) $s1.textContent = G.score[1];
      if($hud){ $hud.classList.toggle('t0', G.turn===0); $hud.classList.toggle('t1', G.turn===1); }
    } else if($shots){ $shots.textContent = G.shots; }
    if($left) $left.textContent = ballsLeft();
  }

  // ── 선택한 형태(FORMATION)대로 15개 슬롯을 만든다 ──
  function makeSlots(formation){
    const d = 2*R + 1;                                  // 공 간격(살짝 띄움)
    const cx = W/2, topY = T + (BT-T)*0.13;
    const put = counts => { const s=[]; counts.forEach((c,i)=>{ for(let k=0;k<c;k++) s.push({ x: cx+(k-(c-1)/2)*d, y: topY + i*d*0.9 }); }); return s; };
    if(formation==='diamond') return put([1,2,3,4,3,2]);          // ◆ 15
    if(formation==='grid'){                                       // ▦ 5×3
      const cols=5, rows=3, gx=d, gy=d*0.95, ox=cx-(cols-1)/2*gx, s=[];
      for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) s.push({ x: ox+c*gx, y: topY + r*gy });
      return s;
    }
    if(formation==='ring'){                                       // ◎ 가운데1 + 안6 + 밖8
      const cy = topY + d*2.4, s=[{ x:cx, y:cy }];
      const ring=(n,rr,ph)=>{ for(let i=0;i<n;i++){ const a=ph+i/n*Math.PI*2; s.push({ x:cx+Math.cos(a)*rr, y:cy+Math.sin(a)*rr }); } };
      ring(6, d*1.28, -Math.PI/2); ring(8, d*2.5, -Math.PI/2);
      return s;
    }
    if(formation==='random'){                                     // ✦ 겹치지 않게 흩뿌리기
      const s=[], y0=topY, y1=topY+(BT-T)*0.30; let guard=0;
      while(s.length<15 && guard++<5000){
        const x = L+R+2 + Math.random()*(RT-L-2*R-4), y = y0 + Math.random()*(y1-y0);
        if(s.every(p => Math.hypot(p.x-x, p.y-y) >= 2*R+1.5)) s.push({ x, y });
      }
      return s;
    }
    return put([1,2,3,4,5]);                                      // ▲ 삼각형(기본) 15
  }
  // ── 초기 배치: 8번은 무게중심(가운데), 나머지는 색공7·줄공7을 무작위로 ──
  function rack(){
    const slots = makeSlots(FORMATION);
    const mx = slots.reduce((a,p)=>a+p.x,0)/slots.length, my = slots.reduce((a,p)=>a+p.y,0)/slots.length;
    let ei=0, ed=Infinity;
    slots.forEach((p,i)=>{ const dd=Math.hypot(p.x-mx, p.y-my); if(dd<ed){ ed=dd; ei=i; } });   // 중심에 가장 가까운 슬롯 = 8번
    const rest = shuffle(SOLIDS.map(s=>({...s,type:'solid'})).concat(STRIPES.map(s=>({...s,type:'stripe'}))));
    const balls = [{ x:CUE_SPOT.x, y:CUE_SPOT.y, vx:0, vy:0, n:0, c:'#f8fafc', type:'cue', in:false }];
    let ri = 0;
    slots.forEach((p,i)=>{
      const spec = (i===ei) ? { n:8, c:'#18181b', type:'eight' } : rest[ri++];
      balls.push({ x: p.x + (Math.random()-0.5)*0.5, y: p.y + (Math.random()-0.5)*0.5,
                   vx:0, vy:0, n:spec.n, c:spec.c, type:spec.type, in:false });
    });
    G.balls = balls;
  }
  function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
  const cue = () => G.balls[0];
  const objLeft = () => G.balls.filter(b => !b.in && (b.type==='solid'||b.type==='stripe')).length;   // 8번 제외(규칙용)
  const ballsLeft = () => G.balls.filter(b => !b.in && b.type!=='cue').length;                        // 8번 포함(표시용)
  const alive = () => !!(cv && document.body.contains(cv));

  // ── 물리 ──────────────────────────────────────────
  function pocketBall(b){
    sfxPocket();
    b.in = true; b.vx = b.vy = 0;
    if(b.type==='cue') G.evt.cueIn = true;
    else if(b.type==='eight') G.evt.eightIn = true;
    else G.evt.potted.push(b);
  }
  function tryPocket(b){
    const sp = Math.hypot(b.vx, b.vy); if(sp <= 0) return false;
    for(const p of POCKETS){
      const dx = p.x-b.x, dy = p.y-b.y, d = Math.hypot(dx,dy);
      if(d > p.reach || d <= 0) continue;
      if((b.vx*dx + b.vy*dy)/(sp*d) < AIM_CONE) continue;
      pocketBall(b); return true;
    }
    return false;
  }
  function step(){
    for(let s=0;s<SUB;s++){
      for(const b of G.balls){
        if(b.in || (!b.vx && !b.vy)) continue;
        b.x += b.vx/SUB; b.y += b.vy/SUB;
        const sp = Math.hypot(b.vx, b.vy);                    // 등감속: 방향은 유지하고 속력만 일정하게 깎는다
        if(sp > 0){ const ns = Math.max(0, sp - DECEL/SUB); b.vx = b.vx/sp*ns; b.vy = b.vy/sp*ns; }
        let sunk = false;
        for(const p of POCKETS){ if(Math.hypot(b.x-p.x, b.y-p.y) < p.grab){ pocketBall(b); sunk = true; break; } }
        if(sunk) continue;
        // 쿠션: 닿는 순간 포켓 자키 안이고 포켓 쪽으로 굴러가는 중이면 들어가고, 아니면 튕긴다
        if(b.x-R < L || b.x+R > RT){
          if(tryPocket(b)) continue;
          sfxCushion(Math.abs(b.vx)/13);
          if(b.x-R < L){ b.x = L+R; b.vx = -b.vx*CUSH_E; b.vy *= 0.985; }
          else { b.x = RT-R; b.vx = -b.vx*CUSH_E; b.vy *= 0.985; }
        }
        if(b.y-R < T || b.y+R > BT){
          if(tryPocket(b)) continue;
          sfxCushion(Math.abs(b.vy)/13);
          if(b.y-R < T){ b.y = T+R; b.vy = -b.vy*CUSH_E; b.vx *= 0.985; }
          else { b.y = BT-R; b.vy = -b.vy*CUSH_E; b.vx *= 0.985; }
        }
        // 틈으로 빠져나가더라도 캔버스 밖으로는 못 나가게(안전망)
        if(b.x < R*0.6){ b.x = R*0.6; b.vx = Math.abs(b.vx)*0.4; }
        else if(b.x > W-R*0.6){ b.x = W-R*0.6; b.vx = -Math.abs(b.vx)*0.4; }
        if(b.y < R*0.6){ b.y = R*0.6; b.vy = Math.abs(b.vy)*0.4; }
        else if(b.y > H-R*0.6){ b.y = H-R*0.6; b.vy = -Math.abs(b.vy)*0.4; }
      }
      // 공끼리 충돌(등질량 탄성) — 법선 방향 운동량 교환 + 겹침 보정
      for(let i=0;i<G.balls.length;i++){
        const a = G.balls[i]; if(a.in) continue;
        for(let j=i+1;j<G.balls.length;j++){
          const b = G.balls[j]; if(b.in) continue;
          const dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx,dy);
          if(d <= 0 || d >= 2*R) continue;
          const nx = dx/d, ny = dy/d;
          const ov = (2*R - d)/2;
          a.x -= nx*ov; a.y -= ny*ov; b.x += nx*ov; b.y += ny*ov;
          const rel = (b.vx-a.vx)*nx + (b.vy-a.vy)*ny;
          if(rel >= 0) continue;
          const imp = -(1+BALL_E)*rel/2;
          a.vx -= imp*nx; a.vy -= imp*ny; b.vx += imp*nx; b.vy += imp*ny;
          sfxBallHit(Math.abs(rel)/16);                          // 부딪힌 세기 = 법선 방향 상대속도
          if(!G.evt.firstHit && (a.type==='cue' || b.type==='cue')) G.evt.firstHit = a.type==='cue' ? b : a;
        }
      }
      for(const b of G.balls){ if(!b.in && Math.hypot(b.vx,b.vy) < STOP){ b.vx = 0; b.vy = 0; } }
    }
  }
  const moving = () => G.balls.some(b => !b.in && (b.vx || b.vy));

  // ── 조준 예측(점선이 닿는 지점 + 목적구 진행 방향) ──
  function predict(){
    const c = cue(), dx = Math.cos(G.angle), dy = Math.sin(G.angle);
    let bestT = Infinity, target = null;
    for(const b of G.balls){
      if(b.in || b === c) continue;
      const ex = b.x-c.x, ey = b.y-c.y, t = ex*dx + ey*dy;
      if(t <= 0) continue;
      const perp2 = ex*ex + ey*ey - t*t, rr = (2*R)*(2*R);
      if(perp2 > rr) continue;
      const th = t - Math.sqrt(rr - perp2);
      if(th > 0 && th < bestT){ bestT = th; target = b; }
    }
    let wallT = Infinity;
    if(dx > 0) wallT = Math.min(wallT, (RT-R-c.x)/dx); else if(dx < 0) wallT = Math.min(wallT, (L+R-c.x)/dx);
    if(dy > 0) wallT = Math.min(wallT, (BT-R-c.y)/dy); else if(dy < 0) wallT = Math.min(wallT, (T+R-c.y)/dy);
    if(!target || wallT < bestT) return { x: c.x+dx*Math.max(0,wallT), y: c.y+dy*Math.max(0,wallT), target:null };
    return { x: c.x+dx*bestT, y: c.y+dy*bestT, target };
  }

  // ── 그리기 ────────────────────────────────────────
  function roundRect(x,y,w,h,r){ ctx.beginPath(); ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath(); }
  function drawTable(){
    ctx.fillStyle = '#3f2513'; roundRect(0,0,W,H,16); ctx.fill();                    // 나무 프레임
    ctx.fillStyle = '#14532d'; roundRect(4,4,W-8,H-8,12); ctx.fill();                // 레일
    const fg = ctx.createLinearGradient(0,T,0,BT);
    fg.addColorStop(0,'#15803d'); fg.addColorStop(0.5,'#177f45'); fg.addColorStop(1,'#136136');
    ctx.fillStyle = fg; ctx.fillRect(L,T,RT-L,BT-T);                                  // 천(felt)
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 2; ctx.strokeRect(L,T,RT-L,BT-T);
    ctx.strokeStyle = 'rgba(255,255,255,.13)'; ctx.lineWidth = 1;                     // 헤드 스트링
    ctx.beginPath(); ctx.moveTo(L, CUE_SPOT.y); ctx.lineTo(RT, CUE_SPOT.y); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.45)';                                          // 레일 다이아몬드
    for(let i=1;i<=3;i++){ const y = T + (BT-T)*i/4;
      if(i!==2){ ctx.beginPath(); ctx.arc(CU/2,y,1.6,0,7); ctx.fill(); ctx.beginPath(); ctx.arc(W-CU/2,y,1.6,0,7); ctx.fill(); } }
    for(let i=1;i<=3;i++){ const x = L + (RT-L)*i/4;
      ctx.beginPath(); ctx.arc(x,CU/2,1.6,0,7); ctx.fill(); ctx.beginPath(); ctx.arc(x,H-CU/2,1.6,0,7); ctx.fill(); }
    for(const p of POCKETS){                                                          // 포켓
      ctx.beginPath(); ctx.arc(p.x,p.y,p.r,0,7); ctx.fillStyle = '#0a0a0a'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(212,175,55,.55)'; ctx.stroke();
    }
  }
  function drawBall(b){
    ctx.beginPath(); ctx.ellipse(b.x+1.6, b.y+2.4, R*0.95, R*0.8, 0, 0, 7);           // 그림자
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fill();
    ctx.save(); ctx.beginPath(); ctx.arc(b.x,b.y,R,0,7); ctx.clip();
    ctx.fillStyle = (b.type==='solid') ? b.c : (b.type==='eight' ? '#18181b' : '#f8fafc');
    ctx.fillRect(b.x-R, b.y-R, 2*R, 2*R);
    if(b.type==='stripe'){ ctx.fillStyle = b.c; ctx.fillRect(b.x-R, b.y-R*0.56, 2*R, R*1.12); }
    if(b.type!=='cue'){
      ctx.beginPath(); ctx.arc(b.x,b.y,R*0.47,0,7); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.fillStyle = '#111827'; ctx.font = `bold ${Math.round(R*0.76)}px -apple-system, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(b.n), b.x, b.y+0.4);
    }
    const g = ctx.createRadialGradient(b.x-R*0.4, b.y-R*0.45, R*0.05, b.x-R*0.1, b.y-R*0.1, R*1.3);
    g.addColorStop(0,'rgba(255,255,255,.55)'); g.addColorStop(0.38,'rgba(255,255,255,.05)'); g.addColorStop(1,'rgba(0,0,0,.42)');
    ctx.fillStyle = g; ctx.fillRect(b.x-R, b.y-R, 2*R, 2*R);
    ctx.restore();
    ctx.beginPath(); ctx.arc(b.x,b.y,R,0,7); ctx.lineWidth = 0.9; ctx.strokeStyle = 'rgba(0,0,0,.4)'; ctx.stroke();
  }
  function drawAim(){
    const c = cue(); if(c.in) return;
    const p = predict(), dx = Math.cos(G.angle), dy = Math.sin(G.angle);
    ctx.save();
    ctx.setLineDash([6,6]); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.85)';
    ctx.beginPath(); ctx.moveTo(c.x+dx*R, c.y+dy*R); ctx.lineTo(p.x, p.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 7);                                      // 고스트 볼(충돌 시점 흰공 위치)
    ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.4; ctx.stroke();
    if(p.target){                                                                     // 목적구가 튀어나갈 방향
      const ox = p.target.x-p.x, oy = p.target.y-p.y, od = Math.hypot(ox,oy) || 1;
      ctx.beginPath(); ctx.moveTo(p.target.x, p.target.y);
      ctx.lineTo(p.target.x + ox/od*34, p.target.y + oy/od*34);
      ctx.strokeStyle = 'rgba(253,224,71,.9)'; ctx.lineWidth = 2; ctx.stroke();
    }
    const pull = 8 + (G.phase==='power' ? G.power*26 : 0);                            // 큐대(파워만큼 뒤로 당겨짐)
    const bx = c.x - dx*(R+pull), by = c.y - dy*(R+pull);
    const tx = c.x - dx*(R+pull+96), ty = c.y - dy*(R+pull+96);
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(bx,by); ctx.lineTo(tx,ty); ctx.lineWidth = 4.4; ctx.strokeStyle = '#c8873f'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bx,by); ctx.lineTo(bx-dx*10, by-dy*10); ctx.lineWidth = 4.4; ctx.strokeStyle = '#e0f2fe'; ctx.stroke();
    ctx.restore();
  }
  function draw(){
    drawTable();
    for(const b of G.balls) if(!b.in) drawBall(b);
    if((G.phase==='aim' || G.phase==='power') && !G.over) drawAim();
  }

  // ── 루프 ──────────────────────────────────────────
  function loop(){
    if(!alive()){ if(G.raf) cancelAnimationFrame(G.raf); G.raf = null; return; }
    if(G.phase==='power'){
      G.power += G.pdir*PSPD;
      if(G.power >= 1){ G.power = 1; G.pdir = -1; }
      else if(G.power <= 0){ G.power = 0; G.pdir = 1; }
      $fill.style.width = Math.round(G.power*100) + '%';
    } else if(G.phase==='roll'){
      step();
      if(!moving()) endShot();
    }
    draw();
    G.raf = requestAnimationFrame(loop);
  }

  // ── 샷 처리 ───────────────────────────────────────
  function shoot(){
    const c = cue(), sp = PMIN + (PMAX-PMIN)*G.power;
    c.vx = Math.cos(G.angle)*sp; c.vy = Math.sin(G.angle)*sp;
    sfxCueShot(G.power);
    G.shots++; if($shots) $shots.textContent = G.shots;
    G.evt = { cueIn:false, eightIn:false, potted:[], firstHit:null };
    setPhase('roll');
  }
  function respotCue(){
    const c = cue();
    c.in = false; c.vx = c.vy = 0; c.x = CUE_SPOT.x; c.y = CUE_SPOT.y;
    for(let k=0;k<60;k++){                                        // 겹치면 아래로 조금씩 밀어 빈자리 찾기
      const hit = G.balls.some(b => b!==c && !b.in && Math.hypot(b.x-c.x, b.y-c.y) < 2*R+1);
      if(!hit) break;
      c.y = Math.min(BT-R-1, c.y + 3);
      if(c.y >= BT-R-1){ c.x = Math.max(L+R+1, c.x - 7); c.y = CUE_SPOT.y; }
    }
  }
  function endShot(){
    if(two){ resolveTwo(G.evt); return; }
    const e = G.evt, left = objLeft();
    if(e.eightIn){
      if(left === 0 && !e.cueIn) finish(true);
      else finish(false, e.cueIn ? '8번과 흰공을 함께 넣었어요 — 실패!' : '색공·줄공이 남았는데 8번을 넣었어요 — 실패!');
      return;
    }
    let msg;
    if(e.cueIn){ respotCue(); G.shots++; $shots.textContent = G.shots; msg = '스크래치! 흰공 복귀 · 벌타 +1'; }
    else if(!e.firstHit) msg = '헛샷! 아무 공도 못 맞혔어요';
    else if(e.potted.length) msg = `${e.potted.length}개 포켓 성공! 👍`;
    else msg = '아쉽다 — 다음 샷!';
    if(left === 0) msg = (e.cueIn ? '스크래치(벌타 +1) — ' : '') + '이제 검은 8번을 넣으면 클리어! 🎱';
    $left.textContent = ballsLeft();
    setPhase('aim', msg);
  }
  // ── 2인 대결: 넣으면 계속·못 넣으면 차례 넘김. 스크래치는 흰공 복귀 + 차례 넘김. 넣은 공만큼 득점(공 15개=홀수 → 무승부 없음) ──
  function resolveTwo(e){
    const potted = e.potted.length + (e.eightIn ? 1 : 0);
    if(potted > 0) G.score[G.turn] += potted;
    let pass, msg;
    if(e.cueIn){ respotCue(); pass = true; msg = `스크래치! ${potted ? `+${potted}점 · ` : ''}흰공 복귀 — ${who(1-G.turn)} 차례`; }
    else if(potted > 0){ pass = false; msg = `${who(G.turn)} +${potted}점! 한 번 더 🎯`; }
    else { pass = true; msg = `${e.firstHit ? '아쉽다' : '헛샷'} — ${who(1-G.turn)} 차례`; }
    if(pass) G.turn = 1 - G.turn;
    updateHud();
    if(ballsLeft() === 0){ finishTwo(); return; }
    setPhase('aim', msg);
  }
  function finishTwo(){
    G.over = true;
    const a = G.score[0], b = G.score[1];
    const title = a === b ? '무승부!' : `🎉 ${who(a > b ? 0 : 1)} 승리!`;
    $msg.innerHTML = `${title}<br><b>${a} : ${b}</b><br><button class="btn primary" id="pkAgain">다시하기</button>`;
    $msg.classList.remove('hidden'); setPhase('over');
    const ag = el.querySelector('#pkAgain'); if(ag) ag.onclick = newGame;
  }
  function finish(win, why){
    G.over = true;
    if(win){
      recordStat('pocket', { result:'win', best:G.shots });
      $msg.innerHTML = `🎉 클리어!<br><b>${G.shots}타</b><br><button class="btn primary" id="pkAgain">다시하기</button>`;
    } else {
      recordStat('pocket', { result:'loss' });
      $msg.innerHTML = `게임 오버<br><span class="pk-why">${escapeHtml(why)}</span><br><button class="btn primary" id="pkAgain">다시하기</button>`;
    }
    $msg.classList.remove('hidden');
    setPhase('over');
    const a = el.querySelector('#pkAgain'); if(a) a.onclick = newGame;
  }

  // ── 화면/조작 상태 ────────────────────────────────
  function setPhase(p, msg){
    G.phase = p;
    if(p !== 'power'){ G.power = 0; G.pdir = 1; if($fill) $fill.style.width = '0%'; }
    $act.disabled = (p === 'roll' || p === 'over');
    $act.textContent = p==='power' ? '발사! 🎯' : (p==='roll' ? '구르는 중…' : '파워 ▶');
    $act.classList.toggle('shoot', p==='power');
    $cancel.classList.toggle('hidden', p!=='power');
    el.querySelectorAll('.pk-rot').forEach(b => b.disabled = (p !== 'aim'));
    if(msg !== undefined) $tip.textContent = msg;
    else if(p==='aim') $tip.textContent = '화면을 터치·드래그해 방향을 맞춘 뒤 파워를 누르세요';
    else if(p==='power') $tip.textContent = '게이지가 왔다 갔다 하는 동안 원하는 세기에서 발사!';
  }
  function newGame(){
    rack(); G.shots = 0; G.over = false; G.angle = -Math.PI/2;
    G.turn = 0; G.score = [0,0];
    G.evt = { cueIn:false, eightIn:false, potted:[], firstHit:null };
    updateHud();
    $msg.classList.add('hidden'); $msg.innerHTML = '';
    setPhase('aim', two ? '1P 브레이크 샷! 세게 쳐서 흩뜨려요' : '브레이크 샷! 세게 쳐서 랙을 흩뜨려 보세요');
  }

  const pbest = getStat('pocket')?.best;
  const hudHtml = two
    ? `<div class="pk-hud pk-hud-two t0" id="pkHud">
        <span class="pk-p pk-p0"><b>1P</b> <b id="pkS0">0</b></span>
        <span>남은 <b id="pkLeft">15</b></span>
        <span class="pk-p pk-p1"><b>2P</b> <b id="pkS1">0</b></span>
      </div>`
    : `<div class="pk-hud">
        <span>샷 <b id="pkShots">0</b></span>
        <span>남은 공 <b id="pkLeft">15</b></span>
        <span>최소 <b id="pkBest">${pbest != null ? pbest + '타' : '-'}</b></span>
      </div>`;
  el.innerHTML = `<div class="mg pocket">
    ${hudHtml}
    <div class="pk-stage">
      <canvas id="pkCv" width="${W}" height="${H}"></canvas>
      <div class="pk-msg hidden" id="pkMsg"></div>
    </div>
    <div class="pk-gaugewrap">
      <div class="pk-gauge"><i id="pkFill"></i></div>
      <button class="pk-cancel hidden" id="pkCancel">취소</button>
    </div>
    <div class="pk-ctrl">
      <button class="btn pk-rot" id="pkL">◀</button>
      <button class="btn primary pk-act" id="pkAct">파워 ▶</button>
      <button class="btn pk-rot" id="pkR">▶</button>
    </div>
    <p class="pk-tip" id="pkTip"></p>
  </div>`;

  cv = el.querySelector('#pkCv'); ctx = cv.getContext('2d');
  $shots = el.querySelector('#pkShots'); $left = el.querySelector('#pkLeft');
  $s0 = el.querySelector('#pkS0'); $s1 = el.querySelector('#pkS1'); $hud = el.querySelector('#pkHud');
  $msg = el.querySelector('#pkMsg'); $fill = el.querySelector('#pkFill');
  $act = el.querySelector('#pkAct'); $cancel = el.querySelector('#pkCancel'); $tip = el.querySelector('#pkTip');

  // 캔버스 터치/드래그 → 큐볼 기준 방향
  function aimAt(e){
    if(G.phase !== 'aim' || G.over) return;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * (W / r.width), y = (e.clientY - r.top) * (H / r.height);
    const c = cue(), dx = x - c.x, dy = y - c.y;
    if(Math.hypot(dx,dy) < 4) return;
    G.angle = Math.atan2(dy, dx);
  }
  let dragging = false;
  cv.addEventListener('pointerdown', e => { e.preventDefault(); dragging = true; try{ cv.setPointerCapture(e.pointerId); }catch(_){} aimAt(e); });
  cv.addEventListener('pointermove', e => { if(dragging) aimAt(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  cv.addEventListener('pointercancel', () => { dragging = false; });
  cv.oncontextmenu = e => { e.preventDefault(); return false; };

  // 미세 조준(꾹 누르면 연속 회전)
  function holdRot(btn, dir){
    let t = null;
    const stepA = () => { if(G.phase === 'aim' && !G.over) G.angle += dir*0.009; };
    const stop = () => { if(t){ clearInterval(t); t = null; } };
    btn.onpointerdown = e => { e.preventDefault(); stepA(); stop(); t = setInterval(stepA, 40); };
    btn.onpointerup = stop; btn.onpointercancel = stop; btn.onpointerleave = stop;
    btn.oncontextmenu = e => { e.preventDefault(); return false; };
  }
  holdRot(el.querySelector('#pkL'), -1);
  holdRot(el.querySelector('#pkR'), +1);
  $act.onclick = () => {
    if(G.over) return;
    if(G.phase === 'aim'){ G.power = 0; G.pdir = 1; setPhase('power'); }
    else if(G.phase === 'power') shoot();
  };
  $cancel.onclick = () => { if(G.phase === 'power') setPhase('aim'); };

  newGame();
  G.raf = requestAnimationFrame(loop);
}

// ══════════════════════════ 🔴 4구(사구) ══════════════════════════
// 포켓 없는 캐롬 테이블 · 공 4개 — 흰공 2개(각 플레이어의 수구)와 빨간공 2개(적구).
// 규칙: 내 수구로 빨간공 2개를 모두 맞히면 1점(계속 침). 하나만 맞히거나 못 맞히면 차례가 넘어간다.
//       내 수구가 상대 흰공을 맞히면 파울 — 빨간공 2개를 다 맞혔더라도 무득점이고 차례가 넘어간다.
// 모드: 연습(혼자 10샷 도전 — 득점 합계가 기록) / 대결(vs 컴퓨터 3단계 · 같은 기기 2인, 먼저 5점).
// 물리·조작은 포켓볼과 동일: 등질량 탄성충돌 + 구름마찰 + 쿠션 반발, 조준 → 파워 게이지 → 발사.
// 컴퓨터는 후보 샷을 실제 물리로 미리 굴려보고(롤아웃) 가장 좋은 것을 고른다 — 난이도 = 후보 수 + 조준 오차.
// 배치·물리가 결정론적이라 한 턴이 {수구, 각도, 파워}만으로 재현된다.
// TODO(다음 단계): 이 턴 데이터를 Worker로 주고받아 다른 휴대폰 사용자와 온라인 대결(방 만들기/참가).
const FOUR_TARGET = 5;    // 대결: 먼저 이 점수에 닿으면 승리
const FOUR_SHOTS  = 10;   // 연습: 한 판에 칠 수 있는 샷 수
const FOUR_AIS = [   // samples=넓게 훑는 후보 수 · refine=주변을 다듬는 횟수 · noise=조준 흔들림(라디안)
  { key: 'easy', label: '초급', desc: '실수가 잦아요',       samples: 12,  refine: 0, noise: 0.07 },
  { key: 'mid',  label: '중급', desc: '제법 잘 쳐요',        samples: 45,  refine: 2, noise: 0.025 },
  { key: 'hard', label: '고급', desc: '좀처럼 놓치지 않아요', samples: 110, refine: 4, noise: 0 },
];

function startFourball(el){
  const back = document.getElementById('gameBack'); if (back) back.onclick = () => showView('hub');
  el.innerHTML = `<div class="mg jg-pick">
    <div class="mg-msg">모드를 골라요 🔴</div>
    <label class="fb-opt"><input type="checkbox" id="fbSpinOpt"> <b>당점(회전) 사용</b>
      <small>정면 큐볼에서 칠 위치를 골라 팔로·드로·사이드 스핀 — 충돌·쿠션 반사가 달라져요</small></label>
    <label class="fb-opt"><input type="checkbox" id="fbCourseOpt"> <b>코스 자세히</b>
      <small>예상 괘적을 쿠션 반사까지 최대 3개 표시</small></label>
    ${sfxOptHtml('fbSfxOpt')}
    <div class="omok-levels">
      <button data-m="solo">연습<small>혼자 ${FOUR_SHOTS}샷 도전 · 기록 저장</small></button>
      ${FOUR_AIS.map(a => `<button data-m="cpu" data-k="${a.key}">대결 · vs 컴퓨터 ${a.label}<small>${a.desc} · 먼저 ${FOUR_TARGET}점</small></button>`).join('')}
      <button data-m="two">대결 · 2인<small>한 기기에서 번갈아 치기</small></button>
    </div>
  </div>`;
  sfxOptBind(el, 'fbSfxOpt');
  el.querySelectorAll('.omok-levels button').forEach(b => b.onclick = () => {
    const m = b.dataset.m;
    const spin = !!el.querySelector('#fbSpinOpt')?.checked;
    const course = !!el.querySelector('#fbCourseOpt')?.checked;
    runFour(el, { mode: m, ai: m === 'cpu' ? FOUR_AIS.find(a => a.key === b.dataset.k) : null, spin, course });
  });
}

function runFour(el, cfg){
  const W = 320, H = 568;                 // 캔버스 크기(세로형 테이블)
  const CU = 15;                          // 쿠션(레일) 두께
  const L = CU, T = CU, RT = W - CU, BT = H - CU;   // 플레이 영역 경계
  const R = 8.6;                          // 공 반지름
  const SUB = 8;                          // 프레임당 물리 서브스텝(빠른 공이 서로 통과하지 않게)
  const DECEL = 0.062;                    // 구름 마찰(프레임당 등감속)
  const STOP = 0.05;                      // 정지 임계 속도
  const CUSH_E = 0.78, BALL_E = 0.96;     // 쿠션/공 반발계수 — 캐롬은 쿠션을 많이 쓰므로 포켓볼보다 잘 튄다
  const PMIN = 3.0, PMAX = 20;            // 발사 속도(px/프레임)
  const PSPD = 0.022;                     // 파워 게이지 왕복 속도(프레임당)
  const CUE = 0, OPP = 1;                 // 공 인덱스: 0=민무늬 흰공(1P) 1=점박이 흰공(2P) 2,3=빨간공
  const solo = cfg.mode === 'solo';
  const useSpin = !!cfg.spin;             // 당점(회전) 사용
  const detailCourse = !!cfg.course;      // 코스 자세히(예상 괘적 최대 3개)
  let courseReflect = false;              // '코스반영' — 당점(스핀)까지 반영한 예측선(게임 중 체크박스)
  const FOLLOW_K = 0.55, THROW_K = 0.28, CUSH_ENG = 0.34;   // 팔로·드로 / 사이드 스로 / 쿠션 잉글리시 세기
  const who = i => cfg.mode === 'cpu' ? (i === 0 ? '나' : '컴퓨터') : `${i + 1}P`;

  const G = { balls: [], turn: 0, score: [0, 0], phase: 'aim', angle: -Math.PI/2, power: 0, pdir: 1,
              shotsLeft: FOUR_SHOTS, run: 0, bestRun: 0, hits: [], over: false, recorded: false, raf: null,
              spin: { f: 0, s: 0 }, hist: [] };
  // ── 되돌리기(무제한): 매 샷 직전 상태를 스택에 저장 ──
  function snapshot(){ return { balls: G.balls.map(b => ({ x:b.x, y:b.y, k:b.k })), turn:G.turn,
    score:[...G.score], shotsLeft:G.shotsLeft, run:G.run, bestRun:G.bestRun, angle:G.angle }; }
  function pushHistory(){ G.hist.push(snapshot()); }
  function restoreState(s){
    G.balls = s.balls.map(b => ({ x:b.x, y:b.y, k:b.k, vx:0, vy:0 }));
    G.turn = s.turn; G.score = [...s.score]; G.shotsLeft = s.shotsLeft; G.run = s.run; G.bestRun = s.bestRun; G.angle = s.angle; G.over = false;
  }
  function undo(){
    if(!G.hist.length) return;
    let s = G.hist.pop();
    if(cfg.mode === 'cpu'){ while(s.turn === 1 && G.hist.length) s = G.hist.pop(); }   // vs컴퓨터: 내 차례로 돌아올 때까지
    restoreState(s);
    $msg.classList.add('hidden'); $msg.innerHTML = '';
    resetSpin(); updateHud(); setPhase('aim', '이전 상태로 되돌렸어요 ↩︎');
  }
  // 당점(스핀) — 접촉 시 수구에 팔로/드로 + 사이드 스로 적용(대부분 소모). 수구만 spF/spS 를 가진다.
  function applySpin(b){
    if(!b.spF && !b.spS) return;
    const d = b.dir || { x: 0, y: 0 }, v0 = b.v0 || 0;
    b.vx += d.x * b.spF * v0 * FOLLOW_K; b.vy += d.y * b.spF * v0 * FOLLOW_K;   // 팔로(+)/드로(-)
    const tx = -d.y, ty = d.x;                                                  // 진행 접선(사이드)
    b.vx += tx * b.spS * v0 * THROW_K; b.vy += ty * b.spS * v0 * THROW_K;
    b.spF *= 0.12; b.spS *= 0.45;
  }
  function resetSpin(){ G.spin = { f: 0, s: 0 }; if(G._drawSpin) G._drawSpin(); }
  let cv, ctx, $hud, $msg, $fill, $act, $cancel, $tip;

  // ── 초기 배치: 빨간공 2개는 중앙선 스팟, 흰공 2개는 하단에 좌우 대칭(양쪽 조건 동일) ──
  function rack(){
    const cx = W/2, h = BT - T;
    G.balls = [
      { k:'w',   x: cx + 34, y: T + h*0.80, vx:0, vy:0 },
      { k:'wm',  x: cx - 34, y: T + h*0.80, vx:0, vy:0 },
      { k:'red', x: cx,      y: T + h*0.25, vx:0, vy:0 },
      { k:'red', x: cx,      y: T + h*0.50, vx:0, vy:0 },
    ];
  }
  const cue = () => G.balls[G.turn];
  const alive = () => !!(cv && document.body.contains(cv));

  // ── 물리 한 프레임 ─────────────────────────────────
  // bs=공 배열 · ci=수구 인덱스 · hits=수구가 접촉한 공 인덱스(중복 없이 누적) — 실제 진행과 CPU 시뮬레이션이 같은 코드를 쓴다
  // quiet=true 면 효과음을 내지 않는다(미리 굴려보는 계산에서 소리가 나면 안 된다)
  function physFrame(bs, sub, hits, ci, quiet){
    for(let s=0;s<sub;s++){
      for(const b of bs){
        if(!b.vx && !b.vy) continue;
        b.x += b.vx/sub; b.y += b.vy/sub;
        const sp = Math.hypot(b.vx, b.vy);                  // 등감속: 방향은 유지하고 속력만 일정하게 깎는다
        if(sp > 0){ const ns = Math.max(0, sp - DECEL/sub); b.vx = b.vx/sp*ns; b.vy = b.vy/sp*ns; }
        let vwall = false, hwall = false;
        if(b.x-R < L){ b.x = L+R; b.vx = -b.vx*CUSH_E; b.vy *= 0.99; vwall = true; }        // 쿠션(포켓이 없으니 항상 튕긴다)
        else if(b.x+R > RT){ b.x = RT-R; b.vx = -b.vx*CUSH_E; b.vy *= 0.99; vwall = true; }
        if(b.y-R < T){ b.y = T+R; b.vy = -b.vy*CUSH_E; b.vx *= 0.99; hwall = true; }
        else if(b.y+R > BT){ b.y = BT-R; b.vy = -b.vy*CUSH_E; b.vx *= 0.99; hwall = true; }
        if(!quiet && (vwall || hwall)) sfxCushion(Math.hypot(b.vx, b.vy)/13);
        if(b.spS){                                                            // 사이드 스핀 → 쿠션 반사각이 달라진다(잉글리시)
          if(vwall){ b.vy += b.spS * Math.abs(b.vx) * CUSH_ENG; b.spS *= 0.7; }
          if(hwall){ b.vx += b.spS * Math.abs(b.vy) * CUSH_ENG; b.spS *= 0.7; }
        }
        if(b.spF) b.spF *= 0.994; if(b.spS) b.spS *= 0.994;                    // 미사용 스핀은 서서히 사라짐
      }
      for(let i=0;i<bs.length;i++){                          // 공끼리 충돌(등질량 탄성) — 법선 방향 운동량 교환 + 겹침 보정
        for(let j=i+1;j<bs.length;j++){
          const a = bs[i], b = bs[j];
          const dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx,dy);
          if(d <= 0 || d >= 2*R) continue;
          const nx = dx/d, ny = dy/d, ov = (2*R - d)/2;
          a.x -= nx*ov; a.y -= ny*ov; b.x += nx*ov; b.y += ny*ov;
          const rel = (b.vx-a.vx)*nx + (b.vy-a.vy)*ny;
          if(rel >= 0) continue;
          const imp = -(1+BALL_E)*rel/2;
          a.vx -= imp*nx; a.vy -= imp*ny; b.vx += imp*nx; b.vy += imp*ny;
          if(!quiet) sfxBallHit(Math.abs(rel)/15);               // 부딪힌 세기 = 법선 방향 상대속도
          applySpin(a); applySpin(b);                            // 당점(팔로/드로/사이드) — 충돌 후 수구 진행이 달라진다
          if(hits && (i === ci || j === ci)){ const o = (i === ci) ? j : i; if(!hits.includes(o)) hits.push(o); }
        }
      }
      for(const b of bs) if(Math.hypot(b.vx,b.vy) < STOP){ b.vx = 0; b.vy = 0; }
    }
  }
  const moving = bs => bs.some(b => b.vx || b.vy);

  // ── 샷 판정: 빨간공 2개 모두 = 득점 · 상대 흰공 접촉 = 파울 ──
  function judge(hits){
    const reds = hits.filter(i => G.balls[i].k === 'red').length;
    const foul = hits.some(i => G.balls[i].k !== 'red');
    return { reds, foul, scored: !foul && reds >= 2 };
  }

  // ── 조준 예측(점선이 닿는 지점 + 목적구 진행 방향) ──
  function predict(){
    const c = cue(), dx = Math.cos(G.angle), dy = Math.sin(G.angle);
    let bestT = Infinity, target = null;
    for(const b of G.balls){
      if(b === c) continue;
      const ex = b.x-c.x, ey = b.y-c.y, t = ex*dx + ey*dy;
      if(t <= 0) continue;
      const perp2 = ex*ex + ey*ey - t*t, rr = (2*R)*(2*R);
      if(perp2 > rr) continue;
      const th = t - Math.sqrt(rr - perp2);
      if(th > 0 && th < bestT){ bestT = th; target = b; }
    }
    let wallT = Infinity;
    if(dx > 0) wallT = Math.min(wallT, (RT-R-c.x)/dx); else if(dx < 0) wallT = Math.min(wallT, (L+R-c.x)/dx);
    if(dy > 0) wallT = Math.min(wallT, (BT-R-c.y)/dy); else if(dy < 0) wallT = Math.min(wallT, (T+R-c.y)/dy);
    if(!target || wallT < bestT) return { x: c.x+dx*Math.max(0,wallT), y: c.y+dy*Math.max(0,wallT), target:null };
    return { x: c.x+dx*bestT, y: c.y+dy*bestT, target };
  }

  // ── 예상 괘적(수구 중심 기준, 쿠션 반사 포함 최대 maxSeg 구간) ──
  function predictPath(ox, oy, dx, dy, maxSeg){
    const c = cue(), pts = [{ x: ox, y: oy }];
    let target = null;
    for(let seg = 0; seg < maxSeg; seg++){
      let tBall = Infinity, tgt = null;                       // 가장 가까운 공까지
      for(const b of G.balls){
        if(b === c) continue;
        const ex = b.x-ox, ey = b.y-oy, t = ex*dx + ey*dy;
        if(t <= 0) continue;
        const perp2 = ex*ex + ey*ey - t*t, rr = (2*R)*(2*R);
        if(perp2 > rr) continue;
        const th = t - Math.sqrt(rr - perp2);
        if(th > 0.02 && th < tBall){ tBall = th; tgt = b; }
      }
      let tW = Infinity, wx = false, wy = false;              // 가장 가까운 쿠션까지(수구 중심 경계)
      if(dx > 0){ const t = (RT-R-ox)/dx; if(t < tW){ tW = t; wx = true; wy = false; } }
      else if(dx < 0){ const t = (L+R-ox)/dx; if(t < tW){ tW = t; wx = true; wy = false; } }
      if(dy > 0){ const t = (BT-R-oy)/dy; if(t < tW){ tW = t; wx = false; wy = true; } }
      else if(dy < 0){ const t = (T+R-oy)/dy; if(t < tW){ tW = t; wx = false; wy = true; } }
      if(tgt && tBall <= tW){                                 // 공에 먼저 → 거기서 종료
        ox += dx*tBall; oy += dy*tBall; pts.push({ x: ox, y: oy }); target = tgt; break;
      }
      const t = Math.max(0, tW);                              // 쿠션에 먼저 → 반사 후 계속
      ox += dx*t; oy += dy*t; pts.push({ x: ox, y: oy, bounce: true });
      if(wx) dx = -dx; if(wy) dy = -dy;
      ox += dx*0.02; oy += dy*0.02;                           // 같은 벽 재충돌 방지 살짝 밀기
    }
    return { points: pts, target };
  }

  // ── 당점(스핀) 반영 예측: 실제 물리로 수구 궤적을 굴려 본다 ──
  function simCuePath(angle, pw){
    const ci = G.turn;
    const bs = G.balls.map(b => ({ x:b.x, y:b.y, vx:0, vy:0, k:b.k }));
    const sp = PMIN + (PMAX-PMIN)*pw, c = bs[ci];
    c.vx = Math.cos(angle)*sp; c.vy = Math.sin(angle)*sp;
    c.dir = { x: Math.cos(angle), y: Math.sin(angle) }; c.v0 = sp;
    c.spF = G.spin.f; c.spS = G.spin.s;
    const pts = [{ x:c.x, y:c.y }], hits = [];
    let firstContactIdx = -1;
    for(let f=0; f<300; f++){
      const before = hits.length;
      physFrame(bs, 4, hits, ci, true);
      if(firstContactIdx < 0 && hits.length > before) firstContactIdx = pts.length;
      pts.push({ x:bs[ci].x, y:bs[ci].y });
      if(Math.hypot(bs[ci].vx, bs[ci].vy) < 1.2) break;
    }
    return { pts, firstContactIdx };
  }

  // ── 컴퓨터: 후보 샷을 물리로 미리 굴려보고 가장 좋은 것 고르기 ──
  function simulate(ang, pw, ci){
    const bs = G.balls.map(b => ({ ...b })), hits = [];
    bs.forEach(b => { b.spF = 0; b.spS = 0; });   // 컴퓨터는 당점 없이(중앙) 계산
    const sp = PMIN + (PMAX-PMIN)*pw;
    bs[ci].vx = Math.cos(ang)*sp; bs[ci].vy = Math.sin(ang)*sp;
    for(let f=0; f<700 && moving(bs); f++) physFrame(bs, 4, hits, ci, true);   // 미리보기는 서브스텝을 줄여 가볍게
    return { hits, bs };
  }
  function shotValue(hits, bs, ci){
    const j = judge(hits);
    if(j.foul) return -100 + j.reds;                       // 파울은 무조건 피한다
    let v = j.reds * 100;
    const c = bs[ci];                                       // 다음 샷 편의 — 수구와 적구가 가까울수록 소폭 가점
    for(const b of bs) if(b.k === 'red') v += 30/(1 + Math.hypot(b.x-c.x, b.y-c.y)/60);
    return v;
  }
  function cpuPick(){
    const ci = G.turn, c = G.balls[ci], reds = G.balls.filter(b => b.k === 'red');
    const tryShot = (ang, pw) => { const r = simulate(ang, pw, ci); return { v: shotValue(r.hits, r.bs, ci), ang, pw }; };
    let best = null;
    for(let i=0;i<cfg.ai.samples;i++){                      // 1) 넓게 훑기
      let ang;
      if(Math.random() < 0.75){                             // 적구 쪽을 겨냥한 후보(±약간)를 주로 보고
        const t = reds[Math.floor(Math.random()*reds.length)];
        ang = Math.atan2(t.y-c.y, t.x-c.x) + (Math.random()-0.5)*0.5;
      } else ang = Math.random()*Math.PI*2;                 // 가끔은 쿠션을 노리는 무작위 후보도 섞는다
      const r = tryShot(ang, 0.25 + Math.random()*0.7);
      if(!best || r.v > best.v) best = r;
    }
    if(!best) return { ang: G.angle, pw: 0.6 };
    for(let pass=0; pass<cfg.ai.refine; pass++){            // 2) 찾은 샷 주변을 점점 좁혀가며 다듬기(정밀도 = 난이도)
      const sp = 0.06 / (pass + 1);
      for(let i=0;i<8;i++){
        const r = tryShot(best.ang + (Math.random()-0.5)*sp*2, Math.min(0.98, Math.max(0.15, best.pw + (Math.random()-0.5)*0.2)));
        if(r.v > best.v) best = r;
      }
    }
    return { ang: best.ang + (Math.random()-0.5)*cfg.ai.noise, pw: best.pw };   // 난이도만큼 손이 흔들린다
  }

  // ── 그리기 ────────────────────────────────────────
  function roundRect(x,y,w,h,r){ ctx.beginPath(); ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath(); }
  function drawTable(){
    ctx.fillStyle = '#3f2513'; roundRect(0,0,W,H,16); ctx.fill();                  // 나무 프레임
    ctx.fillStyle = '#14532d'; roundRect(4,4,W-8,H-8,12); ctx.fill();              // 레일
    const fg = ctx.createLinearGradient(0,T,0,BT);
    fg.addColorStop(0,'#15803d'); fg.addColorStop(0.5,'#177f45'); fg.addColorStop(1,'#136136');
    ctx.fillStyle = fg; ctx.fillRect(L,T,RT-L,BT-T);                                // 천(felt)
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 2; ctx.strokeRect(L,T,RT-L,BT-T);
    ctx.fillStyle = 'rgba(255,255,255,.30)';                                        // 스팟(초구 자리)
    for(const f of [0.25, 0.5, 0.75]){ ctx.beginPath(); ctx.arc(W/2, T+(BT-T)*f, 2, 0, 7); ctx.fill(); }
    ctx.fillStyle = 'rgba(255,255,255,.45)';                                        // 레일 다이아몬드
    for(let i=1;i<=3;i++){ const y = T + (BT-T)*i/4;
      ctx.beginPath(); ctx.arc(CU/2,y,1.6,0,7); ctx.fill(); ctx.beginPath(); ctx.arc(W-CU/2,y,1.6,0,7); ctx.fill(); }
    for(let i=1;i<=3;i++){ const x = L + (RT-L)*i/4;
      ctx.beginPath(); ctx.arc(x,CU/2,1.6,0,7); ctx.fill(); ctx.beginPath(); ctx.arc(x,H-CU/2,1.6,0,7); ctx.fill(); }
  }
  function drawBall(b, isCue){
    ctx.beginPath(); ctx.ellipse(b.x+1.6, b.y+2.4, R*0.95, R*0.8, 0, 0, 7);          // 그림자
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fill();
    ctx.save(); ctx.beginPath(); ctx.arc(b.x,b.y,R,0,7); ctx.clip();
    ctx.fillStyle = b.k === 'red' ? '#dc2626' : '#f8fafc';
    ctx.fillRect(b.x-R, b.y-R, 2*R, 2*R);
    if(b.k === 'wm'){ ctx.beginPath(); ctx.arc(b.x,b.y,R*0.34,0,7); ctx.fillStyle = '#dc2626'; ctx.fill(); }   // 점박이 흰공(2P 수구)
    const g = ctx.createRadialGradient(b.x-R*0.4, b.y-R*0.45, R*0.05, b.x-R*0.1, b.y-R*0.1, R*1.3);
    g.addColorStop(0,'rgba(255,255,255,.55)'); g.addColorStop(0.38,'rgba(255,255,255,.05)'); g.addColorStop(1,'rgba(0,0,0,.42)');
    ctx.fillStyle = g; ctx.fillRect(b.x-R, b.y-R, 2*R, 2*R);
    ctx.restore();
    ctx.beginPath(); ctx.arc(b.x,b.y,R,0,7); ctx.lineWidth = 0.9; ctx.strokeStyle = 'rgba(0,0,0,.4)'; ctx.stroke();
    if(isCue){                                                                       // 지금 칠 수구 표시
      ctx.save(); ctx.setLineDash([3,3]); ctx.beginPath(); ctx.arc(b.x,b.y,R+3.4,0,7);
      ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(253,224,71,.95)'; ctx.stroke(); ctx.restore();
    }
  }
  function drawAim(){
    const c = cue(), dx = Math.cos(G.angle), dy = Math.sin(G.angle);
    ctx.save(); ctx.lineCap = 'round';
    if(useSpin && courseReflect){                                                    // '코스반영' — 당점(스핀)까지 물리로 반영한 예측선(하늘색)
      const pw = (G.phase === 'power') ? G.power : 0.7;
      const sim = simCuePath(G.angle, pw);
      ctx.setLineDash([6,6]); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(56,189,248,.95)';
      ctx.beginPath(); ctx.moveTo(c.x+dx*R, c.y+dy*R);
      for(let i=1;i<sim.pts.length;i++) ctx.lineTo(sim.pts[i].x, sim.pts[i].y);
      ctx.stroke(); ctx.setLineDash([]);
      if(sim.firstContactIdx > 0){ const p = sim.pts[sim.firstContactIdx];
        ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, 7); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.4; ctx.stroke(); }
    } else {
      const path = predictPath(c.x, c.y, dx, dy, detailCourse ? 3 : 1);
      const pts = path.points, last = pts[pts.length-1];
      ctx.setLineDash([6,6]); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath(); ctx.moveTo(c.x+dx*R, c.y+dy*R);                               // 큐볼 가장자리에서 시작
      for(let i=1;i<pts.length;i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.setLineDash([]);
      for(let i=1;i<pts.length-1;i++){ if(pts[i].bounce){                            // 쿠션 반사점
        ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, 2.6, 0, 7); ctx.fillStyle = 'rgba(255,255,255,.8)'; ctx.fill(); } }
      if(path.target){                                                               // 공에 닿는 지점: 고스트 + 목적구 진행방향
        ctx.beginPath(); ctx.arc(last.x, last.y, R, 0, 7); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.4; ctx.stroke();
        const ox = path.target.x-last.x, oy = path.target.y-last.y, od = Math.hypot(ox,oy) || 1;
        ctx.beginPath(); ctx.moveTo(path.target.x, path.target.y);
        ctx.lineTo(path.target.x + ox/od*34, path.target.y + oy/od*34);
        ctx.strokeStyle = 'rgba(253,224,71,.9)'; ctx.lineWidth = 2; ctx.stroke();
      }
    }
    const pull = 8 + (G.phase==='power' ? G.power*26 : 0);                           // 큐대(파워만큼 뒤로 당겨짐)
    const bx = c.x - dx*(R+pull), by = c.y - dy*(R+pull);
    const tx = c.x - dx*(R+pull+96), ty = c.y - dy*(R+pull+96);
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(bx,by); ctx.lineTo(tx,ty); ctx.lineWidth = 4.4; ctx.strokeStyle = '#c8873f'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bx,by); ctx.lineTo(bx-dx*10, by-dy*10); ctx.lineWidth = 4.4; ctx.strokeStyle = '#e0f2fe'; ctx.stroke();
    ctx.restore();
  }
  function draw(){
    drawTable();
    G.balls.forEach((b,i) => drawBall(b, i === G.turn && !G.over));
    if((G.phase==='aim' || G.phase==='power' || G.phase==='cpu') && !G.over) drawAim();
  }

  // ── 루프 ──────────────────────────────────────────
  function loop(){
    if(!alive()){ if(G.raf) cancelAnimationFrame(G.raf); G.raf = null; return; }
    if(G.phase==='power'){
      G.power += G.pdir*PSPD;
      if(G.power >= 1){ G.power = 1; G.pdir = -1; }
      else if(G.power <= 0){ G.power = 0; G.pdir = 1; }
      $fill.style.width = Math.round(G.power*100) + '%';
    } else if(G.phase==='roll'){
      physFrame(G.balls, SUB, G.hits, G.turn);
      if(!moving(G.balls)) endShot();
    }
    draw();
    G.raf = requestAnimationFrame(loop);
  }

  // ── 샷 처리 ───────────────────────────────────────
  function shoot(){
    pushHistory();                                                      // 샷 직전 상태 저장(되돌리기용)
    const c = cue(), sp = PMIN + (PMAX-PMIN)*G.power;
    c.vx = Math.cos(G.angle)*sp; c.vy = Math.sin(G.angle)*sp;
    c.dir = { x: Math.cos(G.angle), y: Math.sin(G.angle) }; c.v0 = sp;   // 당점 계산용
    sfxCueShot(G.power);
    c.spF = useSpin ? G.spin.f : 0; c.spS = useSpin ? G.spin.s : 0;
    G.hits = [];
    setPhase('roll');
  }
  function endShot(){
    const j = judge(G.hits);
    const why = j.foul ? '상대 흰공을 맞혔어요 — 파울!'
              : j.reds >= 2 ? '득점! 🔴🔴'
              : j.reds === 1 ? '빨간공 하나만… 아쉽다'
              : '헛샷! 빨간공을 못 맞혔어요';
    if(solo){
      G.shotsLeft--;
      if(j.scored){ G.score[0]++; G.run++; G.bestRun = Math.max(G.bestRun, G.run); } else G.run = 0;
      updateHud();
      if(G.shotsLeft <= 0) finishSolo();
      else { resetSpin(); setPhase('aim', j.scored ? `${why} (연속 ${G.run}점)` : why); }
      return;
    }
    if(j.scored){
      G.score[G.turn]++; updateHud();
      if(G.score[G.turn] >= FOUR_TARGET){ finishVs(G.turn); return; }
      proceed(`${who(G.turn)} 득점! 이어서 칩니다`, false);
    } else {
      proceed(`${who(G.turn)} — ${why}`, true);
    }
  }
  // 다음 차례로(pass=true면 상대에게 넘김). 컴퓨터 차례면 스스로 조준·발사한다.
  function proceed(msg, pass){
    if(pass) G.turn = 1 - G.turn;
    updateHud();
    aimDefault(); resetSpin();
    if(cfg.mode === 'cpu' && G.turn === 1) cpuTurn(msg);
    else setPhase('aim', msg);
  }
  function aimDefault(){                                    // 차례가 바뀌면 가까운 빨간공 쪽으로 초기 조준
    const c = cue();
    let best = null;
    G.balls.forEach(b => { if(b.k !== 'red') return; const d = Math.hypot(b.x-c.x, b.y-c.y); if(!best || d < best.d) best = { b, d }; });
    if(best) G.angle = Math.atan2(best.b.y-c.y, best.b.x-c.x);
  }
  function cpuTurn(msg){
    setPhase('cpu', (msg ? msg + ' · ' : '') + '컴퓨터가 조준 중…');
    setTimeout(() => {
      if(!alive() || G.over || G.phase !== 'cpu') return;
      const pick = cpuPick();
      G.angle = pick.ang;
      setTimeout(() => {
        if(!alive() || G.over || G.phase !== 'cpu') return;
        G.power = pick.pw; $fill.style.width = Math.round(G.power*100) + '%';
        shoot();
      }, 620);
    }, 380);
  }
  function endButtons(){
    return `<button class="btn primary" id="fbAgain">다시하기</button>
            <button class="btn ghost small" id="fbToMode">모드 변경</button>`;
  }
  function bindEnd(){
    const a = el.querySelector('#fbAgain'); if(a) a.onclick = newGame;
    const m = el.querySelector('#fbToMode'); if(m) m.onclick = () => startFourball(el);
  }
  function finishSolo(){
    G.over = true; setPhase('over', `${FOUR_SHOTS}샷 도전 끝 — 다시하기로 한 판 더!`);
    if(!G.recorded){ G.recorded = true; recordStat('four_solo', { best: G.score[0], result: G.score[0] > 0 ? 'win' : undefined }); }
    $msg.innerHTML = `🎯 연습 끝!<br><b>${G.score[0]}점</b>
      <span class="pk-why">${FOUR_SHOTS}샷 · 최고 연속 ${G.bestRun}점</span><br>${endButtons()}`;
    $msg.classList.remove('hidden'); bindEnd();
  }
  function finishVs(w){
    G.over = true; setPhase('over', '한 판 더 치려면 다시하기를 누르세요');
    if(cfg.mode === 'cpu' && !G.recorded){ G.recorded = true; recordStat('four_vs', { result: w === 0 ? 'win' : 'loss' }); }
    const head = cfg.mode === 'cpu' ? (w === 0 ? '🎉 이겼다!' : '아쉽다 — 컴퓨터 승리') : `🎉 ${who(w)} 승리!`;
    $msg.innerHTML = `${head}<br><b>${G.score[0]} : ${G.score[1]}</b>
      <span class="pk-why">${cfg.mode === 'cpu' ? '컴퓨터 ' + cfg.ai.label : '2인 대결'} · ${FOUR_TARGET}점 내기</span><br>${endButtons()}`;
    $msg.classList.remove('hidden'); bindEnd();
  }

  // ── 화면/조작 상태 ────────────────────────────────
  function updateHud(){
    if(solo){
      const best = getStat('four_solo')?.best;
      $hud.innerHTML = `<span>남은 샷 <b>${G.shotsLeft}</b></span>
        <span>득점 <b>${G.score[0]}</b></span>
        <span>최고 <b>${best != null ? best + '점' : '-'}</b></span>`;
    } else {
      const chip = i => `<span class="fb-p ${G.turn === i && !G.over ? 'on' : ''}">
        <i class="fb-dot ${i === 1 ? 'mark' : ''}"></i>${escapeHtml(who(i))} <b>${G.score[i]}</b></span>`;
      $hud.innerHTML = `${chip(0)}<span>${FOUR_TARGET}점 내기</span>${chip(1)}`;
    }
  }
  function setPhase(p, msg){
    G.phase = p;
    if(p !== 'power'){ G.power = 0; G.pdir = 1; if($fill) $fill.style.width = '0%'; }
    $act.disabled = (p !== 'aim' && p !== 'power');
    $act.textContent = p==='power' ? '발사! 🎯' : p==='roll' ? '구르는 중…' : p==='cpu' ? '컴퓨터 차례…' : '파워 ▶';
    $act.classList.toggle('shoot', p==='power');
    $cancel.classList.toggle('hidden', p!=='power');
    el.querySelectorAll('.pk-rot').forEach(b => b.disabled = (p !== 'aim'));
    const ub = el.querySelector('#fbUndo'); if(ub) ub.disabled = !(G.hist.length && (p === 'aim' || p === 'over'));
    if(msg !== undefined) $tip.textContent = msg;
    else if(p==='aim') $tip.textContent = '화면을 터치·드래그해 방향을 맞춘 뒤 파워를 누르세요';
    else if(p==='power') $tip.textContent = '게이지가 왔다 갔다 하는 동안 원하는 세기에서 발사!';
  }
  function newGame(){
    rack(); G.turn = 0; G.score = [0,0]; G.shotsLeft = FOUR_SHOTS; G.run = 0; G.bestRun = 0;
    G.hits = []; G.over = false; G.recorded = false; G.hist = [];
    $msg.classList.add('hidden'); $msg.innerHTML = '';
    updateHud(); aimDefault(); resetSpin();
    setPhase('aim', solo ? `빨간공 2개를 모두 맞히면 1점! ${FOUR_SHOTS}샷 도전`
                         : `${who(0)}부터 시작 — 먼저 ${FOUR_TARGET}점!`);
  }

  const sub = solo ? '연습' : cfg.mode === 'cpu' ? `vs 컴퓨터 ${cfg.ai.label}` : '2인 대결';
  el.innerHTML = `<div class="mg fourball">
    <div class="pk-hud" id="fbHud"></div>
    <div class="pk-stage">
      <canvas id="fbCv" width="${W}" height="${H}"></canvas>
      <div class="pk-msg hidden" id="fbMsg"></div>
    </div>
    <div class="pk-gaugewrap">
      <button class="btn ghost small fb-undo" id="fbUndo" title="이전 상태로 되돌리기" disabled>↩︎</button>
      <div class="pk-gauge"><i id="fbFill"></i></div>
      <button class="pk-cancel hidden" id="fbCancel">취소</button>
    </div>
    <div class="pk-ctrl">
      ${useSpin ? `<div class="fb-spinbox">
        <canvas class="fb-spin" id="fbSpin" width="120" height="120" title="당점 — 드래그로 회전 지정 (↑팔로 ↓드로 ←→사이드)"></canvas>
        <label class="fb-course"><input type="checkbox" id="fbCourseChk"> 코스반영</label>
      </div>` : ''}
      <button class="btn pk-rot" id="fbL">◀</button>
      <button class="btn primary pk-act" id="fbAct">파워 ▶</button>
      <button class="btn pk-rot" id="fbR">▶</button>
    </div>
    <p class="pk-tip" id="fbTip"></p>
  </div>`;
  document.getElementById('gameTitle').textContent = `🔴 4구 · ${sub}`;
  const back = document.getElementById('gameBack'); if (back) back.onclick = () => startFourball(el);   // 뒤로 = 모드 선택

  cv = el.querySelector('#fbCv'); ctx = cv.getContext('2d');
  $hud = el.querySelector('#fbHud'); $msg = el.querySelector('#fbMsg'); $fill = el.querySelector('#fbFill');
  $act = el.querySelector('#fbAct'); $cancel = el.querySelector('#fbCancel'); $tip = el.querySelector('#fbTip');

  // 캔버스 터치/드래그 → 수구 기준 방향
  function aimAt(e){
    if(G.phase !== 'aim' || G.over) return;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * (W / r.width), y = (e.clientY - r.top) * (H / r.height);
    const c = cue(), dx = x - c.x, dy = y - c.y;
    if(Math.hypot(dx,dy) < 4) return;
    G.angle = Math.atan2(dy, dx);
  }
  let dragging = false;
  cv.addEventListener('pointerdown', e => { e.preventDefault(); dragging = true; try{ cv.setPointerCapture(e.pointerId); }catch(_){} aimAt(e); });
  cv.addEventListener('pointermove', e => { if(dragging) aimAt(e); });
  cv.addEventListener('pointerup', () => { dragging = false; });
  cv.addEventListener('pointercancel', () => { dragging = false; });
  cv.oncontextmenu = e => { e.preventDefault(); return false; };

  // 미세 조준(꾹 누르면 연속 회전)
  function holdRot(btn, dir){
    let t = null;
    const stepA = () => { if(G.phase === 'aim' && !G.over) G.angle += dir*0.009; };
    const stop = () => { if(t){ clearInterval(t); t = null; } };
    btn.onpointerdown = e => { e.preventDefault(); stepA(); stop(); t = setInterval(stepA, 40); };
    btn.onpointerup = stop; btn.onpointercancel = stop; btn.onpointerleave = stop;
    btn.oncontextmenu = e => { e.preventDefault(); return false; };
  }
  holdRot(el.querySelector('#fbL'), -1);
  holdRot(el.querySelector('#fbR'), +1);
  $act.onclick = () => {
    if(G.over) return;
    if(G.phase === 'aim'){ G.power = 0; G.pdir = 1; setPhase('power'); }
    else if(G.phase === 'power') shoot();
  };
  $cancel.onclick = () => { if(G.phase === 'power') setPhase('aim'); };
  el.querySelector('#fbUndo').onclick = () => { if(G.phase === 'aim' || G.phase === 'over') undo(); };

  // ── 당점(정면 큐볼) 선택기 ──
  if(useSpin){
    const sc = el.querySelector('#fbSpin'), sctx = sc.getContext('2d');
    const SR = 50, CX = 60, CY = 60, LIM = SR*0.82;   // 볼 반지름 · 중심 · 당점 이동 한계
    function drawSpin(){
      sctx.clearRect(0,0,120,120);
      const g = sctx.createRadialGradient(CX-16,CY-18,4, CX,CY,SR+12);
      g.addColorStop(0,'#ffffff'); g.addColorStop(1,'#cbd5e1');
      sctx.beginPath(); sctx.arc(CX,CY,SR,0,7); sctx.fillStyle = g; sctx.fill();
      sctx.lineWidth = 2; sctx.strokeStyle = '#94a3b8'; sctx.stroke();
      sctx.strokeStyle = 'rgba(0,0,0,.12)'; sctx.lineWidth = 1;
      sctx.beginPath(); sctx.moveTo(CX-SR,CY); sctx.lineTo(CX+SR,CY); sctx.moveTo(CX,CY-SR); sctx.lineTo(CX,CY+SR); sctx.stroke();
      const px = CX + G.spin.s*LIM, py = CY - G.spin.f*LIM;
      sctx.beginPath(); sctx.arc(px,py,9,0,7); sctx.fillStyle = '#dc2626'; sctx.fill();
      sctx.lineWidth = 2; sctx.strokeStyle = '#fff'; sctx.stroke();
    }
    function setSpin(e){
      if(G.phase!=='aim' && G.phase!=='power') return;
      const r = sc.getBoundingClientRect();
      const x = (e.clientX-r.left)*(120/r.width), y = (e.clientY-r.top)*(120/r.height);
      let s = (x-CX)/LIM, f = -(y-CY)/LIM;
      const m = Math.hypot(s,f); if(m > 1){ s /= m; f /= m; }   // 원 안으로 제한
      G.spin.s = s; G.spin.f = f; drawSpin();
    }
    let spDrag = false;
    sc.addEventListener('pointerdown', e => { e.preventDefault(); spDrag = true; try{ sc.setPointerCapture(e.pointerId); }catch(_){} setSpin(e); });
    sc.addEventListener('pointermove', e => { if(spDrag) setSpin(e); });
    sc.addEventListener('pointerup', () => { spDrag = false; });
    sc.addEventListener('pointercancel', () => { spDrag = false; });
    sc.oncontextmenu = e => { e.preventDefault(); return false; };
    G._drawSpin = drawSpin;
    drawSpin();
    const chk = el.querySelector('#fbCourseChk');
    if(chk) chk.onchange = () => { courseReflect = chk.checked; };
  }

  newGame();
  G.raf = requestAnimationFrame(loop);
}

document.addEventListener('DOMContentLoaded', bootstrap);
