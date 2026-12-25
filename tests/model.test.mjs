import assert from 'node:assert/strict';
import test from 'node:test';
import {
  macroReadings, LEGACY, STORE, beijingDay, goldDisplayAlt, isGoldSgeOpen, quoteDate, quoteIssue, readBook, record, summarize,
} from '../ui/model.js';

const day = '2026-12-23';
const now = Date.parse(day + 'T10:00:00+08:00');
const minute = 60_000;
const later = '2026-12-30';

// Fixed excerpt of the December snapshot. The scheduled refresh of latest.json
// must not affect tests. US quotes are from the preceding New York close.
function fixture() {
  const rows = [
    ['a500', 'sh000510', 4720.6593, 6373.56, 'price', [4620, 4330, 4000]],
    ['gold', 'gds_AUTD', 778.1, 1243.02, 'price', [745, 680]],
    ['spx', 'gb_inx', 7318.0698, 7818.93, 'dd', [15, 20, 28]],
    ['ndx', 'gb_ndx', 27528.2557, 31224.69, 'dd', [22, 28, 35]],
    ['div_low', 'sh512890', 1.246, 1.271, 'dd', [8, 15]],
    ['div_100', 'sz159307', 1.075, 1.089, 'dd', [8, 15]],
    ['star50', 'sh000688', 1240, 2207.86, 'watch', []],
    ['res_metal', 'sh516650', 1.347, 2.541, 'watch', []],
    ['res_rare', 'sh516150', 1.36, 2.307, 'watch', []],
  ];
  const assets = {};
  for (const [key, source, price, peak, mode, levels] of rows) {
    assets[key] = {
      key, mode, price, peak, quote_status: 'quoted', quote_source: source, history_status: 'ok',
      quote_time: day + (source.startsWith('gb_') ? ' 05:00:00' : ' 10:00:00'),
      trig_list: levels.map((level, i) => ({
        tier: ['一档', '二档', '三档'][i], ex_key: key + '_' + (mode === 'dd' ? 'dd' : '') + level,
        [mode]: mode === 'dd' ? level / 100 : level,
      })),
    };
  }
  return { schema_version: 2, updated_at: day + ' 10:00:00 CST', peaks_updated: day + 'T09:00:00+08:00', assets };
}
const view = (data, book = {}, mode = 'live', at = now) => summarize(data, book, mode, at);
const keys = rows => rows.map(row => row.key);

test('rank five valid signals by remaining drop, excluding observation-only assets', () => {
  const data = fixture();
  data.assets.res_rare.price = null;
  const s = view(data);
  assert.equal(s.count, 0);
  assert.equal(s.issues.length, 0);
  assert.deepEqual(keys(s.rank), ['a500', 'gold', 'div_low', 'spx', 'ndx']);
  assert.equal(s.nearest.key, 'a500');
  assert.equal(s.nearest.distance.toFixed(1), '2.1');
});

test('a gap down keeps the first tier pending even after marking only the deeper tier complete', () => {
  const data = fixture();
  data.assets.a500.price = 4300;
  data.assets.a500.trig_hit = data.assets.a500.trig_list[1];
  const gap = view(data);
  assert.equal(gap.count, 2);
  assert.deepEqual(keys(gap.pending), ['a500']);
  assert.equal(gap.assets.a500.next.target, 4000);
  const done = record(record({}, 'a500_4330', false, day), 'a500_4330', false, later);
  const s = view(data, done);
  assert.equal(s.count, 1);
  assert.deepEqual(s.assets.a500.pending.map(t => t.ex_key), ['a500_4620']);
  assert.equal(s.rank[0].key, 'a500');
});

test('a partially recorded tier survives a rebound, completion and undo are bounded', () => {
  const data = fixture();
  const key = 'a500_4620';
  const first = record({}, key, false, day);
  assert.deepEqual(first[key], [day]);
  const rebound = view(data, first);
  assert.equal(rebound.count, 1);
  assert.equal(rebound.assets.a500.pending[0].hit, false);
  const second = record(first, key, false, later);
  assert.deepEqual(second[key], [day, later]);
  assert.deepEqual(first[key], [day]);
  assert.deepEqual(record(second, key, false, later), second);
  assert.equal(view(data, second).count, 0);
  assert.equal(view(data, second).assets.a500.next.target, 4330);
  const undo = record(second, key, true);
  assert.deepEqual(undo, first);
  assert.equal(view(data, undo).count, 1);
  assert.deepEqual(record(undo, key, true)[key], []);
});

test('v1 checks map to two undated entries without resurrecting records after a v2 undo', () => {
  const saved = new Map([[LEGACY, JSON.stringify({ a500_4620: true, a500_4330: false })]]);
  const storage = { getItem: key => saved.get(key) ?? null };
  const old = readBook(storage);
  assert.deepEqual(old.a500_4620, [null, null]);
  assert.equal(old.a500_4330, undefined);
  assert.equal(readBook(storage, STORE + '_preview').a500_4620, undefined);
  saved.set(STORE, JSON.stringify(record(old, 'a500_4620', true)));
  assert.deepEqual(readBook(storage).a500_4620, [null]);
  saved.set(STORE, '{"a500_4620":["bad-date"]}');
  assert.throws(() => readBook(storage));
});

test('both requests failing, first sync and expired live payloads suspend new hits', () => {
  const data = fixture();
  data.assets.a500.price = 4300;
  for (const s of [view(data, {}, 'offline'), view(data, {}, 'syncing'), view(data, {}, 'live', now + 6 * minute)]) {
    assert.ok(s.blocked);
    assert.equal(s.issues.length, 5);
    assert.equal(s.count, 0);
    assert.ok(!s.nearest);
  }
  const historical = view(data, {}, 'snapshot', now + 24 * 60 * minute);
  assert.ok(historical.snapshot);
  assert.equal(historical.count, 2);
  assert.equal(historical.stamp, now);
});

test('partial outages suppress bad quotes without hiding valid hits', () => {
  const data = fixture();
  const a = data.assets;
  Object.assign(a.gold, { price: 600, quote_status: 'proxy' });
  Object.assign(a.a500, { price: 4300, quote_status: 'fallback' });
  a.ndx.price = 23000;
  a.spx.peak = null;
  Object.assign(a.div_low, { price: 0.9, history_status: 'stale' });
  a.div_100.price = 1;
  const s = view(data);
  assert.equal(s.issues.length, 4);
  assert.equal(s.count, 1);
  assert.equal(s.rank[0].key, 'ndx');
  assert.ok(s.issues.every(x => x.distance === null && !x.pending.length));
});

test('an old baseline blocks only drawdown rules, a missing tier list cannot mean clear', () => {
  const data = fixture();
  data.peaks_updated = '2026-12-15 10:00:00 CST';
  data.assets.gold.trig_list = [];
  data.assets.a500.price = 4620;
  const s = view(data);
  assert.equal(s.issues.length, 4);
  assert.equal(s.count, 1);
  assert.equal(s.pending[0].key, 'a500');
});

test('compare unrounded prices and tolerate floating point noise at exact drawdown boundaries', () => {
  const data = fixture();
  Object.assign(data.assets.spx, { peak: 100, price: 85.001, drawdown: 15 });
  Object.assign(data.assets.div_low, { peak: 1.14, price: 0.969 });
  const s = view(data);
  assert.equal(s.assets.spx.pending.length, 0);
  assert.equal(s.assets.div_low.pending.length, 2);
  data.assets.spx.price = 85;
  assert.equal(view(data).assets.spx.pending.length, 1);
});

test('CST and ISO timestamps use Beijing time independent of browser timezone', () => {
  assert.equal(quoteDate(day + ' 10:00:00 CST'), now);
  assert.equal(quoteDate(day + 'T02:00:00Z'), now);
  assert.equal(beijingDay(Date.parse('2026-12-22T16:01:00Z')), day);
  assert.ok(Number.isNaN(quoteDate(day)));
});

test('live sessions reject intraday quotes over 15 minutes old and implausible future dates', () => {
  const { a500, gold, spx } = fixture().assets;
  assert.equal(quoteIssue(a500, 'a500', now + 15 * minute), '');
  assert.ok(quoteIssue(a500, 'a500', now + 16 * minute));
  assert.ok(quoteIssue(gold, 'gold', now + 16 * minute));
  assert.ok(quoteIssue(a500, 'a500', now - 6 * minute));
  assert.ok(quoteIssue(spx, 'spx', Date.parse(day + 'T23:00:00+08:00')));
});

test('on weekends use the most recent close in each market’s local timezone', () => {
  const sunday = Date.parse('2026-12-20T14:00:00+08:00');
  const { a500, spx } = fixture().assets;
  a500.quote_time = '2026-12-18 15:00:00';
  spx.quote_time = '2026-12-19 05:00:00';
  assert.equal(quoteIssue(a500, 'a500', sunday), '');
  assert.equal(quoteIssue(spx, 'spx', sunday), '');
  a500.quote_time = '2026-12-18 11:30:00';
  spx.quote_time = '2026-12-18 05:00:00';
  assert.ok(quoteIssue(a500, 'a500', sunday));
  assert.ok(quoteIssue(spx, 'spx', sunday));
});

test('gold freshness covers the overnight session, lunch and the afternoon close', () => {
  const { gold } = fixture().assets;
  for (const [clock, fresh, stale] of [
    ['01:45:00', '01:40:00', '15:30:00'],
    ['12:30:00', '12:29:38', '15:30:00'],
    ['13:30:00', '13:29:34', '15:30:00'],
    ['18:30:00', '15:30:00', '23:30:00'],
  ]) {
    const at = Date.parse(day + 'T' + clock + '+08:00');
    gold.quote_time = day + ' ' + fresh;
    assert.equal(quoteIssue(gold, 'gold', at), '', clock);
    gold.quote_time = '2026-12-22 ' + stale;
    assert.ok(quoteIssue(gold, 'gold', at), clock);
  }
});

test('new sessions reject the preceding close and the lunch break, even inside the first 15 minutes',()=>{
  const {a500}=fixture().assets;
  for(const [nowStr,previous] of [
    ['09:31:00','2026-12-22 15:00:00'],
    ['13:04:00',day+' 11:30:00'],
    ['15:17:00',day+' 14:45:00'],
  ]){
    const asOf=quoteDate(day+' '+nowStr);
    a500.quote_time=previous;
    assert.equal(quoteIssue(a500,'a500',asOf),'报价待更新');
  }
});

test('legacy gold and malformed rules cannot give a false all-clear',()=>{
  const data=fixture();
  delete data.schema_version;
  delete data.assets.gold.quote_status;
  data.assets.gold.price=675;
  delete data.assets.a500.trig_list[0].tier;
  for (const mode of ['live','snapshot']) {
    const result=view(data,{},mode);
    assert.equal(result.count,0);
    assert.equal(result.assets.gold.issue,'来源待确认');
    assert.equal(result.assets.a500.issue,'档位缺失');
  }
});

test('watch levels are independent of execution, old 159307 records survive edits',()=>{
  const data=fixture();
  const book=record({div_100_dd8:[day]},'gold_745',false,day);
  assert.deepEqual(book.div_100_dd8,[day]);
  const a=data.assets;
  a.gold.price=760;
  a.spx.price=a.spx.peak*.90;
  a.ndx.price=a.ndx.peak*.85;
  a.div_low.price=a.div_low.peak*.94;
  a.div_100.price=.75;
  const s=view(data);
  assert.equal(s.count,0);
  assert.ok(s.rank.every(x=>x.watching));
  assert.equal(s.assets.div_100,undefined);
  a.gold.quote_status='proxy';
  assert.equal(view(data).assets.gold.watching,false);
});

test('historical close uses its own rolling high and separates intraday touches',()=>{
  const data=fixture();
  data.assets.gold.recent=[{date:day,low:736,close:765.78}];
  data.assets.spx.recent=[{date:day,low:84,close:85,peak:100}];
  const {gold,spx}=view(data).assets;
  assert.deepEqual(gold.touches.map(t=>[t.target,t.confirmed]),[[760,false],[745,false]]);
  assert.deepEqual(spx.touches.map(t=>t.target),[90,85]);
  assert.ok(spx.touches.every(t=>t.confirmed));
  assert.equal(gold.pending.length,0);
});

test('rate bands and daily moves are inclusive and stale inputs lose conclusions',()=>{
  const m={bonds_date:day,us10y:5,cn10y:1.5,us_real:2,usdcnh:6.7,usdcnh_chg:-.5,
    dxy:102,dxy_chg:.5,eb_temp:{score:20},ranges:{us10y:{count:90,low:4,high:5},
    us_real:{count:90,low:1.5,high:2.1},cn10y:{count:90,low:1.5,high:2}}};
  assert.deepEqual(macroReadings(m,now).map(i=>i.label),['偏高','区间内','偏低','走强','走弱','偏冷']);
  m.bonds_stale=true;m.eb_temp.stale=true;m.dxy=null;m.usdcnh_chg=null;
  assert.ok(macroReadings(m,now).every(i=>i.label==='待更新'));
  assert.ok(macroReadings({},now).every(i=>i.label==='待更新'));
});

test('gold continuous session rejects a stale lunch quote and accepts a midnight crossover',()=>{
  const {gold}=fixture().assets;
  gold.quote_time=day+' 11:30:00';
  assert.ok(quoteIssue(gold,'gold',quoteDate(day+' 12:30:00')));
  gold.quote_time='2026-12-22 23:59:58';
  assert.equal(quoteIssue(gold,'gold',quoteDate(day+' 00:01:00')),'');
  gold.quote_time=day+' 15:20:00';
  assert.equal(quoteIssue(gold,'gold',quoteDate(day+' 18:30:00')),'');
  gold.quote_time=day+' 15:00:00';
  assert.ok(quoteIssue(gold,'gold',quoteDate(day+' 18:30:00')));
});

test('US freshness honors NYSE early closes, holidays and 15m free-feed lag',()=>{
  const {spx,ndx}=fixture().assets;
  // 2026-12-24 Christmas Eve 13:00 EST early close -> 2026-12-25 02:19:46 CST
  spx.quote_time='2026-12-25 02:19:46';
  ndx.quote_time='2026-12-25 03:15:59';
  for (const at of ['2026-12-25 11:30:00', '2026-12-25 23:30:00', '2026-12-27 14:00:00']) {
    assert.equal(quoteIssue(spx,'spx',quoteDate(at)),'',at);
    assert.equal(quoteIssue(ndx,'ndx',quoteDate(at)),'',at);
  }
  spx.quote_time='2026-12-25 00:00:00'; // 11:00 EST on Dec 24 is before early close
  assert.ok(quoteIssue(spx,'spx',quoteDate('2026-12-25 11:30:00')));
  // Regular session 20m free-feed delay is accepted; >30m is rejected
  spx.quote_time=day+' 22:40:00'; // 09:40 EST
  assert.equal(quoteIssue(spx,'spx',quoteDate(day+' 23:00:00')),'');
  assert.ok(quoteIssue(spx,'spx',quoteDate(day+' 23:11:00')));
});

test('London gold CNY conversion displays only during SGE gaps or outages and never triggers buy tiers',()=>{
  const data=fixture();
  const g=data.assets.gold;
  g.quote_time=day+' 15:30:00';
  g.xau_cny={price:700,chg_pct:-1.5,xau_usd:3260,usdcnh:6.68,quote_time:day+' 17:04:00'};
  // 1) During SGE open (10:00), do not substitute London gold
  assert.equal(isGoldSgeOpen(quoteDate(day+' 10:00:00')),true);
  assert.equal(goldDisplayAlt(g,quoteDate(day+' 10:00:00')),null);
  // 2) During SGE afternoon gap (17:05) with fresher London gold: display alt, never trigger 745 tier
  const gapAt=quoteDate(day+' 17:05:00');
  data.updated_at=day+' 17:05:00 CST';
  assert.equal(isGoldSgeOpen(gapAt),false);
  const gapView=view(data,{},'live',gapAt);
  assert.equal(gapView.assets.gold.goldAlt.price,700);
  assert.equal(gapView.assets.gold.pending.length,0);
  // 3) If London gold is older than Au(T+D) (e.g. Western holiday), keep Au(T+D)
  g.xau_cny.quote_time=day+' 02:45:00';
  assert.equal(goldDisplayAlt(g,gapAt),null);
  // 4) During SGE holiday/outage (10:00, Au(T+D) stale) while London gold is live: display alt, keep issue blocked
  g.quote_time='2026-12-22 15:30:00';
  g.xau_cny.quote_time=day+' 09:58:00';
  data.updated_at=day+' 10:00:00 CST';
  const holView=view(data,{},'live',now);
  assert.equal(holView.assets.gold.goldAlt.price,700);
  assert.ok(holView.assets.gold.issue);
  assert.equal(holView.assets.gold.pending.length,0);
});
