# 프로야구 선수 명단 만들기 — KBO 공식 기록(fetch.py 가 받은 raw.json)에서 팀마다
#   선발 9명(8개 수비 위치 + 지명타자) · 선발투수 5명 · 구원 3명 · 후보 야수 3명(포수·내야·외야)을 고르고,
#   실제 이름에서 한 글자만 바꿔 assets/kbo-roster.js 로 쓴다.
# 실행: python3 tools/kbo-roster/fetch.py tools/kbo-roster/raw.json   (시즌 기록 새로 받기, 2~3분)
#       python3 tools/kbo-roster/build.py
# raw.json 은 실제 이름이 들어 있어 저장소에 올리지 않는다(.gitignore).
import json, os, hashlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'assets', 'kbo-roster.js')
raw = json.load(open(os.path.join(HERE, 'raw.json'), encoding='utf-8'))

TEAMS = ['LG', 'OB', 'WO', 'SK', 'KT', 'HH', 'SS', 'LT', 'HT', 'NC']   # kbo.js 의 KBO_TEAMS 순서
POS = {'투수': 1, '포수': 2, '1루수': 3, '2루수': 4, '3루수': 5, '유격수': 6, '좌익수': 7, '중견수': 8, '우익수': 9}
I = int

# ── 이름 한 글자 바꾸기 ──
SURNAMES = set('김이박최정강조윤장임한오서신권황안송전홍유고문양손배백허남심노하곽성차주우구민류나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉경사부황')
KO_POOL = list('준민현우진호훈석영수혁원성환빈철규태윤찬건재희범경용기근욱택섭겸한율완헌')
FX_POOL = list('스즈튼슨로리도니넬터커드트')
all_names = {r['name'] for t in raw.values() for k in ('def', 'hit', 'pit') for r in t[k]}
used = set()

def alias(pid, name):
    korean = 2 <= len(name) <= 4 and name[0] in SURNAMES and len(name) != 4
    pool = KO_POOL if korean else FX_POOL
    h = int(hashlib.md5(pid.encode()).hexdigest(), 16)
    idx = len(name) - 1                     # 이름 끝 글자를 바꾼다
    for k in range(len(pool)):
        ch = pool[(h + k) % len(pool)]
        if ch == name[idx] or (idx and ch == name[idx - 1]): continue
        nn = name[:idx] + ch
        if nn in all_names or nn in used: continue    # 다른 실제 선수 이름·이미 쓴 이름과 겹치지 않게
        used.add(nn); return nn
    raise SystemExit('이름을 못 만듦: ' + name)

def team_roster(tc):
    t = raw[tc]
    D = [r for r in t['def']]
    hit = {r['id']: r for r in t['hit']}
    pit = {r['id']: r for r in t['pit']}
    names = {r['id']: r['name'] for r in D + t['hit'] + t['pit']}
    # 야수: 위치별 선발 경기 수
    starts = {}
    for r in D:
        if r['POS_SC'] == '투수': continue
        starts.setdefault(r['id'], {})[POS[r['POS_SC']]] = I(r['START_GAME_CN'])
    taken, lineup = set(), {}
    # 선발 경기가 많은 (선수, 위치) 순서로 자리를 채운다
    pairs = sorted(((n, pid, p) for pid, m in starts.items() for p, n in m.items()), reverse=True)
    for n, pid, p in pairs:
        if p in lineup or pid in taken: continue
        lineup[p] = pid; taken.add(pid)
    assert len(lineup) == 8, (tc, lineup)
    # 지명타자: 남은 타자 중 타석이 가장 많은 선수
    pa = lambda pid: I(hit[pid]['PA_CN']) if pid in hit else 0
    dh = max((pid for pid in hit if pid not in taken and pid not in pit), key=pa)
    lineup['DH'] = dh; taken.add(dh)
    # 후보 야수: 포수 · 내야 · 외야 각 1명(그 위치 선발 경기 → 타석 순)
    bench = []
    for grp in ([2], [3, 4, 5, 6], [7, 8, 9]):
        cand = [pid for pid, m in starts.items() if pid not in taken and any(p in m for p in grp)]
        pid = max(cand, key=lambda x: (sum(starts[x].get(p, 0) for p in grp), pa(x)))
        bench.append((pid, max(grp, key=lambda p: starts[pid].get(p, 0)))); taken.add(pid)
    # 투수: 선발 5 = 선발 경기 많은 순, 구원 3 = 세이브 많은 마무리 + 홀드 많은 2명
    pst = {r['id']: I(r['START_GAME_CN']) for r in D if r['POS_SC'] == '투수'}
    sp = sorted(pst, key=lambda x: -pst[x])[:5]
    rel = [pid for pid in pit if pid not in sp]
    cl = max(rel, key=lambda x: (I(pit[x]['SV_CN']), I(pit[x]['GAME_CN'])))
    rel.remove(cl)
    rel.sort(key=lambda x: (-I(pit[x]['HOLD_CN']), -I(pit[x]['GAME_CN'])))
    bp = rel[:2] + [cl]                      # 마지막이 마무리
    # 타순(실제 타순 기록은 없어 기록으로 정함): 장타 셋 → 3·4·5번, 나머지 타율 높은 둘 → 1·2번, 그 뒤 타율 순
    def rec(pid):
        h = hit.get(pid)
        if not h or I(h['AB_CN']) == 0: return {'avg': 0, 'hr': 0, 'pa': 0, 'slg': 0}
        return {'avg': float(h['HRA_RT']) if h['HRA_RT'] not in ('-', '') else 0, 'hr': I(h['HR_CN']), 'pa': I(h['PA_CN']),
                'slg': round(I(h['TB_CN']) / I(h['AB_CN']), 3)}
    nine = list(lineup.items())
    pw = sorted(nine, key=lambda x: -rec(x[1])['slg'] * min(1, rec(x[1])['pa'] / 300))[:3]
    rest = sorted([x for x in nine if x not in pw], key=lambda x: -rec(x[1])['avg'] * min(1, rec(x[1])['pa'] / 300))
    order = rest[:2] + [pw[1], pw[0], pw[2]] + rest[2:]
    P = lambda pid, pos, extra=None: dict({'id': I(pid), 'n': alias(pid, names[pid]), 'pos': pos}, **(extra or {}))
    def prec(pid):
        p = pit.get(pid, {})
        return {'era': float(p['ERA_RT']) if p.get('ERA_RT') not in (None, '-', '') else 0, 'ip': I(str(p.get('INN2_CN', 0) or 0).split()[0])}
    return {
        'lineup': [P(pid, 'DH' if pos == 'DH' else pos, {'rec': rec(pid)}) for pos, pid in order],
        'sp': [P(pid, 1, {'role': 'SP', 'rec': prec(pid)}) for pid in sp],
        'bp': [P(pid, 1, {'role': 'CL' if pid == cl else 'RP', 'rec': prec(pid)}) for pid in bp],
        'bench': [P(pid, pos, {'rec': rec(pid)}) for pid, pos in bench],
    }

roster = {tc: team_roster(tc) for tc in TEAMS}
js = ('// 자동 생성 — tools/kbo-roster/build.py (KBO 2026 정규시즌 기록 기준, 이름은 실제 이름에서 한 글자 바꿈)\n'
      '// lineup: 타순 1~9(pos 2포수 3·4·5·6 내야 7·8·9 외야, DH 지명타자) · sp 선발투수 5 · bp 구원 3(마지막 마무리) · bench 후보 야수 3\n'
      'const KBO_ROSTER = ' + json.dumps([roster[tc] for tc in TEAMS], ensure_ascii=False, separators=(',', ':')) + ';\n')
open(OUT, 'w', encoding='utf-8').write(js)
for tc in TEAMS:
    r = roster[tc]
    print(tc, ' / '.join(f"{p['n']}({p['pos']})" for p in r['lineup']), '| SP', ','.join(p['n'] for p in r['sp']),
          '| BP', ','.join(p['n'] for p in r['bp']), '| 후보', ','.join(p['n'] for p in r['bench']))
