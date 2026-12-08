// ── 프로야구 (필드 야구) — 스포츠 ─────────────────────────────
// 경기장 전체를 위에서 내려다보는 한 화면에서 타격·투구·수비·주루를 모두 직접 조작한다.
//  · 공격(초, 내 팀): ◀▲▶▼ 타석 안 위치 이동 · A 스윙.
//      공이 맞으면 주자는 한 베이스씩 자동으로 뛰고, 그다음은 A 진루 · B 귀루(방향키를 누른 채면 그 주자만). 뜬공이면 멈춰 지켜본다.
//  · 수비(말): ◀▶ 투수판 위치 · A 투구(누르는 순간 ▲ 빠른 공 · ▼ 느린 공) · 던진 뒤 ◀▶ 누르는 동안 공이 바로 좌우로 움직임.
//      타구가 나오면 공에 가장 가까운 야수(노란 표시)를 방향키로 움직여 잡고,
//      방향키를 누른 채 A 로 송구(▶ 1루 · ▲ 2루 · ◀ 3루 · ▼ 홈). 공을 든 채 베이스를 밟거나 주자를 태그해도 아웃.
//  · 키보드: 방향키, A = Z·스페이스, B = X.
// 좌표는 피트(ft): 홈(0,0), 1루 쪽이 +x, 중견수 쪽이 +y, 공 높이는 z.
// 기록 키: kbo2 (2026-12 판 바뀜 — 옛 'kbo' 기록은 app.js migrate 에서 지움). best = 한 경기 최다 득점.
// 이 파일은 app.js 보다 먼저 읽힌다 — app.js 의 함수(recordStat·escapeHtml·showView 등)는 실행 시점에만 쓴다.

const KBO_TEAMS = [
  { name:'서울 LG', short:'LG',   c1:'#c30452', c2:'#ffffff' },
  { name:'서울 두산', short:'두산', c1:'#12173f', c2:'#ffffff' },
  { name:'서울 키움', short:'키움', c1:'#68222b', c2:'#c8a96b' },
  { name:'인천 SSG', short:'SSG',  c1:'#ce0e2d', c2:'#f5c518' },
  { name:'수원 KT', short:'KT',   c1:'#2b2b2b', c2:'#e01f26' },
  { name:'대전 한화', short:'한화', c1:'#fc4e00', c2:'#111111' },
  { name:'대구 삼성', short:'삼성', c1:'#0a4da2', c2:'#c9d2da' },
  { name:'부산 롯데', short:'롯데', c1:'#0a2856', c2:'#d2001c' },
  { name:'광주 KIA', short:'KIA',  c1:'#ea0029', c2:'#111111' },
  { name:'창원 NC', short:'NC',   c1:'#1d467f', c2:'#a99274' },
];
const KB = {
  BASE: [[0,0],[63.64,63.64],[0,127.28],[-63.64,63.64]],   // 홈·1루·2루·3루
  MOUND: 60.5, G: 32,
  RUN: 28,          // 주자 속도(ft/s)
  LEAD: 0.1,        // 투구 때 주자가 베이스에서 떨어져 있는 거리(베이스 사이의 10%)
  FIELD: 21,        // 야수 속도(외야수는 1.12배)
  REACT: 0.3,       // 타구가 나오고 야수가 움직이기 시작할 때까지(초)
  DRAG: 0.1,        // 공기 저항(뜬 공의 속도가 1초에 10% 줄어듦)
  THROW: 80,        // 송구 속도
  STEER: 5.5,      // 내가 던진 공을 방향키로 옮기는 속도(ft/초) — 투구 0.6~1초 동안 최대 3~5ft
  PLATE: 0.95,      // 스트라이크 판정 — 홈플레이트 가운데에서 좌우 거리
};
// 야수 9명 기본 위치: 투수·포수·1루·2루·3루·유격·좌익·중견·우익
const KB_POS = [[0,58],[0,-5],[64,80],[30,120],[-64,80],[-30,120],[-138,240],[0,285],[138,240]];
// ═════════ 선수 명단(assets/kbo-roster.js 의 KBO_ROSTER — KBO_TEAMS 와 같은 순서) ═════════
const KB_PN = { 1:'투수', 2:'포수', 3:'1루수', 4:'2루수', 5:'3루수', 6:'유격수', 7:'좌익수', 8:'중견수', 9:'우익수', DH:'지명타자' };
const KB_PS = { 1:'투', 2:'포', 3:'1루', 4:'2루', 5:'3루', 6:'유', 7:'좌', 8:'중', 9:'우', DH:'지' };
const kbNm = p => (p && p.n) || '주자';
const kbAvg = p => p && p.rec && p.rec.pa ? p.rec.avg.toFixed(3).replace(/^0/, '') : '-';
// 타자 능력치(0~100, KBO 2026 기록 백분위 — tools/kbo-roster/build.py): con 정확 · pow 파워 · eye 선구 · spd 주력. 없으면 50(보통)
const kbAb = p => (p && p.ab) || { con:50, pow:50, eye:50, spd:50 };
// 타석: 1 = 우타석(3루 쪽에 서서 공을 왼쪽으로 당김) · -1 = 좌타석. 양타는 투수 손 반대쪽 타석(우투수면 좌타석)
const kbSide = (p, pit) => !p ? 1 : p.bat === 'L' ? -1 : p.bat === 'S' ? (pit && pit.thr === 'L' ? 1 : -1) : 1;
const kbBatNm = p => !p ? '' : p.bat === 'L' ? '좌타' : p.bat === 'S' ? '양타' : '우타';
// 기록으로 본 타자 유형 — 정확·파워가 70 이상이면 그 유형
function kbType(p) {
  const a = kbAb(p);
  if (!p || !p.ab) return '';
  if (a.con >= 70 && a.pow >= 70) return '강타자';
  if (a.pow >= 70) return '거포';
  if (a.con >= 70) return '교타자';
  if (a.spd >= 80) return '준족';
  return '';
}
const kbAbTxt = p => { const a = kbAb(p), t = kbType(p); return `${kbBatNm(p)}${t ? ' ' + t : ''} · 정확 ${a.con} 파워 ${a.pow} 주력 ${a.spd}`; };
// 팀 하나의 경기용 명단: 저장해 둔 내 라인업(order·pos·sp)이 있으면 그대로
function kbTeam(ti, saved) {
  const R0 = (typeof KBO_ROSTER !== 'undefined' && KBO_ROSTER[ti]) || { lineup:[], sp:[], bp:[], bench:[] };
  const cp = (p, pos) => ({ ...p, pos: pos != null ? pos : p.pos, home:p.pos, g:{ ab:0, h:0, hr:0, bb:0, k:0 } });
  const pool = [...R0.lineup, ...R0.bench];
  let order = R0.lineup.map(p => cp(p)), bench = R0.bench.map(p => cp(p));
  if (saved && saved.order && saved.order.length === 9) {
    const ps = saved.order.map(id => pool.find(p => p.id === id));
    if (ps.every(Boolean) && new Set(saved.order).size === 9) {
      order = ps.map(p => cp(p, saved.pos && saved.pos[p.id] != null ? saved.pos[p.id] : p.pos));
      bench = pool.filter(p => !saved.order.includes(p.id)).map(p => cp(p));
    }
  }
  const spi = Math.max(0, R0.sp.findIndex(p => saved && p.id === saved.sp));
  const sp = R0.sp.length ? cp(R0.sp[saved && saved.sp != null ? spi : Math.floor(Math.random() * R0.sp.length)]) : null;
  return { ti, order, bench, pit:sp, bp:R0.bp.map(p => cp(p)), out:[], bat:0, pc:0, lim:85 + Math.random() * 20 };
}
const kbLineKey = ti => 'kbo_lineup_' + ti;
// 경기 자동 저장 — 투구마다(새 투구가 시작될 때) 경기 상태를 이 기기에 저장해 두고, 나가거나 앱을 꺼도 다음에 이어서 한다.
//   사용자(프로필)마다 따로. 경기가 끝나면 지운다. 기기 간 동기화는 하지 않는다.
const kbResumeKey = () => 'kbo_resume_' + ((typeof getCurrentUser === 'function' && getCurrentUser() || {}).id || 'x');
function kbLoadResume() {
  try { const d = JSON.parse(localStorage.getItem(kbResumeKey()) || 'null'); return d && d.v === 1 && d.G && d.G.T ? d : null; } catch (_) { return null; }
}
const kbClearResume = () => { try { localStorage.removeItem(kbResumeKey()); } catch (_) {} };
function kbLoadLine(ti) { try { return JSON.parse(localStorage.getItem(kbLineKey(ti)) || 'null'); } catch (_) { return null; } }

const kbFence = th => 400 - 75*Math.min(1, Math.abs(th)/(Math.PI/4));   // 가운데 400ft · 양 끝 325ft
const kbBaseXY = b => KB.BASE[((b % 4) + 4) % 4];
const kbFair = (x, y) => y >= 0 && Math.abs(Math.atan2(x, y)) <= Math.PI/4 + 0.005;

let kbStop = null;
function kbLeave() { if (kbStop) { const f = kbStop; kbStop = null; f(); } }

function kbSnd(kind) {
  if (typeof sfxCtx !== 'function') return;
  const c = sfxCtx(); if (!c || !sfx.master) return;
  const S = { hit:['square',520,170,0.12,0.16], foul:['square',300,200,0.08,0.08], catch:['triangle',330,250,0.06,0.14],
              throw:['sine',620,420,0.05,0.07], out:['square',240,120,0.18,0.12], safe:['triangle',700,900,0.08,0.09],
              run:['sine',880,1180,0.14,0.12], hr:['square',400,1000,0.45,0.16], mitt:['triangle',180,120,0.05,0.16] }[kind];
  if (!S) return;
  const t = c.currentTime, o = c.createOscillator(), g = c.createGain();
  o.type = S[0]; o.frequency.setValueAtTime(S[1], t); o.frequency.exponentialRampToValueAtTime(S[2], t + S[3]);
  g.gain.setValueAtTime(S[4], t); g.gain.exponentialRampToValueAtTime(0.001, t + S[3] + 0.05);
  o.connect(g); g.connect(sfx.master); o.start(t); o.stop(t + S[3] + 0.08);
}

function startKbo(el) {
  kbLeave();
  const AUTO = !!window.__kbAuto;          // 시험용: 양 팀 모두 컴퓨터(kbotest.html)
  const SPEED = window.__kbSpeed || 1;     // 시험용: 시간 배속
  const G = { away:0, home:1, inning:1, half:0, outs:0, b:0, s:0, bases:[false,false,false],
              rA:0, rH:0, pc:[0, 0], over:false, msg:'', st:{ h:0, hr:0, xb:0, k:0, bb:0, pitches:0, contact:0, foul:0 } };
  if (window.__kbTest) window.__kbG = G;     // 시험 페이지에서 상태 확인용
  const userBats = () => G.half === 0;                // 내 팀 = 원정(선공)
  const userField = () => G.half === 1;
  const cpuBat = () => AUTO || !userBats();
  const cpuField = () => AUTO || !userField();
  const batTeam = () => KBO_TEAMS[G.half === 0 ? G.away : G.home];
  const fldTeam = () => KBO_TEAMS[G.half === 0 ? G.home : G.away];
  const scoreRun = n => { if (G.half === 0) G.rA += n; else G.rH += n; };
  // 명단: G.T[0] 원정 · G.T[1] 홈. 공격 팀 = G.T[G.half]
  const bT = () => G.T[G.half], fT = () => G.T[1 - G.half];
  const curBat = () => bT().order[bT().bat % 9];
  const nextBat = () => { bT().bat = (bT().bat + 1) % 9; };
  const myT = () => G.T[0];                                   // 내 팀 = 원정(선공)
  const batSide = () => kbSide(curBat(), fT().pit);
  // 지금 상태 저장 — 베이스의 주자는 선수 객체라 id 로 바꿔 저장하고, 불러올 때 공격 팀 명단에서 다시 찾는다
  function saveGame() {
    if (AUTO || !G.T || G.over) return;
    const bases = G.bases.map(b => b && b.id != null ? { id:b.id } : b);
    const { T, ...rest } = G;
    try { localStorage.setItem(kbResumeKey(), JSON.stringify({ v:1, at:Date.now(), G:{ ...rest, bases, T } })); } catch (_) {}
  }
  function loadGame(d) {
    const g = JSON.parse(JSON.stringify(d.G));
    const t = g.T[g.half], all = [...t.order, ...t.out, ...t.bench];
    g.bases = g.bases.map(b => b && b.id != null ? (all.find(p => p.id === b.id) || true) : b);
    Object.assign(G, g, { over:false });
  }
  const runSp = r => KB.RUN * (0.9 + 0.2 * kbAb(r && r.pl).spd / 100);   // 주력 0~100 → 기본 속도의 0.9~1.1배
  // 교체: 나간 선수 자리(타순·수비 위치·베이스)에 들어온 선수. 나간 선수는 다시 못 나온다
  function subIn(t, oldP, newP) {
    const i = t.order.indexOf(oldP);
    if (i >= 0) { newP.pos = oldP.pos; t.order[i] = newP; }
    t.bench = t.bench.filter(x => x !== newP); t.out.push(oldP);
    G.bases = G.bases.map(b => b === oldP ? newP : b);
    if (P) for (const r of P.runners) if (r.pl === oldP) r.pl = newP;
  }
  function changePitcher(t, np) {
    t.out.push(t.pit); t.pit = np; t.pc = 0; t.bp = t.bp.filter(x => x !== np);
  }
  // 컴퓨터 팀 투수 교체: 새 타자가 나올 때만. 선발은 85~105구, 구원은 20~30구(마무리는 끝까지)
  function cpuBullpen() {
    const t = fT();
    if (!t.pit || !t.bp.length || G.b || G.s) return;
    const sp = t.pit.role === 'SP';
    if (sp ? t.pc < t.lim : t.pc < 20 + (t.pit.id % 10)) return;
    const np = t.bp.length > 1 && G.inning < 9 ? t.bp[0] : t.bp[t.bp.length - 1];
    if (!sp && np.role === 'CL' && G.inning < 8) return;      // 마무리는 8회 이후에만
    changePitcher(t, np);
    G.msg = `${KBO_TEAMS[t.ti].short} 투수 교체 — ${np.n}`; flash('투수 교체', '#93c5fd');
  }
  const R = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const randn = () => { let u = 0; for (let i = 0; i < 6; i++) u += Math.random(); return (u - 3) / 1.0; };

  let raf = null, lastT = 0, P = null, cv = null, ctx = null, alive = true;
  const input = { u:0, d:0, l:0, r:0 }; let pressA = false, pressB = false;
  let keyOff = null;
  const S0 = 1.3, Y0 = 108;                 // 기본 화면: 내야가 크게, 외야수는 위쪽 가장자리
  const cam = { x:0, y:80, s:1.8, wide:false };
  const SWING_HIT = 0.14;                  // 스윙 시작부터 배트가 공을 만나는 순간까지(초)

  // ═════════ 한 투구(=한 플레이) 상태 ═════════
  function newPitch() {
    const f = KB_POS.map(([x, y], i) => ({ i, x, y, hx:x, hy:y, tx:x, ty:y, pose:0 }));
    const runners = [];
    for (let i = 2; i >= 0; i--) if (G.bases[i]) runners.push({ pos:i+1, goal:i+1, last:i+1, orig:i+1, forced:false, ret:null, batter:false, id:i+1, pl:G.bases[i] });
    P = { phase:'pre', t:0, wait:R(1.0, 1.9), f, runners, ball:null, holder:null, ctrl:null, chaser:null,
          chT:0, holdT:0, endT:0, batter:{ x:-3.4 * batSide(), y:0, swing:-1 }, side:batSide(), px:0, pitchSpd:0, cross:null,
          swung:false, cpuSwing:false, cpuSwingY:0, outsPlay:0, runsPlay:0, forceThird:false,
          flash:null, deadT:0, result:null, hitBase:0, playT:0, fly:false, ev:[] };
    // 수비 시프트 없이 기본 위치에서 살짝 흔들어 매번 같은 그림이 되지 않게
    for (const q of P.f) if (q.i >= 2) { q.x += R(-4, 4); q.y += R(-4, 4); q.tx = q.x; q.ty = q.y; }
    if (cpuField()) cpuBullpen();
    saveGame();                                                    // 투구마다 자동 저장(투수 교체까지 반영한 뒤)
    if (cpuField()) P.px = R(-3.5, 3.5);
    P.f[0].x = P.px; P.f[0].y = KB.MOUND - 2;
    if (cpuBat()) {                                                // 컴퓨터 주자는 투구 전에 리드(견제로 잡을 수 있게)
      for (const r of P.runners) { r.pos = r.orig + (r.orig === 3 ? R(0.04, 0.09) : R(0.06, 0.15)); r.goal = r.pos; }
      if (G.bases[0]) { P.f[2].x = 61; P.f[2].y = 67; P.f[2].hx = 61; P.f[2].hy = 67; }   // 1루수가 주자를 묶는다
    }
    hud();
  }

  // ═════════ 투구 ═════════
  function throwPitch(spd, tx, ax) {
    const z0 = 5.2, T = 56 / spd;
    const vx = (tx - P.px - 0.5 * ax * T * T) / T;
    P.ball = { x:P.px, y:56, z:z0, vx, vy:-spd, vz:(2.6 - z0) / T, ax, kind:'pitch', held:false };   // 무릎~가슴 높이로
    P.pitchSpd = spd; P.phase = 'pitch'; P.t = 0; G.st.pitches++; fT().pc++;   // 투구 수(지금 수비 팀 투수)
    if (cpuBat()) {                                   // 컴퓨터 타자: 직구 궤적만 보고 판단한다(변화구에 속는다)
      const pred = P.px + vx * T;
      const strikeLike = Math.abs(pred) <= KB.PLATE + 0.25, a = kbAb(curBat());
      P.cpuSwing = Math.random() < (strikeLike ? 0.74 : 0.34 - 0.2 * a.eye / 100);   // 선구가 좋으면 볼에 덜 속는다(14~34%)
      P.cpuSwingY = P.batter.y + spd * SWING_HIT + randn() * spd * 0.035 * (1.25 - 0.5 * a.con / 100);   // 정확이 좋으면 타이밍이 덜 흔들린다
    }
  }
  function cpuPitch() {
    const spd = [86, 74, 60][Math.random() * 3 | 0] + R(-3, 3);
    const tx = Math.random() < 0.62 ? R(-0.9, 0.9) : (Math.random() < 0.5 ? -1 : 1) * R(1.1, 2.3);
    const ax = Math.random() < 0.45 ? 0 : R(-12, 12);
    throwPitch(spd, tx, ax);
  }

  // ═════════ 타격 ═════════
  function contact(dyb, reach, bunt) {
    const ty = dyb / 3.2, re = (reach - 2.9) / 2.1, ab = kbAb(curBat()), con = ab.con / 100, pw = ab.pow / 100;
    let q = 1 - (0.68 - 0.16 * con) * Math.abs(ty) - (0.73 - 0.16 * con) * Math.abs(re) + R(-0.08, 0.08);   // 정확이 좋으면 빗맞아도 덜 나빠진다
    q = clamp(q, 0, 1);
    // + 쪽 = 우익수 방향. 일찍 맞으면 당겨친다 — 우타는 좌익수 쪽, 좌타는 우익수 쪽(P.side 로 뒤집음)
    // 당겨치는 성향(실제 타자들처럼, 파워 타자일수록 더)도 더한다
    let th = P.side * (-ty * 0.8 + re * 0.3 - 0.05 - 0.1 * pw) + R(-1, 1) * (0.12 + 0.3 * (1 - q));
    let a; const r = Math.random();
    if (q > 0.75) a = R(4, 36);
    else if (q > 0.45) a = r < 0.5 ? R(-12, 10) : R(10, 42);
    else a = r < 0.55 ? R(-22, 2) : r < 0.82 ? R(42, 74) : R(-6, 24);
    if (q < 0.18 && Math.random() < 0.5) th = (Math.random() < 0.5 ? -1 : 1) * R(0.85, 2.4);   // 빗맞아 파울
    if (!bunt && a > 0) a += (pw - 0.5) * 6;                       // 파워 타자는 공을 더 띄운다
    let v = (40 + 100 * q) * (0.84 + 0.22 * pw) + R(-5, 5);         // 파워 → 타구 속도 0.84~1.06배(멀리 날아감)
    if (bunt) {                                                    // 번트: 약하게 앞으로 굴린다(가끔 파울)
      v = R(16, 30); a = R(-14, 2);
      th = Math.random() < 0.22 ? (Math.random() < 0.5 ? -1 : 1) * R(0.85, 1.4) : R(-0.65, 0.65);
      P.bunted = true;
    }
    const ar = a * Math.PI / 180, vh = v * Math.cos(ar);
    const b = P.ball;
    Object.assign(b, { kind:'batted', vx:vh * Math.sin(th), vy:vh * Math.cos(th), vz:v * Math.sin(ar), z:3, ax:0,
                       bounced:false, fair:null, by:null, byT:0 });
    P.phase = 'play'; P.playT = 0; P.fly = a >= 14; P.launch = a; G.st.contact++;
    if (AUTO) P.log = { q:+q.toFixed(2), a:Math.round(a), v:Math.round(v), th:+th.toFixed(2), side:P.side, con:ab.con, pow:ab.pow };
    kbSnd('hit');
    // 주자: 타자 주자는 1루로. 밀려나는(포스) 주자 표시
    const occ = [false, false, false, false];
    for (const r of P.runners) occ[r.orig] = true;
    const br = { pos:P.side < 0 ? 0.03 : 0, goal:1, last:0, orig:0, forced:true, ret:null, batter:true, id:0, pl:curBat() };
    P.runners.push(br);
    for (const r of P.runners) if (!r.batter) {
      if (Number.isInteger(r.pos)) r.pos += KB.LEAD;            // 리드하고 있던 만큼 앞에서 출발(투구 전에 이미 리드했으면 그대로)
      let forced = true; for (let k = 1; k < r.orig; k++) if (!occ[k]) forced = false;
      r.forced = forced;
      if (!cpuBat()) r.goal = P.fly ? r.pos : r.orig + 1;      // 내 주자: 땅볼·직선타는 한 베이스 자동, 뜬공이면 그 자리에 멈춰 지켜본다(A 진루·B 귀루)
      else r.goal = P.fly ? Math.max(r.pos, r.orig + 0.45) : r.orig + 1;   // 컴퓨터 주자: 뜬공이면 반쯤 나가서 기다린다
    }
    sortRunners();
    pickChaser(true);
  }
  const sortRunners = () => P.runners.sort((a, b) => b.pos - a.pos);

  // ═════════ 견제 ═════════
  const PICK_COVER = { 1:2, 2:5, 3:4 };                            // 1루수·유격수·3루수가 받는다
  function startPickoff(k) {
    const p = P.f[0], [bx, by] = kbBaseXY(k);
    const d = Math.hypot(bx - p.x, by - p.y), T = d / KB.THROW;
    P.ball = { x:p.x, y:p.y, z:5, vx:(bx - p.x) / T, vy:(by - p.y) / T, vz:(0.5 * KB.G * T * T - 1) / T, kind:'pick', thrown:true, toBase:k, by:0, held:false };
    P.phase = 'pickoff'; P.pk = { k, t:0, react:R(0.12, 0.45) }; kbSnd('throw');
  }
  function stepPickoff(dt) {
    const pk = P.pk, b = P.ball, [bx, by] = kbBaseXY(pk.k);
    pk.t += dt;
    if (!b.held) { b.vz -= KB.G * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; if (b.z <= 0) { b.z = 0; b.vx *= 0.5; b.vy *= 0.5; } }
    const cv = P.f[PICK_COVER[pk.k]];
    moveTo(cv, bx + (pk.k === 1 ? -1.2 : pk.k === 3 ? 1.2 : 0), by, KB.FIELD * 1.2, dt);
    const r = P.runners.find(x => x.orig === pk.k);
    if (r && pk.t > pk.react && r.pos > pk.k) r.pos = Math.max(pk.k, r.pos - runSp(r) * 1.1 / 90 * dt);   // 주자가 몸을 날려 귀루
    if (!b.held && Math.hypot(b.x - cv.x, b.y - cv.y) < 3.6 && b.z < 8) {
      b.held = true; kbSnd('catch');
      if (r && r.pos - pk.k > 0.02) {                               // 태그가 먼저 — 견제 아웃
        G.outs++; G.bases[pk.k - 1] = false; P.runners.splice(P.runners.indexOf(r), 1);
        G.msg = `견제 아웃! (${pk.k}루)`; flash('견제 아웃!', '#fca5a5'); kbSnd('out');
      } else { G.msg = '견제 — 세이프'; flash('세이프', '#86efac'); }
      P.phase = 'dead'; P.deadT = 0.4; P.result = 'pick'; hud(); return;
    }
    if (pk.t > 2.5) { G.msg = '견제 — 세이프'; P.phase = 'dead'; P.deadT = 0.4; P.result = 'pick'; hud(); }
  }

  // ═════════ 공 물리 ═════════
  function stepBall(b, dt) {
    if (b.z > 0.5 && b.kind === 'batted') { const k = 1 - KB.DRAG * dt; b.vx *= k; b.vy *= k; }
    b.vz -= KB.G * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    if (b.z <= 0) {
      b.z = 0;
      if (b.thrown) b.toBase = null;                               // 송구가 땅에 떨어짐(빠짐) — 이제 가까운 야수가 쫓는다
      if (b.kind === 'batted' && !b.bounced) {
        b.bounced = true;
        if (b.fair === null) b.fair = kbFair(b.x, b.y) || (Math.hypot(b.x, b.y) < 60 && b.y > 0 && Math.abs(Math.atan2(b.x, b.y)) < Math.PI/4 + 0.12);
      }
      if (b.vz < -7) { b.vz = -b.vz * 0.4; b.vx *= 0.7; b.vy *= 0.7; }
      else {
        b.vz = 0; const sp = Math.hypot(b.vx, b.vy);
        if (sp > 0) { const ns = Math.max(0, sp - 26 * dt); b.vx *= ns / sp; b.vy *= ns / sp; }
      }
    }
    const d = Math.hypot(b.x, b.y), th = Math.atan2(b.x, b.y);
    const wall = Math.abs(th) <= Math.PI/4 ? kbFence(th) : Math.max(70, 325 - (Math.abs(th) - Math.PI/4) / 1.0 * 240);
    if (d >= wall) {
      if (b.kind === 'batted' && !b.bounced && b.z > 9 && Math.abs(th) <= Math.PI/4) return 'hr';
      const k = (wall - 1) / d; b.x *= k; b.y *= k; b.vx *= -0.3; b.vy *= -0.3;
      if (b.kind === 'batted' && !b.bounced) { b.bounced = true; if (b.fair === null) b.fair = Math.abs(th) <= Math.PI/4; }   // 펜스 맞고 나온 공 — 잡아도 뜬공 아웃 아님
    }
    if (b.y < -60) { b.y = -60; b.vy = Math.abs(b.vy) * 0.3; }
    return null;
  }
  // 공이 앞으로 어디로 가는지 — 잡을 야수를 고를 때 쓴다(펜스는 무시하는 근사)
  function predict(b, sec) {
    const s = { x:b.x, y:b.y, z:b.z, vx:b.vx, vy:b.vy, vz:b.vz, bounced:b.bounced, kind:'sim' }, out = [];
    const dt = 1/20;
    const drag = b.kind === 'batted' ? 1 - KB.DRAG * dt : 1;
    for (let t = 0; t < sec; t += dt) {
      if (s.z > 0.5) { s.vx *= drag; s.vy *= drag; }
      s.vz -= KB.G * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      if (s.z <= 0) { s.z = 0; if (s.vz < -7) { s.vz = -s.vz * 0.4; s.vx *= 0.7; s.vy *= 0.7; }
        else { s.vz = 0; const sp = Math.hypot(s.vx, s.vy); if (sp > 0) { const ns = Math.max(0, sp - 26 * dt); s.vx *= ns / sp; s.vy *= ns / sp; } } }
      const d = Math.hypot(s.x, s.y), th = Math.atan2(s.x, s.y);
      if (Math.abs(th) <= Math.PI/4 && d >= kbFence(th)) { const k = (kbFence(th) - 1) / d; s.x *= k; s.y *= k; s.vx *= -0.3; s.vy *= -0.3; }
      out.push({ t: t + dt, x:s.x, y:s.y, z:s.z });
    }
    return out;
  }
  // 공을 가장 먼저 잡을 수 있는 야수 → P.chaser, 그 지점 → P.chasePt
  function pickChaser(force) {
    if (!P.ball || P.ball.held) return;
    // 베이스로 던진 공(아직 공중): 그 베이스를 맡은 야수가 베이스에 서서 받는다 — 앞으로 나와 받으면 포스 아웃이 안 되므로
    if (P.ball.thrown && P.ball.toBase != null && P.ball.z > 0.3) {
      const k = P.ball.toBase; P.chaser = null;
      const i = P.ball.toCover != null ? P.ball.toCover : k === 'P' ? 0 : coverMap()[k];
      if (i != null && i !== P.ball.by) {
        const [bx, by] = k === 'P' ? [P.f[0].x, P.f[0].y] : kbBaseXY(k);
        P.chaser = i; P.chasePt = { x:bx, y:by };
      }
      if (userField() && !AUTO) P.ctrl = null;
      return;
    }
    const path = predict(P.ball, 7);
    let best = null;
    for (const q of P.f) {
      if (q.i === 1 && P.ball.y > 40) continue;                    // 포수는 홈 근처 공만
      if (P.ball.thrown && P.ball.by === q.i) continue;
      const sp = KB.FIELD * (q.i >= 6 ? 1.12 : 1);
      let hit = null;
      for (const p of path) if (p.z < 7.5 && Math.hypot(p.x - q.x, p.y - q.y) / sp <= p.t + 0.05) { hit = p; break; }
      const end = path[path.length - 1];
      const tm = hit ? hit.t : Math.hypot(end.x - q.x, end.y - q.y) / sp + 0.5;
      if (!best || tm < best.tm) best = { q, tm, pt: hit || end };
    }
    if (!best) return;
    // 송구된 공은 받을 사람(커버 들어간 야수)이 있으면 그 사람이 잡는다
    if (!force && P.chaser != null && P.chaser !== best.q.i && P.ctrl === P.chaser && (input.u || input.d || input.l || input.r)) return;   // 조작 중이면 바꾸지 않음
    P.chaser = best.q.i; P.chasePt = best.pt;
    if (userField() && !AUTO) P.ctrl = (P.ball.thrown || P.chaser >= 6) ? null : P.chaser;   // 송구 중·외야 타구는 야수가 알아서(잡은 뒤 송구는 내가)
  }

  // ═════════ 주자 ═════════
  const onBase = r => Math.abs(r.pos - r.goal) < 1e-6 && Number.isInteger(r.goal);
  function runnerXY(r) {
    const a = Math.floor(r.pos), f = r.pos - a;
    const p0 = kbBaseXY(a), p1 = kbBaseXY(a + 1);
    return [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f];
  }
  function stepRunners(dt) {
    for (const r of [...P.runners]) {
      if (r.pos === r.goal) continue;
      const sp = runSp(r) / 90 * dt;
      const dir = r.goal > r.pos ? 1 : -1;
      const np = dir > 0 ? Math.min(r.goal, r.pos + sp) : Math.max(r.goal, r.pos - sp);
      if (dir > 0 && Math.floor(np) > Math.floor(r.pos + 1e-9)) r.last = Math.floor(np);   // 베이스를 밟고 지나감
      if (dir > 0 && Number.isInteger(np) && np > r.last) r.last = np;
      r.pos = np;
      if (r.ret != null && r.pos <= r.ret + 1e-6) { r.ret = null; r.last = r.pos; }      // 태그업(귀루) 완료
      if (r.forced && r.pos >= r.orig + 1 - 1e-6) r.forced = false;                      // 밀려 간 베이스에 닿으면 포스 끝 — 이후엔 태그해야 아웃
      if (r.batter && r.pos >= 1 && !r.reached1) { r.reached1 = true; }
      if (r.pos >= 4) { score(r); }
    }
  }
  function score(r) {
    P.runners.splice(P.runners.indexOf(r), 1);
    scoreRun(1); P.runsPlay++; kbSnd('run'); hud();
    flash('득점! 🏃', '#fde047');
  }
  // 앞 주자와 같은 베이스로 가지 않게 — 뒤 주자가 오면 앞 주자는 밀려서 더 간다(포스)
  function fixGoals() {
    sortRunners();
    for (let k = 1; k < P.runners.length; k++) {
      const lead = P.runners[k - 1], tr = P.runners[k];
      if (tr.goal < lead.goal || lead.goal >= 4) continue;
      if (lead.forced) lead.goal = Math.min(4, tr.goal + 1);                       // 밀려서 다음 베이스로
      else tr.goal = Math.max(lead.goal - 1, tr.last >= 1 ? 1 : 0);                // 앞이 막혀 멈춤
    }
  }
  // 컴퓨터 주자의 판단: 다음 베이스까지 걸리는 시간 vs 공이 그 베이스에 가는 시간
  function ballEta(base) {
    const [bx, by] = kbBaseXY(base);
    const b = P.ball;
    if (b.held) { const h = P.f[P.holder]; return Math.hypot(h.x - bx, h.y - by) / KB.THROW + 0.45; }
    if (b.thrown) return Math.hypot(b.x - bx, b.y - by) / KB.THROW + 0.2;
    const c = P.chaser != null ? P.f[P.chaser] : null;
    const pt = P.chasePt || b;
    const reach = c ? Math.hypot(pt.x - c.x, pt.y - c.y) / KB.FIELD : 1;
    return Math.max(reach, 0) + Math.hypot(pt.x - bx, pt.y - by) / KB.THROW + 0.7;
  }
  function cpuRun() {
    const b = P.ball;
    for (const r of P.runners) {
      if (r.ret != null) { r.goal = r.ret; continue; }
      const moving = r.pos !== r.goal;
      // 뜬공이 아직 공중이면 주자는 반쯤만 나가서 기다린다(잡히면 돌아가고, 떨어지면 뛴다)
      if (!r.batter && P.fly && b && !b.bounced && !b.caughtFly) { r.goal = Math.max(Math.min(r.pos, r.orig + 0.45), Math.min(r.orig + 0.45, r.goal)); continue; }
      if (!Number.isInteger(r.goal)) r.goal = Math.ceil(r.goal);
      if (r.pos >= 4) continue;
      if (moving && (r.goal < r.pos || r.goal - r.pos > 0.18)) continue;   // 달리는 중엔 베이스 바로 앞에서 한 번 더 판단(돌아 뛰기)
      const next = (moving ? r.goal : Math.floor(r.pos)) + 1;
      if (next > 4) continue;
      const tr = (next - r.pos) * 90 / runSp(r);
      const tt = ballEta(next);
      const margin = next === 4 ? 0.2 : 0.6;
      if (tr + margin < tt) r.goal = next;
    }
  }

  // ═════════ 아웃 ═════════
  function out(r, why) {
    const i = P.runners.indexOf(r); if (i >= 0) P.runners.splice(i, 1);
    G.outs++; P.outsPlay++; kbSnd('out'); hud();
    for (const q of P.runners) if (q.orig > r.orig) q.forced = false;   // 뒤 주자(타자 포함)가 아웃되면 앞 주자들은 더 이상 밀리지 않는다(포스 해제)
    if (why === 'force' && G.outs >= 3) P.forceThird = true;
    if (r.batter && !r.reached1 && G.outs >= 3) P.forceThird = true;
    flash(why === 'fly' ? '아웃! (뜬공)' : why === 'tag' ? '태그 아웃!' : why === 'off' ? '귀루 실패 아웃!' : '포스 아웃!', '#fca5a5');
    P.ev.push(r.batter ? 'batterOut' : 'runnerOut');
    if (r.batter) P.batterOut = why;
    if (AUTO && P.log) (P.log.outs = P.log.outs || []).push(`${why}:o${r.orig}p${r.pos.toFixed(2)}g${r.goal}f${r.forced ? 1 : 0}t${P.playT.toFixed(1)}by${P.holder}`);
  }
  function checkOuts() {
    if (P.holder == null) return;
    const h = P.f[P.holder];
    for (const r of [...P.runners]) {
      if (G.outs >= 3) return;
      // 베이스 밟기: 포스 주자·귀루 못 한 주자
      for (let k = 0; k <= 3; k++) {
        const [bx, by] = kbBaseXY(k);
        if (Math.hypot(h.x - bx, h.y - by) > 4.2) continue;
        const kk = k === 0 ? 4 : k;
        if (r.forced && kk === r.orig + 1 && r.pos < kk) { out(r, 'force'); break; }   // 포스 아웃: 밀려서 가야 하는 바로 다음 베이스, 아직 못 닿았을 때만
        if (r.ret === k && r.pos > k + 1e-6) { out(r, 'off'); break; }
      }
      if (!P.runners.includes(r)) continue;
      // 태그: 베이스에 붙어 있지 않은 주자
      const [rx, ry] = runnerXY(r);
      const near = Math.abs(r.pos - Math.round(r.pos)) < 0.025;
      if (!near && Math.hypot(h.x - rx, h.y - ry) < 3.6) out(r, 'tag');
    }
  }

  // ═════════ 수비 ═════════
  function coverMap() {
    const busy = new Set([P.chaser, P.holder].filter(v => v != null));
    const pick = (...c) => c.find(i => !busy.has(i));
    const left = P.ball && P.ball.x < 0;
    const m = {};
    m[1] = pick(2, 0, 3);                       // 1루: 1루수(쫓아가면 투수)
    m[2] = left ? pick(3, 5) : pick(5, 3);       // 2루: 반대쪽 내야수
    m[3] = pick(4, 5, 0);                       // 3루
    m[0] = pick(1, 0);                          // 홈: 포수
    return m;
  }
  function moveTo(q, tx, ty, sp, dt) {
    const dx = tx - q.x, dy = ty - q.y, d = Math.hypot(dx, dy);
    if (d < 0.3) return;
    const s = Math.min(d, sp * dt); q.x += dx / d * s; q.y += dy / d * s;
  }
  function stepFielders(dt) {
    const cov = coverMap(), covBy = {};
    for (const k in cov) if (cov[k] != null) covBy[cov[k]] = +k;
    for (const q of P.f) {
      const sp = KB.FIELD * (q.i >= 6 ? 1.12 : 1);
      if (P.ctrl === q.i && !cpuField()) {                         // 내가 조작하는 야수
        const dx = (input.r ? 1 : 0) - (input.l ? 1 : 0), dy = (input.u ? 1 : 0) - (input.d ? 1 : 0);
        if ((dx || dy) && !(q.runTo && P.playT < (P.runLock || 0))) { const n = Math.hypot(dx, dy); q.x += dx / n * sp * 1.05 * dt; q.y += dy / n * sp * 1.05 * dt; P.idle = 0; q.runTo = null; }
        else if (q.runTo && P.holder === q.i) moveTo(q, q.runTo[0], q.runTo[1], sp * 1.1, dt);     // A 로 '직접 밟기'를 골랐으면 베이스까지 자동으로
        else {                                                      // 손을 떼고 있으면 알아서 공 쪽으로(내야·외야 모두 자동 추적, 방향키로 언제든 직접 조작)
          P.idle = (P.idle || 0) + dt;
          if (P.idle > 0.12 && P.holder !== q.i && P.chasePt && P.playT > KB.REACT) moveTo(q, P.chasePt.x, P.chasePt.y, sp, dt);
        }
        continue;
      }
      if (P.playT < (q.i === 0 ? 0.75 : q.i >= 6 ? 0.55 : KB.REACT) && !P.ball.thrown) continue;   // 타구 직후 반응 시간(투수는 던진 뒤라, 외야수는 타구 판단에 더 늦다)
      if (P.holder === q.i) {                                       // 공을 든 컴퓨터 야수
        if (q.runTo) moveTo(q, q.runTo[0], q.runTo[1], sp, dt);
        continue;
      }
      if (P.chaser === q.i && P.chasePt) { moveTo(q, P.chasePt.x, P.chasePt.y, sp * (P.ball && P.ball.thrown ? COVER_SP : 1), dt); continue; }
      if (covBy[q.i] != null) { const [bx, by] = kbBaseXY(covBy[q.i]); moveTo(q, bx + (covBy[q.i] === 1 ? -1.5 : covBy[q.i] === 3 ? 1.5 : 0), by + (covBy[q.i] === 0 ? -1 : 0), sp, dt); continue; }
      if (q.i >= 6 && P.chaser != null && P.ball) {                // 외야수: 공 쪽으로 백업
        moveTo(q, (q.hx * 2 + P.ball.x) / 3, (q.hy * 2 + P.ball.y) / 3, sp * 0.7, dt); continue;
      }
      moveTo(q, q.hx, q.hy, sp * 0.6, dt);
    }
  }
  const COVER_SP = 1.25;                                         // 송구를 받으러 베이스로 들어가는 야수는 전력으로
  function throwTo(base) {                                       // base: 0~3 베이스, 'P' 투수에게
    const h = P.f[P.holder]; const [bx, by] = base === 'P' ? [P.f[0].x, P.f[0].y] : kbBaseXY(base);
    const ci = base === 'P' ? 0 : coverMap()[base];               // 받을 야수(공 든 사람은 빼고 고른다)
    const d = Math.max(1, Math.hypot(bx - h.x, by - h.y));
    let T = d / KB.THROW;
    if (ci != null && ci !== P.holder) {                           // 받을 야수가 아직 멀면 그가 닿는 때에 맞춰(너무 느린 공은 안 되게)
      const c = P.f[ci], eta = Math.hypot(bx - c.x, by - c.y) / (KB.FIELD * COVER_SP);
      T = Math.max(T, Math.min(eta + 0.12, d / 35));
    }
    const b = P.ball;
    Object.assign(b, { held:false, thrown:true, toBase:base, toCover:ci, by:P.holder, byT:P.playT, x:h.x, y:h.y, z:5,
                       vx:(bx - h.x) / T, vy:(by - h.y) / T, vz:(0.5 * KB.G * T * T - 1) / T });
    h.runTo = null; P.holder = null; P.holdT = 0; kbSnd('throw');
    P.chaser = null; pickChaser(true);
  }
  function catchBall(q) {
    const b = P.ball;
    const inAir = b.kind === 'batted' && !b.bounced && !b.thrown;
    b.held = true; b.thrown = false; b.vx = b.vy = b.vz = 0;
    P.holder = q.i; P.holdT = 0; P.chaser = null;
    if (!cpuField()) P.ctrl = q.i;
    kbSnd('catch');
    if (inAir) {                                                   // 뜬공·직선타 아웃 — 파울 뜬공도 아웃
      b.caughtFly = true; b.bounced = true; b.fair = true;
      const br = P.runners.find(r => r.batter);
      if (br) out(br, 'fly');
      for (const r of P.runners) { r.forced = false; if (r.pos > r.orig) { r.ret = r.orig; r.goal = r.orig; } else r.ret = null; }
    }
  }
  // 공을 든 컴퓨터 야수: 잡을 수 있는 주자를 골라 던지거나 직접 밟는다
  function cpuHolder() {
    if (P.holdT < 0.6) return;                                     // 공을 빼서 던질 준비
    const h = P.f[P.holder];
    let best = null;
    for (const r of P.runners) {
      let k = null, need = 0;
      if (r.ret != null && r.pos > r.ret) { k = r.ret; need = 0; }
      else if (r.pos !== r.goal && r.goal > r.pos) { k = r.goal % 4; need = r.forced ? 0 : 0.35; }
      if (k == null) continue;
      const kk = k === 0 ? 4 : k;
      const [bx, by] = kbBaseXY(k);
      const tr = (r.ret != null ? (r.pos - r.ret) : (kk - r.pos)) * 90 / runSp(r);
      const dSelf = Math.hypot(bx - h.x, by - h.y);
      const tt = Math.min(dSelf / KB.FIELD, dSelf / KB.THROW + 0.3) + need;
      if (tt < tr && (!best || kk > best.kk)) best = { k, kk, dSelf };
    }
    if (best) {
      if (best.dSelf < 22 || coverMap()[best.k] === h.i) h.runTo = kbBaseXY(best.k);
      else throwTo(best.k);
      return;
    }
    h.runTo = null;
    // 뛰고 있는 주자가 있으면 그 앞 베이스로 던져 묶어 둔다
    const run = P.runners.filter(r => r.pos !== r.goal && r.goal > r.pos).sort((a, b) => b.goal - a.goal)[0];
    if (run && P.holdT > 0.5) {
      const k = run.goal % 4, [bx, by] = kbBaseXY(k);
      if (Math.hypot(bx - h.x, by - h.y) > 10) throwTo(k);
    }
  }

  // ═════════ 플레이 끝 ═════════
  function flash(text, color) { P.flash = { text, color: color || '#fff', t: 1.3 }; }
  function endPitch(res) {
    if (P.phase === 'dead') return;
    P.phase = 'dead'; P.deadT = 0; P.result = res;
    const bp = curBat(), nm = kbNm(bp);
    const kOut = m => { G.outs++; G.st.k++; if (bp) { bp.g.ab++; bp.g.k++; } G.msg = `${nm} ${m}`; flash('삼진!', '#fca5a5'); kbSnd('out'); resetCount(); nextBat(); };
    if (res === 'ball') { G.b++; if (G.b >= 4) { walk(); G.st.bb++; if (bp) bp.g.bb++; G.msg = `${nm} 볼넷! 출루`; flash('볼넷', '#86efac'); nextBat(); } else { G.msg = '볼'; flash('볼', '#86efac'); } }
    else if (res === 'strike') { G.s++; if (G.s >= 3) kOut('삼진 아웃! ⚾'); else { G.msg = P.swung ? '헛스윙 스트라이크' : '스트라이크'; flash('스트라이크', '#fde047'); } }
    else if (res === 'foul' && P.bunted && G.s >= 2) kOut('스리번트 파울 — 삼진 아웃!');
    else if (res === 'foul') { G.st.foul++; if (G.s < 2) G.s++; G.msg = '파울'; flash('파울', '#e2e8f0'); kbSnd('foul'); }
    hud();
  }
  function walk() {
    const B = G.bases; let r = 0;                                // 밀려나는 주자만 한 베이스씩(누가 어디 있는지 그대로 옮긴다)
    if (B[0]) { if (B[1]) { if (B[2]) r++; B[2] = B[1]; } B[1] = B[0]; }
    B[0] = curBat() || true; scoreRun(r); resetCount();
  }
  const resetCount = () => { G.b = 0; G.s = 0; };
  function endPlay(hr) {
    if (P.phase === 'dead') return;
    const bp = curBat(), g = bp ? bp.g : { ab:0, h:0, hr:0 };
    g.ab++;
    if (hr) {                                                     // 홈런: 모든 주자와 타자 득점
      const n = P.runners.length; scoreRun(n); P.runsPlay += n; P.runners = []; G.st.h++; G.st.hr++; g.h++; g.hr++;
      G.msg = n >= 4 ? '만루 홈런!!! 💥' : `홈런!! 💥 ${n}점`; flash('홈런!!', '#fde047'); kbSnd('hr');
    } else {
      if (P.forceThird && P.runsPlay) { scoreRun(-P.runsPlay); P.runsPlay = 0; }   // 3번째 아웃이 포스 아웃이면 그 플레이 득점 무효
      const br = P.runners.find(r => r.batter);
      const outs = P.outsPlay;
      if (br && outs) G.msg = '야수 선택 — 타자 출루';
      else if (br) { const b = Math.min(3, Math.round(br.pos)); G.msg = ['', '안타! 🙌', '2루타! 🙌', '3루타! 🙌'][b] || '출루'; G.st.h++; g.h++; if (b >= 2) G.st.xb++; }
      else G.msg = outs >= 2 ? '병살! 😱'
        : P.batterOut === 'fly' ? (P.launch >= 14 ? '뜬공 아웃 🧤' : '직선타 아웃 🧤')
        : P.batterOut === 'tag' ? '태그 아웃 🧤'
        : P.launch < 14 ? '땅볼 아웃 🧤' : '베이스에서 아웃 🧤';
      if (P.runsPlay > 0) G.msg += ` ${P.runsPlay}점`;
    }
    G.msg = `${kbNm(bp)} ${G.msg}`;
    G.bases = [false, false, false];
    for (const r of P.runners) { const b = Math.round(r.goal === r.pos ? r.pos : r.last); if (b >= 1 && b <= 3) G.bases[b - 1] = r.pl || true; }
    resetCount(); nextBat();
    P.phase = 'dead'; P.deadT = 0; P.result = 'play';
    G.st.playT = (G.st.playT || 0) + P.playT; G.st.plays = (G.st.plays || 0) + 1;
    if (AUTO && P.log) { P.log.r = hr ? 'HR' : G.msg; (window.__kbLog = window.__kbLog || []).push(P.log); }
    hud();
  }
  function afterDead() {
    if (G.outs >= 3) return endHalf();
    if (G.half === 1 && G.inning >= 9 && G.rH > G.rA) return gameOver();     // 끝내기
    newPitch();
  }
  function endHalf() {
    G.outs = 0; resetCount(); G.bases = [false, false, false];
    if (G.half === 0) { if (G.inning >= 9 && G.rH > G.rA) return gameOver(); G.half = 1; }
    else { if (G.inning >= 9 && G.rA !== G.rH) return gameOver(); if (G.inning >= 12) return gameOver(); G.inning++; G.half = 0; }
    G.msg = `${G.inning}회 ${G.half === 0 ? '초' : '말'} — ${batTeam().name} 공격`;
    newPitch(); P.wait += 1.2; flash(`${G.inning}회 ${G.half === 0 ? '초' : '말'}`, '#fff');
  }
  function gameOver() {
    G.over = true; stop(); if (!AUTO) kbClearResume();
    const res = G.rA > G.rH ? 'win' : (G.rA < G.rH ? 'loss' : 'draw');
    if (!AUTO && typeof recordStat === 'function') recordStat('kbo2', { result:res, best:G.rA });
    if (AUTO) { window.__kbDone = { rA:G.rA, rH:G.rH, inning:G.inning, st:G.st, log:window.__kbLog }; window.__kbLog = []; }
    renderShell();
  }

  // ═════════ 한 프레임 ═════════
  function step(dt) { stepInner(dt); pressA = pressB = false; }
  function stepInner(dt) {
    if (!P || G.over) return;
    P.t += dt;
    if (P.flash) { P.flash.t -= dt; if (P.flash.t <= 0) P.flash = null; }
    const b = P.ball;
    if (P.phase === 'pre') {
      const sd = batSide();                                         // 투수가 바뀌면 양타 타자는 타석을 옮긴다
      if (sd !== P.side) { P.side = sd; P.batter.x = -3.4 * sd; }
      if (!cpuBat()) {                                              // 내 타자: 타석 안에서 위치 이동 · B 번트 자세
        if (pressB) P.bunt = !P.bunt;
        const bt = P.batter, s = 5 * dt;
        if (input.l) bt.x -= s; if (input.r) bt.x += s; if (input.u) bt.y += s; if (input.d) bt.y -= s;
        bt.x = P.side > 0 ? clamp(bt.x, -5.4, -2.2) : clamp(bt.x, 2.2, 5.4); bt.y = clamp(bt.y, -2.6, 2.6);
      }
      if (cpuField()) { if (P.t > P.wait) cpuPitch(); }
      else {                                                        // 내 투수: 투수판 위치 + A 투구
        const s = 6 * dt;
        if (input.l) P.px -= s; if (input.r) P.px += s; P.px = clamp(P.px, -5, 5);
        P.f[0].x = P.px;
        if (pressA) { const spd = input.u ? 58 : input.d ? 88 : 74; throwPitch(spd, P.px * 0.25 + R(-0.35, 0.35), 0); }   // ▲ 느린 공 · ▼ 빠른 공
        else if (pressB) {                                          // 방향+B = 그 베이스로 견제(▶1루 ▲2루 ◀3루)
          const k = input.r ? 1 : input.u ? 2 : input.l ? 3 : null;
          if (k == null) flash('방향키를 누른 채 B', '#e2e8f0');
          else if (!G.bases[k - 1]) flash(`${k}루에 주자가 없어요`, '#e2e8f0');
          else startPickoff(k);
        }
      }
    }
    else if (P.phase === 'pitch') {
      if (!cpuField()) {                                            // 내가 던진 공: 누르는 동안 바로 좌우로 움직이고, 떼면 그 자리에서 곧게
        b.ax = 0;
        b.x = clamp(b.x + ((input.r ? 1 : 0) - (input.l ? 1 : 0)) * KB.STEER * dt, -3.6, 3.6);
      }
      b.vx += b.ax * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      if (b.y <= 0 && P.cross == null) P.cross = b.x;
      const bt = P.batter;
      if (!cpuBat() && pressB && bt.swing < 0) P.bunt = !P.bunt;      // B = 번트 자세(다시 누르면 풀기)
      if (P.bunt && bt.swing < 0 && P.buntDone == null && b.y <= bt.y + 1) {   // 번트: 배트에 공이 닿는 순간
        P.buntDone = true;
        const reach = (b.x - bt.x) * P.side;
        if (reach >= 0.3 && reach <= 4.8) return contact(0, reach, true);
        // 배트가 안 닿는 공이면 배트를 빼서 그냥 보낸 것으로(존 안이면 스트라이크, 밖이면 볼)
      }
      if (bt.swing < 0 && !P.bunt) {
        if (!cpuBat() && pressA) { bt.swing = 0; P.swung = true; }
        if (cpuBat() && P.cpuSwing && b.y <= P.cpuSwingY) { bt.swing = 0; P.swung = true; }
      }
      if (bt.swing >= 0) {
        const before = bt.swing; bt.swing += dt;
        if (before < SWING_HIT && bt.swing >= SWING_HIT) {                // 배트가 홈플레이트 위를 지나는 순간
          const over = bt.swing - SWING_HIT;
          const dyb = (b.y - b.vy * over) - bt.y, reach = ((b.x - b.vx * over) - bt.x) * P.side;   // 그 순간의 공 위치(좌타석은 좌우를 뒤집어 같은 계산)
          const wide = (cpuBat() ? 1 : 1.35) * (0.9 + 0.2 * kbAb(curBat()).con / 100);   // 사람이 칠 때는 맞히는 구간을 조금 넓게 · 정확이 좋으면 덜 헛친다
          if (dyb >= -3.2 * wide && dyb <= 4.2 * wide && reach >= 0.7 && reach <= 5.0 + (wide - 1) * 2) return contact(dyb / wide, reach);
        }
      }
      if (b.y < -3.5) {                                             // 포수 미트
        kbSnd('mitt');
        const strike = P.swung || (P.cross != null && Math.abs(P.cross) <= KB.PLATE);
        return endPitch(strike ? 'strike' : 'ball');
      }
    }
    else if (P.phase === 'pickoff') stepPickoff(dt);
    else if (P.phase === 'play') {
      P.playT += dt;
      // 공
      if (!b.held) {
        const r = stepBall(b, dt);
        if (r === 'hr') return endPlay(true);
        if (b.kind === 'batted' && b.bounced && b.fair === false && !b.caughtFly) return endPitch('foul');
      } else { const h = P.f[P.holder]; b.x = h.x; b.y = h.y; b.z = 4; }
      // 외야 안타(외야에 떨어진 페어 타구): 2·3루 주자는 홈까지, 1루 주자는 적어도 2루까지 — 내 주자·컴퓨터 주자 모두
      if (!P.ofSend && b.kind === 'batted' && b.bounced && b.fair && !b.caughtFly && Math.hypot(b.x, b.y) > 135) {
        P.ofSend = true;
        for (const r of P.runners) if (!r.batter && r.ret == null) r.goal = r.orig >= 2 ? 4 : Math.max(Math.ceil(r.goal), 2);
      }
      // 내 주자: 지켜보던 뜬공이 땅에 떨어지면 밀려나는(포스) 주자만 다음 베이스로
      if (!cpuBat() && P.fly && !P.flyDrop && b.kind === 'batted' && b.bounced && !b.caughtFly) {
        P.flyDrop = true;
        for (const r of P.runners) if (!r.batter && r.ret == null && !Number.isInteger(r.goal))   // 아직 멈춰 지켜보던 주자
          r.goal = r.forced ? Math.max(Math.ceil(r.goal - 1e-6), r.orig + 1) : Math.floor(r.pos + 1e-6);   // 안 밀리는 주자는 베이스로(더 가려면 A)
      }
      // 야수
      P.chT -= dt;
      if (!b.held && P.chT <= 0) { pickChaser(false); P.chT = 0.3; }
      stepFielders(dt);
      // 잡기
      if (!b.held) {
        let got = null, gd = 1e9;
        for (const q of P.f) {
          if (b.thrown && b.by === q.i && P.playT - b.byT < 0.35) continue;
          if (!b.thrown && P.playT < 0.2) continue;                 // 맞는 순간 바로 옆 포수가 잡지 않게
          const d = Math.hypot(b.x - q.x, b.y - q.y);
          if (d < 3.2 && b.z < 7.5 && d < gd) { got = q; gd = d; }
        }
        if (got) catchBall(got);
      }
      // 주자
      if (cpuBat()) cpuRun();
      else {
        // A 진루 · B 귀루 — 방향키를 누른 채면 그 주자만(▶1루 ▲2루 ◀3루 ▼타자 주자), 아니면 모든 주자
        const pick = input.r ? 1 : input.u ? 2 : input.l ? 3 : input.d ? 0 : null;
        const mine = r => pick == null || Math.floor(r.pos + 1e-6) === pick;
        if ((pressA || pressB) && pick != null && !P.runners.some(mine)) flash(pick ? `${pick}루 주자가 없어요` : '타자 주자가 없어요', '#e2e8f0');
        if (pressA) for (const r of P.runners) { if (!mine(r) || (r.ret != null && r.pos > r.ret)) continue; r.goal = Math.min(4, (r.goal > r.pos ? r.goal : Math.floor(r.pos + 1e-6)) + 1); }
        if (pressB) for (const r of P.runners) { if (!mine(r) || (r.batter && r.pos < 1)) continue; r.goal = Math.max(r.ret != null ? r.ret : 0, r.goal > r.pos ? Math.floor(r.pos + 1e-6) : Math.ceil(r.pos - 1e-6) - (r.pos === r.goal ? 0 : 1)); if (r.goal < 1) r.goal = 1; }
      }
      fixGoals();
      stepRunners(dt);
      if (P.holder != null) {
        P.holdT += dt;
        checkOuts();
        if (G.outs >= 3) return endPlay(false);
        if (cpuField()) cpuHolder();
        else if (pressA && P.ctrl === P.holder) {
          const k = input.r ? 1 : input.u ? 2 : input.l ? 3 : input.d ? 0 : (P.holder !== 0 ? 'P' : null);   // 방향 없이 A = 투수에게
          const h = P.f[P.holder];
          if (k != null && k !== 'P' && (coverMap()[k] === P.holder || Math.hypot(kbBaseXY(k)[0] - h.x, kbBaseXY(k)[1] - h.y) < 22)) { h.runTo = kbBaseXY(k); P.idle = 0; P.runLock = P.playT + 0.4; }   // 베이스가 가까우면 직접 밟으러(누르던 방향키는 0.4초 무시)
          else if (k != null) throwTo(k);
        }
      }
      // 끝: 공을 잡고 있고 모든 주자가 베이스에 서 있을 때
      const settled = P.runners.every(r => onBase(r) && r.ret == null);
      if (b.held && settled) { P.endT += dt; if (P.endT > 0.5) return endPlay(false); } else P.endT = 0;
      if (P.playT > 30) { G.st.timeout = (G.st.timeout || 0) + 1; for (const r of P.runners) { r.pos = r.goal = Math.min(3, r.last || 1); } return endPlay(false); }
    }
    else if (P.phase === 'dead') {
      P.deadT += dt;
      if (P.batter.swing >= 0 && P.batter.swing < SWING_END + 0.12) P.batter.swing += dt;   // 헛스윙도 끝까지 돌린다
      if (P.ball && !P.ball.held && P.ball.kind === 'batted') stepBall(P.ball, dt);
      if (P.deadT > 1.3) afterDead();
    }
  }

  // ═════════ 카메라·그리기 ═════════
  const CW = 360, CH = 330;
  const PX = (x, y, z) => [CW / 2 + (x - cam.x) * cam.s, CH * 0.6 - (y - cam.y) * cam.s * 0.7 - (z || 0) * cam.s * 0.7];
  // 카메라: 투구·타격·내야 플레이는 내야를 크게(ZS·ZY), 공이 외야로 나가면 넓은 화면(S0·Y0, 멀리 가면 따라가며 더 넓게),
  //         외야에서 잡은 공이 다시 내야로 들어오면(송구·들고 들어옴) 다시 크게. 들고남 경계는 150ft/125ft(왔다 갔다 떨지 않게).
  const ZS = 1.8, ZY = 80;
  function camStep(dt) {
    let tx = 0, ty = ZY, ts = ZS;
    const b = P && P.ball;
    if (P && P.phase === 'pre') cam.wide = false;
    if (b && (P.phase === 'play' || (P.phase === 'dead' && P.result === 'play')) && b.kind === 'batted') {
      const pt = b.held && P.holder != null ? P.f[P.holder] : b, d = Math.hypot(pt.x, pt.y);
      if (!cam.wide && d > 150) cam.wide = true;
      else if (cam.wide && d < 125 && (b.held || b.thrown)) cam.wide = false;
      if (cam.wide) {
        tx = 0; ty = Y0; ts = S0;
        const need = Math.max(Math.abs(b.x) / 125, (b.y - 10) / 245, 1);      // 공이 멀리 가면 따라가며 더 넓게
        if (need > 1) { ts = S0 / need; tx = b.x * 0.35; ty = Y0 + (b.y - 245) * 0.5; }
        ty = Math.max(ty, Y0);
      }
    }
    const k = Math.min(1, dt * (cam.wide ? 3.5 : 2.5));
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.s += (ts - cam.s) * k;
  }
  function poly(c, pts) { c.beginPath(); pts.forEach(([x, y], i) => { const [sx, sy] = PX(x, y); i ? c.lineTo(sx, sy) : c.moveTo(sx, sy); }); c.closePath(); }
  function circ(c, x, y, r, n) { const pts = []; for (let i = 0; i < (n || 28); i++) { const a = i / (n || 28) * Math.PI * 2; pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); } poly(c, pts); }
  function drawField(c) {
    c.fillStyle = '#2a3550'; c.fillRect(0, 0, CW, CH);                        // 관중석
    c.save(); c.globalAlpha = 0.35;
    for (let y = 0; y < CH; y += 6) for (let x = (y / 6 % 2) * 4; x < CW; x += 8) { c.fillStyle = (x * 7 + y * 3) % 5 ? '#3d4b6e' : '#5a6b94'; c.fillRect(x, y, 3, 3); }
    c.restore();
    const wall = [];
    for (let d = -100; d <= 100; d += 2) {
      const th = d * Math.PI / 180, R0 = Math.abs(th) <= Math.PI/4 ? kbFence(th) : Math.max(70, 325 - (Math.abs(th) - Math.PI/4) * 240);
      wall.push([Math.sin(th) * R0, Math.cos(th) * R0]);
    }
    c.fillStyle = '#1f5130'; poly(c, wall.map(([x, y]) => [x * 1.025, y * 1.025]).concat([[0, -70]])); c.fill();   // 펜스
    c.fillStyle = '#3f9b48'; poly(c, wall.concat([[0, -66]])); c.fill();          // 잔디
    c.save(); poly(c, wall.concat([[0, -66]])); c.clip();
    for (let y = -60; y < 420; y += 24) { if ((y / 24) % 2) continue; c.fillStyle = 'rgba(255,255,255,.06)'; poly(c, [[-420, y], [420, y], [420, y + 12], [-420, y + 12]]); c.fill(); }
    // 내야 흙: 마운드 중심 원호 + 파울라인 안쪽
    c.save(); poly(c, [[0, -10], [-200, 190], [200, 190]]); c.clip();
    c.fillStyle = '#c99158'; circ(c, 0, 62, 96, 48); c.fill(); c.restore();
    c.fillStyle = '#c99158';                                                    // 베이스 길
    for (const [a, b2] of [[0, 1], [1, 2], [2, 3], [3, 0]]) {
      const p = kbBaseXY(a), q = kbBaseXY(b2), dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy), nx = -dy / L * 4, ny = dx / L * 4;
      poly(c, [[p[0] + nx, p[1] + ny], [q[0] + nx, q[1] + ny], [q[0] - nx, q[1] - ny], [p[0] - nx, p[1] - ny]]); c.fill();
    }
    c.fillStyle = '#3f9b48'; poly(c, [[0, 14], [50, 63.6], [0, 113], [-50, 63.6]]); c.fill();   // 내야 잔디
    c.fillStyle = '#c99158'; circ(c, 0, 0, 14, 24); c.fill(); circ(c, 0, KB.MOUND, 9, 20); c.fill();
    for (const k of [1, 2, 3]) { const [x, y] = kbBaseXY(k); circ(c, x, y, 7, 14); c.fill(); }
    c.restore();
    // 파울라인
    c.strokeStyle = 'rgba(255,255,255,.92)'; c.lineWidth = Math.max(1, cam.s * 1.1);
    for (const s of [-1, 1]) { const [x0, y0] = PX(0, 0), [x1, y1] = PX(s * 325 * Math.SQRT1_2, 325 * Math.SQRT1_2); c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); }
    // 타석 박스
    c.lineWidth = Math.max(0.8, cam.s * 0.5); c.strokeStyle = 'rgba(255,255,255,.75)';
    for (const s of [-1, 1]) { poly(c, [[s * 3.4, -7], [s * 14.5, -7], [s * 14.5, 7], [s * 3.4, 7]]); c.stroke(); }   // 타석(그림은 2배로 크게)
    // 베이스·홈플레이트·투수판
    c.fillStyle = '#fff';
    for (const k of [1, 2, 3]) { const [x, y] = kbBaseXY(k); poly(c, [[x, y - 2.2], [x + 2.2, y], [x, y + 2.2], [x - 2.2, y]]); c.fill(); }
    poly(c, [[-2.4, 2], [2.4, 2], [2.4, 0], [0, -2.4], [-2.4, 0]]); c.fill();
    poly(c, [[-2, KB.MOUND - 0.4], [2, KB.MOUND - 0.4], [2, KB.MOUND + 0.4], [-2, KB.MOUND + 0.4]]); c.fill();
  }
  const skin = '#f6cca0';
  function rr(c, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function shadow(c, x, y, rx) { c.save(); c.fillStyle = 'rgba(0,0,0,.22)'; c.beginPath(); c.ellipse(x, y, rx, rx * 0.42, 0, 0, 7); c.fill(); c.restore(); }
  // ── 선수 그림: 큰머리 캐릭터(2026-12 시안 B) ──
  //   kind: 'field' 글러브 든 야수 · 'stand' 서 있는 주자 · 'run' 달리기 · 'bat' 타자 · 'pitch' 투수(o.p 0~1: 0~0.35 세트, 0.65~1 던짐) · 'catch' 포수 · 'ump' 심판
  //   col = chKit(팀, 홈팀?) — 원정은 팀색 유니폼, 홈은 흰 유니폼 + 팀색 모자. 좌표 단위는 예전 사람 그림과 같다(발 y=+4.4, 머리 꼭대기 ≈ -21)
  const CH_OL = '#18202e';
  const CH_SIZE = 0.765;                                                       // 선수 그림 전체 크기(1 = 시안 B 그대로, v162 0.85 → v163 10% 더 줄임)
  const CHB = { hr:6.2, hy:-14.4, tw:9, tTop:-8.6, tBot:-0.6, hipY:-1.2, foot:4.4, olw:1.1, lw:2.8, aw:2.3, gr:3.6, fs:1.1, bat:13 };
  const chShade = (hex, f) => { const n = parseInt(hex.slice(1), 16); const m = v => Math.max(0, Math.min(255, Math.round(v * f))); return `rgb(${m(n >> 16)},${m((n >> 8) & 255)},${m(n & 255)})`; };
  const chKit = (T, home) => { const lightOn = T.c2 === '#111111' ? '#ffffff' : T.c2;
    return home ? { body:'#f3f4f6', cap:T.c1, trim:T.c1, pants:'#f3f4f6' } : { body:T.c1, cap:T.c1, trim:lightOn, pants:'#cfd5de' }; };
  const CH_UMP = { body:'#1d2738', cap:'#151b27', trim:'#151b27', pants:'#7b8597' };
  function chLimb(c, pts, w, color, ol) {
    c.beginPath(); pts.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
    if (ol !== false) { c.strokeStyle = CH_OL; c.lineWidth = w + CHB.olw * 1.6; c.stroke(); }
    c.strokeStyle = color; c.lineWidth = w; c.stroke();
  }
  function chDot(c, x, y, r, fill, stroke) { c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = fill; c.fill(); if (stroke) { c.strokeStyle = CH_OL; c.lineWidth = CHB.olw; c.stroke(); } }
  function chShoe(c, x, y) { c.fillStyle = CH_OL; c.beginPath(); c.ellipse(x - 0.7, y, 1.9 * CHB.fs, 1.05 * CHB.fs, 0, 0, 7); c.fill(); }
  function chGlove(c, x, y, r) { chDot(c, x, y, r, '#a0652f', true); c.fillStyle = '#6b3f1d'; c.beginPath(); c.arc(x + r * 0.15, y + r * 0.1, r * 0.48, 0, 7); c.fill();
    c.strokeStyle = '#d9b48a'; c.lineWidth = 0.35; c.beginPath(); c.arc(x, y, r * 0.75, 3.6, 5.4); c.stroke(); }
  function chLeg(c, hip, foot, col) { chLimb(c, [hip, foot], CHB.lw, col.pants); chShoe(c, foot[0], foot[1]); }
  function chHead(c, col, kind) {
    const r = CHB.hr, hy = CHB.hy;
    chDot(c, 0, hy, r, skin, true);
    chDot(c, r * 0.42, hy + r * 0.08, r * 0.22, '#e7b588');                                   // 귀
    for (const ex of [-r * 0.44, r * 0.02]) {                                                // 눈(반짝이 점)
      c.fillStyle = '#1b1f2a'; c.beginPath(); c.ellipse(ex, hy + r * 0.12, r * 0.15, r * 0.21, 0, 0, 7); c.fill();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(ex - r * 0.04, hy + r * 0.04, r * 0.06, 0, 7); c.fill();
    }
    c.fillStyle = 'rgba(244,114,128,.45)'; c.beginPath(); c.arc(-r * 0.66, hy + r * 0.42, r * 0.14, 0, 7); c.arc(r * 0.26, hy + r * 0.42, r * 0.14, 0, 7); c.fill();   // 볼
    c.strokeStyle = '#7a3a2a'; c.lineWidth = r * 0.07; c.beginPath(); c.arc(-r * 0.2, hy + r * 0.45, r * 0.12, 0.3, 2.8); c.stroke();                               // 입
    c.strokeStyle = CH_OL; c.lineWidth = CHB.olw;
    if (kind === 'bat') {                                                                    // 타자 헬멧: 귀덮개 + 반사광
      c.fillStyle = col.cap; c.beginPath(); c.arc(0, hy - r * 0.12, r * 1.1, Math.PI * 0.93, Math.PI * 2.07); c.closePath(); c.fill(); c.stroke();
      rr(c, r * 0.18, hy - r * 0.35, r * 0.95, r * 1.05, r * 0.35); c.fill(); c.stroke();
      rr(c, -r * 1.5, hy - r * 0.32, r * 0.85, r * 0.36, r * 0.16); c.fillStyle = chShade(col.cap, 0.7); c.fill(); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = r * 0.14; c.beginPath(); c.arc(0, hy - r * 0.12, r * 0.78, Math.PI * 1.15, Math.PI * 1.45); c.stroke(); return;
    }
    c.fillStyle = col.cap; c.beginPath(); c.arc(0, hy - r * 0.15, r * 1.04, Math.PI * 0.98, Math.PI * 2.02); c.closePath(); c.fill(); c.stroke();
    rr(c, -r * 1.62, hy - r * 0.3, r * 1.15, r * 0.44, r * 0.2); c.fillStyle = kind === 'ump' ? col.cap : chShade(col.cap, 0.72); c.fill(); c.stroke();
    if (kind !== 'ump') chDot(c, -r * 0.35, hy - r * 0.62, r * 0.2, col.trim === col.cap ? '#ffffff' : col.trim);   // 모자 마크
  }
  function chTorso(c, col, protector) {
    const T = CHB.tTop, B = CHB.tBot, w = CHB.tw;
    rr(c, -w / 2, T, w, B - T, 2); c.fillStyle = protector ? '#2b3445' : col.body; c.fill(); c.strokeStyle = CH_OL; c.lineWidth = CHB.olw; c.stroke();
    if (protector) return;
    c.strokeStyle = col.trim; c.lineWidth = 0.55; c.beginPath(); c.moveTo(-0.6, T + 0.6); c.lineTo(-0.6, B - 1.2); c.stroke();   // 단추줄
    c.fillStyle = col.trim; c.fillRect(-w / 2 + 0.4, T + 0.9, w - 0.8, 0.5);                                                         // 어깨 선
    c.fillStyle = CH_OL; c.fillRect(-w / 2 + 0.2, B - 1.5, w - 0.4, 1.1);                                                            // 벨트
  }
  function chFig(c, kind, x, y, k, col, o) {
    o = o || {};
    c.save(); c.translate(x, y); c.scale(k * CH_SIZE * (o.side || 1), k * CH_SIZE); c.lineCap = 'round'; c.lineJoin = 'round';
    const T = CHB.tTop, B = CHB.tBot, hipY = CHB.hipY, F = CHB.foot, sh = [CHB.tw * 0.36, T + 1.6];
    if (kind === 'catch') {                                                                  // 포수: 쪼그려 앉아 미트를 내민다
      shadow(c, 0, F, 8);
      c.translate(0, (F - hipY) * 0.42);
      for (const s of [-1, 1]) { chLimb(c, [[s * 1.6, hipY], [s * 4.6, hipY + 1.5], [s * 3.6, F - (F - hipY) * 0.42]], CHB.lw, col.pants); chShoe(c, s * 3.6, F - (F - hipY) * 0.42); }
      chTorso(c, col, true);
      c.fillStyle = col.body; rr(c, -CHB.tw / 2 - 0.2, T + 0.4, 2.2, 3.2, 1); c.fill(); rr(c, CHB.tw / 2 - 2, T + 0.4, 2.2, 3.2, 1); c.fill();
      chDot(c, 0, CHB.hy, CHB.hr * 1.02, '#3a4558', true);
      rr(c, -CHB.hr * 0.95, CHB.hy - CHB.hr * 0.2, CHB.hr * 1.25, CHB.hr, CHB.hr * 0.25); c.fillStyle = '#9aa4b4'; c.fill(); c.strokeStyle = CH_OL; c.lineWidth = CHB.olw; c.stroke();
      c.strokeStyle = '#2b3445'; c.lineWidth = 0.4;
      for (let i = 1; i < 3; i++) { const yy = CHB.hy - CHB.hr * 0.2 + i * CHB.hr * 0.33; c.beginPath(); c.moveTo(-CHB.hr * 0.95, yy); c.lineTo(CHB.hr * 0.3, yy); c.stroke(); }
      chLimb(c, [[-sh[0], sh[1]], [-CHB.tw * 0.7, (T + B) / 2]], CHB.aw, col.body); chGlove(c, -CHB.tw * 0.75 - 1.6, (T + B) / 2, CHB.gr * 1.2);
      c.restore(); return;
    }
    shadow(c, 0, F, 6.8);
    let lf = [-1.6, F], rf = [1.6, F];
    let lh = [-sh[0] - 0.9, T + (B - T) * 0.75], rh = [sh[0] + 0.9, T + (B - T) * 0.75], gl = null;
    if (kind === 'run') { const s = Math.sin(o.run * Math.PI * 2); lf = [-3.8 * s, F - Math.max(0, s) * 0.8]; rf = [3.8 * s, F - Math.max(0, -s) * 0.8];
      lh = [-sh[0] + 3.2 * s, T + 4.5]; rh = [sh[0] - 3.2 * s, T + 4.5]; if (o.glove) gl = lh; }
    if (kind === 'field') { lf = [-2.6, F]; rf = [2.6, F]; gl = [-CHB.tw * 0.8, o.hold ? T - 1 : T + 4.6]; lh = gl; rh = [sh[0] + 0.6, T + 4.8]; }
    if (kind === 'bat') { lf = [-2.8, F]; rf = [2.8, F]; }
    if (kind === 'ump') { lf = [-2.8, F]; rf = [2.8, F]; lh = [-2.2, hipY + 1.2]; rh = [2.2, hipY + 1.2]; }
    if (kind === 'pitch') { const p = o.p || 0;
      if (p < 0.35) { gl = [-0.4, T + 3.2]; lh = gl; rh = [0.6, T + 3.4]; }
      else if (p < 0.65) { const u = (p - 0.35) / 0.3; lf = [-2.2, hipY + (F - hipY) * 0.35]; gl = [-1, T + 3]; lh = gl; rh = [sh[0] + 1 + 3 * u, T + 2 - 6 * u]; }
      else { const u = Math.min(1, (p - 0.65) / 0.2); lf = [-5.2, F]; rf = [2.6, F - 0.6]; gl = [-1.4, T + 5]; lh = gl; rh = [sh[0] + 4 - 12 * u, T - 4 + 8 * u]; } }
    chLeg(c, [1.3, hipY], rf, col); chLeg(c, [-1.3, hipY], lf, col);
    chLimb(c, [[sh[0], sh[1]], rh], CHB.aw, skin);
    if (kind !== 'bat') chDot(c, sh[0], sh[1] + 0.6, CHB.aw * 0.72, col.body);
    chTorso(c, col, false);
    if (kind !== 'bat') { chLimb(c, [[-sh[0], sh[1]], lh], CHB.aw, skin); chDot(c, -sh[0], sh[1] + 0.6, CHB.aw * 0.72, col.body); }
    chHead(c, col, kind);
    if (gl) chGlove(c, gl[0], gl[1], CHB.gr);
    if (kind === 'bat') {                                                                    // 방망이: 예전과 같은 회전축(3,-8 근처)·각도(swingAng)
      const pv = [CHB.tw * 0.36, T + 2.2], sw = o.sw;
      chLimb(c, [[-sh[0], sh[1]], [pv[0] - 0.6, pv[1] + 0.4]], CHB.aw, skin); chLimb(c, [[sh[0], sh[1]], pv], CHB.aw, skin);
      c.save(); c.translate(pv[0], pv[1]);
      if (sw !== 'bunt' && sw > 0 && sw < SWING_END + 0.12) {                                // 배트가 지나간 자리(부채꼴 잔상)
        const a1 = swingAng(sw), a0 = swingAng(Math.max(0, sw - 0.09));
        c.save(); c.globalAlpha = 0.3 * (1 - Math.max(0, sw - SWING_END) / 0.12); c.fillStyle = '#fff';
        c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, CHB.bat + 1, Math.min(a0, a1), Math.max(a0, a1)); c.closePath(); c.fill(); c.restore();
      }
      c.rotate(sw === 'bunt' ? 0.1 : sw < 0 ? 2.5 : swingAng(sw));                          // 번트 = 배트를 눕혀 앞으로
      c.beginPath(); c.moveTo(0.6, -0.65); c.lineTo(CHB.bat - 2, -1.25); c.quadraticCurveTo(CHB.bat, -1.3, CHB.bat, 0); c.quadraticCurveTo(CHB.bat, 1.3, CHB.bat - 2, 1.25); c.lineTo(0.6, 0.65); c.closePath();
      c.fillStyle = '#b07a3e'; c.fill(); c.strokeStyle = CH_OL; c.lineWidth = CHB.olw * 0.8; c.stroke();
      c.fillStyle = 'rgba(255,255,255,.35)'; c.fillRect(3, -0.9, CHB.bat - 6, 0.45);
      chDot(c, 0, 0, CHB.aw * 0.75, skin, true); c.restore();
    }
    c.restore();
  }
  // 스윙 각도(라디안, 0 = 홈플레이트 쪽): 포수 쪽(뒤)으로 든 배트(+2.5) → 홈플레이트 위(공 맞는 순간 ≈0, SWING_HIT) → 투수 쪽(앞) 팔로스루(-2.7)
  const SWING_END = 0.3;
  const swingAng = (t) => { const u = Math.min(1, Math.max(0, t / SWING_END)); const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; return 2.5 - e * 5.2; };
  // 공 원근감: 높이 뜰수록 공이 크게(최대 약 3.5배), 땅 그림자는 작고 옅게 — 뜬공·땅볼이 한눈에 구별되게
  const ballR = (z) => Math.max(1.8, cam.s * 1.6) * (1 + Math.min(Math.max(z, 0), 110) / 36);
  function ballFig(c, b) {
    const [gx, gy] = PX(b.x, b.y, 0), [x, y] = PX(b.x, b.y, b.z);
    const r0 = Math.max(1.8, cam.s * 1.6), r = ballR(b.z), hi = Math.min(1, Math.max(0, b.z) / 60);
    c.save(); c.fillStyle = `rgba(0,0,0,${0.42 - hi * 0.24})`; c.beginPath(); c.ellipse(gx, gy, r0 * (1.15 - hi * 0.35), r0 * (0.55 - hi * 0.17), 0, 0, 7); c.fill();
    if (b.z > 3) { c.strokeStyle = 'rgba(255,255,255,.22)'; c.lineWidth = 1; c.setLineDash([2, 3]); c.beginPath(); c.moveTo(gx, gy); c.lineTo(x, y); c.stroke(); c.setLineDash([]); }   // 그림자와 공 사이 점선 = 높이
    c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    c.strokeStyle = '#e11d48'; c.lineWidth = Math.max(0.7, r * 0.25); c.beginPath(); c.arc(x - r * 0.4, y, r * 0.9, -0.7, 0.7); c.stroke(); c.restore();
  }
  function draw() {
    const c = ctx; if (!c) return;
    c.setTransform(cv.width / CW, 0, 0, cv.height / CH, 0, 0);
    drawField(c);
    if (!P) return;
    const k = cam.s / S0 * 1.1, fT = fldTeam(), bT = batTeam();
    const fK = chKit(fT, G.half === 0), bK = chKit(bT, G.half === 1);   // 홈 팀(말 공격·초 수비) = 흰 유니폼
    const HX = 2.7;                                   // 홈 주변(타자·포수·심판)은 실제보다 벌려서 그린다 — 겹쳐 보이지 않게
    const items = [];
    const t = performance.now() / 1000;
    for (const q of P.f) {
      if (q.i === 1 && Math.hypot(q.x, q.y) < 8) { items.push({ y:q.y, d:() => { const [x, y] = PX(q.x * HX, q.y * HX); chFig(c, 'catch', x, y, k, fK); } }); continue; }
      const moving = P.phase === 'play' && Math.hypot(q.x - (q._px || q.x), q.y - (q._py || q.y)) > 0.01;
      q._px = q.x; q._py = q.y;
      const hold = P.holder === q.i;
      items.push({ y:q.y, d:() => {
        const [x, y] = PX(q.x, q.y);
        if (q.i === 0 && !moving && !hold && (P.phase === 'pre' || P.phase === 'pitch' || P.phase === 'pickoff')) {   // 투수: 세트 → 던진 뒤 팔로스루
          const p = P.phase === 'pitch' ? 0.65 + Math.min(1, P.t / 0.25) * 0.35 : P.phase === 'pickoff' ? 1 : 0;
          chFig(c, 'pitch', x, y, k, fK, { p });
        } else chFig(c, moving ? 'run' : 'field', x, y, k, fK, { run:t * 3, glove:true, hold });
        if (P.ctrl === q.i && !cpuField() && P.phase === 'play') {          // 내가 조작하는 야수 표시
          c.fillStyle = '#fde047'; c.beginPath(); c.moveTo(x, y - 19 * k); c.lineTo(x - 4.5, y - 25 * k); c.lineTo(x + 4.5, y - 25 * k); c.closePath(); c.fill();
        }
      } });
    }
    items.push({ y:-7.5, d:() => { const [x, y] = PX(0.8 * HX, -7.5 * HX); chFig(c, 'ump', x, y, k, CH_UMP); } });
    const battingNow = P.phase === 'pre' || P.phase === 'pitch' || P.phase === 'pickoff' || (P.phase === 'dead' && P.result !== 'play');
    if (battingNow) items.push({ y:P.batter.y, d:() => { const [x, y] = PX(P.batter.x * HX, P.batter.y * HX); chFig(c, 'bat', x, y, k, bK, { sw:P.bunt && P.batter.swing < 0 ? 'bunt' : P.batter.swing, side:P.side }); } });
    for (const r of P.runners) {
      if (r.batter && battingNow) continue;
      const [rx, ry] = runnerXY(r);
      items.push({ y:ry, d:() => { const [x, y] = PX(rx, ry); chFig(c, r.pos !== r.goal ? 'run' : 'stand', x, y, k, bK, { run:t * 3.2 }); } });
    }
    items.sort((a, b) => b.y - a.y).forEach(it => it.d());
    // 친 공·송구가 지나간 자리(옅은 잔상) — 뜬공은 커졌다 작아지는 점들, 땅볼은 땅 위 한 줄
    if (P.ball && !P.ball.held && P.ball.kind !== 'pitch' && P.phase !== 'pre') {
      P.trail = P.trail || []; P.trail.push({ x:P.ball.x, y:P.ball.y, z:P.ball.z }); if (P.trail.length > 12) P.trail.shift();
      P.trail.forEach((t, i) => { const [tx, ty] = PX(t.x, t.y, t.z); c.fillStyle = `rgba(255,255,255,${0.05 + i * 0.02})`; c.beginPath(); c.arc(tx, ty, ballR(t.z) * 0.8, 0, 7); c.fill(); });
    } else if (P.trail) P.trail = null;
    if (P.ball && !(P.ball.held && P.phase === 'dead')) {
      const b = P.ball;
      if (b.kind === 'pitch') {                         // 투구는 홈 근처 그림 배율에 맞춰 옆으로 벌린다
        const w = Math.max(0, Math.min(1, 1 - b.y / 20));
        ballFig(c, { x:b.x * (1 + (HX - 1) * w), y:b.y * (1 + (HX - 1) * w * (b.y < 0 ? 1 : 0)), z:b.z });
      } else ballFig(c, b);
    }
    // 큰 글씨 알림
    if (P.flash) {
      c.save(); c.globalAlpha = Math.min(1, P.flash.t * 2);
      c.font = 'bold 30px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.lineWidth = 5; c.strokeStyle = 'rgba(15,23,42,.85)'; c.strokeText(P.flash.text, CW / 2, CH * 0.3);
      c.fillStyle = P.flash.color; c.fillText(P.flash.text, CW / 2, CH * 0.3); c.restore();
    }
  }

  // ═════════ 화면(HTML) ═════════
  function diamond() {
    return `<svg class="kbo-diamond" viewBox="0 0 100 100" aria-label="주자">
      <polygon points="50,10 90,50 50,90 10,50" fill="none" stroke="#94a3b8" stroke-width="2"/>
      <rect class="b ${G.bases[1] ? 'on' : ''}" x="40" y="6"  width="20" height="20" transform="rotate(45 50 16)"/>
      <rect class="b ${G.bases[0] ? 'on' : ''}" x="76" y="40" width="20" height="20" transform="rotate(45 86 50)"/>
      <rect class="b ${G.bases[2] ? 'on' : ''}" x="4"  y="40" width="20" height="20" transform="rotate(45 14 50)"/>
    </svg>`;
  }
  function scoreboard() {
    const A = KBO_TEAMS[G.away], H = KBO_TEAMS[G.home];
    return `<div class="kbo-board kb-board">
      <div class="kbo-teams">
        <div class="kbo-trow ${G.half === 0 ? 'bat' : ''}"><span class="kbo-badge" style="background:${A.c1};color:${A.c2}">원정</span><b>${escapeHtml(A.name)}</b><span class="kbo-run">${G.rA}</span></div>
        <div class="kbo-trow ${G.half === 1 ? 'bat' : ''}"><span class="kbo-badge" style="background:${H.c1};color:${H.c2}">홈</span><b>${escapeHtml(H.name)}</b><span class="kbo-run">${G.rH}</span></div>
      </div>
      <div class="kbo-info kb-info"><div class="kbo-inn">${G.inning}회 ${G.half === 0 ? '▲초' : '▼말'}</div>${diamond()}</div>
    </div>`;
  }
  function sbHTML() {
    const A = KBO_TEAMS[G.away], H = KBO_TEAMS[G.home], F = fldTeam();
    const row = (t, r, bat) => `<div class="sb-tr${bat ? ' bat' : ''}" style="--c1:${t.c1};--c2:${t.c2}"><i class="sb-lg">${escapeHtml(t.short.slice(0, 1))}</i><b>${escapeHtml(t.short)}</b><span class="sb-r">${r}</span></div>`;
    const base = (on, x, y) => `<rect x="${x}" y="${y}" width="13" height="13" transform="rotate(45 ${x + 6.5} ${y + 6.5})" class="${on ? 'on' : ''}"/>`;
    const ft = fT(), bt = bT(), cb = curBat();
    const pn = ft.pit ? `${escapeHtml(F.short)} ${escapeHtml(ft.pit.n)}` : `${escapeHtml(F.short)} 투수`;
    const bl = cb ? `<div class="sb-bat"><b>${bt.bat % 9 + 1}</b><span>${escapeHtml(cb.n)}</span><i>${KB_PS[cb.pos] || ''}·${kbBatNm(cb).slice(0, 1)}</i><em>${cb.g.ab}타수 ${cb.g.h}안타</em></div>` : '';
    return `<div class="sb-top"><b class="sb-p">P</b><span class="sb-pn">${pn}</span><span class="sb-pc">⚾ ${ft.pc}</span></div>
      <div class="sb-main">
        <div class="sb-teams">${row(A, G.rA, G.half === 0)}${row(H, G.rH, G.half === 1)}</div>
        <div class="sb-inn"><span class="${G.half === 0 ? 'on' : ''}">▲</span><b>${G.inning}</b><span class="${G.half === 1 ? 'on' : ''}">▼</span><em>${G.b}-${G.s}</em></div>
        <div class="sb-bs"><svg viewBox="0 0 46 34">${base(G.bases[1], 16.5, 1)}${base(G.bases[2], 4, 13)}${base(G.bases[0], 29, 13)}</svg>
          <div class="sb-outs"><i class="${G.outs >= 1 ? 'on' : ''}"></i><i class="${G.outs >= 2 ? 'on' : ''}"></i></div></div>
      </div>${bl}`;
  }
  function help() {
    if (!P) return '';
    if (userBats()) return P.phase === 'play' ? '<b>A</b> 진루 · <b>B</b> 귀루 (방향키 누른 채면 그 주자만: ▶1루 ▲2루 ◀3루 ▼타자)'
      : `방향키로 타석 위치 · <b>A</b> 스윙 · <b>B</b> 번트${P.bunt ? ' <b>(번트 자세 — B 한 번 더 누르면 풀기)</b>' : ''}`;
    if (P.phase === 'pre') return '◀▶ 투수판 위치 · <b>A</b> 투구 (▲ 느린 공 / ▼ 빠른 공) · 방향+<b>B</b> 견제 (▶1루 ▲2루 ◀3루)';
    if (P.phase === 'pitch') return '◀▶ 누르는 동안 공이 좌우로 움직여요 (포수에게 닿기 전까지)';
    return '노란 야수로 공을 잡고 · 방향+<b>A</b> 송구 (▶1루 ▲2루 ◀3루 ▼홈) · <b>A</b>만 누르면 투수에게 · 야수는 공 쪽으로 자동으로 가요(방향키로 직접 조작도 돼요)';
  }
  function labels() {
    if (!P) return ['A', 'B'];
    if (userBats()) return P.phase === 'play' ? ['진루', '귀루'] : ['스윙', P.bunt ? '번트 풀기' : '번트'];
    return P.phase === 'play' ? ['송구', '—'] : ['투구', '견제'];
  }
  let lastHud = '', lastWide = false;
  function hud() {
    const bd = el.querySelector('#kbBoard'), msg = el.querySelector('#kbMsg'), hp = el.querySelector('#kbHelp');
    if (bd) bd.innerHTML = sbHTML();
    if (msg) msg.textContent = G.msg || '';
    if (hp) hp.innerHTML = help();
    const [la, lb] = labels(); const A = el.querySelector('#kbA small'), B = el.querySelector('#kbB small');
    if (A) A.textContent = la; if (B) B.textContent = lb;
    const sb = el.querySelector('#kbSub'); if (sb) sb.hidden = !canSub();
    lastHud = (P && P.phase) + G.half + (P && P.bunt);
  }

  function loop(now) {
    if (!alive) return;
    const dt = Math.min(0.05, (now - (lastT || now)) / 1000) * SPEED; lastT = now;
    const n = SPEED > 1 ? Math.ceil(SPEED) : 1;
    for (let i = 0; i < n && !G.over; i++) { step(dt / n); if (i < n - 1) pressA = pressB = false; }
    if (G.over) return;
    camStep(dt);
    if ((P && P.phase) + G.half + (P && P.bunt) !== lastHud) hud();
    if (cam.wide !== lastWide) { lastWide = cam.wide; const bd = el.querySelector('#kbBoard'); if (bd) bd.classList.toggle('hide', cam.wide); }   // 외야 타구: 전광판이 시야를 가리지 않게 숨김
    draw();
    raf = requestAnimationFrame(loop);
  }
  function stop() { alive = false; if (raf) cancelAnimationFrame(raf); raf = null; if (keyOff) { keyOff(); keyOff = null; } }

  // ═════════ 경기 중 교체(투구 전에만) ═════════
  const canSub = () => !AUTO && !G.over && P && P.phase === 'pre' && G.T;
  function showSub() {
    if (!canSub() || el.querySelector('.kbo-quit')) return;
    const paused = alive; stop();
    const t = myT(), bat = userBats();
    const ov = document.createElement('div'); ov.className = 'kbo-quit kbo-subov'; el.appendChild(ov);
    const close = () => { ov.remove(); hud(); if (paused) run(); };
    const row = (p, extra) => `<b>${escapeHtml(p.n)}</b><small>${KB_PN[p.pos] || ''}${extra || ''}</small>`;
    // 1단계: 무엇을 바꿀지
    function menu() {
      const items = [];
      if (bat) {
        const cb = curBat();
        if (cb) items.push({ k:'ph', label:`대타 — ${t.bat % 9 + 1}번 ${cb.n} 대신`, list:t.bench, apply:np => { subIn(t, cb, np); G.msg = `대타 ${np.n} (${cb.n} 대신)`; } });
        G.bases.forEach((b, i) => { if (b && b.n) items.push({ k:'pr' + i, label:`대주자 — ${i + 1}루 ${b.n} 대신`, list:t.bench, apply:np => { subIn(t, b, np); G.msg = `대주자 ${np.n} (${i + 1}루)`; } }); });
      } else {
        items.push({ k:'p', label:`투수 교체 — ${t.pit ? t.pit.n : ''} (⚾${t.pc})`, list:t.bp, pitcher:true,
          apply:np => { changePitcher(t, np); G.msg = `투수 교체 — ${np.n}`; } });
        for (const p of t.order) if (p.pos !== 'DH') items.push({ k:'d' + p.id, label:`수비 교체 — ${KB_PN[p.pos]} ${p.n} 대신`, list:t.bench, apply:np => { subIn(t, p, np); G.msg = `수비 교체 ${KB_PN[np.pos]} ${np.n}`; } });
      }
      ov.innerHTML = `<div class="kbo-quit-box kbo-subbox"><p>선수 교체</p>
        <div class="kbo-sublist">${items.map((it, i) => `<button data-i="${i}" ${it.list.length ? '' : 'disabled'}>${escapeHtml(it.label)}${it.list.length ? '' : ' <small>(남은 선수 없음)</small>'}</button>`).join('')}</div>
        <p class="kbo-subnote">한 번 빠진 선수는 다시 못 나와요 · 남은 후보 야수 ${t.bench.length}명 · 구원 ${t.bp.length}명</p>
        <div class="kbo-quit-btns"><button id="sbClose">닫기</button></div></div>`;
      ov.querySelector('#sbClose').onclick = close;
      ov.querySelectorAll('.kbo-sublist button').forEach(b => b.onclick = () => pick(items[+b.dataset.i]));
    }
    // 2단계: 누구를 넣을지
    function pick(it) {
      ov.innerHTML = `<div class="kbo-quit-box kbo-subbox"><p>${escapeHtml(it.label)}</p>
        <div class="kbo-sublist">${it.list.map((p, i) => `<button data-i="${i}">${it.pitcher
          ? row(p, ` · ${p.role === 'CL' ? '마무리' : '구원'} · 평균자책 ${p.rec ? p.rec.era.toFixed(2) : '-'}`)
          : row({ ...p, pos:p.home }, ` · 타율 ${kbAvg(p)} · ${p.rec ? p.rec.hr : 0}홈런 · ${kbAbTxt(p)}`)}</button>`).join('')}</div>
        <div class="kbo-quit-btns"><button id="sbBack">뒤로</button></div></div>`;
      ov.querySelector('#sbBack').onclick = menu;
      ov.querySelectorAll('.kbo-sublist button').forEach(b => b.onclick = () => { it.apply(it.list[+b.dataset.i]); saveGame(); flash('선수 교체', '#93c5fd'); close(); });
    }
    menu();
  }

  const gb = () => document.getElementById('gameBack');
  function showQuit() {
    if (el.querySelector('.kbo-quit')) return;
    const ov = document.createElement('div'); ov.className = 'kbo-quit';
    ov.innerHTML = `<div class="kbo-quit-box"><p>게임을 종료하시겠습니까?</p><p class="kbo-subnote">지금까지 경기는 자동 저장돼요 — 다음에 '이어하기'로 계속할 수 있어요</p>
      <div class="kbo-quit-btns"><button id="qYes" class="prime">네</button><button id="qNo">아니오</button></div></div>`;
    el.appendChild(ov);
    const paused = alive; stop();
    ov.querySelector('#qYes').onclick = () => { ov.remove(); selectScreen(); };
    ov.querySelector('#qNo').onclick = () => { ov.remove(); if (paused) run(); };
  }
  function bindPad() {
    const set = (d, v) => { input[d] = v ? 1 : 0; };
    el.querySelectorAll('.kb-dpad button').forEach(btn => {
      const d = btn.dataset.d;
      btn.onpointerdown = e => { e.preventDefault(); try { btn.setPointerCapture(e.pointerId); } catch (_) {} set(d, 1); btn.classList.add('on'); };
      const up = () => { set(d, 0); btn.classList.remove('on'); };
      btn.onpointerup = up; btn.onpointercancel = up; btn.onlostpointercapture = up;
    });
    el.querySelector('#kbA').onpointerdown = e => { e.preventDefault(); pressA = true; };
    el.querySelector('#kbB').onpointerdown = e => { e.preventDefault(); pressB = true; };
    const map = { ArrowUp:'u', ArrowDown:'d', ArrowLeft:'l', ArrowRight:'r' };
    const kd = e => { if (map[e.key]) { input[map[e.key]] = 1; e.preventDefault(); }
      else if (e.key === 'z' || e.key === 'Z' || e.key === ' ' || e.key === 'Enter') { if (!e.repeat) pressA = true; e.preventDefault(); }
      else if (e.key === 'x' || e.key === 'X') { if (!e.repeat) pressB = true; e.preventDefault(); } };
    const ku = e => { if (map[e.key]) input[map[e.key]] = 0; };
    document.addEventListener('keydown', kd); document.addEventListener('keyup', ku);
    keyOff = () => { document.removeEventListener('keydown', kd); document.removeEventListener('keyup', ku); };
  }
  function run() { alive = true; lastT = 0; raf = requestAnimationFrame(loop); if (!keyOff) bindPad(); }
  function renderShell() {
    if (gb()) gb().onclick = G.over ? (() => showView('hub')) : (() => showQuit());
    if (G.over) {
      el.innerHTML = `<div class="mg kbo">${scoreboard()}
        <div class="kbo-final">${G.rA > G.rH ? '🎉 승리!' : G.rA < G.rH ? '😢 패배' : '🤝 무승부'}<br>
          ${escapeHtml(KBO_TEAMS[G.away].name)} ${G.rA} : ${G.rH} ${escapeHtml(KBO_TEAMS[G.home].name)}</div>
        ${boxScore()}
        <button class="kbo-again" id="kboAgain">다시하기</button></div>`;
      el.querySelector('#kboAgain').onclick = selectScreen;
      return;
    }
    el.innerHTML = `<div class="mg kbo kb">
      <div class="kb-stage"><canvas class="kb-canvas" width="${CW * 2}" height="${CH * 2}"></canvas>
        <div class="kbsb" id="kbBoard"></div><div class="kb-msg" id="kbMsg"></div>
        <button class="kb-sub" id="kbSub" hidden>🔄 교체</button></div>
      <div class="kb-help" id="kbHelp"></div>
      <div class="kb-ctl">
        <div class="kb-dpad"><button data-d="u" aria-label="위">▲</button><button data-d="l" aria-label="왼쪽">◀</button><button data-d="r" aria-label="오른쪽">▶</button><button data-d="d" aria-label="아래">▼</button></div>
        <div class="kb-ab"><button id="kbB" class="kb-b">B<small>번트</small></button><button id="kbA" class="kb-a">A<small>스윙</small></button></div>
      </div></div>`;
    cv = el.querySelector('.kb-canvas'); ctx = cv.getContext('2d'); lastWide = false;
    el.querySelector('#kbSub').onclick = showSub;
    if (keyOff) { keyOff(); keyOff = null; }
    bindPad();
    hud();
  }
  // 경기 끝 — 내 팀 타자 기록
  function boxScore() {
    if (!G.T) return '';
    const t = myT(), all = [...t.order, ...t.out.filter(p => p.pos !== 1 && p.role == null)];
    const tr = p => `<tr class="${t.order.includes(p) ? '' : 'out'}"><td>${KB_PS[p.pos] || ''}</td><td>${escapeHtml(p.n)}</td><td>${p.g.ab}-${p.g.h}</td><td>${p.g.hr || ''}</td><td>${p.g.bb || ''}</td></tr>`;
    const pits = [...t.out.filter(p => p.role), t.pit].filter(Boolean).map(p => escapeHtml(p.n)).join(' → ');
    return `<div class="kbo-box"><b>${escapeHtml(KBO_TEAMS[t.ti].short)} 오늘 기록</b>
      <table><tr><th></th><th>선수</th><th>타수-안타</th><th>홈런</th><th>볼넷</th></tr>${all.map(tr).join('')}</table>
      <div class="kbo-box-p">투수 ${pits}</div></div>`;
  }
  function startGame(saved) {
    G.T = [kbTeam(G.away, saved), kbTeam(G.home, null)];
    if (window.__kbTest) window.__kbG = G;
    G.msg = `플레이볼! 1회초 — ${KBO_TEAMS[G.away].name} 공격`;
    renderShell(); newPitch(); P.wait += 0.8; flash('플레이볼!', '#fff'); run();
  }
  // 경기 전 라인업 — 타순·수비 위치·선발 출전·선발투수를 고르고 팀마다 저장
  function lineupScreen() {
    const ti = G.away, base = kbTeam(ti, kbLoadLine(ti));
    const R0 = KBO_ROSTER[ti];
    let order = base.order, bench = base.bench, sp = base.pit ? base.pit.id : null;
    let mode = 'order', sel = null;          // sel: { from:'o'|'b', i }
    const opp = kbTeam(G.home, null);
    const draw = () => {
      const T = KBO_TEAMS[ti], O = KBO_TEAMS[G.home];
      const pRow = (p, i, from) => `<button class="kl-row ${sel && sel.from === from && sel.i === i ? 'sel' : ''}" data-f="${from}" data-i="${i}">
        ${from === 'o' ? `<span class="kl-no">${i + 1}</span>` : ''}<span class="kl-pos">${KB_PS[p.pos] || ''}</span><b>${escapeHtml(p.n)}</b>
        <small>${from === 'b' ? `원래 ${KB_PN[p.home] || ''} · ` : ''}타율 ${kbAvg(p)} · ${p.rec ? p.rec.hr : 0}홈런<br>${kbAbTxt(p)}</small></button>`;
      el.innerHTML = `<div class="mg kbo kbo-line">
        <div class="kl-head"><b style="color:${T.c1}">${escapeHtml(T.name)}</b> 라인업 <span>vs ${escapeHtml(O.name)} (선발 ${escapeHtml(opp.pit ? opp.pit.n : '-')})</span></div>
        <div class="kl-mode"><button data-m="order" class="${mode === 'order' ? 'on' : ''}">타순·선수</button><button data-m="pos" class="${mode === 'pos' ? 'on' : ''}">수비 위치</button></div>
        <div class="kl-tip">${mode === 'order' ? '두 선수를 차례로 누르면 타순이 바뀌어요 · 후보를 누르면 그 자리에 들어가요' : '두 선수를 차례로 누르면 수비 위치가 서로 바뀌어요'}</div>
        <div class="kl-list">${order.map((p, i) => pRow(p, i, 'o')).join('')}</div>
        <div class="kl-sub">후보 야수</div>
        <div class="kl-list">${bench.map((p, i) => pRow(p, i, 'b')).join('')}</div>
        <div class="kl-sub">선발투수</div>
        <div class="kl-sp">${R0.sp.map(p => `<button data-sp="${p.id}" class="${p.id === sp ? 'on' : ''}"><b>${escapeHtml(p.n)}</b><small>${p.thr === 'L' ? '좌투' : '우투'} · 평균자책 ${p.rec.era.toFixed(2)}</small></button>`).join('')}</div>
        <div class="kl-bp">구원: ${R0.bp.map(p => `${escapeHtml(p.n)}${p.role === 'CL' ? '(마무리)' : ''}`).join(' · ')}</div>
        <div class="kl-btns"><button id="klReset">기본 라인업</button><button id="klGo" class="prime">경기 시작 ▶</button></div>
        <div class="kl-note">KBO 2026 정규시즌 기록으로 고른 명단이에요(이름은 한 글자씩 바꿈). 경기 중엔 투구 전에 🔄 교체 버튼으로 대타·대주자·투수·수비 교체.</div>
      </div>`;
      el.querySelectorAll('.kl-mode button').forEach(b => b.onclick = () => { mode = b.dataset.m; sel = null; draw(); });
      el.querySelectorAll('.kl-row').forEach(b => b.onclick = () => tap(b.dataset.f, +b.dataset.i));
      el.querySelectorAll('.kl-sp button').forEach(b => b.onclick = () => { sp = +b.dataset.sp; draw(); });
      el.querySelector('#klReset').onclick = () => { const d = kbTeam(ti, { order:R0.lineup.map(p => p.id) }); order = d.order; bench = d.bench; sel = null; draw(); };
      el.querySelector('#klGo').onclick = () => {
        const saved = { order:order.map(p => p.id), pos:Object.fromEntries(order.map(p => [p.id, p.pos])), sp };
        try { localStorage.setItem(kbLineKey(ti), JSON.stringify(saved)); } catch (_) {}
        startGame(saved);
      };
    };
    function tap(from, i) {
      if (!sel) { if (mode === 'pos' && from === 'b') return; sel = { from, i }; return draw(); }
      const a = sel; sel = null;
      if (a.from === from && a.i === i) return draw();
      if (mode === 'pos') {                                         // 두 선수의 수비 위치 맞바꾸기
        if (from === 'o' && a.from === 'o') { const x = order[a.i].pos; order[a.i].pos = order[i].pos; order[i].pos = x; }
      } else if (a.from === 'o' && from === 'o') { const x = order[a.i]; order[a.i] = order[i]; order[i] = x; }
      else if (a.from !== from) {                                   // 선발 ↔ 후보: 후보가 그 타순·위치로
        const oi = a.from === 'o' ? a.i : i, bi = a.from === 'b' ? a.i : i;
        const op = order[oi], np = bench[bi];
        np.pos = op.pos; op.pos = op.home; order[oi] = np; bench[bi] = op;
      }
      draw();
    }
    if (gb()) gb().onclick = selectScreen;
    draw();
  }
  function resumeCard() {
    const d = !AUTO && kbLoadResume();
    if (!d) return '';
    const g = d.G, A = KBO_TEAMS[g.away], H = KBO_TEAMS[g.home];
    if (!A || !H) return '';
    const when = new Date(d.at), ago = `${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    return `<div class="kbo-resume"><button id="kbResume" class="prime">▶ 이어하기<small>${escapeHtml(A.short)} ${g.rA} : ${g.rH} ${escapeHtml(H.short)} · ${g.inning}회${g.half === 0 ? '초' : '말'} ${g.outs}아웃 · ${ago} 저장</small></button>
      <button id="kbResumeDel" aria-label="저장된 경기 지우기">✕</button></div>
      <div class="kbo-resume-note">새 팀을 고르면 저장된 경기는 새 경기로 바뀌어요</div>`;
  }
  function resumeGame() {
    const d = kbLoadResume(); if (!d) return selectScreen();
    try { loadGame(d); } catch (_) { kbClearResume(); return selectScreen(); }
    if (window.__kbTest) window.__kbG = G;
    G.msg = `이어서 — ${G.inning}회 ${G.half === 0 ? '초' : '말'} ${G.outs}아웃`;
    renderShell(); newPitch(); P.wait += 0.8; flash('이어서 플레이볼!', '#fff'); run();
  }
  function selectScreen() {
    stop();
    if (gb()) gb().onclick = () => showView('hub');
    Object.assign(G, { away:0, home:1, inning:1, half:0, outs:0, b:0, s:0, bases:[false, false, false], rA:0, rH:0, pc:[0, 0], over:false, msg:'', T:null, st:{ h:0, hr:0, xb:0, k:0, bb:0, pitches:0, contact:0, foul:0 } });
    el.innerHTML = `<div class="mg kbo kbo-select">
      <div class="kbo-banner"><div class="kbo-msg">응원할 팀을 골라요 (선공·원정)</div></div>
      ${resumeCard()}
      <div class="kbo-teamsel">${KBO_TEAMS.map((t, i) =>
        `<button data-i="${i}" style="--tc:${t.c1};--tc2:${t.c2}"><span class="kbo-cap"></span>${escapeHtml(t.name)}</button>`).join('')}</div>
      <div class="kbo-note">9회까지 · 경기장 전체를 보며 직접 치고, 던지고, 잡고, 달려요<br>
        공격: 방향키 타석 위치 · A 스윙 · B 번트 · 친 뒤엔 A 진루 / B 귀루(방향+버튼 = 그 주자만) · 뜬공이면 주자는 멈춰서 지켜봄<br>수비: A 투구(▲느린 공 ▼빠른 공) · 방향+B 견제 · 야수 이동 · 방향+A 송구 · A만 = 투수에게</div>
    </div>`;
    const rs = el.querySelector('#kbResume'), rx = el.querySelector('#kbResumeDel');
    if (rs) rs.onclick = resumeGame;
    if (rx) rx.onclick = () => { if (confirm('저장된 경기를 지울까요?')) { kbClearResume(); selectScreen(); } };
    el.querySelectorAll('.kbo-teamsel button').forEach(b => b.onclick = () => {
      G.away = +b.dataset.i;
      do { G.home = Math.floor(Math.random() * KBO_TEAMS.length); } while (G.home === G.away);
      if (AUTO || typeof KBO_ROSTER === 'undefined') startGame(null); else lineupScreen();
    });
  }
  if (window.__kbTest) window.__kbT = { G, get P() { return P; }, newPitch, resumeGame, selectScreen, contact, step, setKey:(k, v) => { input[k] = v; }, A:() => { pressA = true; }, B:() => { pressB = true; } };
  kbStop = () => { stop(); };
  selectScreen();
}
