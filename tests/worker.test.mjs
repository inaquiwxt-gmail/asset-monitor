// Exercise the real Worker entrypoint without contacting any market data services.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../worker/worker.js';

const DAY = 86_400_000;
const today = '2026-12-23';
const start = Date.parse(today + 'T10:00:00+08:00');
const quote = (code, fields) => `var hq_str_${code}="${fields.join(',')}";`;
const cn = (code, price, date = today, prev = price || 4500) => quote(code, [
  code, 0, prev, price, 0, 0, 0, 0, 0, 300_000_000,
  ...Array(20).fill(''), date, '10:00:00',
]);
const us = price => quote('gb_inx', ['SPX', price, -5, today + ' 05:37:03']);
const wide = ['sh510300', 'sh510310', 'sh510050', 'sh510500'];

function setup(t) {
  const fixture = { now: start, quotes: [], history: {}, positions: null };
  const kv = new Map();
  fixture.clearCache = () => kv.clear();
  const env = {
    CACHE_KV: {
      async put(key, value) { kv.set(key, value); },
      async get(key) { return JSON.parse(kv.get(key) || 'null'); },
    },
  };
  const previous = globalThis.caches;
  fixture.cachePuts = 0;
  globalThis.caches = { default: { async match() {}, async put() { fixture.cachePuts++; } } };
  t.after(() => { if (previous) globalThis.caches = previous; else delete globalThis.caches; });
  t.mock.method(Date, 'now', () => fixture.now);
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, searchParams } = new URL(url);
    if (hostname === 'www.sge.com.cn') return new Response(fixture.sge || '');
    if (url.endsWith('list=gds_AUTD')) {
      fixture.retries=(fixture.retries||0)+1;
      return new Response(fixture.retry||'');
    }
    if (hostname === 'hq.sinajs.cn') {
      fixture.sinaCalls=(fixture.sinaCalls||0)+1;
      if (fixture.failSinaOnce && fixture.sinaCalls===1) throw new Error('network blip');
      return new Response(fixture.quotes.join('\n'));
    }
    if (hostname === 'qt.gtimg.cn') {
      if (fixture.tencent != null) return new Response(fixture.tencent);
      throw new Error('Unexpected request ' + url);
    }
    if (hostname === 'proxy.finance.qq.com') {
      const symbol = searchParams.get('param').split(',')[0];
      const { peak = 100, close = peak, count = 250, age = 1 } = fixture.history[symbol] || {};
      const day = Array.from({ length: count }, (_, i) => {
        const date = new Date(start - (count - i - 1 + age) * DAY).toISOString().slice(0, 10);
        return [date, 0, i === 0 ? peak : close, peak, close, 0, 0, 0, 10000];
      });
      return Response.json({ data: { [symbol]: { day } } });
    }
    if (hostname === 'cdn.cboe.com') return new Response('');
    if (hostname === 'ai2.jiucaishuo.com') {
      if (url.includes('national?years=1')) return Response.json(fixture.rates||{});
      return Response.json(url.endsWith('national-team-etf') ? fixture.positions : {});
    }
    throw new Error('Unexpected request ' + url);
  });
  fixture.fetchRaw = (path = '/api/data') =>
    worker.fetch(new Request('https://example.org' + path), env, { waitUntil() {} });
  fixture.read = async () => {
    const response = await fixture.fetchRaw('/api/data');
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.schema_version, 2);
    return data;
  };
  return fixture;
}

function assertNoTrigger(asset) {
  assert.ok(asset.trig_list.every(t => !t.hit));
  assert.equal(asset.trig_hit, null);
  assert.equal(asset.next_trig, null);
  assert.equal(asset.dist_to_next_pct, null);
}

test('quote, missing, fallback and proxy remain distinct even below trigger prices', async t => {
  const f = setup(t);
  f.quotes = [cn('sh000510', 0), cn('sh518880', 6), us('4error')];
  f.history.sh000510 = { peak: 5000, close: 4200 };
  f.history['us.NDX'] = { count: 0 };
  const { assets: { a500, gold, ndx, spx } } = await f.read();
  assert.equal(a500.price, 4200);
  assert.equal(a500.quote_source, 'prev_close');
  assert.equal(a500.quote_time, '2026-12-22');
  assert.equal(a500.quote_status, 'fallback');
  assert.equal(gold.quote_status, 'proxy');
  assert.equal(gold.price, 632.4);
  assert.equal(gold.quote_source, 'sh518880');
  assert.equal(gold.history_basis, 'constant');
  assert.equal(gold.peak, 10540);
  assert.equal(ndx.quote_status, 'missing');
  assert.equal(ndx.price, null);
  assert.equal(spx.quote_status, 'fallback');
  for (const a of [a500, gold, ndx, spx]) {
    assertNoTrigger(a);
    assert.equal(a.chg_pct, null);
  }
});

test('a gap through two tiers preserves each hit and the next threshold', async t => {
  const f = setup(t);
  f.quotes = [cn('sh000510', 4300),
    quote('gds_AUTD', [740, 0, 0, 0, 0, 0, '10:00:00', '', 0, 0, 0, 0, today, 'Au']),
    cn('sh518880', 7.4)];
  f.history.sh518880 = { peak: 8.1, close: 7.6 };
  f.history.sh000510 = { count: 0 };
  const { assets: { a500, gold } } = await f.read();
  assert.deepEqual(a500.trig_list.map(t => t.hit), [true, true, false]);
  assert.equal(a500.quote_status, 'quoted');
  assert.equal(a500.next_trig.target_price, 4000);
  assert.equal(a500.trig_hit.ex_key, 'a500_4330');
  assert.equal(gold.quote_source, 'gds_AUTD');
  assert.equal(gold.chg_pct, null);
  assert.equal(gold.history_source, '518880_scaled');
  assert.equal(gold.history_basis, 'current');
  assert.equal(gold.peak, 810);
  assert.equal(gold.trig_hit.target_price, 745);
});

test('gold history uses prior closes across separate intraday samples and keeps its cached basis', async t => {
  const f = setup(t);
  const quotes = price => [
    quote('gds_AUTD', [price, 0, 0, 0, 0, 0, '10:00:00', 780, 0, 0, 0, 0, today, 'Au']),
    cn('sh518880', 7.25, today, 7.5),
  ];
  f.history.sh518880 = { peak: 12, close: 7.4 };
  f.quotes = quotes(778.5);
  const first = (await f.read()).assets.gold;
  assert.equal(first.history_basis, 'previous');
  assert.equal(first.peak, 1248);
  f.clearCache();
  f.now += 38000;
  f.quotes = quotes(777.9);
  const next = (await f.read()).assets.gold;
  assert.notEqual(first.price, next.price);
  assert.equal(first.peak, next.peak);
  assert.equal(first.ma250, next.ma250);
  f.now += 13 * 3600000;
  f.history.sh518880 = { count: 0 };
  f.quotes = [];
  const stale = (await f.read()).assets.gold;
  assert.equal(stale.history_status, 'stale');
  assert.equal(stale.history_basis, 'previous');
  assert.equal(stale.peak, first.peak);
  f.clearCache();
  assert.equal((await f.read()).assets.gold.history_basis, null);
});

test('rounded drawdown never creates a hit, exact boundaries do', async t => {
  const f = setup(t);
  f.history.sh512890 = { peak: 1.14 };
  f.quotes = [us(85.001), cn('sh512890', 0.969)];
  const { assets: { spx, div_low } } = await f.read();
  assert.equal(spx.drawdown, 15);
  assert.equal(spx.trig_hit, null);
  assert.equal(spx.next_trig.target_price, 85);
  assert.equal(div_low.trig_hit.id, 'dd15');
  f.quotes = [us(85)];
  assert.equal((await f.read()).assets.spx.trig_hit.id, 'dd15');
});

test('missing, old and reused history disable drawdown evaluation', async t => {
  const f = setup(t);
  f.history['us.INX'] = { count: 249 };
  f.history['us.NDX'] = { age: 8 };
  f.quotes = [us(70), quote('gb_ndx', ['NDX', 50, -5, today + ' 05:37:03']), cn('sh512890', 60)];
  const { assets: { spx, ndx, div_low } } = await f.read();
  assertNoTrigger(spx);
  assertNoTrigger(ndx);
  assert.equal(spx.history_status, 'missing');
  assert.equal(ndx.history_status, 'stale');
  assert.equal(div_low.trig_hit.id, 'dd15');
  f.now += 13 * 3600000;
  f.history.sh512890 = { count: 0 };
  const reused = (await f.read()).assets.div_low;
  assert.equal(reused.history_status, 'stale');
  assert.equal(reused.peak, 100);
  assertNoTrigger(reused);
  f.now += 7 * DAY;
  assert.equal((await f.read()).assets.div_low.history_status, 'missing');
});

test('a partial history outage can recover before the normal 12h refresh', async t => {
  const f = setup(t);
  f.history['us.INX'] = { count: 0 };
  f.quotes = [us(70)];
  assertNoTrigger((await f.read()).assets.spx);
  delete f.history['us.INX'];
  f.now += 30 * 60000;
  const recovered = (await f.read()).assets.spx;
  assert.equal(recovered.history_status, 'ok');
  assert.equal(recovered.trig_hit.id, 'dd28');
});

test('support requires a complete session, estimated contributions can exceed the reference', async t => {
  const f = setup(t);
  f.quotes = wide.map(code => cn(code, 1));
  f.positions = { data: { etfs: Array.from({ length: 18 }, () => ({
    points: [
      { date: '2026-12-21', fe: 1e11, nat_fe: 0, nav: 1 },
      { date: '2026-12-22', fe: 1e11, nat_fe: 1e11, nav: 1 },
    ],
  })) } };
  const { national_team: nt } = await f.read();
  assert.equal(nt.status, 'support');
  assert.equal(nt.pos.cost_pct, 171.4);
  f.quotes[0] = cn(wide[0], 1, '2026-12-22');
  assert.equal((await f.read()).national_team.status, 'calm');
  f.quotes[0] = cn(wide[0], 1);
  f.now += 5 * 3600000;
  const closed = (await f.read()).national_team;
  assert.equal(closed.status, 'calm');
  assert.equal(closed.is_trading, false);
});

const goldQuote = (time,price) => quote('gds_AUTD',[price,0,0,0,800,735,time,780,0,0,0,0,today,'Au']);
test('a missing gold symbol retries separately without losing the other quotes',async t=>{
  const f=setup(t);
  f.quotes=[cn('sh000510',4750)];
  f.retry=goldQuote('09:59:45',742);
  const {assets:{gold,a500}}=await f.read();
  assert.equal(f.retries,1);
  assert.equal(gold.gold_check,'recovered');
  assert.equal(gold.session_low,735);
  assert.equal(gold.trig_hit.id,'745');
  assert.equal(a500.price,4750);
});

test('a delayed direct quote does not trigger even when the retry also fails',async t=>{
  const f=setup(t);
  f.quotes=[goldQuote('09:25:00',740)];
  const {assets:{gold}}=await f.read();
  assert.equal(f.retries,1);
  assert.equal(gold.quote_status,'delayed');
  assertNoTrigger(gold);
});

test('exchange low and close are distinct from the ETF proxy and mAu',async t=>{
  const f=setup(t);
  const row=code=>'<tr><td>2026-12-22</td><td>'+code+'</td><td>780</td><td>795</td><td>736</td><td>765.78</td></tr>';
  f.sge=row('mAu(T+D)').replace('765.78','742.15')+row('Au(T+D)');
  const {assets:{gold}}=await f.read();
  assert.deepEqual(gold.recent,[{date:'2026-12-22',low:736,close:765.78}]);
  assert.equal(gold.price,765.78);
  assert.equal(gold.quote_status,'fallback');
  assertNoTrigger(gold);
});

test('rates use valid observations and never extrapolate partial history',async t=>{
  const f=setup(t);
  f.rates={latest:{us:2},series:Array.from({length:101},(_,i)=>({us:i/100+1,china:null}))};
  const {macro}=await f.read();
  assert.deepEqual(macro.ranges.us_real,{count:101,low:1.2,high:1.8,bp20:20});
  assert.equal(macro.ranges.cn10y,null);
});

test('an old afternoon print is not a close, but the previous night close is valid on Monday morning',async t=>{
  const f=setup(t);
  f.now=Date.parse(today+'T18:00:00+08:00');
  f.quotes=[goldQuote('14:00:00',735)];
  assertNoTrigger((await f.read()).assets.gold);
  f.now=Date.parse('2026-12-28T07:00:00+08:00');
  f.quotes=[goldQuote('02:29:55',742).replace(today,'2026-12-26')];
  assert.equal((await f.read()).assets.gold.quote_status,'quoted');
});

test('root path returns 404, Sina batch retries on blip, and degraded payloads bypass edge cache',async t=>{
  const f=setup(t);
  const rootRes=await f.fetchRaw('/');
  assert.equal(rootRes.status,404);

  // Degraded payload (missing primary signals) must not populate edge cache
  f.quotes=[cn('sh000510',4720)];
  const degraded=await f.fetchRaw('/api/data');
  assert.equal(degraded.headers.get('X-Cache-Edge'),'bypass');
  assert.equal(degraded.headers.get('Cache-Control'),'no-store');
  assert.equal(f.cachePuts,0);

  // Transient Sina failure retries once and caches only when all 5 primary signals are quoted
  f.failSinaOnce=true;
  f.sinaCalls=0;
  f.quotes=[
    cn('sh000510',4720), goldQuote('09:59:50',778), us(7318),
    quote('gb_ndx',['NDX',27528,-1,today+' 05:00:00']), cn('sh512890',1.246),
  ];
  const healthy=await f.fetchRaw('/api/data');
  assert.equal(f.sinaCalls,2);
  assert.equal(healthy.headers.get('X-Cache-Edge'),'miss');
  assert.equal(f.cachePuts,1);
});

test('Tencent backup rescues missing A-share and US quotes with NY-to-Beijing timestamp conversion',async t=>{
  const f=setup(t);
  f.quotes=[goldQuote('09:59:50',778)];
  const qqRow=(code,parts)=>`v_${code}="${parts.join('~')}";`;
  const a500Fields=Array(40).fill('0');
  a500Fields[0]='1'; a500Fields[1]='中证A500'; a500Fields[3]='4699.43'; a500Fields[4]='4726.73';
  a500Fields[30]='20261223100000'; a500Fields[32]='-0.58'; a500Fields[34]='4690.00'; a500Fields[37]='23318694';
  const spxFields=Array(40).fill('0');
  spxFields[0]='200'; spxFields[1]='标普500'; spxFields[3]='7430.93'; spxFields[4]='7378.44';
  spxFields[30]='2026-12-22 16:00:00'; spxFields[32]='0.71'; spxFields[34]='7393.87';
  f.tencent=[qqRow('sh000510',a500Fields), qqRow('us.INX',spxFields)].join('\n');
  const {assets:{a500,spx}}=await f.read();
  assert.equal(a500.quote_status,'quoted');
  assert.equal(a500.quote_source,'qq:sh000510');
  assert.equal(a500.price,4699.43);
  assert.equal(a500.quote_time,'2026-12-23 10:00:00');
  assert.equal(spx.quote_status,'quoted');
  assert.equal(spx.quote_source,'qq:us.INX');
  assert.equal(spx.price,7430.93);
  assert.equal(spx.quote_time,'2026-12-23 05:00:00');
});

test('gold payload includes London gold CNY conversion derived from hf_XAU and fx_susdcnh',async t=>{
  const f=setup(t);
  f.quotes=[
    goldQuote('09:59:50',781.52),
    quote('hf_XAU',[3636.76,3624.21,3636.76,3636.96,3662.64,3606.47,'09:59:00',3624.21,3624,0,0,0,today,'伦敦金']),
    quote('fx_susdcnh',['09:59:10',6.6841,6.6847,6.6794,0,0,0,0,0,'离岸人民币',0,0,0,0,0,0,0,today]),
  ];
  const {assets:{gold}}=await f.read();
  assert.equal(gold.xau_cny.price,781.54);
  assert.equal(gold.xau_cny.xau_usd,3636.8);
  assert.equal(gold.xau_cny.usdcnh,6.6841);
  assert.equal(gold.xau_cny.quote_time,today+' 09:59:00');
});
