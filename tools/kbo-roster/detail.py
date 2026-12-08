# 명단 선수(assets/kbo-roster.js 의 id)마다 KBO 공식 선수 페이지에서 투타(우투좌타 등)와
#   타자 세부 기록(볼넷·삼진·도루)을 받아 detail.json 에 저장 → build.py 가 합쳐 씀.
# 실행: python3 tools/kbo-roster/detail.py   (1~2분)
import urllib.request, re, json, os, time
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, '..', '..', 'assets', 'kbo-roster.js'), encoding='utf-8').read()
raw = json.load(open(os.path.join(HERE, 'raw.json'), encoding='utf-8'))
ids = sorted(set(re.findall(r'"id":(\d+)', src)))
pit = {r['id'] for t in raw.values() for r in t['pit']}
out_path = os.path.join(HERE, 'detail.json')
out = json.load(open(out_path)) if os.path.exists(out_path) else {}
def nums(t): return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', t)).split()
for pid in ids:
    if pid in out: continue
    kind = 'PitcherDetail' if pid in pit else 'HitterDetail'
    url = f'https://www.koreabaseball.com/Record/Player/{kind}/Basic.aspx?playerId={pid}'
    h = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=30).read().decode('utf-8')
    m = re.search(r'([우좌양])투([우좌양])타', h)
    d = {'throw': m.group(1) if m else '', 'bat': m.group(2) if m else ''}
    if kind == 'HitterDetail':
        tb = re.findall(r'<table.*?</table>', h, re.S)
        if len(tb) >= 2:
            a, b = nums(tb[0]), nums(tb[1])
            ha, hb = a[:a.index('팀명') + 16] if '팀명' in a else [], b
            # 표1: 팀명 AVG G PA AB R H 2B 3B HR TB RBI SB CS SAC SF / 표2: BB IBB HBP SO GDP SLG OBP E SB% MH OPS RISP PH-BA
            if len(a) >= 32: d.update({'sb': int(a[28]), 'cs': int(a[29])})
            if len(b) >= 17 and b[0] == 'BB': d.update({'bb': int(b[13]), 'hbp': int(b[15]), 'so': int(b[16])})
    out[pid] = d
    time.sleep(0.3)
json.dump(out, open(out_path, 'w'), ensure_ascii=False, indent=0)
print(len(out), 'players')
