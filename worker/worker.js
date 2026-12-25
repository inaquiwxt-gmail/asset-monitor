/**
 * 周期资产监控 · Cloudflare Worker 实时行情与情绪聚合 API
 * - 零外部依赖，纯 Web Standards + Workers KV (CACHE_KV) + Cloudflare Edge Cache
 * - 收紧 CORS 仅允许自有站点跨域；20s 边缘缓存（手动 ?refresh=1 限频 5s）；KV 缓存 15m/12h 防刷额度
 * - 输出结构与静态 data/latest.json 100% 兼容
 */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const NT_COST_CAP_YI = 10500.0;

const ASSETS = {
  a500: {
    name: '中证A500',
    subtitle: '宽基核心 · 场内 159352 / 联接基金',
    pool: 'core', mode: 'price', unit: '', prefix: '', dec: 1,
    sina_code: 'sh000510', kline_src: ['qq_a', 'sh000510'],
    ref_sina: 'sz159352', ref_label: '159352', ref_prefix: '¥', ref_dec: 3,
    anchor_label: '11 月收盘前低参考（4615）',
    dca_text: '4750 点进入观察区',
    triggers: [
      { id: '4620', tier: '一档加仓', weight: '35%', price: 4620, tag: '前低', desc: '复核 11 月收盘前低附近表现' },
      { id: '4330', tier: '二档加仓', weight: '40%', price: 4330, tag: '市场底', desc: '较前低再低约 6%' },
      { id: '4000', tier: '三档加仓', weight: '25%', price: 4000, tag: '极端/右侧', desc: '极端黑天鹅坑（或放量站稳5100+PPI拐头右侧补）' },
    ],
    note: '单日急跌 -2%~-3% 砸向档位时，盘中/尾盘可先打一半，防次日填坑',
  },
  gold: {
    name: '黄金 Au(T+D)',
    subtitle: '上金所延期金 · 518880 折算历史',
    pool: 'core', mode: 'price', unit: '元/克', prefix: '', dec: 2,
    sina_code: 'gds_AUTD', sina_fallback: 'sh518880',
    kline_src: ['qq_gold', 'sh518880'],
    ref_sina: 'hf_XAU', ref_label: '伦敦金', ref_prefix: '$', ref_dec: 1,
    anchor_label: '个人参考价 735 元/克',
    dca_text: '760 元进入观察区',
    triggers: [
      { id: '745', tier: '一档加仓', weight: '50%', price: 745, tag: '个人参考', desc: '低于 760 元观察线，复核当日收盘' },
      { id: '680', tier: '二档加仓', weight: '50%', price: 680, tag: '深洗/降息', desc: '击穿前低极端洗盘（或美联储正式降息右侧补）' },
    ],
    note: '同时跟踪美国实际利率和汇率变化，单一指标无法确认转折',
  },
  spx: {
    name: '标普500',
    subtitle: '美股核心宽基 · 震荡期定投标普等权',
    pool: 'core', mode: 'dd', unit: '', prefix: '', dec: 1,
    sina_code: 'gb_inx', kline_src: ['qq_us', 'us.INX'],
    ref_sina: 'gb_rsp', ref_label: '等权RSP', ref_prefix: '$', ref_dec: 2,
    cn_etf: ['sh513500', 'f_513500', '513500'],
    anchor_label: '250日最高点最大回撤锚',
    dca_text: '震荡期小额定投标普等权重 · 大钱等坑',
    triggers: [
      { id: 'dd15', tier: '一档加仓', weight: '25%', dd: 0.15, tag: '深度回调', desc: '较250日高点-15%，测试52周前低支撑' },
      { id: 'dd20', tier: '二档加仓', weight: '35%', dd: 0.20, tag: '熊市门槛', desc: '较250日高点-20%，高利率压出技术熊市' },
      { id: 'dd28', tier: '三档加仓', weight: '40%', dd: 0.28, tag: '衰退深坑', desc: '较250日高点-28%，场外限购时留意场内ETF溢价' },
    ],
    note: '美联储高利率压制期暂无 Fed Put 托底，大钱深蹲等坑',
  },
  ndx: {
    name: '纳指100',
    subtitle: '全球科技成长 · 高弹性深蹲等坑',
    pool: 'core', mode: 'dd', unit: '', prefix: '', dec: 1,
    sina_code: 'gb_ndx', kline_src: ['qq_us', 'us.NDX'],
    ref_sina: 'gb_qqq', ref_label: 'QQQ', ref_prefix: '$', ref_dec: 2,
    cn_etf: ['sh513100', 'f_513100', '513100'],
    anchor_label: '250日最高点最大回撤锚',
    dca_text: '观望不追高 · 深蹲等科技泡沫出清',
    triggers: [
      { id: 'dd22', tier: '一档加仓', weight: '20%', dd: 0.22, tag: '估值挤压', desc: '较250日高点-22%，逼近52周前低轻仓接' },
      { id: 'dd28', tier: '二档加仓', weight: '35%', dd: 0.28, tag: '泡沫出清', desc: '较250日高点-28%，击穿前低中仓介入' },
      { id: 'dd35', tier: '三档加仓', weight: '45%', dd: 0.35, tag: '恐慌深坑', desc: '较250日高点-35%，重手布局第六波AI主线' },
    ],
    note: '弹性为标普1.3–1.5倍，档位更深，绝不在高利率高位重仓追',
  },
  div_low: {
    name: '红利低波',
    subtitle: '防守压舱石 · 场内 512890 / 联接基金',
    pool: 'dividend', mode: 'dd', unit: '', prefix: '¥', dec: 3,
    sina_code: 'sh512890', kline_src: ['qq_a', 'sh512890'],
    ref_sina: null,
    anchor_label: '250日高点回撤 · 逢跌加速建仓',
    dca_text: '分 3–6 个月慢节奏建底仓吃高股息',
    triggers: [
      { id: 'dd8',  tier: '一档加速', weight: '40%', dd: 0.08, tag: '回调加速', desc: '回撤-8%，从现金加速转入吃高股息' },
      { id: 'dd15', tier: '二档打满', weight: '60%', dd: 0.15, tag: '重手打满', desc: '回撤-15%，打满红利压舱底仓' },
    ],
    note: '低利率环境下作为类固收压舱石，震荡市吃息抗跌',
  },
  div_100: {
    name: '红利低波100',
    subtitle: '防守对照标的 · 场内 159307 / 联接基金',
    pool: 'dividend', mode: 'dd', unit: '', prefix: '¥', dec: 3,
    sina_code: 'sz159307', kline_src: ['qq_a', 'sz159307'],
    ref_sina: null,
    anchor_label: '250日高点回撤 · 辅助对比标的',
    dca_text: '与红利低波二选一或均衡建仓',
    triggers: [
      { id: 'dd8',  tier: '一档加速', weight: '40%', dd: 0.08, tag: '回调加速', desc: '回撤-8%，逢回调加快建仓' },
      { id: 'dd15', tier: '二档打满', weight: '60%', dd: 0.15, tag: '重手打满', desc: '回撤-15%，打满防守压舱石' },
    ],
    note: null,
  },
  star50: {
    name: '科创50',
    subtitle: '国产硬科技观察 · 场内 588000 / 联接基金',
    pool: 'watch', mode: 'watch', unit: '', prefix: '', dec: 1,
    sina_code: 'sh000688', kline_src: ['qq_a', 'sh000688'],
    ref_sina: 'sh588000', ref_label: '588000', ref_prefix: '¥', ref_dec: 3,
    anchor_label: '国家队近期重点护盘 · 高波动硬科技观察',
    dca_text: '观察参考 · 不单独加仓，留意 11 月前低 1151 支撑',
    triggers: [],
    note: '弹性显著高于宽基，已含于 A500/纳指科技暴露中，仅作辅助观察参考',
  },
  res_metal: {
    name: '有色金属',
    subtitle: '华夏 516650 / 场外联接 016707(A)',
    pool: 'resource', mode: 'watch', unit: '', prefix: '¥', dec: 3,
    sina_code: 'sh516650', kline_src: ['qq_a', 'sh516650'],
    ref_sina: null,
    anchor_label: '备战2030商品产能周期 · 铜/铝/AI电网',
    dca_text: '观察池 · 等海外衰退砸坑再左侧切入',
    triggers: [],
    note: '工业需求驱动，常与黄金在衰退期反向，衰退深坑是战略左侧买点',
  },
  res_rare: {
    name: '稀土永磁',
    subtitle: '嘉实 516150 / 场外稀土ETF联接',
    pool: 'resource', mode: 'watch', unit: '', prefix: '¥', dec: 3,
    sina_code: 'sh516150', kline_src: ['qq_a', 'sh516150'],
    ref_sina: null,
    anchor_label: '战略稀缺小金属 · 供给约束+机器人磁材',
    dca_text: '观察池 · 盯紧前低支撑与年线距离',
    triggers: [],
    note: '高波动战略资源，不追涨，仅在情绪冰点或右侧共振时关注',
  },
};

const NATIONAL_TEAM = [
  { code: 'sh510300', short: '沪深300(华泰)', ticker: '510300' },
  { code: 'sh510310', short: '沪深300(易方达)', ticker: '510310' },
  { code: 'sh510050', short: '上证50(华夏)', ticker: '510050' },
  { code: 'sh510500', short: '中证500(南方)', ticker: '510500' },
];

const ALLOWED_ORIGINS = new Set([
  'https://github.inaqui.cn',
  'https://inaquiwxt-gmail.github.io',
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const h = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
  if (isAllowedOrigin(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
  }
  return h;
}

function round(n, dec = 2) {
  if (!Number.isFinite(n)) return null;
  const f = 10 ** dec;
  return Math.round(n * f) / f;
}

const validPrice = n => Number.isFinite(n) && n > 0;
const GOLD_PROXY_SCALE = 105.4;
const OZ_TO_GRAM = 31.1034768;
const DAY_MS = 86400000;

// KV 内每一项单独记录最后一次成功时间。部分刷新不能无限续期其它失败项。
function keepSeries(fresh, prior) {
  const now = Date.now();
  if (fresh) return { ...fresh, fetched_at: now, stale: false };
  if (prior && now - prior.fetched_at < 7 * DAY_MS) return { ...prior, stale: true };
  return null;
}

function historyStatus(pk, today) {
  if (!validPrice(pk.peak) || pk.ma250_n !== 250) return 'missing';
  const age = Date.parse(today) - Date.parse(pk.prev_date);
  return !pk.stale && age >= 0 && age <= 7 * DAY_MS ? 'ok' : 'stale';
}

function nowCstParts() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (x) => String(x).padStart(2, '0');
  const y = d.getUTCFullYear();
  const m = pad(d.getUTCMonth() + 1);
  const day = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const mm = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  return {
    date: `${y}-${m}-${day}`,
    full: `${y}-${m}-${day} ${hh}:${mm}:${ss} CST`,
    iso: `${y}-${m}-${day}T${hh}:${mm}:${ss}+08:00`,
    weekday: d.getUTCDay(), // 0=Sun..6=Sat
    mins: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

function aShareElapsedRatio(cst) {
  if (cst.weekday === 0 || cst.weekday === 6) return [1.0, false];
  const m = cst.mins;
  if (m >= 570 && m < 690) return [Math.max(m - 570, 10) / 240.0, true];
  if (m >= 690 && m < 780) return [0.5, true];
  if (m >= 780 && m < 900) return [Math.min(120 + (m - 780), 240) / 240.0, true];
  return [1.0, false];
}

async function fetchWithTimeout(url, headers = {}, timeoutMs = 8500) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

async function kvCachedJson(env, ctx, key, ttlSec, producer) {
  let stale = null;
  if (env && env.CACHE_KV) {
    try {
      const entry = await env.CACHE_KV.get(key, { type: 'json' });
      if (entry && entry.data != null) {
        stale = entry.data;
        const ttl = typeof ttlSec === 'function' ? ttlSec(stale) : ttlSec;
        if (typeof entry.ts === 'number' && (Date.now() - entry.ts) < ttl * 1000) {
          return { data: entry.data, cache: 'kv-hit' };
        }
      }
    } catch (e) {
      console.log(JSON.stringify({ level: 'warn', tag: 'kv_get', key, err: String(e) }));
    }
  }
  const fresh = await producer(stale);
  const finalData = fresh != null ? fresh : stale;
  if (fresh != null && env && env.CACHE_KV) {
    const payload = JSON.stringify({ ts: Date.now(), data: fresh });
    ctx.waitUntil(
      env.CACHE_KV.put(key, payload, { expirationTtl: 604800 }).catch((e) => {
        console.log(JSON.stringify({ level: 'warn', tag: 'kv_put', key, err: String(e) }));
      }),
    );
  }
  return { data: finalData, cache: fresh != null ? 'kv-miss' : 'kv-stale' };
}

async function cachedEdgeResponse(ctx, origin, cacheKey, ttlSec, producer, shouldCache = () => true) {
  const cache = caches.default;
  const req = new Request(`${origin}/__cache/${cacheKey}`);
  const hit = await cache.match(req);
  if (hit) {
    try {
      return { data: await hit.json(), edgeCache: 'hit' };
    } catch {
      // ignore corrupted cache
    }
  }
  const res = await producer();
  const cacheable = res?.data != null && shouldCache(res);
  if (cacheable) {
    const resp = new Response(JSON.stringify(res.data), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttlSec}`,
      },
    });
    ctx.waitUntil(cache.put(req, resp).catch(() => {}));
  }
  return { ...res, edgeCache: cacheable ? 'miss' : 'bypass' };
}

const TENCENT_MAP = {
  sh000510: 'sh000510', sz159352: 'sz159352',
  sh512890: 'sh512890', sz159307: 'sz159307',
  sh516650: 'sh516650', sh516150: 'sh516150',
  sh000688: 'sh000688', sh588000: 'sh588000',
  sh518880: 'sh518880', sh513500: 'sh513500', sh513100: 'sh513100',
  sh510300: 'sh510300', sh510310: 'sh510310', sh510050: 'sh510050', sh510500: 'sh510500',
  gb_inx: 'us.INX', gb_ndx: 'us.NDX',
};

const PRIMARY_SIGNAL_KEYS = ['a500', 'gold', 'spx', 'ndx', 'div_low'];

function nyLocalToCst(tsStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(tsStr || '').trim());
  if (!m) return '';
  const [, y, mo, d, hh, mm, ss] = m.map(Number);
  const target = Date.UTC(y, mo - 1, d, hh, mm, ss);
  const nyAsUtc = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(ms).map((x) => [x.type, x.value]));
    const h = +p.hour === 24 ? 0 : +p.hour;
    return Date.UTC(+p.year, +p.month - 1, +p.day, h, +p.minute, +p.second);
  };
  let utc = target + (target - nyAsUtc(target));
  utc += target - nyAsUtc(utc);
  const cst = new Date(utc + 8 * 3600 * 1000);
  const pad = (x) => String(x).padStart(2, '0');
  return `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`;
}

async function fetchTencentBackup(missingSinaCodes, timeout = 5000) {
  const pairs = missingSinaCodes.filter((c) => TENCENT_MAP[c]).map((c) => [c, TENCENT_MAP[c]]);
  if (!pairs.length) return {};
  const qqToSina = Object.fromEntries(pairs.map(([s, q]) => [q, s]));
  const url = `https://qt.gtimg.cn/q=${pairs.map(([, q]) => q).join(',')}`;
  let text = '';
  try {
    const res = await fetchWithTimeout(url, { Referer: 'https://gu.qq.com/' }, timeout);
    const buf = await res.arrayBuffer();
    try {
      text = new TextDecoder('gb18030').decode(buf);
    } catch {
      text = new TextDecoder('utf-8').decode(buf);
    }
  } catch (e) {
    console.log(JSON.stringify({ level: 'warn', tag: 'tencent_backup', err: String(e) }));
    return {};
  }

  const out = {};
  const re = /v_([\w.]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const qqCode = m[1];
    const sinaCode = qqToSina[qqCode];
    const body = m[2];
    if (!sinaCode || !body) continue;
    const fs = body.split('~');
    if (fs.length < 35) continue;
    const price = Number(fs[3]);
    const prev = Number(fs[4]);
    if (!validPrice(price)) continue;
    const rawChg = Number(fs[32]);
    const chgPct = Number.isFinite(rawChg)
      ? round(rawChg, 2)
      : (validPrice(prev) ? round(((price - prev) / prev) * 100, 2) : null);
    const low = Number(fs[34]);
    if (qqCode.startsWith('us.')) {
      const quoteTime = nyLocalToCst(fs[30]);
      if (!quoteTime) continue;
      out[sinaCode] = {
        name: fs[1],
        price,
        prev: validPrice(prev) ? prev : price,
        chg_pct: chgPct,
        session_low: validPrice(low) ? low : NaN,
        quote_time: quoteTime,
        source: `qq:${qqCode}`,
      };
    } else {
      const rawTime = String(fs[30] || '').trim();
      if (!/^\d{14}$/.test(rawTime)) continue;
      const dt = `${rawTime.slice(0, 4)}-${rawTime.slice(4, 6)}-${rawTime.slice(6, 8)}`;
      const tm = `${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}:${rawTime.slice(12, 14)}`;
      const amtWan = Number(fs[37]);
      out[sinaCode] = {
        name: fs[1],
        price,
        prev: validPrice(prev) ? prev : price,
        chg_pct: chgPct,
        session_low: validPrice(low) ? low : NaN,
        amount_yi: Number.isFinite(amtWan) ? round(amtWan / 1e4, 2) : 0,
        quote_date: dt,
        quote_time: `${dt} ${tm}`,
        source: `qq:${qqCode}`,
      };
    }
  }
  return out;
}

async function fetchQuotesWithBackup(codes) {
  let quotes = {};
  let sinaFailed = false;
  try {
    quotes = await fetchSinaBatch(codes, 7500);
  } catch (e) {
    sinaFailed = true;
    console.log(JSON.stringify({ level: 'warn', tag: 'sina_batch_1', err: String(e) }));
  }
  if (sinaFailed || Object.keys(quotes).length === 0) {
    try {
      const retry = await fetchSinaBatch(codes, 5500);
      if (Object.keys(retry).length > 0) quotes = retry;
    } catch (e) {
      console.log(JSON.stringify({ level: 'error', tag: 'sina_batch_2', err: String(e) }));
    }
  }
  const missing = codes.filter((c) => !quotes[c] && TENCENT_MAP[c]);
  if (missing.length) {
    const backup = await fetchTencentBackup(missing, 5000);
    const rescued = Object.keys(backup);
    if (rescued.length) {
      Object.assign(quotes, backup);
      console.log(JSON.stringify({ level: 'info', tag: 'tencent_backup', count: rescued.length, codes: rescued }));
    }
  }
  return goldRetry(quotes);
}

async function fetchSinaBatch(codes, timeout = 8000) {
  const url = `https://hq.sinajs.cn/list=${codes.join(',')}`;
  const res = await fetchWithTimeout(url, { Referer: 'https://finance.sina.com.cn' }, timeout);
  const buf = await res.arrayBuffer();
  let text;
  try {
    text = new TextDecoder('gb18030').decode(buf);
  } catch {
    text = new TextDecoder('utf-8').decode(buf);
  }

  const out = {};
  const re = /hq_str_(\w+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const code = m[1];
    const body = m[2];
    if (!body) continue;
    const fs = body.split(',');
    try {
      if (code === 'DINIW' || code.startsWith('fx_')) {
        if (fs.length < 10) continue;
        const price = Number(fs[1]);
        const prev = Number(fs[3]);
        if (!validPrice(price)) continue;
        const dt = [...fs].reverse().find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.trim())) || '';
        out[code] = {
          name: fs[9].trim(),
          price,
          prev,
          chg_pct: validPrice(prev) ? round(((price - prev) / prev) * 100, 2) : null,
          quote_time: `${dt.trim()} ${fs[0].trim()}`.trim(),
        };
      } else if (code.startsWith('f_')) {
        if (fs.length < 5) continue;
        const nav = Number(fs[1]);
        if (!validPrice(nav)) continue;
        out[code] = {
          name: fs[0].trim(),
          price: nav,
          prev: fs[3] ? parseFloat(fs[3]) : nav,
          quote_date: fs[4].trim(),
        };
      } else if (code.startsWith('znb_')) {
        if (fs.length < 4) continue;
        const price = Number(fs[1]);
        const chgPct = Number(fs[3].trim() || NaN);
        if (!validPrice(price)) continue;
        const chg = Number(fs[2].trim() || NaN);
        const prev = fs[9] ? parseFloat(fs[9]) : round(price - chg, 4);
        const dt = (fs[6] || '').trim();
        const tm = (fs[7] || '').trim();
        out[code] = {
          name: fs[0],
          price,
          prev,
          chg: round(chg, 2),
          chg_pct: round(chgPct, 2),
          quote_time: `${dt} ${tm}`.trim(),
        };
      } else if (code.startsWith('gb_')) {
        if (fs.length < 4) continue;
        const price = Number(fs[1]);
        const chgPct = Number(fs[2].trim() || NaN);
        if (!validPrice(price)) continue;
        out[code] = {
          name: fs[0],
          price,
          prev: chgPct !== -100 ? round(price / (1 + chgPct / 100), 4) : price,
          chg_pct: round(chgPct, 2),
          session_low: Number(fs[7]), quote_time: fs[3].trim(),
        };
      } else if (code.startsWith('gds_') || code.startsWith('hf_')) {
        if (fs.length < 8) continue;
        const price = Number(fs[0]);
        const prev = Number(fs[7]);
        if (!validPrice(price)) continue;
        const dt = (fs[12] || '').trim();
        const tm = (fs[6] || '').trim();
        out[code] = {
          name: (fs[13] || code).trim(), session_low: Number(fs[5]),
          price,
          prev,
          chg_pct: validPrice(prev) ? round(((price - prev) / prev) * 100, 2) : null,
          quote_time: `${dt} ${tm}`.trim(),
        };
      } else {
        if (fs.length < 10 || !fs[0]) continue;
        const prev = Number(fs[2]);
        const price = Number(fs[3]);
        // 盘前可能只有昨收，不能给昨收贴上当天的行情时间。
        if (!validPrice(price)) continue;
        const amountYuan = Number(fs[9]);
        const tail = fs.slice(28);
        const dt = tail.find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) || '';
        const tm = tail.find((x) => /^\d{2}:\d{2}:\d{2}$/.test(x)) || '';
        out[code] = {
          name: fs[0],
          price,
          prev,
          chg_pct: validPrice(prev) ? round(((price - prev) / prev) * 100, 2) : null,
          session_low: Number(fs[5]), amount_yi: round(amountYuan / 1e8, 2),
          quote_date: dt,
          quote_time: `${dt} ${tm}`.trim(),
        };
      }
    } catch {
      // skip malformed symbol
    }
  }
  return out;
}

// A batch may succeed with an empty or malformed individual symbol.
function goldProblem(q) {
  if (!q) return 'missing';
  const stamp = Date.parse(q.quote_time.replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(stamp) || stamp > Date.now() + 300000) return 'timestamp';
  const { weekday: w, mins: m } = nowCstParts();
  const weekday=w>=1 && w<=5;
  const midnight=Math.floor((Date.now()+28800000)/DAY_MS)*DAY_MS-28800000;
  const older=(minute, days=0)=>stamp<midnight-days*DAY_MS+minute*60000;
  const stale=Date.now()-stamp>900000;
  if (w>=2 && w<=6 && m<=150) return stale?'delayed':'';
  if (weekday && m>=1200) return stale || older(1200)?'delayed':'';
  if (weekday && m>930) return older(915)?'delayed':'';
  if (weekday && m>=540) return stale || older(540)?'delayed':'';
  return older(135,w===0?1:w===1?2:0)?'delayed':'';
}

async function goldRetry(quotes) {
  const reason = goldProblem(quotes.gds_AUTD);
  if (!reason) return quotes;
  try {
    const retry = (await fetchSinaBatch(['gds_AUTD'], 3500)).gds_AUTD;
    if (!goldProblem(retry)) quotes.gds_AUTD = { ...retry, retried: true };
  } catch { /* retain the original timestamp for diagnostics */ }
  const remaining = goldProblem(quotes.gds_AUTD);
  console.log(JSON.stringify({ tag: 'gold_retry', reason, result: remaining || 'recovered' }));
  return quotes;
}

// Only exchange-published Au(T+D) rows can confirm gold at the close.
async function goldCloses(prior) {
  const end = nowCstParts().date;
  const start = new Date(Date.parse(end) - 10 * DAY_MS).toISOString().slice(0, 10);
  try {
    const url = 'https://www.sge.com.cn/sjzx/quotation_daily_new?end_date=' + end + '&start_date=' + start;
    const html = await (await fetchWithTimeout(url, {}, 8000)).text();
    for (const row of html.split('</tr>')) {
      if (!row.includes('Au(T+D)')) continue;
      const fields = [...row.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<td[^>]*>\s*([^<]*)<\/td>/gi)].map(m=>m[1].trim());
      const [date,code,,,lo,cl] = fields;
      const low = Number(lo), close = Number(cl);
      if (code !== 'Au(T+D)' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end ||
          (date === end && nowCstParts().mins < 930) || !validPrice(low) || !validPrice(close) || low > close) continue;
      return [...(prior || []).filter(x=>x.date!==date), {date, low, close}]
        .sort((a,b)=>a.date.localeCompare(b.date)).slice(-10);
    }
  } catch { /* use earlier confirmed rows without changing their dates */ }
  return prior || [];
}

function dailyReview(rows, us) {
  // Keep only completed sessions. A request during trading can contain a partial final bar.
  const parts = new Intl.DateTimeFormat('en-CA',{ timeZone:us?'America/New_York':'Asia/Shanghai',
    year:'numeric', month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23' }).formatToParts(Date.now());
  const { year, month, day, hour } = Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const today = [year,month,day].join('-');
  const done = rows.filter(r=>r.date < today || (r.date === today && +hour >= (us ? 16 : 15)));
  const closes = done.map(r=>r.close);
  const mean = arr=>arr.reduce((a,b)=>a+b,0)/arr.length;
  const recent = [];
  for (let i=Math.max(249,done.length-10);i<done.length;i++) {
    const { date, low, close } = done[i];
    recent.push({date, low: validPrice(low) && low<=close ? low : null, close,
      peak:Math.max(...closes.slice(i-249,i+1))});
  }
  if (done.length < 251) return { recent };
  const ma20 = mean(closes.slice(-20));
  const prior = mean(closes.slice(-21,-1));
  const before = mean(closes.slice(-26,-6));
  const floor = Math.min(...closes.slice(-251,-1));
  const vol = done.slice(-21,-1).map(r=>r.amount_yi);
  return {recent, trend: {date:done.at(-1).date, ma20:round(ma20,4),
    change5:round((ma20/mean(closes.slice(-25,-5))-1)*100,2),
    reclaimed:closes.at(-2)<=prior && closes.at(-1)>ma20,
    turned:prior<before && ma20>=mean(closes.slice(-25,-5)),
    above:closes.at(-1)>ma20, floor, recovered:done.at(-1).low<floor && closes.at(-1)>=floor,
    volume:vol.every(validPrice) && validPrice(done.at(-1).amount_yi) ? round(done.at(-1).amount_yi/mean(vol),2) : null }};
}

function rateContext(series, key) {
  const a = series.map(r=>r[key]).filter(v=>v!=null && v!=='' && Number.isFinite(+v)).map(Number).slice(-250);
  if (a.length < 60) return null;
  const sorted = [...a].sort((x,y)=>x-y);
  const quantile = p=>round(sorted[Math.floor((a.length-1)*p)],2);
  return { count:a.length, low:quantile(0.2), high:quantile(0.8), bp20:round((a.at(-1)-a.at(-21))*100,1) };
}

async function fetchQqKline(kind, symbol, days = 260) {
  const url = kind === 'qq_us'
    ? `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/usfqkline/get?param=${symbol},day,,,${days},qfq`
    : `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=${symbol},day,,2099-12-31,${days},qfq`;
  const res = await fetchWithTimeout(url, {}, 8500);
  const d = await res.json();
  const data = d.data || {};
  const key = Object.keys(data)[0];
  const inner = key ? data[key] : {};
  const rows = (inner && (inner.qfqday || inner.day)) || [];
  const out = [];
  for (const r of rows) {
    const close = Number(r[2]);
    if (!validPrice(close)) continue;
    const amtRaw = r.length > 8 && (typeof r[8] === 'number' || typeof r[8] === 'string') ? parseFloat(r[8]) : 0;
    out.push({
      date: r[0],
      close,
      high: parseFloat(r[3]),
      low: parseFloat(r[4]),
      amount_yi: Number.isFinite(amtRaw) ? round(amtRaw / 1e4, 2) : 0,
    });
  }
  return out;
}

async function fetchVixHistory(days = 260) {
  const res = await fetchWithTimeout('https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv', {}, 10000);
  const text = await res.text();
  const lines = text.trim().split(/\r?\n/);
  const slice = lines.slice(Math.max(1, lines.length - days));
  const out = [];
  for (const ln of slice) {
    const p = ln.split(',');
    if (p.length < 5) continue;
    const close = Number(p[4]);
    if (!validPrice(close)) continue;
    const [mm, dd, yyyy] = p[0].split('/');
    if (!yyyy) continue;
    out.push({
      date: `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`,
      close,
      high: parseFloat(p[2]),
      low: parseFloat(p[3]),
      amount_yi: 0,
    });
  }
  return out;
}

function summarizeKline(rows, windowSize = 250) {
  if (!rows || !rows.length) return null;
  const win = rows.slice(-windowSize);
  let mx = win[0];
  let mn = win[0];
  let sum = 0;
  for (const r of win) {
    if (r.close > mx.close) mx = r;
    if (r.close < mn.close) mn = r;
    sum += r.close;
  }
  const last = win[win.length - 1];
  const amts20 = win.slice(-20).map((x) => x.amount_yi || 0).filter((x) => x > 0);
  const avg20 = amts20.length ? round(amts20.reduce((a, b) => a + b, 0) / amts20.length, 2) : 0;
  return {
    peak: round(mx.close, 4),
    peak_date: mx.date,
    low: round(mn.close, 4),
    low_date: mn.date,
    ma250: round(sum / win.length, 4),
    ma250_n: win.length,
    prev_close: round(last.close, 4),
    prev_date: last.date,
    avg20_yi: avg20,
  };
}

async function computePeaks(quotes, stale) {
  const assetEntries = Object.entries(ASSETS);
  const assetPromises = assetEntries.map(async ([key, cfg]) => {
    try {
      const [kind, sym] = cfg.kline_src;
      if (kind === 'qq_gold') {
        // 优先用双方昨收，避免同一天主备采样时刻不同造成历史峰值漂移。
        const gold = quotes[cfg.sina_code];
        const etf = quotes[sym];
        let goldScale = GOLD_PROXY_SCALE;
        let basis = 'constant';
        if (validPrice(gold?.prev) && validPrice(etf?.prev)) {
          goldScale = gold.prev / etf.prev;
          basis = 'previous';
        } else if (validPrice(gold?.price) && validPrice(etf?.price)) {
          goldScale = gold.price / etf.price;
          basis = 'current';
        }
        const raw = await fetchQqKline('qq_a', sym, 260);
        const scaled = raw.map((r) => ({
          date: r.date,
          close: round(r.close * goldScale, 2),
          high: round(r.high * goldScale, 2),
          low: round(r.low * goldScale, 2),
          amount_yi: 0,
        }));
        const history = summarizeKline(scaled, 250);
        if (history) history.history_basis = basis;
        return [key, history];
      }
      const rows = await fetchQqKline(kind, sym, 265);
      const history = summarizeKline(rows, 250);
      if (history) Object.assign(history, dailyReview(rows, kind === 'qq_us'));
      return [key, history];
    } catch (e) {
      console.log(JSON.stringify({ level: 'warn', tag: 'kline_asset', key, err: String(e) }));
      return [key, null];
    }
  });

  const ntPromises = NATIONAL_TEAM.map(async (nt) => {
    try {
      const rows = await fetchQqKline('qq_a', nt.code, 35);
      return [nt.code, summarizeKline(rows, 35)];
    } catch (e) {
      console.log(JSON.stringify({ level: 'warn', tag: 'kline_nt', code: nt.code, err: String(e) }));
      return [nt.code, null];
    }
  });

  const vixPromise = fetchVixHistory(260)
    .then((rows) => summarizeKline(rows, 250))
    .catch((e) => {
      console.log(JSON.stringify({ level: 'warn', tag: 'vix_hist', err: String(e) }));
      return null;
    });

  const [assetRes, ntRes, vixRes] = await Promise.all([
    Promise.all(assetPromises),
    Promise.all(ntPromises),
    vixPromise,
  ]);

  const assets = {};
  for (const [k, s] of assetRes) {
    assets[k] = keepSeries(s, stale?.assets?.[k]);
  }
  const national_team = {};
  for (const [c, s] of ntRes) {
    national_team[c] = keepSeries(s, stale?.national_team?.[c]);
  }
  const vix = keepSeries(vixRes && {
    peak: round(vixRes.peak, 2),
    peak_date: vixRes.peak_date,
    low: round(vixRes.low, 2),
    low_date: vixRes.low_date,
    ma250: round(vixRes.ma250, 2),
    prev_close: round(vixRes.prev_close, 2),
    prev_date: vixRes.prev_date,
  }, stale?.vix);

  return {
    updated_at: nowCstParts().iso,
    assets,
    national_team,
    vix,
  };
}

async function fetchJiuquanMacroAndNt() {
  const hdrs = { Referer: 'https://funddb.cn/', Origin: 'https://funddb.cn' };
  const safeJson = async (path, timeout = 9000) => {
    try {
      const r = await fetchWithTimeout(`https://ai2.jiucaishuo.com${path}`, hdrs, timeout);
      return await r.json();
    } catch (e) {
      console.log(JSON.stringify({ level: 'warn', tag: 'jiuquan', path, err: String(e) }));
      return null;
    }
  };

  const [dFg, dUsFg, dEb, dBonds, dNt] = await Promise.all([
    safeJson('/api/fear-greed', 9000),
    safeJson('/api/fear-greed/overseas', 9000),
    safeJson('/api/equity-bond/temperature', 9000),
    safeJson('/api/equity-bond/national?years=1', 9000),
    safeJson('/api/tools/national-team-etf', 12000),
  ]);

  let cn_fg = null;
  if (dFg?.has_data && dFg.value != null) {
    const keepMap = { volatility: '50ETF波指', bx: '股债回报差', premium: '300升贴水', strength: '新高占比' };
    const factors = [];
    for (const f of dFg.factors || []) {
      if (keepMap[f.key] && f.series?.length) {
        const last = f.series[f.series.length - 1];
        factors.push({ key: f.key, label: keepMap[f.key], value: last.value, unit: f.unit || '' });
      }
    }
    cn_fg = {
      value: round(Number(dFg.value), 2),
      desc: dFg.desc || '',
      color: dFg.color || '#64748b',
      date: dFg.date || '',
      changes: dFg.changes || {},
      deltas: dFg.deltas || {},
      factors,
    };
  }

  let us_fg = null;
  if (dUsFg?.has_data && dUsFg.value != null) {
    us_fg = {
      value: round(Number(dUsFg.value), 1),
      desc: dUsFg.desc || '',
      color: dUsFg.color || '#64748b',
      date: dUsFg.date || '',
      changes: dUsFg.changes || {},
    };
  }

  let eb_temp = null;
  if (dEb?.score != null) {
    eb_temp = {
      name: dEb.name || '中证800',
      score: dEb.score,
      label: dEb.label || '',
      advice: dEb.advice || '',
      prob_3y: dEb.prob_3y || '',
      level_desc: dEb.level_desc || '',
    };
  }

  let bonds = null;
  if (dBonds?.latest) {
    const lat = dBonds.latest;
    const ser = Array.isArray(dBonds.series) ? dBonds.series : [];
    const prev = ser.length >= 2 ? ser[ser.length - 2] : {};
    const us10 = lat.us_yield != null ? Number(lat.us_yield) : null;
    const us10Prev = prev.us_yield != null ? Number(prev.us_yield) : null;
    const usReal = lat.us != null ? Number(lat.us) : null;
    const cn10 = lat.china != null ? Number(lat.china) : null;
    const cn10Prev = prev.china != null ? Number(prev.china) : null;
    bonds = {
      date: lat.date || '',
      ranges: {us10y: rateContext(ser,'us_yield'), us_real: rateContext(ser,'us'), cn10y: rateContext(ser,'china')},
      us10y: us10 != null ? round(us10, 2) : null,
      us10y_bp: us10 != null && us10Prev != null ? round((us10 - us10Prev) * 100, 1) : null,
      us_real: usReal != null ? round(usReal, 2) : null,
      cn10y: cn10 != null ? round(cn10, 2) : null,
      cn10y_bp: cn10 != null && cn10Prev != null ? round((cn10 - cn10Prev) * 100, 1) : null,
    };
  }

  let nt_pos = null;
  const etfs = dNt?.data?.etfs || [];
  if (etfs.length) {
    const dailyMv = new Map();
    const dailyFlow = new Map();
    const dailyCnt = new Map();
    const byIdx = new Map();

    for (const e of etfs) {
      const pts = (e.points || []).filter((p) => (p.fe || 0) > 0 && (p.nav || 0) > 0);
      let prevNat = null;
      for (const p of pts) {
        const dt = String(p.date || '').slice(0, 10);
        const nav = Number(p.nav);
        const natFe = Number(p.nat_fe || 0);
        dailyMv.set(dt, (dailyMv.get(dt) || 0) + (natFe * nav) / 1e8);
        dailyCnt.set(dt, (dailyCnt.get(dt) || 0) + 1);
        if (prevNat != null) {
          dailyFlow.set(dt, (dailyFlow.get(dt) || 0) + ((natFe - prevNat) * nav) / 1e8);
        }
        prevNat = natFe;
      }
      if (pts.length) {
        let grp = e.index || '其他';
        if (grp === '上证50' || grp === '上证180') grp = '上证50/180';
        const cur = byIdx.get(grp) || { mv: 0, flow5: 0, flow20: 0 };
        const lastP = pts[pts.length - 1];
        cur.mv += (Number(lastP.nat_fe || 0) * Number(lastP.nav)) / 1e8;
        for (let j = Math.max(1, pts.length - 5); j < pts.length; j++) {
          cur.flow5 += ((Number(pts[j].nat_fe || 0) - Number(pts[j - 1].nat_fe || 0)) * Number(pts[j].nav)) / 1e8;
        }
        for (let j = Math.max(1, pts.length - 20); j < pts.length; j++) {
          cur.flow20 += ((Number(pts[j].nat_fe || 0) - Number(pts[j - 1].nat_fe || 0)) * Number(pts[j].nav)) / 1e8;
        }
        byIdx.set(grp, cur);
      }
    }

    const valid = [...dailyCnt.entries()].filter(([, c]) => c >= 15).map(([dt]) => dt).sort();
    if (valid.length) {
      const lastDt = valid[valid.length - 1];
      let peakDt = valid[0];
      let troughDt = valid[0];
      for (const dt of valid) {
        if (dailyMv.get(dt) > dailyMv.get(peakDt)) peakDt = dt;
        if (dailyMv.get(dt) < dailyMv.get(troughDt)) troughDt = dt;
      }
      const lastMv = Math.round(dailyMv.get(lastDt));
      const peakMv = Math.round(dailyMv.get(peakDt));
      const troughMv = Math.round(dailyMv.get(troughDt));
      const posPct = peakMv > 0 ? round((lastMv / peakMv) * 100, 1) : 0;
      const remainYi = Math.max(0, peakMv - lastMv);

      const flow1d = round(dailyFlow.get(lastDt) || 0, 1);
      const flow5d = round(valid.slice(-5).reduce((s, d) => s + (dailyFlow.get(d) || 0), 0), 1);
      const flow20d = round(valid.slice(-20).reduce((s, d) => s + (dailyFlow.get(d) || 0), 0), 1);
      const troughI = valid.indexOf(troughDt);
      const flowRound = Math.round(valid.slice(troughI + 1).reduce((s, d) => s + (dailyFlow.get(d) || 0), 0));
      const costPct = round(Math.max(0, (flowRound / NT_COST_CAP_YI) * 100), 1);
      const costRemain = Math.max(0, Math.round(NT_COST_CAP_YI - flowRound));

      const mainDays = (Date.parse(`${lastDt}T00:00:00Z`) - Date.parse('2026-10-01T00:00:00Z')) / 86400000;
      const mainMonths = Number.isFinite(mainDays) ? round(mainDays / 30, 1) : 2.5;

      const step = Math.max(1, Math.floor(valid.length / 65));
      const keep = new Set([0, valid.length - 1, valid.indexOf(peakDt), troughI]);
      for (let i = 0; i < valid.length; i += step) keep.add(i);
      const curve = [...keep].sort((a, b) => a - b).map((i) => ({ d: valid[i], v: Math.round(dailyMv.get(valid[i])) }));

      const sectors = [...byIdx.entries()]
        .sort((a, b) => b[1].mv - a[1].mv)
        .map(([name, v]) => ({ name, mv: Math.round(v.mv), flow5: round(v.flow5, 1), flow20: round(v.flow20, 1) }));

      let posStatus = 'hold';
      let posLabel = '国家队稳步持仓中';
      if (flow5d <= -300 || (posPct >= 80 && flow5d <= -100)) {
        posStatus = 'sell';
        posLabel = '⚠ 国家队减仓撤退 · 警惕高位止盈';
      } else if (flow5d >= 200 || flow1d >= 100) {
        posStatus = 'buy';
        posLabel = '⚡ 国家队持续加仓托底';
      } else if (flow5d <= -80) {
        posStatus = 'trim';
        posLabel = '国家队小幅减持';
      }

      nt_pos = {
        etf_count: etfs.length,
        latest_date: lastDt,
        latest_mv: lastMv,
        peak_mv: peakMv,
        peak_date: peakDt,
        trough_mv: troughMv,
        trough_date: troughDt,
        pos_pct: posPct,
        remain_yi: remainYi,
        cost_cap_yi: NT_COST_CAP_YI,
        cost_pct: costPct,
        cost_remain_yi: costRemain,
        main_months: mainMonths,
        flow_1d: flow1d,
        flow_5d: flow5d,
        flow_20d: flow20d,
        flow_round: flowRound,
        sectors,
        curve,
        status: posStatus,
        label: posLabel,
      };
    }
  }

  return { cn_fg, us_fg, eb_temp, bonds, nt_pos };
}

async function buildPayload(env, ctx) {
  const cst = nowCstParts();
  const codeSet = new Set(['znb_VIX', 'DINIW', 'fx_susdcnh']);
  for (const cfg of Object.values(ASSETS)) {
    if (cfg.sina_code) codeSet.add(cfg.sina_code);
    if (cfg.sina_fallback) codeSet.add(cfg.sina_fallback);
    if (cfg.ref_sina) codeSet.add(cfg.ref_sina);
    if (cfg.cn_etf) {
      codeSet.add(cfg.cn_etf[0]);
      codeSet.add(cfg.cn_etf[1]);
    }
  }
  for (const nt of NATIONAL_TEAM) codeSet.add(nt.code);

  // 完全并行：实时新浪（失败重试+腾讯兜底）+ 15m KV 宏观/国家队 + 12h KV 250日K线
  const quotesPromise = fetchQuotesWithBackup([...codeSet].sort());
  const closesTtl = (data) => {
    if (!Array.isArray(data) || !data.length) return 1800;
    if (data.at(-1).date === cst.date) return 21600;
    return cst.weekday >= 1 && cst.weekday <= 5 && cst.mins >= 930 ? 3600 : 14400;
  };
  const closesPromise = kvCachedJson(env, ctx, 'gold-close-v1', closesTtl, goldCloses);
  const macroNtPromise = kvCachedJson(env, ctx, 'jiuquan-macro-nt-v3', 900, async (stale) => {
    const fresh = await fetchJiuquanMacroAndNt();
    for (const key of Object.keys(fresh)) fresh[key] = keepSeries(fresh[key], stale?.[key]);
    return fresh;
  });
  // 故障期间缩短重试间隔，避免一轮上游超时导致半天无法判断回撤。
  const peaksTtl = data => Object.keys(ASSETS).every(
    key => historyStatus(data.assets?.[key] || {}, cst.date) === 'ok',
  ) ? 43200 : 1800;
  const peaksPromise = kvCachedJson(env, ctx, 'peaks-250d-v5', peaksTtl, async (stale) => {
    const q = await quotesPromise;
    return computePeaks(q, stale);
  });

  const [quotes, peaksRes, jqRes, closes] = await Promise.all([quotesPromise, peaksPromise, macroNtPromise, closesPromise]);
  const peaks = peaksRes.data;
  const jq = jqRes.data;

  const assetsPk = peaks?.assets || {};
  const ntPk = peaks?.national_team || {};
  const vixPk = peaks?.vix || {};

  const assetsOut = {};
  for (const [key, cfg] of Object.entries(ASSETS)) {
    const pk = assetsPk[key] || {};
    const q = quotes[cfg.sina_code];
    const proxy = !q && cfg.sina_fallback ? quotes[cfg.sina_fallback] : null;
    const official = key==='gold' ? closes.data?.at(-1) : null;
    const close = official?.close ?? (validPrice(pk.prev_close) ? pk.prev_close : null);
    const price = q ? q.price : proxy ? round(proxy.price * GOLD_PROXY_SCALE, 2) : close;
    const goldIssue = key === 'gold' ? goldProblem(q) : '';
    const status = q ? (goldIssue ? 'delayed' : 'quoted') : proxy ? 'proxy' : close != null ? 'fallback' : 'missing';
    const source = q ? (q.source || cfg.sina_code) : proxy ? (proxy.source || cfg.sina_fallback) : official ? 'SGE' : close != null ? 'prev_close' : '';
    const chgPct = q?.chg_pct ?? null;
    const quoteTime = (q || proxy)?.quote_time ?? (close != null ? official?.date || pk.prev_date || '' : '');
    const history = historyStatus(pk, cst.date);
    const canEvaluate = status === 'quoted' && (cfg.mode === 'price' || (cfg.mode === 'dd' && history === 'ok'));

    const rq = cfg.ref_sina ? quotes[cfg.ref_sina] : null;
    const refInfo = rq ? {
      label: cfg.ref_label || '',
      prefix: cfg.ref_prefix || '',
      dec: cfg.ref_dec ?? 2,
      price: rq.price,
      chg_pct: rq.chg_pct,
    } : null;

    let xauCny = null;
    if (key === 'gold') {
      const xau = quotes.hf_XAU;
      const cnh = quotes.fx_susdcnh;
      if (validPrice(xau?.price) && validPrice(cnh?.price)) {
        const cnyPrice = round((xau.price * cnh.price) / OZ_TO_GRAM, 2);
        const prevCny = validPrice(xau.prev) && validPrice(cnh.prev)
          ? (xau.prev * cnh.prev) / OZ_TO_GRAM
          : null;
        const xauCnyChg = validPrice(prevCny)
          ? round(((cnyPrice - prevCny) / prevCny) * 100, 2)
          : (xau.chg_pct ?? null);
        xauCny = {
          price: cnyPrice,
          chg_pct: xauCnyChg,
          xau_usd: round(xau.price, 1),
          usdcnh: round(cnh.price, 4),
          quote_time: xau.quote_time || '',
        };
      }
    }

    let qdiiEtf = null;
    if (cfg.cn_etf && q && chgPct != null) {
      const [etfSym, navSym, ticker] = cfg.cn_etf;
      const eq = quotes[etfSym];
      const nq = quotes[navSym];
      if (eq?.price && nq?.price) {
        const navVal = nq.price;
        const navDt = nq.quote_date || '';
        const idxDt = (quoteTime || '').slice(0, 10);
        const estIopv = idxDt && navDt && idxDt > navDt ? navVal * (1 + chgPct / 100) : navVal;
        const prem = estIopv > 0 ? round(((eq.price - estIopv) / estIopv) * 100, 2) : null;
        qdiiEtf = {
          ticker, quote_time: eq.quote_time,
          price: eq.price,
          nav: navVal,
          nav_date: navDt,
          est_iopv: round(estIopv, 4),
          premium_pct: prem,
        };
      }
    }

    let peak = pk.peak ?? null;
    let peakDate = pk.peak_date || '';
    let low = pk.low ?? null;
    let lowDate = pk.low_date || '';
    const ma250 = pk.ma250 ?? null;
    if (q && peak != null && price > peak) { peak = price; peakDate = quoteTime.slice(0, 10); }
    if (q && low != null && price < low) { low = price; lowDate = quoteTime.slice(0, 10); }

    const dd = peak && price != null ? round(((peak - price) / peak) * 100, 2) : null;
    const upFromLow = low && price != null ? round(((price - low) / low) * 100, 2) : null;
    const vsMa250 = ma250 && price != null ? round(((price - ma250) / ma250) * 100, 2) : null;
    const rangePos = peak && low != null && price != null && peak > low
      ? round(Math.max(0, Math.min(100, ((price - low) / (peak - low)) * 100)), 1)
      : null;

    const trigList = [];
    let trigHit = null;
    let nextTrig = null;
    let distToNextPct = null;
    for (const t of cfg.triggers || []) {
      const item = { ...t, ex_key: `${key}_${t.id}` };
      let target = null;
      if (cfg.mode === 'price') {
        target = t.price;
        item.target_price = t.price;
        item.hit = canEvaluate && price <= target;
        item.dd_from_peak = peak ? round(((peak - t.price) / peak) * 100, 1) : null;
      } else if (cfg.mode === 'dd') {
        target = history === 'ok' ? peak * (1 - t.dd) : null;
        item.target_price = round(target, cfg.dec);
        // 展示值才四舍五入。容差仅吸收浮点误差，例如 1.14 × 0.85。
        item.hit = canEvaluate && price <= target + peak * 1e-12;
        item.dd_from_peak = round(t.dd * 100, 1);
      } else {
        item.target_price = null;
        item.hit = false;
      }
      trigList.push(item);
      if (item.hit) trigHit = item; // 兼容旧版，所有命中仍在 trig_list 中。
      else if (canEvaluate && target != null && !nextTrig) {
        nextTrig = item;
        distToNextPct = round(((target - price) / price) * 100, 2);
      }
    }

    assetsOut[key] = {
      key, name: cfg.name, subtitle: cfg.subtitle, pool: cfg.pool, mode: cfg.mode,
      unit: cfg.unit || '', prefix: cfg.prefix || '', dec: cfg.dec,
      anchor_label: cfg.anchor_label, dca_text: cfg.dca_text, note: cfg.note || null,
      price, chg_pct: chgPct, quote_time: quoteTime, ref: refInfo, qdii_etf: qdiiEtf,
      quote_status: status, quote_source: source,
      session_low: validPrice(q?.session_low) && q.session_low<=price ? q.session_low : null,
      recent: key==='gold' ? closes.data || [] : pk.recent || [],
      trend: pk.trend || null,
      ...(key==='gold' ? {gold_check:q?.retried && !goldIssue ? 'recovered' : goldIssue || 'ok', xau_cny: xauCny} : {}),
      history_status: history, history_source: key === 'gold' ? '518880_scaled' : cfg.kline_src[1],
      ...(key === 'gold' ? { history_basis: pk.history_basis ?? null } : {}),
      history_date: pk.prev_date || '',
      peak, peak_date: peakDate, low, low_date: lowDate, ma250,
      drawdown: dd, up_from_low: upFromLow, vs_ma250: vsMa250, range_pos: rangePos,
      trig_list: trigList, trig_hit: trigHit, next_trig: nextTrig, dist_to_next_pct: distToNextPct,
    };
  }

  // 盘中4宽基量比
  const [paceRatio, isTrading] = aShareElapsedRatio(cst);
  let totAmt = 0, totEst = 0, totAvg20 = 0, spikeDownCnt = 0, chgSum = 0;
  let complete = true;
  for (const nt of NATIONAL_TEAM) {
    const q = quotes[nt.code];
    const pk = ntPk[nt.code] || {};
    const chgPct = q?.chg_pct;
    const amt = q?.amount_yi || 0;
    const avg20 = pk.avg20_yi || 0;
    if (q?.quote_date !== cst.date || chgPct == null || amt <= 0 || avg20 <= 0 || pk.stale) complete = false;
    const est = isTrading && amt > 0 ? round(amt / paceRatio, 2) : amt;
    const ratio = avg20 > 0 ? round(est / avg20, 2) : null;
    if (ratio != null && ratio >= 1.8 && chgPct != null && chgPct <= 0.3) spikeDownCnt++;
    totAmt += amt;
    totEst += est;
    totAvg20 += avg20;
    chgSum += chgPct ?? 0;
  }
  const totRatio = complete ? round(totEst / totAvg20, 2) : null;
  const avgChg = chgSum / NATIONAL_TEAM.length;
  const liveSupport = isTrading && complete && ((totRatio >= 1.6 && avgChg <= 0.2) || spikeDownCnt >= 2);

  const dxyQ = quotes.DINIW;
  const cnhQ = quotes.fx_susdcnh;
  const bonds = jq?.bonds || {};
  const macroOut = {
    ranges: bonds.ranges || {},
    us10y: bonds.us10y ?? null,
    us10y_bp: bonds.us10y_bp ?? null,
    us_real: bonds.us_real ?? null,
    cn10y: bonds.cn10y ?? null,
    cn10y_bp: bonds.cn10y_bp ?? null,
    bonds_date: bonds.date || '',
    bonds_stale: !!bonds.stale,
    dxy: dxyQ ? round(dxyQ.price, 2) : null,
    dxy_chg: dxyQ ? dxyQ.chg_pct : null,
    usdcnh: cnhQ ? round(cnhQ.price, 4) : null,
    usdcnh_chg: cnhQ ? cnhQ.chg_pct : null,
    eb_temp: jq?.eb_temp || null,
  };

  const vq = quotes.znb_VIX;
  const vixVal = vq ? round(vq.price, 2) : (vixPk.prev_close ?? null);
  let vixHigh = vixPk.peak ?? null;
  let vixLow = vixPk.low ?? null;
  if (vixVal != null) {
    if (vixHigh != null && vixVal > vixHigh) vixHigh = vixVal;
    if (vixLow != null && vixVal < vixLow) vixLow = vixVal;
  }
  let vixZone = 'normal', vixLabel = '暂无数据', vixTip = '等待行情连接';
  if (vixVal != null) {
    if (vixVal >= 30) { vixZone = 'panic'; vixLabel = '极端恐慌'; vixTip = '⚡ 美股黄金坑情绪信号，盯紧标普/纳指加仓线'; }
    else if (vixVal >= 20) { vixZone = 'elevated'; vixLabel = '恐慌升温'; vixTip = '波动率抬升，留意标普/纳指逼近触发档位'; }
    else if (vixVal >= 15) { vixZone = 'normal'; vixLabel = '常态震荡'; vixTip = '情绪中性，维持标普等权定投、大仓位继续等坑'; }
    else { vixZone = 'calm'; vixLabel = '低波偏贪'; vixTip = '市场偏自满，严守纪律切勿高位追涨科技股'; }
  }

  let cnFgOut = null;
  if (jq?.cn_fg?.value != null) {
    const v = jq.cn_fg.value;
    let cnZone = 'neutral', cnTip = '情绪中性，红利分批建仓，A500 按点位纪律等待';
    if (v < 25) { cnZone = 'fear'; cnTip = '⚡ 极度恐惧区间，契合左侧逢跌分批布局'; }
    else if (v < 40) { cnZone = 'cool'; cnTip = '情绪偏冷，拿稳底仓，跌向 4620/4330 复核行情'; }
    else if (v >= 75) { cnZone = 'greed'; cnTip = '⚠ 极度贪婪过热，警惕回调、考虑分批兑现利润'; }
    else if (v >= 60) { cnZone = 'warm'; cnTip = '情绪偏热，切忌追高，保持现有底仓观察'; }
    cnFgOut = { ...jq.cn_fg, zone: cnZone, tip: cnTip };
  }

  return {
    data: {
      schema_version: 2,
      source: 'cloudflare-worker-live',
      updated_at: cst.full,
      peaks_updated: peaks?.updated_at || '',
      cycle_tag: '康波萧条尾声 → 2028–2030 新周期前夜',
      assets: assetsOut,
      national_team: {
        is_trading: isTrading,
        tot_amt_yi: round(totAmt, 1),
        tot_est_yi: round(totEst, 1),
        tot_avg20_yi: round(totAvg20, 1),
        tot_ratio: totRatio,
        status: liveSupport ? 'support' : 'calm',
        label: !isTrading ? '非交易时段' : !complete ? '盘中行情不完整'
          : liveSupport ? '宽基 ETF 放量' : '盘中平稳',
        pos: jq?.nt_pos || null,
      },
      sentiment: {
        cn_fg: cnFgOut,
        us_vix: {
          value: vixVal,
          chg: vq?.chg ?? null,
          chg_pct: vq?.chg_pct ?? null,
          quote_time: vq?.quote_time || vixPk.prev_date || '',
          quote_status: vq ? 'quoted' : vixVal != null ? 'fallback' : 'missing',
          high250: vixHigh,
          high250_date: vixPk.peak_date || '',
          low250: vixLow,
          low250_date: vixPk.low_date || '',
          ma250: vixPk.ma250 ?? null,
          zone: vixZone,
          label: vixLabel,
          tip: vixTip,
          cnn_fg: jq?.us_fg || null,
        },
      },
      macro: macroOut,
    },
    meta: {
      peaksCache: peaksRes.cache,
      macroCache: jqRes.cache,
      sinaCount: Object.keys(quotes).length,
    },
  };
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405, headers: cors });
    }
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, time: nowCstParts().full }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors },
      });
    }
    if (url.pathname === '/api/data') {
      const t0 = Date.now();
      const manualRefresh = url.searchParams.get('refresh') === '1';
      const isCacheable = (res) => {
        const assets = res?.data?.assets;
        return !!(assets && res.meta?.sinaCount > 0 && PRIMARY_SIGNAL_KEYS.every((k) => assets[k]?.quote_status === 'quoted'));
      };
      try {
        // 普通请求 20s 边缘缓存；手动 ?refresh=1 独立 5s 防抖缓存；降级结果不写入边缘缓存
        const res = await cachedEdgeResponse(
          ctx,
          url.origin,
          manualRefresh ? 'api-data-manual-v8' : 'api-data-v8',
          manualRefresh ? 5 : 20,
          async () => buildPayload(env, ctx),
          isCacheable,
        );
        const ms = Date.now() - t0;
        return new Response(JSON.stringify(res.data), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': res.edgeCache === 'bypass' ? 'no-store' : 'public, max-age=15',
            'X-Worker-Ms': String(ms),
            'X-Cache-Edge': res.edgeCache || 'none',
            'X-Cache-Peaks': res.meta?.peaksCache || 'edge',
            'X-Cache-Macro': res.meta?.macroCache || 'edge',
            'Access-Control-Expose-Headers': 'X-Worker-Ms, X-Cache-Edge, X-Cache-Peaks, X-Cache-Macro',
            ...cors,
          },
        });
      } catch (e) {
        console.log(JSON.stringify({ level: 'error', tag: 'api_data', err: String(e) }));
        return new Response(JSON.stringify({ error: String(e) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors },
        });
      }
    }
    return new Response('Not Found', { status: 404, headers: cors });
  },
};
