// ── 똥벼락(똥 피하기) — 레트로 ─────────────────────────────
// 하늘의 '심술 구름'이 똥을 떨어뜨린다. 아래 아이가 좌우로 피한다.
//  · 조작: 화면 왼쪽을 누르고 있으면 ←, 오른쪽을 누르고 있으면 →, 가운데를 톡 누르면 아이템 사용.
//          (키보드: ← → 이동, 스페이스/↑ 아이템)
//  · 땅에 떨어진 똥 1개 = 1점. 시간이 갈수록 똥이 많아지고 빨라진다(15초마다 단계 +1).
//  · 💢 분노 타임: 20초부터 25초마다 5초 동안, 구름이 빨개지며 한 칸만 비운 '똥 줄'을 연달아 쏟는다. 다 버티면 +10.
//  · 똥 종류: 보통 / 꼬마똥(작고 빠름) / 왕똥(크고 느림) / 갈래똥(중간에 세 갈래로 터짐, 4단계부터).
//  · 아이템 14종(DD_ITEMS). 몸으로 받는다. 테두리 색: 노랑=보관, 초록=바로 효과, 보라=함정.
//      보관(2개까지, 가운데를 눌러 앞의 것부터 사용): 🧻 방패 ⏳ 느리게 🚽 싹 내리기 ☂️ 우산 ⭐ 무적 🧲 자석 🌿 나뭇가지(구름을 화나게 해 분노 타임, 버티면 +30)
//      바로 효과: 🍬 작아지기 👟 빨라지기 ×2 점수 두 배 ❤️ 목숨 +1(목숨 3 방식에서 잃었을 때만) 🪙 동전 +2(늘 떨어짐)
//                  🎀 리본(행복 타임 8초: 똥이 멎고 하트 +1·동전 +2 가 쏟아짐)
//      함정: 🍌 바나나(미끌미끌, 2단계부터)
//  · 방식: 💩 한 방(한 번 맞으면 끝) / ❤️ 목숨 3개(맞으면 잠깐 무적).
// 기록 키: ddong_1(한 방), ddong_3(목숨 3) — best = 점수.
// 이 파일은 app.js 보다 먼저 읽힌다 — app.js 의 함수(recordStat·getStat·sfxCtx 등)는 실행 시점에만 쓴다.

const DD_MODES = [
  { k: '1', label: '💩 한 방',  desc: '한 번 맞으면 끝', lives: 1 },
  { k: '3', label: '❤️ 목숨 3', desc: '세 번까지 버텨요', lives: 3 },
];
const ddKey = k => 'ddong_' + k;
const ddFmt = s => s ? `${s.plays}판 · 최고 ${s.best || 0}점` : '아직 기록 없음';
function ddBoardEntries() {
  return DD_MODES.map(m => ({ id: ddKey(m.k), emoji: '💩', name: `똥벼락 ${m.label.replace(/^\S+\s/, '')}`, best: 'high', fmtStat: ddFmt }));
}
function ddAggFmt() {
  const u = getCurrentUser(); if (!u) return '아직 기록 없음';
  const parts = DD_MODES.map(m => { const s = getStat(ddKey(m.k), u); return s && s.plays ? `${m.label.replace(/^\S+\s/, '')} ${s.best || 0}점` : null; }).filter(Boolean);
  return parts.length ? parts.join(' · ') : '아직 기록 없음';
}

let ddStop = null;
function ddLeave() { if (ddStop) { const f = ddStop; ddStop = null; f(); } }

// ── 효과음 ──
function ddSnd(kind) {
  if (typeof sfxCtx !== 'function') return;
  const c = sfxCtx(); if (!c || !sfx.master) return;
  const t = c.currentTime;
  const noise = (filter, freq, vol, dur) => {
    const src = c.createBufferSource(); src.buffer = bgm.noise;
    const f = c.createBiquadFilter(); f.type = filter; f.frequency.value = freq;
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(sfx.master); src.start(t); src.stop(t + dur + 0.02);
  };
  const tone = (type, hz, vol, dur, to, at) => {
    const o = c.createOscillator(), g = c.createGain(); const t0 = t + (at || 0);
    o.type = type; o.frequency.setValueAtTime(hz, t0); if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(sfx.master); o.start(t0); o.stop(t0 + dur + 0.02);
  };
  switch (kind) {
    case 'splat': noise('lowpass', 380, 0.07, 0.09); break;
    case 'hit':   noise('lowpass', 600, 0.35, 0.25); tone('square', 220, 0.12, 0.35, 70); break;
    case 'item':  tone('square', 660, 0.07, 0.08); tone('square', 990, 0.07, 0.1, null, 0.07); break;
    case 'coin':  tone('square', 1245, 0.035, 0.05); tone('square', 1661, 0.035, 0.08, null, 0.04); break;
    case 'use':   tone('triangle', 520, 0.16, 0.25, 1040); break;
    case 'flush': noise('bandpass', 900, 0.3, 0.7); tone('sine', 300, 0.12, 0.6, 90); break;
    case 'block': tone('triangle', 1200, 0.15, 0.18, 600); break;
    case 'fury':  tone('sawtooth', 110, 0.12, 0.5, 80); tone('sawtooth', 165, 0.08, 0.5, 120); break;
    case 'bonus': [523, 659, 784, 1047].forEach((h, i) => tone('square', h, 0.06, 0.1, null, i * 0.08)); break;
    case 'over':  [392, 330, 262, 196].forEach((h, i) => tone('square', h, 0.08, 0.18, null, i * 0.17)); break;
    case 'go':    tone('square', 880, 0.08, 0.18); break;
  }
}

// ── 설정 화면 ──
function ddLoadMode() { const v = localStorage.getItem('dd-mode'); return DD_MODES.some(m => m.k === v) ? v : '1'; }
function startDdong(el) {
  ddLeave();
  const back = document.getElementById('gameBack'); if (back) back.onclick = () => showView('hub');
  let mode = ddLoadMode();
  const me = getCurrentUser();
  const render = () => {
    const M = DD_MODES.find(m => m.k === mode);
    const best = getStat(ddKey(mode));
    el.innerHTML = `<div class="mg ft-setup dd-setup">
      <div class="dd-logo">💩 똥벼락</div>
      <div class="mg-msg">심술 구름이 퍼붓는 똥을 피해요!</div>
      <div class="ft-row"><span class="ft-lab">방식</span><div class="ft-seg">${DD_MODES.map(m =>
        `<button data-v="${m.k}" class="${m.k === mode ? 'on' : ''}">${m.label}<small>${m.desc}</small></button>`).join('')}</div></div>
      <label class="fb-opt"><input type="checkbox" id="ddSfx"${sfxEnabled() ? ' checked' : ''}> <b>효과음</b>
        <small>철퍼덕·아이템 소리</small></label>
      <div class="ft-best">${me ? escapeHtml(me.name) + ' · ' : ''}${M.label} 최고 <b>${best && best.plays ? (best.best || 0) + '점' : '-'}</b></div>
      <button class="btn primary ft-go">시작!</button>
      <div class="sd-help">화면 <b>왼쪽·오른쪽</b>을 누르고 있으면 그쪽으로 움직여요.<br>
        <b>가운데</b>를 톡 누르면 모아 둔 아이템을 써요.<br>
        💢 <b>분노 타임</b>엔 똥 줄의 빈칸으로 쏙!</div>
      <details class="dd-items"><summary>🎁 아이템 14가지 보기</summary>${[['hold', '🟡 모아 뒀다 써요 (2개까지)'], ['now', '🟢 받으면 바로 효과'], ['bad', '🟣 함정! 피하세요']].map(([c, h]) =>
        `<h4>${h}</h4>${Object.values(DD_ITEMS).filter(i => i.cls === c).map(i =>
          `<div class="dd-it"><i>${i.emoji}</i><b>${i.name}</b><span>${i.desc}</span></div>`).join('')}`).join('')}</details>
    </div>`;
    el.querySelectorAll('.ft-seg button').forEach(b => b.onclick = () => {
      mode = b.dataset.v; try { localStorage.setItem('dd-mode', mode); } catch {} render();
    });
    const cb = el.querySelector('#ddSfx'); if (cb) cb.onchange = () => { sfxSet(cb.checked); if (cb.checked) ddSnd('item'); };
    el.querySelector('.ft-go').onclick = () => runDdong(el, mode);
  };
  render();
}

// ── 게임 ──
const DD = { LW: 360, LH: 620, GROUND: 560, PW: 34, PH: 46 };
// cls: hold 보관 · now 바로 효과 · bad 함정 / w: 나올 비중 / from: 나오기 시작하는 단계 / sec: 지속 시간
const DD_ITEMS = {
  shield:   { cls: 'hold', emoji: '🧻', name: '휴지 방패',   desc: '8초 동안 똥을 한 번 막아요', w: 10, from: 1, sec: 8 },
  slow:     { cls: 'hold', emoji: '⏳', name: '모래시계',    desc: '5초 동안 똥이 느려져요', w: 9, from: 1, sec: 5 },
  flush:    { cls: 'hold', emoji: '🚽', name: '변기 물',     desc: '화면의 똥을 싹 내려요', w: 8, from: 1 },
  umbrella: { cls: 'hold', emoji: '☂️', name: '튼튼 우산',   desc: '6초 동안 머리 위 똥을 튕겨요', w: 9, from: 1, sec: 6 },
  star:     { cls: 'hold', emoji: '⭐', name: '무적 별',     desc: '4초 무적! 부딪히면 +1점', w: 5, from: 2, sec: 4 },
  magnet:   { cls: 'hold', emoji: '🧲', name: '왕자석',      desc: '7초 동안 동전을 끌어와요', w: 8, from: 1, sec: 7 },
  branch:   { cls: 'hold', emoji: '🌿', name: '나뭇가지',    desc: '구름을 콕! 화난 구름을 버티면 +30', w: 6, from: 2 },
  small:    { cls: 'now',  emoji: '🍬', name: '꼬마 사탕',   desc: '8초 동안 몸이 작아져요', w: 9, from: 1, sec: 8 },
  shoes:    { cls: 'now',  emoji: '👟', name: '번개 운동화', desc: '8초 동안 빨리 달려요', w: 8, from: 1, sec: 8 },
  dbl:      { cls: 'now',  emoji: '×2', name: '점수 두 배',  desc: '10초 동안 점수가 두 배', w: 8, from: 1, sec: 10 },
  heart:    { cls: 'now',  emoji: '❤️', name: '하트',        desc: '목숨 +1 (목숨 3에서만)', w: 8, from: 1 },
ribbon:   { cls: 'now',  emoji: '🎀', name: '행복 리본',   desc: '똥이 멎고 하트·동전 비가 8초!', w: 7, from: 1 },
  coin:     { cls: 'now',  emoji: '💰', name: '동전',        desc: '+2점, 자주 떨어져요', w: 0, from: 1 },
  banana:   { cls: 'bad',  emoji: '🍌', name: '바나나 껍질', desc: '4초 동안 미끌미끌해요', w: 8, from: 2, sec: 4 },
};
const DD_HOLD = 2;   // 보관 칸 수

function runDdong(el, modeK) {
  ddLeave();
  const M = DD_MODES.find(m => m.k === modeK) || DD_MODES[0];
  const key = ddKey(M.k);
  const prevBest = (getStat(key) || {}).best || 0;
  const { LW, LH, GROUND, PW, PH } = DD;

  el.innerHTML = `<div class="ft-wrap">
    <div class="ft-top"><span class="dd-hud-l"></span><span class="ft-tag">${M.label} · 최고 ${prevBest}점</span></div>
    <div class="ft-stage"><canvas class="ft-cv dd-cv"></canvas><div class="ft-ov hidden"></div></div>
  </div>`;
  const cv = el.querySelector('canvas'); const g = cv.getContext('2d');
  const $ov = el.querySelector('.ft-ov'), $stage = el.querySelector('.ft-stage'), $hud = el.querySelector('.dd-hud-l');

  let dpr = 1;
  function fit() {
    const tab = document.querySelector('.tab-bar');
    const bottom = tab ? tab.getBoundingClientRect().top : innerHeight;
    const avail = Math.max(320, bottom - $stage.getBoundingClientRect().top - 6);
    let w = Math.min($stage.clientWidth || 360, 480), h = w * LH / LW;
    if (h > avail) { h = avail; w = h * LW / LH; }
    dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    $stage.style.height = h + 'px';
  }
  fit();
  window.addEventListener('resize', fit);

  const G = {
    phase: 'ready', readyT: 1.6, t: 0, score: 0, lives: M.lives,
    px: LW / 2, vx: 0, face: 1, walk: 0, inv: 0,
    poops: [], items: [], splats: [], pops: [], parts: [],
    spawnT: 0.6, itemT: 8 + Math.random() * 4,
    held: [], lastItems: [], loot: [], coinT: 2, happy: 0, poked: false,
    shield: 0, slow: 0, umbrella: 0, star: 0, magnet: 0, small: 0, shoes: 0, dbl: 0, banana: 0,   // 남은 시간(초)
    size: 1,
    fury: 0, furyNext: 20, furyRowT: 0, furyGap: LW / 2, furyHit: false,
    cloudX: LW / 2, cloudShake: 0, flash: 0, shake: 0,
    raf: 0, last: 0, paused: false,
  };
  const stage = () => 1 + Math.floor(G.t / 15);

  // ── 입력 ──
  const ptrs = new Map();   // pointerId → 'L' | 'R'
  let keyL = false, keyR = false;
  const toX = e => { const r = cv.getBoundingClientRect(); return (e.clientX - r.left) / r.width * LW; };
  const zone = x => x < LW * 0.36 ? 'L' : x > LW * 0.64 ? 'R' : 'C';
  cv.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch {}
    const z = zone(toX(e));
    if (z === 'C') { useItem(); return; }
    ptrs.set(e.pointerId, z);
  });
  cv.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    const z = zone(toX(e));
    if (z !== 'C') { ptrs.delete(e.pointerId); ptrs.set(e.pointerId, z); }   // 맨 뒤로 → 마지막 방향 우선
  });
  const up = e => ptrs.delete(e.pointerId);
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('contextmenu', e => e.preventDefault());
  const onKey = e => {
    const d = e.type === 'keydown';
    if (e.key === 'ArrowLeft') { keyL = d; e.preventDefault(); }
    else if (e.key === 'ArrowRight') { keyR = d; e.preventDefault(); }
    else if (d && (e.key === ' ' || e.key === 'ArrowUp')) { useItem(); e.preventDefault(); }
  };
  addEventListener('keydown', onKey); addEventListener('keyup', onKey);
  const moveDir = () => {
    let dir = 0;
    if (ptrs.size) { const last = [...ptrs.values()].pop(); dir = last === 'L' ? -1 : 1; }
    if (keyL && !keyR) dir = -1; else if (keyR && !keyL) dir = 1;
    return dir;
  };

  function useItem() {
    if (G.phase !== 'play' || !G.held.length) return;
    if (G.held[0] === 'branch' && (G.fury > 0 || G.happy > 0)) { pop('지금은 못 써요', G.px, GROUND - 80); return; }
    const it = G.held.shift(), I = DD_ITEMS[it];
    if (it === 'branch') { startFury(true); return; }
    if (it === 'flush') {
      ddSnd('flush');
      for (const p of G.poops) burst(p.x, p.y, 4, '#60a5fa');
      const n = addScore(G.poops.length);
      G.poops = []; G.flash = 0.35;
      pop(`🚽 쏴아~ +${n}`, LW / 2, LH * 0.4, true);
      return;
    }
    G[it] = I.sec; ddSnd(it === 'star' ? 'bonus' : 'use');
    if (it === 'magnet') G.coinT = 0.2;
    pop(`${I.emoji} ${I.name}!`, G.px, GROUND - 80);
  }
  function addScore(n) { const v = G.dbl > 0 ? n * 2 : n; G.score += v; return v; }
  function startFury(poked) {
    G.fury = 5; G.furyRowT = 0.6; G.furyHit = false; G.furyGap = G.px; G.cloudShake = 5; G.poked = !!poked;
    ddSnd('fury'); pop(poked ? '🌿 콕! 누가 찔렀어?!' : '💢 분노 타임!', LW / 2, LH * 0.3, true);
  }
  // 몸에 닿은 아이템
  function takeItem(it) {
    const I = DD_ITEMS[it.k];
    if (it.k === 'ribbon') {                        // 행복 타임: 똥을 싹 치우고 하트·동전 비
      for (const p of G.poops) burst(p.x, p.y, 3, '#f9a8d4');
      G.poops = []; G.happy = 8; G.coinT = 0; G.fury = 0; G.furyNext = Math.max(G.furyNext, G.t + 18);
      ddSnd('bonus'); pop('💛 하트 비가 내려요!', LW / 2, LH * 0.3, true); return;
    }
    if (I.cls === 'hold') {
      if (G.held.length >= DD_HOLD) G.held.pop();     // 꽉 차면 뒤의 것과 바꿈
      G.held.push(it.k); ddSnd('item'); pop(`${I.emoji} ${I.name}`, G.px, GROUND - 80); return;
    }
    if (it.k === 'heart') { G.lives = Math.min(M.lives, G.lives + 1); ddSnd('bonus'); pop('❤️ 목숨 +1', G.px, GROUND - 80); return; }
    G[it.k] = I.sec; ddSnd(I.cls === 'bad' ? 'block' : 'use');
    pop(it.k === 'banana' ? '🍌 미끌미끌~!' : it.k === 'small' ? '🍬 작아졌다!' : it.k === 'shoes' ? '👟 슝슝!' : '점수 두 배!', G.px, GROUND - 80);
  }

  // ── 생성 ──
  const POOP_TYPES = {
    norm:  { r: 14, v: 1.0 },
    mini:  { r: 9,  v: 1.45 },
    big:   { r: 22, v: 0.72 },
    split: { r: 15, v: 0.9 },
  };
  function baseSpeed() { return Math.min(520, 150 + G.t * 2.6); }
  function addPoop(type, x, opt) {
    const T = POOP_TYPES[type];
    const p = { type, x, y: opt && opt.y != null ? opt.y : 70, r: T.r,
      vy: (opt && opt.vy) || baseSpeed() * T.v * (0.85 + Math.random() * 0.3),
      vx: (opt && opt.vx) || 0, rot: (Math.random() - 0.5) * 0.4, spin: (Math.random() - 0.5) * 1.5,
      splitY: type === 'split' ? 200 + Math.random() * 160 : 0, fury: !!(opt && opt.fury) };
    G.poops.push(p);
    return p;
  }
  function spawnNormal() {
    const s = stage();
    const r = Math.random();
    let type = 'norm';
    if (s >= 2 && r < 0.18) type = 'mini';
    else if (s >= 3 && r < 0.30) type = 'big';
    else if (s >= 4 && r < 0.40) type = 'split';
    // 가끔은 아이 머리 위를 노린다(가만히 서 있기 방지)
    const aim = Math.random() < Math.min(0.22, G.t * 0.008);   // 처음엔 안 노리다가 점점
    const x = aim ? Math.max(16, Math.min(LW - 16, G.px + (Math.random() - 0.5) * 40)) : 16 + Math.random() * (LW - 32);
    addPoop(type, x);
  }
  function spawnFuryRow() {
    // 한 칸(아이 3명 폭)만 비운 똥 줄. 빈칸은 앞 줄에서 조금씩만 옮겨 간다(따라갈 수 있게)
    const gapW = Math.max(PW * 2.6, 112 - stage() * 3);
    G.furyGap = Math.max(gapW / 2 + 6, Math.min(LW - gapW / 2 - 6, G.furyGap + (Math.random() - 0.5) * 150));
    const v = Math.min(330, 200 + G.t * 0.8);
    for (let x = 14; x < LW; x += 26) {
      if (Math.abs(x - G.furyGap) < gapW / 2) continue;
      addPoop('norm', x, { vy: v, fury: true });
    }
  }
  function spawnItem() {
    const ok = Object.keys(DD_ITEMS).filter(k => { const I = DD_ITEMS[k];
      return I.w && stage() >= I.from && !G.lastItems.includes(k) && (k !== 'heart' || G.lives < M.lives); });   // 방금 나온 두 가지는 빼고
    let n = Math.random() * ok.reduce((a, k) => a + DD_ITEMS[k].w, 0), pick = ok[0];
    for (const k of ok) { n -= DD_ITEMS[k].w; if (n <= 0) { pick = k; break; } }
    G.lastItems = [pick, ...G.lastItems].slice(0, 2);
    dropItem(pick);
  }
  function dropItem(k) { G.items.push({ k, x: 24 + Math.random() * (LW - 48), y: 70, vy: 130, t: 0 }); }
  function dropLoot(k) { G.loot.push({ k, x: 14 + Math.random() * (LW - 28), y: 60, vy: 170 + Math.random() * 60, t: Math.random() * 6, hue: Math.floor(Math.random() * 3) }); }
  function pop(text, x, y, big) { G.pops.push({ text, x, y, t: 0, big }); }
  function burst(x, y, n, col) {
    for (let i = 0; i < n; i++) G.parts.push({ x, y, vx: (Math.random() - 0.5) * 220, vy: -60 - Math.random() * 180, t: 0, col, r: 2 + Math.random() * 3 });
  }

  // ── 진행 ──
  function hitPlayer(p) {
    if (G.star > 0) { ddSnd('splat'); burst(p.x, p.y, 8, '#fde047'); addScore(1); return true; }
    if (G.inv > 0) return false;
    if (G.shield > 0) {
      G.shield = 0; ddSnd('block'); burst(p.x, p.y, 8, '#f8fafc'); pop('막았다!', G.px, GROUND - 70);
      G.inv = 0.6; return true;
    }
    G.lives--; G.shake = 0.4; G.flash = 0.25; ddSnd('hit');
    burst(G.px, GROUND - PH / 2, 14, '#92400e');
    if (G.fury > 0) G.furyHit = true;
    if (G.lives <= 0) { gameOver(); return true; }
    G.inv = 1.6;
    // 바로 위에 있던 똥은 치워 준다(연달아 맞지 않게)
    G.poops = G.poops.filter(q => !(Math.abs(q.x - G.px) < 60 && q.y > GROUND - 200));
    pop(`앗! ❤️ ${G.lives}`, G.px, GROUND - 80);
    return true;
  }

  function update(dt) {
    G.cloudShake = Math.max(0, G.cloudShake - dt);
    G.flash = Math.max(0, G.flash - dt); G.shake = Math.max(0, G.shake - dt);
    for (const p of G.pops) p.t += dt;
    G.pops = G.pops.filter(p => p.t < 1.1);
    for (const p of G.parts) { p.t += dt; p.vy += 600 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    G.parts = G.parts.filter(p => p.t < 0.8);
    for (const s of G.splats) s.t += dt;
    G.splats = G.splats.filter(s => s.t < 1.2);

    if (G.phase === 'ready') {
      G.readyT -= dt;
      if (G.readyT <= 0) { G.phase = 'play'; ddSnd('go'); }
      return;
    }
    if (G.phase !== 'play') return;

    G.t += dt;
    G.inv = Math.max(0, G.inv - dt); 
    for (const k in DD_ITEMS) if (DD_ITEMS[k].sec) G[k] = Math.max(0, G[k] - dt);
    G.size += ((G.small > 0 ? 0.55 : 1) - G.size) * Math.min(1, dt * 10);

    // 아이 이동 — 살짝 가속해서 톡톡 눌러 미세 조정도 된다
    const dir = moveDir();
    const vmax = (250 + Math.min(70, G.t * 0.6)) * (G.shoes > 0 ? 1.4 : 1), slip = G.banana > 0;
    if (dir) { G.vx += dir * (slip ? 650 : G.shoes > 0 ? 3200 : 2200) * dt; G.vx = Math.max(-vmax, Math.min(vmax, G.vx)); G.face = dir; G.walk += dt * 12; }
    else { G.vx *= Math.pow(slip ? 0.45 : 0.0005, dt); if (Math.abs(G.vx) < 5) G.vx = 0; }
    G.px += G.vx * dt;
    if (G.px < PW / 2) { G.px = PW / 2; G.vx = 0; }
    if (G.px > LW - PW / 2) { G.px = LW - PW / 2; G.vx = 0; }

    // 구름은 천천히 좌우로
    G.cloudX = LW / 2 + Math.sin(G.t * 0.7) * 50;

    // 분노 타임
    if (G.happy > 0) {                              // 행복 타임: 똥은 안 나옴
      G.happy -= dt; G.coinT -= dt;
      while (G.coinT <= 0 && G.happy > 1) { dropLoot(Math.random() < 0.6 ? 'love' : 'coin'); G.coinT += 0.07; }
      if (G.happy <= 0) { G.happy = 0; G.spawnT = 0.8; G.coinT = 2; }
    } else if (G.fury > 0) {
      G.fury -= dt; G.furyRowT -= dt;
      if (G.furyRowT <= 0 && G.fury > 0.8) { spawnFuryRow(); G.furyRowT = Math.max(0.62, 0.95 - stage() * 0.03); }
      if (G.fury <= 0) {
        G.furyNext = G.t + 25;
        if (!G.furyHit) { const n = addScore(G.poked ? 30 : 10); ddSnd('bonus'); pop(`${G.poked ? '찌르고도 버텼다' : '분노 버티기'} +${n}`, LW / 2, LH * 0.35, true); }
      }
    } else if (G.t >= G.furyNext) {
      startFury(false);
    } else {
      // 보통 똥
      G.spawnT -= dt;
      if (G.spawnT <= 0) {
        spawnNormal();
        if (stage() >= 5 && Math.random() < 0.25) spawnNormal();
        G.spawnT = Math.max(0.13, 0.55 - G.t * 0.0045) * (0.7 + Math.random() * 0.6);
      }
    }

    // 아이템
    if (!G.happy) {
      G.itemT -= dt;
      if (G.itemT <= 0) { spawnItem(); G.itemT = 6 + Math.random() * 4; }
      G.coinT -= dt;
      if (G.coinT <= 0) { dropLoot('coin'); G.coinT = G.magnet > 0 ? 0.35 : 1.6 + Math.random() * 1.6; }
    }

    const sk = G.slow > 0 ? 0.45 : 1;
    const top = GROUND - PH * G.size, hx = (PW / 2 - 5) * G.size;   // 판정은 몸보다 살짝 좁게(억울하지 않게)

    // 똥
    const born = [];
    for (const p of G.poops) {
      if (p.bounced) p.vy += 900 * sk * dt;          // 우산에 튕긴 똥: 포물선으로 날아가 떨어짐(맞아도 괜찮음)
      p.y += p.vy * sk * dt; p.x += p.vx * sk * dt; p.rot += p.spin * dt;
      if (p.type === 'split' && !p.bounced && p.y >= p.splitY) {
        p.dead = true; burst(p.x, p.y, 5, '#a16207'); ddSnd('splat');
        for (const vx of [-90, 0, 90]) born.push(['mini', p.x, { y: p.y, vy: p.vy * 1.05, vx }]);
        continue;
      }
      if (p.x < p.r) { p.x = p.r; p.vx = Math.abs(p.vx); }
      if (p.x > LW - p.r) { p.x = LW - p.r; p.vx = -Math.abs(p.vx); }
      if (G.umbrella > 0 && !p.bounced && p.vy > 0 && Math.abs(p.x - G.px) < 34 + p.r * 0.5 && p.y + p.r > top - 22 && p.y < top + 8) {
        p.bounced = true; p.vy = -(230 + Math.random() * 90); p.vx = ((p.x - G.px) * 4 || 60) + (Math.random() - 0.5) * 80; p.spin *= 6; ddSnd('splat');
      }
      // 아이와 부딪힘(원 ↔ 사각형)
      const cx = Math.max(G.px - hx, Math.min(G.px + hx, p.x)), cy = Math.max(top + 6, Math.min(GROUND, p.y));
      const dx = p.x - cx, dy = p.y - cy;
      if (!p.bounced && dx * dx + dy * dy < (p.r * 0.82) ** 2 && hitPlayer(p)) { p.dead = true; if (G.phase !== 'play') return; continue; }
      if (p.y + p.r * 0.6 >= GROUND) {
        p.dead = true; addScore(1);
        G.splats.push({ x: p.x, r: p.r, t: 0 });
        if (Math.random() < 0.35) ddSnd('splat');
      }
    }
    G.poops = G.poops.filter(p => !p.dead);
    for (const b of born) addPoop(b[0], b[1], b[2]);

    // 아이템 줍기
    for (const it of G.items) {
      it.t += dt;
      const dx = G.px - it.x, dy = GROUND - PH * 0.6 - it.y, d = Math.hypot(dx, dy) || 1;
      if (G.magnet > 0 && DD_ITEMS[it.k].cls !== 'bad' && it.y > 110) { it.x += dx / d * 330 * dt; it.y += dy / d * 330 * dt; }   // 자석: 함정 빼고 끌려옴
      else it.y += it.vy * dt;
      if (Math.abs(it.x - G.px) < PW / 2 * G.size + 12 && it.y > top - 12 && it.y < GROUND + 4) {
        it.dead = true; takeItem(it);
      } else if (it.y > GROUND + 10) it.dead = true;
    }
    G.items = G.items.filter(i => !i.dead);

    // 동전·하트
    for (const c of G.loot) {
      c.t += dt;
      const dx = G.px - c.x, dy = GROUND - PH * 0.6 - c.y, d = Math.hypot(dx, dy) || 1;
      if (G.magnet > 0 && c.y > 110) { c.x += dx / d * 360 * dt; c.y += dy / d * 360 * dt; } else c.y += c.vy * dt;
      if (Math.abs(c.x - G.px) < PW / 2 * G.size + 10 && c.y > top - 10 && c.y < GROUND + 4) {
        c.dead = true; addScore(c.k === 'coin' ? 2 : 1); burst(c.x, c.y, 3, c.k === 'coin' ? '#fde047' : '#fb7185');
        if (G.t - (G.ching || -1) > 0.07) { G.ching = G.t; ddSnd('coin'); }
      } else if (c.y > GROUND + 6) c.dead = true;
    }
    G.loot = G.loot.filter(c => !c.dead);
  }

  function gameOver() {
    G.phase = 'over'; ptrs.clear();
    ddSnd('over');
    recordStat(key, { best: G.score });
    const gb = document.getElementById('gameBest'); if (gb) gb.textContent = ddAggFmt();
    const rec = G.score > prevBest && G.score > 0;
    setTimeout(() => {
      if (!el.contains(cv)) return;
      $ov.innerHTML = `<div class="ft-ov-card">
        <div class="ft-ov-t">${rec ? '🎉 새 기록!' : '💩 철퍼덕!'}</div>
        <div class="ft-ov-t"><b>${G.score}</b>점</div>
        <div class="ft-ov-s">${stage()}단계 · ${G.t.toFixed(1)}초 버팀 · 최고 ${Math.max(prevBest, G.score)}점</div>
        <div class="ft-ov-btns"><button class="btn primary" id="ddAgain">다시 하기</button><button class="btn ghost" id="ddMenu">처음으로</button></div>
      </div>`;
      $ov.classList.remove('hidden');
      $ov.querySelector('#ddAgain').onclick = () => runDdong(el, M.k);
      $ov.querySelector('#ddMenu').onclick = () => { stop(); startDdong(el); };
    }, 700);
  }

  // ── 그리기 ──
  function drawPoop(x, y, r, rot, angry) {
    g.save(); g.translate(x, y); g.rotate(rot);
    const k = r / 14;
    g.scale(k, k);
    g.fillStyle = 'rgba(0,0,0,.18)';
    g.beginPath(); g.ellipse(1, 12, 15, 4, 0, 0, Math.PI * 2); g.fill();
    const body = angry ? '#7c2d12' : '#8b5a2b', hi = angry ? '#b45309' : '#b07a43';
    const blob = (cy, rx, ry) => {
      g.fillStyle = body; g.beginPath(); g.ellipse(0, cy, rx, ry, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = hi; g.beginPath(); g.ellipse(-rx * 0.35, cy - ry * 0.35, rx * 0.35, ry * 0.3, 0, 0, Math.PI * 2); g.fill();
    };
    blob(6, 15, 7); blob(-2, 11, 6); blob(-9, 7, 5);
    g.fillStyle = body; g.beginPath(); g.moveTo(-3, -12); g.quadraticCurveTo(2, -20, 5, -17); g.quadraticCurveTo(2, -14, 3, -11); g.fill();
    // 얼굴
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(-5, 3, 3.2, 0, Math.PI * 2); g.arc(5, 3, 3.2, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111';
    g.beginPath(); g.arc(-4.4, 3.6, 1.6, 0, Math.PI * 2); g.arc(5.6, 3.6, 1.6, 0, Math.PI * 2); g.fill();
    if (angry) {
      g.strokeStyle = '#111'; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(-8, -1.5); g.lineTo(-2.5, 0.5); g.moveTo(8, -1.5); g.lineTo(2.5, 0.5); g.stroke();
    }
    g.strokeStyle = '#111'; g.lineWidth = 1.3;
    g.beginPath();
    if (angry) g.arc(0, 11, 3, Math.PI * 1.15, Math.PI * 1.85); else g.arc(0, 7, 3, 0.15 * Math.PI, 0.85 * Math.PI);
    g.stroke();
    g.restore();
  }

  function ddIcon(k, x, y, size) {
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = k === 'dbl' ? '#dc2626' : '#111';
    g.font = `${k === 'dbl' ? '900 ' : ''}${size}px system-ui`; g.fillText(DD_ITEMS[k].emoji, x, y);
  }

  function drawCloud() {
    const fury = G.fury > 0;
    const sx = G.cloudShake > 0 && fury ? (Math.random() - 0.5) * 6 : 0;
    const x = G.cloudX + sx, y = 38;
    // 구름 띠(화면 전체) + 가운데 큰 얼굴 구름
    const joy = G.happy > 0;
    g.fillStyle = fury ? '#7f1d1d' : joy ? '#fda4af' : '#64748b';
    for (let i = -1; i < 9; i++) { g.beginPath(); g.arc(i * 46 + ((G.t * 8) % 46), 18, 30, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = fury ? '#b91c1c' : joy ? '#fecdd3' : '#94a3b8';
    for (const [dx, dy, r] of [[-52, 6, 26], [-24, -6, 32], [12, -10, 36], [48, 0, 28], [0, 12, 30], [-36, 16, 22], [36, 16, 22]]) {
      g.beginPath(); g.arc(x + dx, y + dy, r, 0, Math.PI * 2); g.fill();
    }
    // 얼굴: 찌푸린 눈썹과 입
    g.fillStyle = '#fff';
    g.beginPath(); g.ellipse(x - 16, y + 4, 8, 7, 0, 0, Math.PI * 2); g.ellipse(x + 16, y + 4, 8, 7, 0, 0, Math.PI * 2); g.fill();
    const look = Math.max(-3, Math.min(3, (G.px - x) / 40));
    g.fillStyle = '#111';
    g.beginPath(); g.arc(x - 16 + look, y + 6, 3.5, 0, Math.PI * 2); g.arc(x + 16 + look, y + 6, 3.5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#111'; g.lineWidth = fury ? 4 : 3; g.lineCap = 'round';
    if (joy) { g.beginPath(); g.arc(x, y + 14, 10, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke(); g.fillStyle = 'rgba(244,63,94,.4)'; g.beginPath(); g.arc(x - 30, y + 14, 6, 0, Math.PI * 2); g.arc(x + 30, y + 14, 6, 0, Math.PI * 2); g.fill(); return; }
    g.beginPath(); g.moveTo(x - 27, y - 8 - (fury ? 3 : 0)); g.lineTo(x - 8, y - 2); g.moveTo(x + 27, y - 8 - (fury ? 3 : 0)); g.lineTo(x + 8, y - 2); g.stroke();
    g.beginPath();
    if (fury) { g.ellipse(x, y + 22, 9, 6, 0, 0, Math.PI * 2); g.fillStyle = '#111'; g.fill(); }
    else { g.arc(x, y + 28, 8, Math.PI * 1.2, Math.PI * 1.8); g.stroke(); }
    if (fury) { g.font = '20px system-ui'; g.textAlign = 'center'; g.fillText('💢', x + 44, y - 18); }
  }

  function drawKid() {
    const x = G.px, base = GROUND;
    if (G.inv > 0 && Math.floor(G.inv * 12) % 2 === 0 && G.phase === 'play') return;
    const step = G.vx ? Math.sin(G.walk) : 0;
    if (G.star > 0) {                              // 무적: 무지개 빛
      const a = performance.now() / 4; g.save(); g.globalAlpha = G.star < 1 && Math.floor(G.star * 10) % 2 ? 0.25 : 0.6;
      for (let i = 0; i < 4; i++) { g.strokeStyle = `hsl(${(a + i * 70) % 360},95%,62%)`; g.lineWidth = 4; g.beginPath(); g.ellipse(x, base - 25 * G.size, (22 + i * 4) * G.size, (31 + i * 4) * G.size, 0, 0, Math.PI * 2); g.stroke(); }
      g.restore();
    }
    if (G.magnet > 0) { const k = (performance.now() / 700) % 1; g.strokeStyle = `rgba(248,113,113,${k * 0.6})`; g.lineWidth = 2; g.beginPath(); g.arc(x, base - 26, 80 - k * 55, 0, Math.PI * 2); g.stroke(); }
    g.save(); g.translate(x, base); g.scale(G.size, G.size);
    if (G.banana > 0) g.rotate(Math.sin(performance.now() / 110) * 0.16);
    if (G.shoes > 0 && Math.abs(G.vx) > 60) {       // 달릴 때 바람 줄
      g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 2; for (const y of [-10, -22, -34]) { g.beginPath(); g.moveTo(-G.face * 20, y); g.lineTo(-G.face * 36, y); g.stroke(); }
    }
    g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.ellipse(0, 2, 18, 4, 0, 0, Math.PI * 2); g.fill();
    // 다리
    g.strokeStyle = '#1e3a8a'; g.lineWidth = 6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-5, -16); g.lineTo(-5 - step * 4, -2); g.moveTo(5, -16); g.lineTo(5 + step * 4, -2); g.stroke();
    if (G.shoes > 0) { g.strokeStyle = '#ef4444'; g.lineWidth = 6; g.beginPath(); g.moveTo(-6 - step * 4, -2); g.lineTo(-3 - step * 4 + G.face * 3, -2); g.moveTo(4 + step * 4, -2); g.lineTo(7 + step * 4 + G.face * 3, -2); g.stroke(); }
    // 몸
    g.fillStyle = '#facc15'; g.beginPath(); g.roundRect ? g.roundRect(-11, -32, 22, 18, 6) : g.rect(-11, -32, 22, 18); g.fill();
    // 팔(머리를 감싸는 자세)
    g.strokeStyle = '#fcd34d'; g.lineWidth = 5;
    g.beginPath(); g.moveTo(-10, -28); g.lineTo(-15, -40); g.lineTo(-8, -48); g.moveTo(10, -28); g.lineTo(15, -40); g.lineTo(8, -48); g.stroke();
    // 머리
    g.fillStyle = '#fde3c4'; g.beginPath(); g.arc(0, -42, 10, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#3f2a1d'; g.beginPath(); g.arc(0, -45, 10, Math.PI, 0); g.fill();
    g.fillStyle = '#111';
    g.beginPath(); g.arc(-3.5 + G.face * 1.5, -41, 1.4, 0, Math.PI * 2); g.arc(3.5 + G.face * 1.5, -41, 1.4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#111'; g.lineWidth = 1.2; g.beginPath(); g.arc(G.face * 1.5, -36, 2.2, 0, Math.PI * 2); g.stroke();   // '헉' 입
    g.restore();
    if (G.umbrella > 0 && !(G.umbrella < 1 && Math.floor(G.umbrella * 10) % 2)) {   // 우산(끝나기 1초 전부터 깜빡)
      const uy = base - PH * G.size - 6;
      g.strokeStyle = '#57534e'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, uy - 14); g.lineTo(x, base - 24 * G.size); g.stroke();
      for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? '#fde047' : '#3b82f6'; g.beginPath(); g.moveTo(x, uy - 22); g.arc(x, uy + 6, 36, Math.PI + i * Math.PI / 6, Math.PI + (i + 1) * Math.PI / 6); g.closePath(); g.fill(); }
      g.strokeStyle = '#1e3a8a'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, uy + 6, 36, Math.PI, 0); g.stroke();
    }
    if (G.shield > 0) {
      g.strokeStyle = `rgba(248,250,252,${0.5 + 0.3 * Math.sin(performance.now() / 120)})`; g.lineWidth = 3;
      g.beginPath(); g.arc(x, base - 26, 34, Math.PI * 1.05, Math.PI * 1.95); g.stroke();
      g.font = '16px system-ui'; g.textAlign = 'center'; g.fillText('🧻', x, base - 64);
    }
  }

  function draw() {
    g.setTransform(cv.width / LW, 0, 0, cv.height / LH, 0, 0);
    g.save();
    if (G.shake > 0) g.translate((Math.random() - 0.5) * 10 * G.shake / 0.4, (Math.random() - 0.5) * 8 * G.shake / 0.4);
    // 하늘
    const sky = g.createLinearGradient(0, 0, 0, GROUND);
    if (G.happy > 0) { sky.addColorStop(0, '#fbbf24'); sky.addColorStop(1, '#fef08a'); }
    else if (G.fury > 0) { sky.addColorStop(0, '#450a0a'); sky.addColorStop(1, '#9a3412'); }
    else { sky.addColorStop(0, '#1e3a5f'); sky.addColorStop(1, G.slow > 0 ? '#5b8bb8' : '#7dd3fc'); }
    g.fillStyle = sky; g.fillRect(-10, -10, LW + 20, GROUND + 10);
    // 먼 산·집
    g.fillStyle = G.fury > 0 ? '#7c2d12' : '#4d7c0f';
    g.beginPath(); g.moveTo(-10, GROUND); g.lineTo(60, GROUND - 70); g.lineTo(130, GROUND); g.lineTo(200, GROUND - 50); g.lineTo(280, GROUND - 90); g.lineTo(370, GROUND); g.fill();
    // 땅
    g.fillStyle = '#65a30d'; g.fillRect(-10, GROUND, LW + 20, LH - GROUND + 10);
    g.fillStyle = '#4d7c0f'; for (let x = 0; x < LW; x += 18) g.fillRect(x, GROUND, 9, 4);
    // 철퍼덕 자국
    for (const s of G.splats) {
      g.globalAlpha = Math.max(0, 1 - s.t / 1.2);
      g.fillStyle = '#78350f';
      g.beginPath(); g.ellipse(s.x, GROUND + 2, s.r * 1.3, s.r * 0.35, 0, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
    }
    drawCloud();
    for (const c of G.loot) {
      if (c.k === 'coin') {                         // 빙글빙글 도는 동전(똥 무늬)
        const w = Math.max(0.25, Math.abs(Math.cos(c.t * 5)));
        g.save(); g.translate(c.x, c.y); g.scale(w, 1);
        g.fillStyle = '#b45309'; g.beginPath(); g.arc(0, 0, 10.5, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#facc15'; g.beginPath(); g.arc(0, 0, 8.8, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#b45309'; g.beginPath(); g.ellipse(0, 3, 5, 2, 0, 0, Math.PI * 2); g.ellipse(0, 0, 3.6, 1.8, 0, 0, Math.PI * 2); g.ellipse(0.3, -2.8, 2, 1.8, 0, 0, Math.PI * 2); g.fill();
        g.restore();
      } else {
        const b = 1 + Math.sin(c.t * 6) * 0.08; g.save(); g.translate(c.x, c.y); g.scale(b, b);
        g.fillStyle = ['#f43f5e', '#fb7185', '#fda4af'][c.hue]; g.beginPath(); g.moveTo(0, 8); g.bezierCurveTo(-14, -2, -8, -12, 0, -5); g.bezierCurveTo(8, -12, 14, -2, 0, 8); g.fill();
        g.fillStyle = 'rgba(255,255,255,.6)'; g.beginPath(); g.arc(-4, -4, 1.7, 0, Math.PI * 2); g.fill(); g.restore();
      }
    }
    // 아이템
    for (const it of G.items) {
      const I = DD_ITEMS[it.k];
      g.fillStyle = I.cls === 'bad' ? 'rgba(233,213,255,.95)' : 'rgba(255,255,255,.95)'; g.beginPath(); g.arc(it.x, it.y, 16 + Math.sin(it.t * 8) * 1.5, 0, Math.PI * 2); g.fill();
      g.strokeStyle = I.cls === 'bad' ? '#9333ea' : I.cls === 'now' ? '#22c55e' : '#facc15'; g.lineWidth = 3; g.stroke();
      ddIcon(it.k, it.x, it.y + 1, 18);
    }
    for (const p of G.poops) drawPoop(p.x, p.y, p.r, p.rot, p.fury || p.type === 'split');
    drawKid();
    for (const p of G.parts) {
      g.globalAlpha = Math.max(0, 1 - p.t / 0.8); g.fillStyle = p.col;
      g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
    }
    g.restore();

    // 조작 칸(아래): ◀ | 아이템 | ▶
    const cy = GROUND + 30;
    g.fillStyle = 'rgba(0,0,0,.22)';
    g.fillRect(0, GROUND + 8, LW * 0.36 - 2, LH - GROUND - 8); g.fillRect(LW * 0.64 + 2, GROUND + 8, LW * 0.36 - 2, LH - GROUND - 8);
    g.fillStyle = 'rgba(255,255,255,.75)'; g.font = '900 24px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('◀', LW * 0.18, cy); g.fillText('▶', LW * 0.82, cy);
    const n0 = G.held.length;
    g.fillStyle = n0 ? 'rgba(253,224,71,.95)' : 'rgba(255,255,255,.25)';
    g.beginPath(); g.arc(LW / 2 - 10, cy, 22, 0, Math.PI * 2); g.fill();
    g.fillStyle = n0 > 1 ? 'rgba(254,243,199,.95)' : 'rgba(255,255,255,.2)';       // 다음에 쓸 것
    g.beginPath(); g.arc(LW / 2 + 27, cy + 8, 13, 0, Math.PI * 2); g.fill();
    if (n0) ddIcon(G.held[0], LW / 2 - 10, cy + 1, 22);
    if (n0 > 1) ddIcon(G.held[1], LW / 2 + 27, cy + 9, 13);
    if (n0) { g.font = '800 10px system-ui'; g.fillStyle = '#fff'; g.fillText('눌러서 쓰기', LW / 2 - 10, LH - 6); }

    // 점수·상태
    g.textAlign = 'left'; g.textBaseline = 'top';
    g.font = '900 22px system-ui'; g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.6)';
    g.strokeText(String(G.score), 10, 80); g.fillStyle = '#fde047'; g.fillText(String(G.score), 10, 80);
    g.font = '800 12px system-ui'; g.fillStyle = '#fff';
    g.fillText(`${stage()}단계 · ${G.t.toFixed(1)}초`, 10, 106);
    g.textAlign = 'right';
    if (M.lives > 1) { g.font = '16px system-ui'; g.fillText('❤️'.repeat(Math.max(0, G.lives)) + '🤍'.repeat(M.lives - Math.max(0, G.lives)), LW - 8, 80); }
    let sy = M.lives > 1 ? 102 : 80;
    g.font = '800 12px system-ui';
    for (const k in DD_ITEMS) if (DD_ITEMS[k].sec && G[k] > 0) {                  // 지금 걸린 효과와 남은 시간
      g.fillStyle = DD_ITEMS[k].cls === 'bad' ? '#e9d5ff' : '#fff'; g.fillText(`${DD_ITEMS[k].emoji} ${G[k].toFixed(1)}초`, LW - 8, sy); sy += 16; }
    if (G.happy > 0) { g.fillStyle = '#9f1239'; g.fillText(`💛 ${G.happy.toFixed(1)}초`, LW - 8, sy); }
    if (G.fury > 0) { g.fillStyle = '#fca5a5'; g.fillText(`💢 ${Math.max(0, G.fury).toFixed(1)}초`, LW - 8, sy); }

    if (G.flash > 0) { g.fillStyle = `rgba(255,255,255,${G.flash})`; g.fillRect(0, 0, LW, LH); }
    // 팝업
    for (const p of G.pops) {
      g.globalAlpha = Math.max(0, 1 - p.t / 1.1); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `900 ${p.big ? 26 : 16}px system-ui`;
      g.lineWidth = 4; g.strokeStyle = '#451a03'; g.strokeText(p.text, p.x, p.y - p.t * 36);
      g.fillStyle = '#fde047'; g.fillText(p.text, p.x, p.y - p.t * 36); g.globalAlpha = 1;
    }
    if (G.phase === 'ready') {
      g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, LW, LH);
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '900 40px system-ui'; g.fillText(G.readyT > 0.6 ? '준비…' : '피해!', LW / 2, LH * 0.42);
      g.font = '700 13px system-ui'; g.fillText('◀ 왼쪽 · 가운데 아이템 · 오른쪽 ▶', LW / 2, LH * 0.42 + 42);
    }
    if (G.paused && G.phase === 'play') {
      g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(0, 0, LW, LH);
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '900 28px system-ui'; g.fillText('잠깐 멈춤', LW / 2, LH * 0.45);
    }
    $hud.textContent = `💩 ${G.score}점`;
  }

  function frame(ts) {
    G.raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, G.last ? (ts - G.last) / 1000 : 0); G.last = ts;
    if (document.hidden) { G.paused = true; return; }
    if (G.paused) { G.paused = false; return; }   // 돌아온 첫 프레임은 건너뛰어 순간이동 방지
    update(dt);
    draw();
  }

  function stop() {
    cancelAnimationFrame(G.raf);
    window.removeEventListener('resize', fit);
    removeEventListener('keydown', onKey); removeEventListener('keyup', onKey);
    if (ddStop === stop) ddStop = null;
  }
  ddStop = stop;
  cv._dd = { G, update, useItem };   // 시험용
  const back = document.getElementById('gameBack');
  if (back) back.onclick = () => { stop(); startDdong(el); };
  G.raf = requestAnimationFrame(frame);
}
