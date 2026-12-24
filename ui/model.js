// Shared by the browser and the dependency-free Node regression tests.
export const CORE = ['a500', 'gold', 'spx', 'ndx'];
export const INCOME = ['div_low'];
export const SIGNALS = [...CORE, ...INCOME];
export const WATCH = ['res_metal', 'res_rare'];
export const NAMES = {
  a500:'中证 A500', gold:'黄金', spx:'标普 500', ndx:'纳指 100',
  div_low:'红利低波', div_100:'红利低波100', res_metal:'有色金属', res_rare:'稀土永磁',
};
export const STORE = 'cycle_monitor_exec_v2';
export const LEGACY = 'cycle_monitor_exec_v1';
const MIN = 60000, DAY = 1440 * MIN;

export function quoteDate(value) {
  if (!value) return NaN;
  const s = String(value).trim().replace(/ CST$/, '').replace(' ', 'T');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(s)) return NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + '+08:00');
}
const localParts = (ts, tz) => {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone:tz, year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
  const parts = Object.fromEntries(fmt.formatToParts(ts).map(x => [x.type,x.value]));
  const day = Date.UTC(+parts.year, +parts.month-1, +parts.day);
  return { day, weekday:new Date(day).getUTCDay(), mins:+parts.hour*60 + Number(parts.minute) };
};
export const beijingDay = (now=Date.now()) => new Date(now+480*MIN).toISOString().slice(0,10);

// Conservative freshness budget. No exchange holiday calendar: show uncertainty on long closures.
function expired(key, time, now) {
  const us = key === 'spx' || key === 'ndx';
  const tz = us ? 'America/New_York' : 'Asia/Shanghai';
  const {day,weekday,mins} = localParts(now,tz);
  const workday = weekday >= 1 && weekday <= 5;
  const q = localParts(time,tz);
  const older = (date,minute) => q.day<date || (q.day===date && q.mins<minute);
  const during = start => older(day,start) || now-time > 15*MIN;
  // Outside a session, allow two minutes for a close stamped just before the bell.
  if (key==='gold') {
    const overnight=weekday>=2 && weekday<=6;
    if (overnight && mins<=150) return now-time>15*MIN;
    if (workday && mins>=1200) return during(1200);
    if (workday && mins>930) return older(day,928);
    // SGE continuous day session since June 2019 (notice 5145453).
    if (workday && mins>=540) return during(540);
    const lastNight = day - (weekday===0?1:weekday===1?2:0)*DAY;
    return older(lastNight,148);
  }
  const close=us ? 960 : 900;
  if (workday && mins>=570) {
    if (mins>close) return older(day,close-2);
    if (us || mins<=690) return during(570);
    return mins>=780 ? during(780) : older(day,688);
  }
  let prior=day-DAY;
  while ([0,6].includes(new Date(prior).getUTCDay())) prior-=DAY;
  return older(prior,close-2);
}

export function quoteIssue(asset, key, asOf) {
  if (!asset || !Number.isFinite(asset.price) || asset.price<=0) return '报价缺失';
  const status = asset.quote_status;
  if (status==='delayed') return asset.gold_check==='timestamp'?'时间异常':'报价延迟';
  if (status==='proxy') return '代理估价';
  if (status==='fallback') return '历史收盘';
  if (status && status!=='quoted') return '报价缺失';
  const time = quoteDate(asset.quote_time);
  if (!Number.isFinite(time)) return asset.quote_time ? '历史收盘' : '时间缺失';
  if (time>asOf+5*MIN || expired(key,time,asOf)) return '报价待更新';
  if (SIGNALS.includes(key)) {
    if (!['price','dd'].includes(asset.mode) || !Array.isArray(asset.trig_list) || !asset.trig_list.length ||
        asset.trig_list.some(t=>!t?.ex_key || !t.tier || !(asset.mode==='dd' ? t.dd>0 && t.dd<1 : t.price>0))) return '档位缺失';
    if (asset.mode==='dd' && (!(asset.peak>0) || (asset.history_status && asset.history_status!=='ok'))) return '基准待更新';
  }
  return '';
}

export function readBook(storage, store=STORE) {
  const raw = storage.getItem(store);
  const old = raw == null && store===STORE;
  const data = JSON.parse((old ? storage.getItem(LEGACY) : raw) || '{}');
  if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error('invalid records');
  const book = Object.create(null);
  for (const [key, value] of Object.entries(data)) {
    if (old && value===true) book[key]=[null,null]; // A checked v1 tier represented the entire allocation.
    if (!old) {
      if (!Array.isArray(value) || value.length>2 ||
          !value.every(d=>d===null || (typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d)))) throw new Error('invalid dates');
      book[key]=value;
    }
  }
  return book;
}

export function record(book,key,undo=false,day=beijingDay()) {
  const dates=book[key] || [];
  return {...book,[key]:undo ? dates.slice(0,-1) : [...dates,day].slice(0,2)};
}

function analyze(a, key, book, asOf, blocked) {
  const issue = blocked || quoteIssue(a,key,asOf);
  const tiers = (Array.isArray(a?.trig_list) ? a.trig_list : []).filter(t=>t?.ex_key).map(t=>{
    const dates = Array.isArray(book[t.ex_key]) ? book[t.ex_key] : [];
    const target = a.mode==='dd' ? (a.peak>0 ? a.peak*(1-t.dd) : null) : t.price;
    const hit = !issue && target>0 && a.price<=target + (a.mode==='dd'?a.peak*1e-12:0);
    return {...t, target, dates, hit, pending:dates.length<2 && (hit || dates.length===1)};
  });
  const pending=tiers.filter(t=>t.pending);
  const next=tiers.find(t=>!t.hit && t.dates.length<2 && t.target>0);
  const distance=!issue && next ? Math.max(0,(a.price-next.target)/a.price*100) : null;
  const line = observation(key,a);
  const watching = !issue && line>0 && a.price<=line && !tiers.some(t=>t.hit);
  const touches = [];
  for (const day of a?.recent||[]) {
    if (!(day.close>0)) continue;
    const levels = tiers.map(t=>a.mode==='dd' ? day.peak*(1-t.dd) : t.price);
    if (line) levels.unshift(observation(key,day));
    for (const target of levels) {
      if (!(target>0)) continue;
      const confirmed=day.close <= target+1e-10;
      if (confirmed || (day.low>0 && day.low<=target+1e-10)) {
        touches.push({ ...day, target, confirmed });
      }
    }
  }
  const swept=!issue && line && a.session_low>0 && a.session_low<=line && a.price>line;
  return {key,a:a||{},name:NAMES[key],issue,tiers,pending,next,distance,line,watching,swept,touches};
}

export function observation(key,a) {
  if (key==='a500') return 4750;
  if (key==='gold') return 760;
  const dd={spx:0.10,ndx:0.15,div_low:0.06}[key];
  return dd && a?.peak>0 ? a.peak*(1-dd) : null;
}

export function macroReadings(m, asOf) {
  const age=asOf-quoteDate(m.bonds_date+' 00:00:00');
  const rates=[
    ['us10y','美债 10 年','贴现率压力较小','成长股估值对利率更敏感'],
    ['us_real','美国实际利率','持有黄金的机会成本较低','持有黄金的机会成本较高'],
    ['cn10y','中债 10 年','债券票息吸引力较低','债券收益对红利资产的竞争增强'],
  ].map(([key,name,low,high])=>{
    const value=m[key],r=m.ranges?.[key];
    const item={name,value,digits:2,unit:'%',rule:'等待足够历史样本',label:'待更新',note:'暂不判断'};
    if (!Number.isFinite(value) || m.bonds_stale || !(age>=0 && age<=7*DAY))
      return {...item,rule:'利率数据缺失或过期'};
    if (!r || !(r.count>=60 && r.high>r.low)) return item;
    const zone=value>=r.high?1:value<=r.low?-1:0;
    return {...item,label:zone>0?'偏高':zone<0?'偏低':'区间内',
      note:zone>0?high:zone<0?low:'处于近期常见区间',
      rule:'≤ '+r.low.toFixed(2)+'% 偏低 · ≥ '+r.high.toFixed(2)+'% 偏高',
      delta:Number.isFinite(r.bp20)?'20 期 '+(r.bp20>0?'+':'')+r.bp20+' bp':''};
  });
  const fx=[
    ['dxy','美元指数','美元走弱，外币买金成本可能下降','美元走强，美元计价黄金或承压'],
    ['usdcnh','美元兑离岸人民币','人民币走强，折算金价偏低','人民币走弱，折算金价偏高']
  ].map(([key,name,low,high])=>{
    const move=m[key+'_chg'],value=m[key],ok=Number.isFinite(move)&&value>0;
    return {name,value,digits:key==='dxy'?2:4,unit:'',rule:'日跌 ≥ 0.5% 走弱 · 日涨 ≥ 0.5% 走强',
      label:!ok?'待更新':move>=0.5?'走强':move<=-0.5?'走弱':'小幅波动',
      delta:ok?'日变动 '+(move>0?'+':'')+move.toFixed(2)+'%':'',
      note:!ok?'暂不判断':move>=0.5?high:move<=-0.5?low:'当日变化未达观察线'};
  });
  const eb=m.eb_temp||{},score=eb.score;
  const ok=!eb.stale && Number.isFinite(score) && score>=0 && score<=100;
  return [...rates,...fx,{name:(eb.name||'中证800')+' 股债温度',value:score,digits:0,unit:' 分',
    rule:'≤ 20 分偏冷 · ≥ 80 分偏热',
    label:!ok?'待更新':score<=20?'偏冷':score>=80?'偏热':'中间区间',
    note:!ok?'暂不判断':score<=20?'股票相对债券吸引力较高':score>=80?'股票相对债券吸引力较低':'股债相对吸引力未到极端区间'}];

}

export function summarize(data, book={}, mode='live', now=Date.now()) {
  const stamp=quoteDate(data.updated_at);
  const snapshot=mode==='snapshot' || mode==='preview';
  const blocked = mode==='offline' ? '更新中断' : mode==='syncing' ? '同步中' :
    !Number.isFinite(stamp) || stamp>now+5*MIN || (!snapshot && now-stamp>5*MIN) ? '更新超时' : '';
  const asOf=snapshot && Number.isFinite(stamp) ? stamp : now;
  const assets=Object.fromEntries([...SIGNALS,...WATCH].map(key=>{
    const a=data.assets?.[key];
    const legacyGold=key==='gold' && a && !a.quote_status && mode!=='preview' ? '来源待确认' : '';
    const missingStatus=data.schema_version>=2 && a && !a.quote_status ? '来源待确认' : '';
    const stalePeak=a?.mode==='dd' && !(quoteDate(data.peaks_updated) >= asOf-7*DAY) ? '基准待更新' : '';
    return [key,analyze(a,key,book,asOf,blocked || legacyGold || missingStatus || stalePeak)];
  }));
  const rank=SIGNALS.map(k=>assets[k]).sort((a,b)=>
    Number(!!b.pending.length)-Number(!!a.pending.length) || Number(!!b.issue)-Number(!!a.issue) ||
    (a.distance??Infinity)-(b.distance??Infinity));
  const issues=rank.filter(x=>x.issue);
  const pending=rank.filter(x=>x.pending.length);
  return {assets,rank,issues,pending,stamp,blocked,snapshot,
    count:pending.reduce((sum,x)=>sum+x.pending.length,0),
    nearest:rank.find(x=>x.distance!=null)};
}
