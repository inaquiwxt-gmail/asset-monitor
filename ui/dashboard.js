import { macroReadings, CORE, INCOME, WATCH, SIGNALS, STORE, readBook, record, summarize, quoteDate } from './model.js?v=6';

const $ = id=>document.getElementById(id);
const api='https://api.inaqui.cn/api/data';
const preview=window.assetMonitorPreview;
const store=preview ? STORE+'_preview' : STORE;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(v,d=2)=>Number.isFinite(v) ? v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}) : '—';
const amount=(v,d=2,suffix='')=>Number.isFinite(v)?num(v,d)+suffix:'—';
const signed=(v,d=2,suffix='%')=>Number.isFinite(v)?(v>0?'+':'')+num(v,d)+suffix:'—';
const shortDate=s=>esc(String(s||'').replace(/^\d{4}-/,'').slice(0,11)) || '—';
const cls=n=>n>0?'up':n<0?'down':'';
const price=(x,value=x.a.price)=>num(value,x.a.dec??2);
const pct=v=>Number.isFinite(v)?(v>0 && v<0.05?'&lt;0.1%':num(v,1)+'%'):'—';
const arrow='<svg class="arrow" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m7 4 6 6-6 6"/></svg>';
const expand=(id,label='详情')=>`<button class="more" data-panel="${id}">${label}${arrow}</button>`;
const glyph={
  a500:'<path d="m3 18 7-14h3l7 14M6 13h11"/>',
  gold:'<path d="m3 17 4-9h10l4 9zM7 8l4-3h9l-3 3m3-3 2 9-1 3"/>',
  spx:'<path d="M3 8l9-5 9 5H3Zm1 12h16M6 11v6m6-6v6m6-6v6"/>',
  ndx:'<path d="M5 19V5l14 14V5M9 19v-6m6-2V5"/>',
  div_low:'<path d="M12 3l8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6zM8 12l3 3 5-6"/>',
  div_100:'<path d="M4 19h16M6 15v-4m6 4V5m6 10V8M4 6l3-3"/>',
  star50:'<path d="M12 3 9.5 9.5 3 12l6.5 2.5L12 21l2.5-6.5L21 12l-6.5-2.5Z"/>',
  res_metal:'<path d="m12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5m-9 5v9"/>',
  res_rare:'<path d="M2 9l5-5h10l5 5-10 12zM2 9h20M9 4l-2 5 5 12 5-12-2-5"/>',
};
const icon=k=>`<span class="symbol ${k}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${glyph[k]}</svg></span>`;
const metric=(k,v,note='')=>`<div class="metric"><small>${k}</small><b>${v}</b>${note?`<small>${note}</small>`:''}</div>`;
let payload,summary,mode='syncing',book={},busy=false,timer,currentPanel='',storageError='';
const page=()=>['assets','book'].includes(location.hash.slice(1))?location.hash.slice(1):'home';
function loadBook(){
  try{book=readBook(localStorage,store);storageError='';}
  catch {storageError='无法读取本机执行记录，已暂停记录和完成状态判断。请检查浏览器存储权限。';}
}
function savePart(key,undo) {
  if (!SIGNALS.some(k=>summary.assets[k].tiers.some(t=>t.ex_key===key))) return;
  loadBook();
  if (!storageError) {
    const next=record(book,key,undo);
    try{localStorage.setItem(store,JSON.stringify(next)); book=next;}
    catch {storageError='本次记录未保存。请检查浏览器存储空间或权限。';}
  }
  render();
}
function banner() {
  const {rank,issues,pending,count,nearest,snapshot,blocked}=summary;
  const bad=!!blocked || !!storageError;
  let title='暂无待处理档位，淡定等待';
  let desc=nearest?`${nearest.name} 距下一档最近，再跌 ${pct(nearest.distance)} 到 ${price(nearest,nearest.next.target)}${esc(nearest.a.unit)}`:'已触达的档位均已记录。';
  let tone='ok';
  const observing=rank.filter(x=>x.watching);
  if (observing.length) {
    title=observing.map(x=>x.name).join('、')+' 进入观察区';
    tone='urgent';
  }
  if (mode==='snapshot'){title='快照中暂无待处理档位';tone='muted';}
  if (count){
    title=`${pending.length} 个标的 · ${count} 档待处理`;
    desc=pending.map(x=>`<button class="inline" data-panel="${x.key}">${x.name} · ${x.pending.map(t=>esc(String(t.tier||'档位').slice(0,2))+' '+t.dates.length+'/2').join('、')} ›</button>`).join(' ');
    tone='urgent';
    if (pending.every(x=>x.pending.every(t=>!t.hit))) {
      title='分笔记录待复核';
      tone='muted';
    }
  }
  if (issues.length && !count) {
    title=`${issues.length} 项行情待确认`;
    desc=issues.map(x=>x.name+' · '+x.issue).join('　');
    tone='muted';
  }
  if (issues.length && count) desc+=`<span>另有 ${issues.length} 项行情待确认</span>`;
  if (bad) {
    title=storageError?'执行记录待确认':mode==='syncing'?'正在核对最新行情':mode==='offline'?'更新中断，已暂停判断':'数据已过期，已暂停判断';
    desc=mode==='syncing'?'正在展示静态快照。':'页面仅保留上次数据，请刷新后再核对。';
    tone='muted';
  } else if(snapshot && mode!=='preview') {
    desc=`<span>仅反映 ${shortDate(payload.updated_at)} 的快照</span>`+desc;
  }
  const mark=tone==='ok'?'<path d="m5 12 5 5L20 7"/>':tone==='urgent'?'<path d="M12 5v9m0 4v1"/>':'<path d="M12 5v7l5 3"/>';
  return `<section class="banner ${tone}" role="status"><span class="mark"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${mark}</svg></span>
    <div><h1>${title}</h1><div class="reason">${desc}</div></div>
    <div class="coverage">${blocked?'暂停核验':`${mode==='preview'?'示例':snapshot?'快照':'有效报价'} ${rank.length-issues.length}/${rank.length}`}</div></section>`;
}

function row(x) {
  const {a,next,issue,distance,pending,goldAlt}=x;
  const change=goldAlt?signed(goldAlt.chg_pct):issue?'—':signed(a.chg_pct);
  const chgCls=goldAlt?cls(goldAlt.chg_pct):issue?'':cls(a.chg_pct);
  const status=pending.length && pending.every(t=>!t.hit)?'分笔待复核':pending.length?`${pending.length} 档待处理`:issue || (distance==null?'已完成':`再跌 ${pct(distance)}`);
  const marker=goldAlt?`伦敦金折算 · ${shortDate(goldAlt.quote_time)}`:x.watching?'观察中':x.swept?'已收回':'';
  const retained=x.key==='gold' && issue && lastGold && !a.price && !goldAlt;
  const displayPrice=goldAlt?num(goldAlt.price,a.dec??2):retained?num(lastGold.price):price(x);
  const target=next && (!issue || a.mode==='price') ? price(x,next.target) : '—';
  const steps=distance!=null && !pending.length ? `<span class="track"><i style="width:${Math.min(100,distance/15*100)}%"></i></span>`:'';
  return `<button class="market-row" data-panel="${x.key}">
    <span class="ident">${icon(x.key)}<span><b>${x.name}</b><small class="${marker?'hot':''}">${retained?'上次有效报价':marker||shortDate(a.quote_time)}</small></span></span>
    <span class="quote">${displayPrice}<small class="mobile ${chgCls}">${change}</small></span>
    <span class="desktop ${chgCls}">${change}</span><span>${target}</span>
    <span class="gap ${pending.length?'hot':issue?'dim':''}">${steps}${status}</span>${arrow}</button>`;
}
function lineChart(p,full=false) {
  const pts=(p?.curve||[]).filter(v=>Number.isFinite(v.v));
  if (pts.length<2) return '<small>暂无历史序列</small>';
  const max=Math.max(1,...pts.map(v=>v.v));
  const path=pts.map(({v},i)=>`${i?'L':'M'}${(4+i*392/(pts.length-1)).toFixed(2)} ${(81-75*v/max).toFixed(2)}`).join(' ');
  const id=full?'flow-detail':'flow';
  return `<svg class="chart" role="img" aria-label="估算持仓市值走势，峰值 ${num(p.peak_mv,0)} 亿，低谷 ${num(p.trough_mv,0)} 亿" viewBox="0 0 400 86" preserveAspectRatio="none">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#14a27e" stop-opacity=".22"/><stop offset="1" stop-color="#14a27e" stop-opacity=".02"/></linearGradient></defs>
    <path d="M4 8H396M4 44H396M4 81H396" stroke="#dbe6e5" stroke-dasharray="4 4" fill="none"/>
    <path d="${path} L396 84H4Z" fill="url(#${id})"/><path d="${path}" stroke="#0f9576" fill="none" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    <circle cx="396" cy="${81-75*pts.at(-1).v/max}" r="3.4" fill="#087961"/></svg>`;
}
function holdings(full=false) {
  const nt=payload.national_team||{},p=nt.pos;
  if (!p) return '<section class="card"><h2>国家队持仓估算</h2><p>暂无数据</p></section>';
  const money=v=>signed(v,0,' 亿');
  const capacity=p.cost_cap_yi || 10500;
  const pctCost=p.flow_round==null?'—':pct(p.flow_round/capacity*100);
  const label=`<span class="big">${num(p.latest_mv,0)} <small>亿</small></span><small>截至 ${esc(p.latest_date)}</small>`;
  const chart=lineChart(p,full);
  const chartDates=`<div class="between"><small>${esc(p.curve?.[0]?.d)}</small><small>${esc(p.curve?.at(-1)?.d)}</small></div>`;
  const buys=`${metric('近 5 日净买入',money(p.flow_5d))}${metric('近 20 日净买入',money(p.flow_20d))}`;
  const flags=[
    p.stale?'持仓数据回退':p.status==='sell'?'估算净卖出预警':p.status==='trim'?'估算净减持':'',
    mode==='live' && nt.is_trading && nt.status==='support'?'盘中放量 '+amount(nt.tot_ratio,2,'×'):'',
  ].filter(Boolean);
  if(!full) return `<section class="card holding">
    <div class="between"><h2>国家队持仓估算</h2>${expand('holdings','明细')}</div>
    <div class="baseline">${label}</div>${flags.length?`<small class="hot">${flags.join(" · ")}</small>`:""}<div class="desktop">${chart}</div>
    <div class="metrics two">${buys}</div></section>`;
  return `<div class="baseline">${label}</div>${chart}${chartDates}
    <div class="metrics two spaced">${metric('市值水位',pct(p.pos_pct))}${metric('本金 / 历史参考值',pctCost)}
    ${metric('历史市值高点',amount(p.peak_mv,0,' 亿'),esc(p.peak_date))}${metric('历史低谷',amount(p.trough_mv,0,' 亿'),esc(p.trough_date))}
    ${metric('最近一日净买入',money(p.flow_1d))}${metric('低谷以来净投入',money(p.flow_round))}${buys}</div>
    <p>根据 ${num(p.etf_count,0)} 只宽基 ETF 估算份额和净值推算。历史投入参考值 ${num(capacity,0)} 亿，不代表上限。</p>
    <h3>板块拆分 · 亿元</h3>
    <div class="sector"><small>指数</small><small>市值</small><small>5 日净买</small><small>20 日净买</small></div>
    ${(p.sectors||[]).map(s=>`<div class="sector"><b>${esc(s.name)}</b><span>${num(s.mv,0)}</span><span>${signed(s.flow5,0,'')}</span><span>${signed(s.flow20,0,'')}</span></div>`).join('')}
    <p>4 只宽基 ETF ${nt.is_trading?'盘中':'最近'}成交 ${amount(nt.tot_amt_yi,1,' 亿')} · 量比 ${amount(nt.tot_ratio,2,'×')}${nt.is_trading && nt.status==='support'?' · 放量':''}</p>`;
}
function sentiment(full=false) {
  const {cn_fg:c,us_vix:v}=payload.sentiment||{};
  const cnn=v?.cnn_fg;
  const gauge=(label,item,desc,max)=>`<div class="gauge">
    <div class="between"><span>${label}</span><span><b>${num(item?.value)}</b> <small>${esc(desc)}</small></span></div>
    ${Number.isFinite(item?.value)?`<div class="scale ${max===45?'vix':''}"><i style="left:${Math.max(0, Math.min(100,item.value/max*100))}%"></i></div>`:''}</div>`;
  const gauges=gauge('A 股恐贪',c,c?.stale?'缓存回退':c?.value==null?'待更新':c.value<25?'恐惧':c.value<40?'偏冷':c.value>=75?'贪婪':c.value>=60?'偏热':'中性',100)+gauge('美股 VIX',v,v?.quote_status==='fallback'?'历史收盘':v?.value==null?'待更新':v.value>=30?'高波动':v.value>=20?'波动升温':'波动较低',45);
  const guide='<p class="legend">恐贪低于 25 偏恐惧，达到 75 偏贪婪。VIX 达到 20 波动升温，达到 30 进入高波动区，不能据此确认见底。</p>';
  if (!full) return `<section class="card sentiment"><div class="between"><h2>市场情绪</h2>${expand('sentiment')}</div>${gauges}${guide}</section>`;
  const history=item=>['one_day','one_week','one_month','one_year'].map((k,i)=>metric(['昨日','一周前','一月前','一年前'][i],num(item?.changes?.[k],1))).join('');
  return `${gauges}${guide}<p>恐贪 0 至 100，从极度恐惧到极度贪婪。VIX 在 45 以上时指针停在最右侧。</p>
    <h3>韭圈儿恐贪 · ${esc(c?.date)}</h3>
    <div class="metrics two spaced">${history(c)}${(c?.factors||[]).map(f=>metric(esc(f.label),esc(f.value)+esc(f.unit))).join('')}</div>
    <h3>VIX · ${shortDate(v?.quote_time)}</h3>
    <div class="metrics two spaced">${metric('涨跌幅',signed(v?.chg_pct))}${metric('250 日均值',num(v?.ma250))}${metric('250 日高',num(v?.high250),esc(v?.high250_date))}${metric('250 日低',num(v?.low250),esc(v?.low250_date))}</div>
    <h3>CNN 恐贪 · ${num(cnn?.value,0)} ${esc(cnn?.desc)} · ${esc(cnn?.date)}</h3>
    <div class="metrics two spaced">${history(cnn)}</div>`;
}


function macro() {
  const m=payload.macro||{};
  const items=macroReadings(m,summary.snapshot?summary.stamp:Date.now());
  return `<section class="card macro"><div class="between"><h2>宏观解读</h2><small>利率数据 ${shortDate(m.bonds_date)}${m.bonds_stale?' · 缓存回退':''}</small></div>
    <div class="macro-grid">${items.map(item=>`<div class="reading">
      <div class="between"><span>${esc(item.name)}</span><span class="tag">${summary.blocked?'暂停判断':esc(item.label)}</span></div>
      <b>${amount(item.value,item.digits,item.unit)}</b> <small>${esc(item.delta)}</small>
      <p>${summary.blocked?'等待行情恢复':esc(item.note)}</p><small>${esc(item.rule)}</small>
    </div>`).join('')}</div>
    <p class="legend">利率取近一年最多 250 个有效值的 20 / 80 分位。20 期变化以基点计，100 bp 为 1 个百分点。汇率和股债温度采用自定观察线，均不触发档位。</p>
  </section>`;
}

function premiums() {
  const rows=['spx','ndx'].map(key=>{
    const x=summary.assets[key],q=x.a.qdii_etf;
    const asOf=summary.snapshot?summary.stamp:Date.now();
    const navAge=asOf-quoteDate(q?.nav_date+' 00:00:00');
    const age=asOf-quoteDate(q?.quote_time);
    const stale=summary.blocked||x.issue||!Number.isFinite(q?.premium_pct)||
      !(navAge>=0 && navAge<=4*86400000 && age>=-300000 && age<=3*86400000);
    const high=q?.premium_pct>=3;
    return `<button data-panel="${key}"><b>${q?esc(q.ticker):x.name}</b>
      <span class="${stale?'dim':high?'up':q.premium_pct>=1.5?'hot':''}">${stale?'待核实':signed(q.premium_pct,1)+(high?' 高溢价':q.premium_pct>=1.5?' 偏高':'')}</span>
      <small>净值 ${shortDate(q?.nav_date)} <span>场内 ${shortDate(q?.quote_time)}</span></small></button>`;
  });
  return `<section class="premium"><b>跨境 ETF 估算溢价</b><div>${rows.join('')}</div>
    <small>≥ 1.5% 偏高，≥ 3% 高溢价。未校正汇率和净值时差，请核对基金公告及停复牌状态。</small></section>`;
}

function insight(x) {
  const {a,line,issue,key}=x;
  const notes=[];
  if (line && (a.mode==='price'||!issue)) {
    const dd={spx:10,ndx:15,div_low:6}[key];
    notes.push(`观察线 ${dd?'回撤 '+dd+'% · 约 ':''}${price(x,line)}${esc(a.unit)}${issue?' · 暂停判断':x.watching?' · 已进入':x.swept?' · 盘中触达后收回':''}`);
    if (key==='div_low') notes.push('回撤 12% 复核'+(!issue && a.price<=a.peak*.88?' · 已进入':''));
  }
  if (key==='gold') {
    const status={proxy:'主报价缺失，显示 518880 折算估价',fallback:a.quote_source==='SGE'?'显示上金所历史收盘':'显示历史折算价',missing:'主报价与备用数据均不可用',delayed:'主报价时间异常或更新延迟'};
    if (x.goldAlt) {
      notes.push(`休市空档以伦敦金 24h 折算替代展示：约 ${num(x.goldAlt.price)} 元/克（$${num(x.goldAlt.xau_usd,1)} × ${num(x.goldAlt.usdcnh,4)} ÷ 31.1035 · ${shortDate(x.goldAlt.quote_time)} · 仅参考不触发档位）`);
      if (Number.isFinite(a.price)) notes.push(`上金所 Au(T+D) 最近报价 ${price(x)} 元/克 · ${shortDate(a.quote_time)}`);
    } else if (a.xau_cny?.price>0) {
      notes.push(`伦敦金 24h 折算参考：约 ${num(a.xau_cny.price)} 元/克（$${num(a.xau_cny.xau_usd,1)} × ${num(a.xau_cny.usdcnh,4)} ÷ 31.1035 · ${shortDate(a.xau_cny.quote_time)}）`);
    }
    notes.push(esc(status[a.quote_status]|| (a.gold_check==='recovered'?'单独重试后恢复主报价':'Au(T+D) 主报价'))+(issue?' · 不触发新档位':''));
    if (a.recent?.length) { const d=a.recent.at(-1); notes.push('上金所 '+shortDate(d.date)+' 收盘 '+num(d.close)+' · 最低 '+num(d.low)); }
    if (issue && lastGold && lastGold.quote_time!==a.quote_time) notes.push('上次有效主报价 '+num(lastGold.price)+' 元/克 · '+shortDate(lastGold.quote_time));
  }
  if (!issue && a.session_low>0 && a.session_low<=a.price) {
    const touched=x.tiers.filter(t=>t.target>=a.session_low && a.price>t.target);
    notes.push('本交易日最低 '+price(x,a.session_low)+(touched.length?' · 触达后收回 '+touched.map(t=>price(x,t.target)).join('、'):''));
  }
  const tr=a.trend;
  if (tr && a.history_status==='ok') {
    notes.push(`${shortDate(tr.date)} 收盘 · ${tr.reclaimed?'重新站上':tr.above?'位于':'低于'}20 日线 ${price(x,tr.ma20)} · 均线近 5 日 ${signed(tr.change5)}${tr.turned?' · 均线转平或向上':''}`);
    notes.push(`前低 ${price(x,tr.floor)}${tr.recovered?' · 跌破后收复':!issue && a.price<tr.floor?' · 当前跌破':''}${tr.volume>0?' · 成交额为前 20 日均值的 '+num(tr.volume)+' 倍':''}`);
  }
  return notes;
}

function review(x) {
  if (!x.a.recent?.length || WATCH.includes(x.key)) return '';
  const rows=x.touches.slice().reverse().map(t=>`<div class="review"><b>${shortDate(t.date)} · ${price(x,t.target)}</b>
    <span>${t.confirmed?'收盘确认':'盘中触达后收回'}</span><small>低 ${price(x,t.low)} · 收 ${price(x,t.close)}</small></div>`);
  return `<h3>近期触达复盘</h3><p>${x.key==='gold'?'上金所 Au(T+D)':'日线'} · 截至 ${shortDate(x.a.recent.at(-1).date)} 的 ${x.a.recent.length} 个已采集交易日，含观察线。日线不提供首次触达时刻。</p>${rows.join('')||'<small>已采集日线中没有触达记录</small>'}`;
}

function watchStrip() {
  const rows=WATCH.map(key=>{
    const x=summary.assets[key],a=x.a;
    const dd=Number.isFinite(a.drawdown)?`距高点 −${num(a.drawdown,1)}%`:'回撤待更新';
    return `<button data-panel="${key}"><b>${x.name}</b>
      <span class="${x.issue?'dim':cls(a.chg_pct)}">${price(x)} <em>${x.issue?'待确认':signed(a.chg_pct)}</em></span>
      <small>${dd}</small></button>`;
  });
  return `<section class="premium watch-strip"><b>观察参考（不触发加仓）</b><div>${rows.join('')}</div></section>`;
}

function home(){
  return `${banner()}<div class="columns">
    <section class="card monitor"><div class="between"><h2>档位监控</h2><small>待办优先 · 按距离排序</small></div>
      <div class="market-row labels"><span>标的</span><span>现价</span><span class="desktop">涨跌幅</span><span>下一档</span><span>距下一档</span><span></span></div>
      ${summary.rank.map(row).join('')}${premiums()}${watchStrip()}
    </section>
    <aside>${holdings()}${sentiment()}</aside>
  </div>${macro()}${strategy()}`;
}
function tierList(x) {
  return x.tiers.map(t=>{
    const condition=x.a.mode==='price'?`≤ ${price(x,t.target)}${esc(x.a.unit)}`:`回撤 ${num(t.dd*100,0)}% · 约 ${price(x,t.target)}`;
    const n=t.dates.length;
    const dates=n===2 && t.dates.every(d=>d===null)?'旧版已勾选':t.dates.map(d=>d||'旧版').join('、');
    const follow=n===1 && t.dates[0] ? quoteDate(t.dates[0]+' 00:00:00')+7*86400000 : null;
    const state=n===2?'已完成':n===1?(t.hit?'待完成':x.issue?'待核对':'已离开档位'):x.issue?'待确认':t.hit?'已触达':'未触达';
    const key=esc(t.ex_key);
    return `<div class="tier ${t.pending?'pending':''}"><div>
      <b>${esc(String(t.tier||'档位').slice(0,2))} · ${condition}</b>
      <small>权重 ${esc(t.weight)}　${state} · ${n}/2 笔</small>
      ${dates?`<small>${esc(dates)}</small>`:''}
    </div><div class="buttons">
      ${n?`<button data-undo="${key}" aria-label="撤销${x.name}${esc(t.tier)}最近一笔">撤销</button>`:''}
      ${n<2?`<button data-add="${key}" aria-label="记录${x.name}${esc(t.tier)}第${n+1}笔">${t.hit || n?'记一笔':'补记'}</button>`:''}
    </div></div>`;
  }).join('') || '<p>档位暂不可用</p>';
}
function ladder(x) {
  if (!x.tiers.length) return '';
  return `<div class="ladder">${x.tiers.map(t=>{
    const label=x.a.mode==='price'?price(x,t.target):'−'+num(t.dd*100,0)+'%';
    const done=t.dates.length===2;
    return `<span class="${done?'finished':t.pending?'awaiting':''}">
      ${esc(String(t.tier||'档位').slice(0,2))} ${label} ${done?'✓':t.pending?'· '+t.dates.length+'/2':''}</span>`;
  }).join('')}</div>`;
}
function assetCard(x,details=false) {
  const {a,issue,next,distance,key}=x;
  const q=a.qdii_etf,r=a.ref;
  const watch=WATCH.includes(key);
  const high=amount(a.peak,a.dec),low=amount(a.low,a.dec);
  const range=a.range_pos;
  const type=key==='gold'?(x.goldAlt?'伦敦金折算 · 休市替代':'Au(T+D) · 元/克'):a.mode==='price'?'点位锚':watch?'仅观察':'250 日回撤锚';
  const headPrice=x.goldAlt?num(x.goldAlt.price,a.dec??2):price(x);
  const headSub=x.goldAlt?`伦敦金 ${signed(x.goldAlt.chg_pct)}`:(issue||signed(a.chg_pct));
  const headCls=x.goldAlt?cls(x.goldAlt.chg_pct):(issue?'':cls(a.chg_pct));
  const quote=`<div class="between"><span class="ident">${icon(key)}<span><b>${x.name}</b><small class="${x.goldAlt?'hot':''}">${type}</small></span></span>
    <span class="right"><b class="value">${headPrice}</b><small class="${headCls}">${headSub}</small></span></div>`;
  const rangeHtml=Number.isFinite(range)?`<div class="range"><i style="left:${Math.max(0,Math.min(100,range))}%"></i></div><div class="between"><small>低 ${low}</small><small>250 日区间 ${pct(range)}</small><small>高 ${high}</small></div>`:'';
  const basis=({previous:'前收参考价',current:'当前价格',constant:'固定系数'})[a.history_basis];
  const notes=[...insight(x),
    r?`${esc(r.label)} ${esc(r.prefix)}${num(r.price,r.dec)}　${signed(r.chg_pct)}`:'',
    q?`${esc(q.ticker)} 估算溢价 <b class="${q.premium_pct>=3?'up':q.premium_pct>=1.5?'hot':''}">${signed(q.premium_pct,1)}</b> · 净值日 ${esc(q.nav_date)||'未知'}`:'',
    key==='gold'?(a.history_source==='518880_scaled'?`历史区间按 518880 折算 · ${basis||'估算值'}`:'旧版历史基准，来源待核对'):'',
    a.history_status && a.history_status!=='ok'?'历史基准待更新':'',
  ].filter(Boolean);
  const status=x.pending.length?`${x.pending.length} 档待处理`:issue || (next && distance!=null?`再跌 ${pct(distance)} 到 ${price(x,next.target)}`:'已完成');
  return `<section class="${details?'asset-detail':'card asset'}">${quote}
    <p>${esc(a.subtitle)} · ${shortDate(a.quote_time)}</p>
    ${rangeHtml}<div class="metrics three">
      ${metric('距高点',signed(a.drawdown==null?null:-a.drawdown))}
      ${metric('距前低',signed(a.up_from_low,1))}
      ${metric('距年线',signed(a.vs_ma250,1))}
    </div>
    ${!watch && !details ? ladder(x) : ''}
    ${notes.length?`<div class="note">${notes.join('<br>')}</div>`:''}
    ${details?`${review(x)}<p>报价来源 ${esc(a.quote_source||'旧版接口')} · ${esc(a.quote_time||'时间未知')}<br>区间高点 ${high}（${shortDate(a.peak_date)}）· 低点 ${low}（${shortDate(a.low_date)}）<br>年线 ${num(a.ma250,a.dec)} · 基准日 ${esc(a.history_date||payload.peaks_updated?.slice(0,10)||'未知')}</p>
      ${q?`<p>场内价 ${num(q.price,3)} · 估算净值 ${num(q.est_iopv,4)}。使用已披露净值和指数单日变动估算，未校正汇率及多日时间差。</p>`:''}
      ${watch?'':`<h3>分笔记录</h3>${tierList(x)}`}
      <details><summary>个人策略假设</summary><p>${[a.anchor_label,a.dca_text,a.note,...x.tiers.map(t=>t.tier+' · '+t.desc)].filter(Boolean).map(esc).join('<br>')}</p></details>`
    :`<div class="between asset-foot"><span class="${x.pending.length?'hot':''}">${watch?'仅观察':status}</span>${expand(key,watch?'查看详情':'档位与记录')}</div>`}
  </section>`;
}
function assetsPage(){
  return [[CORE,'核心资产'],[INCOME,'红利压舱池'],[WATCH,'观察参考池']].map(([keys,label])=>
    `<h2 class="group">${label}</h2><div class="pair">${keys.map(k=>assetCard(summary.assets[k])).join('')}</div>`).join('')+strategy();
}
function archive(){
  const rows=Object.entries(book).filter(([key,dates])=>key.startsWith('div_100_')&&dates.length);
  if (!rows.length) return '';
  return `<section class="card"><h2>红利低波100 · 159307 历史记录</h2><p>已停止监控，旧记录仅供查阅。</p>
    ${rows.map(([key,dates])=>`<p>${esc(key.replace('div_100_dd','回撤 '))}% · ${dates.map(d=>esc(d||'旧版')).join('、')}</p>`).join('')}</section>`;
}
function bookPage(){
  return `<div class="book-title"><h1>执行记录</h1><p>每档分两笔，按北京时间记录。补记仅用于已完成的操作，撤销会移除最近一笔。旧版勾选按整档完成读取。</p></div>
    ${archive()}
    <div class="pair">${summary.rank.map(x=>`<section class="card log"><div class="between"><h2 class="ident">${icon(x.key)}${x.name}</h2>${expand(x.key)}</div>${tierList(x)}</section>`).join('')}</div>`;
}
function strategy(){
  return `<details id="strategy" class="card"><summary>周期框架与个人策略假设</summary>
    <p>周金涛四周期框架 · ${esc(payload.cycle_tag)}。以下为个人研究假设，和行情分开展示。</p>
    <p>A500 参考 4615 点，黄金参考 735 元/克。美股、红利按近 250 日收盘高点回撤分档。每档分两笔，间隔 1–2 周观察。A 股恐贪低于 25 或 VIX 达到 30 时作为情绪参考。</p>
    <p>原观察窗口为 2027 年一季度末至三季度。结合持仓估算、美债 10 年期收益率与情绪变化复查，预设日期不参与触发判断。</p>
    <p>提前观察线为 A500 4750 点、黄金 760 元/克、标普回撤 10%、纳指回撤 15%、红利回撤 6%。观察和历史触达不计入执行，复盘数据以已采集交易日为准。</p>
    <p>统计来源为公开行情和第三方估算。A股与黄金按工作日近似判断，美股已纳入常规节假日与提前收盘日，其余休市期间可能提示待确认。黄金日间连续交易，主报价延迟、缺失或使用替代价时暂停触发；在日夜盘外休市空档若伦敦金更新更近，页面以伦敦金按离岸汇率折算的元/克价作替代展示并标注「伦敦金折算」，仅作参考不触发加仓档位。</p></details>`;
}

function panelContents() {
  const x=summary.assets[currentPanel];
  $('panel-title').textContent=x?'资产详情':currentPanel==='holdings'?'国家队持仓估算':'市场情绪';
  $('panel-body').innerHTML=($('warning').hidden?'':`<p class="hot">${esc(storageError)}</p>`)+
    (x?assetCard(x,true):currentPanel==='holdings'?holdings(true):sentiment(true));
}
function render(){
  if (!payload) return;
  summary=summarize(payload,book,mode);
  if (mode==='live' && !summary.assets.gold.issue) lastGold=payload.assets.gold;
  const source=mode==='live'?(summary.blocked?'更新超时':summary.issues.length?'部分待确认':'行情已更新'):
    ({preview:'本地示例',syncing:'同步中',offline:'连接中断',snapshot:'静态快照'})[mode];
  $('source').innerHTML=`<strong class="${mode==='live'&&!summary.issues.length?'down':''}">${source}</strong><small>${shortDate(payload.updated_at)}</small>`;
  $('warning').hidden=!storageError;
  $('warning').textContent=storageError;
  const view=page();
  for(const link of document.querySelectorAll('nav a')) {
    if(link.hash==='#'+view) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  const open=$('strategy')?.open;
  const expanded=$('panel-body').querySelector('details')?.open;
  const focus=document.activeElement?.closest('[data-panel],[data-add],[data-undo]');
  const attr=focus && [...focus.attributes].find(a=>a.name.startsWith('data-'));
  const panel=$('panel');
  const scroll=panel.scrollTop;
  $('content').innerHTML=view==='home'?home():view==='assets'?assetsPage():bookPage();
  if(open && $('strategy')) $('strategy').open=true;
  if(panel.open){
    panelContents();
    const rules=$('panel-body').querySelector('details');
    if(rules && expanded) rules.open=true;
    panel.scrollTop=scroll;
  }
  if(attr){
    const area=panel.open?panel:$('content');
    const k=CSS.escape(attr.value);
    const target=area.querySelector(`[${attr.name}="${k}"]`) || area.querySelector(`[data-undo="${k}"],[data-add="${k}"]`);
    target?.focus({preventScroll:true});
  }
}
document.addEventListener('click',event=>{
  const btn=event.target.closest('button');
  if(!btn) return;
  const {panel,add,undo}=btn.dataset;
  if(panel) {
    currentPanel=panel;
    panelContents();
    $('panel').showModal();
    $('panel').scrollTop=0;
  } else if (add||undo) savePart(add||undo,!!undo);
});
$('close').onclick=()=>$('panel').close();
$('panel').addEventListener('click',e=>{
  const bounds=$('panel').getBoundingClientRect();
  if(e.target===$('panel') && (e.clientX<bounds.left || e.clientX>bounds.right || e.clientY<bounds.top || e.clientY>bounds.bottom)) $('panel').close();
});
window.addEventListener('hashchange',()=>{$('panel').close();render();window.scrollTo(0,0);});
window.addEventListener('storage',()=>{loadBook();render();});


async function readData(url,timeout) {
  const controller=new AbortController();
  const id=setTimeout(()=>controller.abort(),timeout);
  try {
    const res=await fetch(url,{cache:'no-store',signal:controller.signal});
    if(!res.ok) throw new Error('HTTP '+res.status);
    const data=await res.json();
    if(!SIGNALS.some(k=>data?.assets?.[k]) || !Number.isFinite(quoteDate(data.updated_at))) throw new Error('Invalid payload');
    return data;
  } finally {clearTimeout(id);}
}
let lastGold;
let failStreak=0;
function display(data,state){
  payload=data;
  mode=state;
  render();
}
async function fetchLive(manual) {
  const query=manual?'?refresh=1&t=':'?t=';
  try {
    return await readData(api+query+Date.now(),18000);
  } catch {
    await new Promise(r=>setTimeout(r,1200));
    return await readData(api+query+Date.now(),18000);
  }
}
async function refresh(manual=false) {
  if (busy || preview) return;
  clearTimeout(timer);
  busy=true;
  $('refresh').disabled=true;
  const snap=()=>readData('./data/latest.json?t='+Date.now(),8000).catch(()=>null);
  const first=!payload;
  const preload=first?snap():null;
  let resolved=false;
  preload?.then(data=>{if(data&&!resolved)display(data,'syncing');});
  let retrySoon=false;
  try {
    const data=await fetchLive(manual);
    resolved=true;
    failStreak=0;
    display(data,'live');
  } catch {
    resolved=true;
    failStreak++;
    const payloadAge=payload ? Date.now()-quoteDate(payload.updated_at) : Infinity;
    if (!first && !manual && mode==='live' && failStreak===1 && payloadAge>=0 && payloadAge<180000) {
      retrySoon=true;
      render();
    } else {
      if (payload) display(payload,'offline');
      const backup=await (preload||snap());
      if(backup && (!payload || first || quoteDate(backup.updated_at)>=quoteDate(payload.updated_at))) display(backup,'snapshot');
      else if (!payload) {
        $('source').textContent='连接中断';
        $('content').innerHTML='<section class="banner muted" role="alert">行情与快照均不可用，请稍后刷新。</section>';
      }
    }
  } finally {
    busy=false;
    $('refresh').disabled=false;
    if (!document.hidden) timer=setTimeout(()=>refresh(),retrySoon?10000:mode==='live'?30000:60000);
  }
}
loadBook();
if (preview) {
  $('refresh').hidden=true;
  $('preview').innerHTML='<label>离线预览 · 模拟场景<select aria-label="模拟场景"><option value="saved">行情快照</option><option value="tiers">A500 跨两档</option><option value="missing">黄金缺报价</option><option value="outage">刷新中断</option></select></label>';
  const select=$('preview').querySelector('select');
  select.onchange=()=>{
    const copy=structuredClone(preview);
    const a=copy.assets.a500;
    if (select.value==='tiers'){
      const prev=a.price/(1+a.chg_pct/100);
      a.price=4300;
      a.chg_pct=(a.price/prev-1)*100;
      a.low=4300;a.low_date=a.quote_time.slice(0,10);a.range_pos=0;a.up_from_low=0;
      a.drawdown=(1-a.price/a.peak)*100;a.vs_ma250=(a.price/a.ma250-1)*100;
      a.ref=null;
    }
    if(select.value==='missing') Object.assign(copy.assets.gold,{price:null,quote_status:'missing',chg_pct:null,quote_time:null,drawdown:null,range_pos:null,up_from_low:null,vs_ma250:null});
    display(copy,select.value==='outage'?'offline':'preview');
  };
  select.onchange();
} else {
  $('refresh').onclick=()=>refresh(true);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)clearTimeout(timer);
    else {render();refresh();}
  });
  window.addEventListener('offline',()=>{if(payload)display(payload,'offline');});
  window.addEventListener('online',()=>refresh());
  refresh();
}
