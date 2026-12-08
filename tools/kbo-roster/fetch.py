import urllib.request, urllib.parse, re, json, http.cookiejar, sys, html
BASE='https://www.koreabaseball.com/Record/Player/'
PFX='ctl00$ctl00$ctl00$cphContents$cphContents$cphContents$'
cj=http.cookiejar.CookieJar(); op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
op.addheaders=[('User-Agent','Mozilla/5.0')]
def get(url,data=None):
    if data: data=urllib.parse.urlencode(data).encode()
    return op.open(url,data,timeout=30).read().decode('utf-8')
def hidden(h):
    d={}
    for n in ['__VIEWSTATE','__VIEWSTATEGENERATOR','__EVENTVALIDATION']:
        m=re.search(r'name="%s" id="%s" value="([^"]*)"'%(n,n),h); d[n]=html.unescape(m.group(1)) if m else ''
    for n in ['hfPage','hfOrderByCol','hfOrderBy']:
        m=re.search(r'name="([^"]*%s)"[^>]*value="([^"]*)"'%n,h)
        if m: d[m.group(1)]=m.group(2)
    return d
def rows(h):
    out=[]
    for tr in re.findall(r'<tr>(.*?)</tr>',h,re.S):
        m=re.search(r'playerId=(\d+)">([^<]*)</a>',tr)
        if not m: continue
        tds=re.findall(r'<td(?: data-id="([^"]*)")?>([^<]*)</td>',tr)
        r={'id':m.group(1),'name':m.group(2).strip()}
        rest=[t for t in tds]
        r['team']=rest[1][1] if len(rest)>1 else ''
        for k,v in rest:
            if k: r[k]=v.strip()
        out.append(r)
    return out
def fetch(page,team,extra=None):
    url=BASE+page; h=get(url); d=hidden(h)
    d.update({PFX+'ddlSeason$ddlSeason':'2026',PFX+'ddlSeries$ddlSeries':'0',PFX+'ddlTeam$ddlTeam':team,
              '__EVENTTARGET':PFX+'ddlTeam$ddlTeam','__EVENTARGUMENT':''})
    if extra: d.update(extra)
    h=get(url,d); allr=rows(h); p=2
    while True:
        tgt=PFX+'ucPager$btnNo%d'%p
        if tgt.replace('$','$') not in h and ('btnNo%d'%p) not in h: break
        d=hidden(h); d.update({PFX+'ddlSeason$ddlSeason':'2026',PFX+'ddlSeries$ddlSeries':'0',PFX+'ddlTeam$ddlTeam':team,'__EVENTTARGET':tgt,'__EVENTARGUMENT':''})
        h=get(url,d); r=rows(h)
        if not r: break
        allr+=r; p+=1
        if p>8: break
    return allr
teams=['LG','OB','WO','SK','KT','HH','SS','LT','HT','NC']
res={}
for t in teams:
    res[t]={'def':fetch('Defense/Basic.aspx',t),'hit':fetch('HitterBasic/Basic1.aspx',t),'pit':fetch('PitcherBasic/Basic1.aspx',t)}
    print(t,len(res[t]['def']),len(res[t]['hit']),len(res[t]['pit']),file=sys.stderr)
json.dump(res,open(sys.argv[1],'w'),ensure_ascii=False,indent=0)
