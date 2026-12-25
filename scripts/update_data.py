#!/usr/bin/env python3
"""
周期资产监控 — 静态数据生成器（纯标准库，适配 GitHub Actions）
输出:
  data/peaks.json   — 滚动 250 日基准 + 国家队 20 日均量 + VIX 250 日统计
  data/latest.json  — 完整脱敏看板 JSON（供 index.html 静态加载）
"""

import urllib.request
import json
import math
import re
import sys
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / 'data'
DATA_DIR.mkdir(parents=True, exist_ok=True)
PEAKS_F = DATA_DIR / 'peaks.json'
LATEST_F = DATA_DIR / 'latest.json'

CST = timezone(timedelta(hours=8))

def now_cst():
    return datetime.now(CST)


# ═══════════════════════════════════════════════════════════════
# 脱敏资产配置（仅保留点位/回撤触发与档位权重，不含个人金额）
# ═══════════════════════════════════════════════════════════════

ASSETS = {
    'a500': dict(
        name='中证A500',
        subtitle='宽基核心 · 场内 159352 / 联接基金',
        pool='core',
        mode='price',
        unit='',
        prefix='',
        dec=1,
        sina_code='sh000510',
        kline_src=('qq_a', 'sh000510'),
        ref_sina='sz159352',
        ref_label='159352',
        ref_prefix='¥',
        ref_dec=3,
        anchor_label='11 月收盘前低参考（4615）',
        dca_text='4750 点进入观察区',
        triggers=[
            {'id': '4620', 'tier': '一档加仓', 'weight': '35%', 'price': 4620, 'tag': '前低', 'desc': '复核 11 月收盘前低附近表现'},
            {'id': '4330', 'tier': '二档加仓', 'weight': '40%', 'price': 4330, 'tag': '市场底', 'desc': '较前低再低约 6%'},
            {'id': '4000', 'tier': '三档加仓', 'weight': '25%', 'price': 4000, 'tag': '极端/右侧', 'desc': '极端黑天鹅坑（或放量站稳5100+PPI拐头右侧补）'},
        ],
        note='单日急跌 -2%~-3% 砸向档位时，盘中/尾盘可先打一半，防次日填坑',
    ),
    'gold': dict(
        name='黄金 Au(T+D)',
        subtitle='上金所延期金 · 518880 折算历史',
        pool='core',
        mode='price',
        unit='元/克',
        prefix='',
        dec=2,
        sina_code='gds_AUTD',
        sina_fallback='sh518880',
        kline_src=('qq_gold', 'sh518880'),
        ref_sina='hf_XAU',
        ref_label='伦敦金',
        ref_prefix='$',
        ref_dec=1,
        anchor_label='个人参考价 735 元/克',
        dca_text='760 元进入观察区',
        triggers=[
            {'id': '745', 'tier': '一档加仓', 'weight': '50%', 'price': 745, 'tag': '个人参考', 'desc': '低于 760 元观察线，复核当日收盘'},
            {'id': '680', 'tier': '二档加仓', 'weight': '50%', 'price': 680, 'tag': '深洗/降息', 'desc': '击穿前低极端洗盘（或美联储正式降息右侧补）'},
        ],
        note='同时跟踪美国实际利率和汇率变化，单一指标无法确认转折',
    ),
    'spx': dict(
        name='标普500',
        subtitle='美股核心宽基 · 震荡期定投标普等权',
        pool='core',
        mode='dd',
        unit='',
        prefix='',
        dec=1,
        sina_code='gb_inx',
        kline_src=('qq_us', 'us.INX'),
        ref_sina='gb_rsp',
        ref_label='等权RSP',
        ref_prefix='$',
        ref_dec=2,
        cn_etf=('sh513500', 'f_513500', '513500'),
        anchor_label='250日最高点最大回撤锚',
        dca_text='震荡期小额定投标普等权重 · 大钱等坑',
        triggers=[
            {'id': 'dd15', 'tier': '一档加仓', 'weight': '25%', 'dd': 0.15, 'tag': '深度回调', 'desc': '较250日高点-15%，测试52周前低支撑'},
            {'id': 'dd20', 'tier': '二档加仓', 'weight': '35%', 'dd': 0.20, 'tag': '熊市门槛', 'desc': '较250日高点-20%，高利率压出技术熊市'},
            {'id': 'dd28', 'tier': '三档加仓', 'weight': '40%', 'dd': 0.28, 'tag': '衰退深坑', 'desc': '较250日高点-28%，场外限购时留意场内ETF溢价'},
        ],
        note='美联储高利率压制期暂无 Fed Put 托底，大钱深蹲等坑',
    ),
    'ndx': dict(
        name='纳指100',
        subtitle='全球科技成长 · 高弹性深蹲等坑',
        pool='core',
        mode='dd',
        unit='',
        prefix='',
        dec=1,
        sina_code='gb_ndx',
        kline_src=('qq_us', 'us.NDX'),
        ref_sina='gb_qqq',
        ref_label='QQQ',
        ref_prefix='$',
        ref_dec=2,
        cn_etf=('sh513100', 'f_513100', '513100'),
        anchor_label='250日最高点最大回撤锚',
        dca_text='观望不追高 · 深蹲等科技泡沫出清',
        triggers=[
            {'id': 'dd22', 'tier': '一档加仓', 'weight': '20%', 'dd': 0.22, 'tag': '估值挤压', 'desc': '较250日高点-22%，逼近52周前低轻仓接'},
            {'id': 'dd28', 'tier': '二档加仓', 'weight': '35%', 'dd': 0.28, 'tag': '泡沫出清', 'desc': '较250日高点-28%，击穿前低中仓介入'},
            {'id': 'dd35', 'tier': '三档加仓', 'weight': '45%', 'dd': 0.35, 'tag': '恐慌深坑', 'desc': '较250日高点-35%，重手布局第六波AI主线'},
        ],
        note='弹性为标普1.3–1.5倍，档位更深，绝不在高利率高位重仓追',
    ),
    'div_low': dict(
        name='红利低波',
        subtitle='防守压舱石 · 场内 512890 / 联接基金',
        pool='dividend',
        mode='dd',
        unit='',
        prefix='¥',
        dec=3,
        sina_code='sh512890',
        kline_src=('qq_a', 'sh512890'),
        ref_sina=None,
        anchor_label='250日高点回撤 · 逢跌加速建仓',
        dca_text='分 3–6 个月慢节奏建底仓吃高股息',
        triggers=[
            {'id': 'dd8',  'tier': '一档加速', 'weight': '40%', 'dd': 0.08, 'tag': '回调加速', 'desc': '回撤-8%，从现金加速转入吃高股息'},
            {'id': 'dd15', 'tier': '二档打满', 'weight': '60%', 'dd': 0.15, 'tag': '重手打满', 'desc': '回撤-15%，打满红利压舱底仓'},
        ],
        note='低利率环境下作为类固收压舱石，震荡市吃息抗跌',
    ),
    'div_100': dict(
        name='红利低波100',
        subtitle='防守对照标的 · 场内 159307 / 联接基金',
        pool='dividend',
        mode='dd',
        unit='',
        prefix='¥',
        dec=3,
        sina_code='sz159307',
        kline_src=('qq_a', 'sz159307'),
        ref_sina=None,
        anchor_label='250日高点回撤 · 辅助对比标的',
        dca_text='与红利低波二选一或均衡建仓',
        triggers=[
            {'id': 'dd8',  'tier': '一档加速', 'weight': '40%', 'dd': 0.08, 'tag': '回调加速', 'desc': '回撤-8%，逢回调加快建仓'},
            {'id': 'dd15', 'tier': '二档打满', 'weight': '60%', 'dd': 0.15, 'tag': '重手打满', 'desc': '回撤-15%，打满防守压舱石'},
        ],
        note=None,
    ),
    'star50': dict(
        name='科创50',
        subtitle='国产硬科技观察 · 场内 588000 / 联接基金',
        pool='watch',
        mode='watch',
        unit='',
        prefix='',
        dec=1,
        sina_code='sh000688',
        kline_src=('qq_a', 'sh000688'),
        ref_sina='sh588000',
        ref_label='588000',
        ref_prefix='¥',
        ref_dec=3,
        anchor_label='国家队近期重点护盘 · 高波动硬科技观察',
        dca_text='观察参考 · 不单独加仓，留意 11 月前低 1151 支撑',
        triggers=[],
        note='弹性显著高于宽基，已含于 A500/纳指科技暴露中，仅作辅助观察参考',
    ),
    'res_metal': dict(
        name='有色金属',
        subtitle='华夏 516650 / 场外联接 016707(A)',
        pool='resource',
        mode='watch',
        unit='',
        prefix='¥',
        dec=3,
        sina_code='sh516650',
        kline_src=('qq_a', 'sh516650'),
        ref_sina=None,
        anchor_label='备战2030商品产能周期 · 铜/铝/AI电网',
        dca_text='观察池 · 等海外衰退砸坑再左侧切入',
        triggers=[],
        note='工业需求驱动，常与黄金在衰退期反向，衰退深坑是战略左侧买点',
    ),
    'res_rare': dict(
        name='稀土永磁',
        subtitle='嘉实 516150 / 场外稀土ETF联接',
        pool='resource',
        mode='watch',
        unit='',
        prefix='¥',
        dec=3,
        sina_code='sh516150',
        kline_src=('qq_a', 'sh516150'),
        ref_sina=None,
        anchor_label='战略稀缺小金属 · 供给约束+机器人磁材',
        dca_text='观察池 · 盯紧前低支撑与年线距离',
        triggers=[],
        note='高波动战略资源，不追涨，仅在情绪冰点或右侧共振时关注',
    ),
}

NATIONAL_TEAM = [
    {'code': 'sh510300', 'short': '沪深300(华泰)', 'ticker': '510300'},
    {'code': 'sh510310', 'short': '沪深300(易方达)', 'ticker': '510310'},
    {'code': 'sh510050', 'short': '上证50(华夏)', 'ticker': '510050'},
    {'code': 'sh510500', 'short': '中证500(南方)', 'ticker': '510500'},
]

# 估算净投入历史参考值，允许超过 100%
NT_COST_CAP_YI = 10500.0
GOLD_FALLBACK_SCALE = 105.4
OZ_TO_GRAM = 31.1034768
GOLD_HISTORY_SOURCE = '518880_scaled'


# ═══════════════════════════════════════════════════════════════
# 数据抓取函数（纯标准库，容错重试）
# ═══════════════════════════════════════════════════════════════

def fetch(url, headers=None, timeout=14, retries=2):
    h = {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Connection': 'close',
    }
    if headers:
        h.update(headers)
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(0.5)
    raise last_err


def _number(value):
    try:
        n = float(value)
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def _positive(value):
    return isinstance(value, (int, float)) and math.isfinite(value) and value > 0


def _pct(price, prev):
    return round((price - prev) / prev * 100, 2) if _positive(prev) else None


def sina_batch(codes):
    if not codes:
        return {}
    raw = fetch(f"https://hq.sinajs.cn/list={','.join(codes)}",
                {'Referer': 'https://finance.sina.com.cn'})
    text = raw.decode('gbk', errors='replace')
    out = {}
    for m in re.finditer(r'hq_str_(\w+)="([^"]*)"', text):
        code, body = m.group(1), m.group(2)
        if not body:
            continue
        fs = body.split(',')
        try:
            if code == 'DINIW' or code.startswith('fx_'):
                if len(fs) < 10:
                    continue
                price = float(fs[1])
                prev = _number(fs[3])
                if not _positive(price):
                    continue
                chg_pct = _pct(price, prev)
                dt = next((x.strip() for x in reversed(fs) if re.match(r'^\d{4}-\d{2}-\d{2}$', x.strip())), '')
                out[code] = dict(
                    name=fs[9].strip(),
                    price=price,
                    prev=prev,
                    chg_pct=chg_pct,
                    quote_time=f"{dt} {fs[0].strip()}".strip(),
                )
            elif code.startswith('f_'):
                if len(fs) < 5:
                    continue
                nav = float(fs[1])
                if not _positive(nav):
                    continue
                out[code] = dict(
                    name=fs[0].strip(),
                    price=nav,
                    prev=float(fs[3]) if fs[3] else nav,
                    quote_date=fs[4].strip(),
                )
            elif code.startswith('znb_'):
                if len(fs) < 4:
                    continue
                price = float(fs[1])
                chg = _number(fs[2])
                chg_pct = _number(fs[3])
                if not _positive(price):
                    continue
                prev = _number(fs[9]) if len(fs) > 9 else None
                if prev is None and chg is not None:
                    prev = round(price - chg, 4)
                dt = fs[6].strip() if len(fs) > 6 else ''
                tm = fs[7].strip() if len(fs) > 7 else ''
                out[code] = dict(
                    name=fs[0],
                    price=price,
                    prev=prev,
                    chg=round(chg, 2) if chg is not None else None,
                    chg_pct=round(chg_pct, 2) if chg_pct is not None else None,
                    quote_time=f"{dt} {tm}".strip(),
                )
            elif code.startswith('gb_'):
                if len(fs) < 4:
                    continue
                price = float(fs[1])
                chg_pct = _number(fs[2])
                if not _positive(price):
                    continue
                out[code] = dict(
                    name=fs[0],
                    price=price,
                    prev=round(price / (1 + chg_pct / 100), 4) if chg_pct not in (None, -100) else None,
                    chg_pct=round(chg_pct, 2) if chg_pct is not None else None,
                    session_low=_number(fs[7]) if len(fs) > 7 else None,
                    high52=_number(fs[8]) if len(fs) > 8 else None,
                    low52=_number(fs[9]) if len(fs) > 9 else None,
                    quote_time=fs[3].strip(),
                )
            elif code.startswith('gds_') or code.startswith('hf_'):
                if len(fs) < 8:
                    continue
                price = float(fs[0])
                prev = _number(fs[7])
                if not _positive(price):
                    continue
                chg_pct = _pct(price, prev)
                dt = fs[12].strip() if len(fs) > 12 else ''
                tm = fs[6].strip() if len(fs) > 6 else ''
                out[code] = dict(
                    session_low=_number(fs[5]),
                    name=fs[13].strip() if len(fs) > 13 else code,
                    price=price,
                    prev=prev,
                    chg_pct=chg_pct,
                    quote_time=f"{dt} {tm}".strip(),
                )
            else:
                if len(fs) < 10 or not fs[0]:
                    continue
                prev = _number(fs[2])
                price = _number(fs[3])
                if not _positive(price):
                    continue
                amount_yuan = _number(fs[9]) or 0.0
                dt_match = next((x for x in fs[28:] if re.match(r'^\d{4}-\d{2}-\d{2}$', x)), '')
                tm_match = next((x for x in fs[28:] if re.match(r'^\d{2}:\d{2}:\d{2}$', x)), '')
                out[code] = dict(
                    name=fs[0],
                    price=price,
                    prev=prev,
                    chg_pct=_pct(price, prev),
                    amount_yi=round(amount_yuan / 1e8, 2),
                    quote_date=dt_match,
                    session_low=_number(fs[5]),
                    quote_time=f"{dt_match} {tm_match}".strip(),
                )
        except (ValueError, ZeroDivisionError, IndexError):
            continue
    return out


def fetch_qq_kline(kind, symbol, days=260):
    if kind == 'qq_us':
        url = f'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/usfqkline/get?param={symbol},day,,,{days},qfq'
    else:
        url = f'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={symbol},day,,2099-12-31,{days},qfq'
    d = json.loads(fetch(url).decode('utf-8', errors='replace'))
    data = d.get('data') or {}
    key = next(iter(data.keys()), None)
    inner = data.get(key) if key else {}
    rows = (inner.get('qfqday') or inner.get('day') or []) if isinstance(inner, dict) else []
    out = []
    for r in rows:
        try:
            close = _number(r[2])
            if not _positive(close):
                continue
            amount = _number(r[8]) if len(r) > 8 else None
            out.append(dict(
                date=r[0],
                close=close,
                high=_number(r[3]) or close,
                low=_number(r[4]) or close,
                amount_yi=round(amount / 1e4, 2) if amount is not None else 0.0,
            ))
        except (IndexError, ValueError, TypeError):
            pass
    return out


def fetch_vix_history(days=260):
    raw = fetch('https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv',
                timeout=14, retries=2).decode('utf-8', errors='replace')
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    out = []
    for ln in lines[1:][-days:]:
        p = ln.split(',')
        if len(p) >= 5:
            try:
                dt = datetime.strptime(p[0], '%m/%d/%Y').strftime('%Y-%m-%d')
                close = _number(p[4])
                if _positive(close):
                    out.append(dict(date=dt, close=close, high=float(p[2]), low=float(p[3]), amount_yi=0.0))
            except ValueError:
                pass
    return out


def summarize_kline(rows, window=250):
    if not rows:
        return None
    win = rows[-window:]
    mx = max(win, key=lambda x: x['close'])
    mn = min(win, key=lambda x: x['close'])
    ma250 = round(sum(x['close'] for x in win) / len(win), 4)
    last = win[-1]
    amts20 = [x['amount_yi'] for x in win[-20:] if x.get('amount_yi', 0) > 0]
    avg20_yi = round(sum(amts20) / len(amts20), 2) if amts20 else 0.0
    last5 = [{'date': x['date'], 'amount_yi': x.get('amount_yi', 0.0)} for x in win[-5:]]
    return dict(
        peak=round(mx['close'], 4),
        peak_date=mx['date'],
        low=round(mn['close'], 4),
        low_date=mn['date'],
        ma250=ma250,
        ma250_n=len(win),
        prev_close=round(last['close'], 4),
        prev_date=last['date'],
        avg20_yi=avg20_yi,
        last5=last5,
    )


def load_json_safe(path):
    if path.exists():
        try:
            with open(path, encoding='utf-8') as f:
                return json.load(f) or {}
        except Exception:
            pass
    return {}


def history_status(pk):
    if not _positive(pk.get('peak')) or pk.get('ma250_n') != 250:
        return 'missing'
    if pk.get('stale'):
        return 'stale'
    try:
        age = (now_cst().date() - datetime.strptime(pk['prev_date'], '%Y-%m-%d').date()).days
    except (KeyError, TypeError, ValueError):
        return 'stale'
    return 'ok' if 0 <= age <= 7 else 'stale'


def _gold_history_scale(quotes):
    # 两个品种同用前收的比值，避免同一交易日的历史高低点跟随分时价格漂移。
    gold = quotes.get('gds_AUTD') or {}
    etf = quotes.get('sh518880') or {}
    for field, basis in (('prev', 'previous'), ('price', 'current')):
        if _positive(gold.get(field)) and _positive(etf.get(field)):
            return gold[field] / etf[field], basis
    return GOLD_FALLBACK_SCALE, 'constant'


def refresh_peaks(force=False, quotes=None):
    old = load_json_safe(PEAKS_F)
    # 淘汰旧版 AU9999 或换算基准不明的黄金历史。
    old_assets = old.get('assets') or {}
    old_gold = old_assets.get('gold') or {}
    if (old_gold.get('history_source') != GOLD_HISTORY_SOURCE
            or old_gold.get('history_basis') not in ('previous', 'current', 'constant')):
        old_assets.pop('gold', None)
    if not force and old:
        try:
            upd = datetime.fromisoformat(old.get('updated_at', '2000-01-01T00:00:00+08:00'))
            if upd.tzinfo is None:
                upd = upd.replace(tzinfo=CST)
            missing = any(history_status(old_assets.get(k) or {}) != 'ok' for k in ASSETS) or \
                      any((old.get('national_team') or {}).get(nt['code'], {}).get('stale', True)
                          for nt in NATIONAL_TEAM) or \
                      not (old.get('vix') or {}).get('peak')
            if not missing and (now_cst() - upd) < timedelta(hours=12):
                print('[peaks] 使用近12小时内缓存')
                return old
        except Exception:
            pass

    print('[peaks] 刷新近 250 日滚动基准...')
    peaks = {
        'updated_at': now_cst().isoformat(),
        'assets': dict(old_assets),
        'national_team': dict(old.get('national_team') or {}),
        'vix': dict(old.get('vix') or {}),
    }

    gold_scale, gold_basis = _gold_history_scale(quotes or {})

    for key, cfg in ASSETS.items():
        kind, sym = cfg['kline_src']
        if key in peaks['assets']:
            peaks['assets'][key] = dict(peaks['assets'][key], stale=True)
        try:
            rows = fetch_qq_kline('qq_a' if kind == 'qq_gold' else kind, sym, 260)
            if kind == 'qq_gold':
                rows = [dict(date=r['date'], close=round(r['close'] * gold_scale, 2), amount_yi=0.0)
                        for r in rows]

            s = summarize_kline(rows, 250)
            if s:
                s['history_source'] = GOLD_HISTORY_SOURCE if kind == 'qq_gold' else sym
                if kind == 'qq_gold':
                    s['history_basis'] = gold_basis
                peaks['assets'][key] = s
                print(f"  [{key:9s}] 250d高={s['peak']}({s['peak_date']}) 低={s['low']}({s['low_date']}) MA250={s['ma250']}")
        except Exception as e:
            print(f"  [{key:9s}] ERR: {e}")
        time.sleep(0.1)

    for nt in NATIONAL_TEAM:
        code = nt['code']
        if code in peaks['national_team']:
            peaks['national_team'][code] = dict(peaks['national_team'][code], stale=True)
        try:
            rows = fetch_qq_kline('qq_a', code, 35)
            s = summarize_kline(rows, 35)
            if s:
                peaks['national_team'][code] = dict(
                    stale=False,
                    avg20_yi=s['avg20_yi'],
                    last5=s['last5'],
                    prev_close=s['prev_close'],
                    prev_date=s['prev_date'],
                )
        except Exception as e:
            print(f"  [NT {nt['ticker']}] ERR: {e}")
        time.sleep(0.08)

    try:
        vix_rows = fetch_vix_history(260)
        vs = summarize_kline(vix_rows, 250)
        if vs:
            peaks['vix'] = dict(
                peak=round(vs['peak'], 2),
                peak_date=vs['peak_date'],
                low=round(vs['low'], 2),
                low_date=vs['low_date'],
                ma250=round(vs['ma250'], 2),
                prev_close=round(vs['prev_close'], 2),
                prev_date=vs['prev_date'],
            )
            print(f"  [VIX      ] 250d高={peaks['vix']['peak']} 低={peaks['vix']['low']} 均={peaks['vix']['ma250']}")
    except Exception as e:
        print(f"  [VIX      ] ERR: {e}")

    with open(PEAKS_F, 'w', encoding='utf-8') as f:
        json.dump(peaks, f, ensure_ascii=False, indent=2)
    return peaks


def fetch_jiuquan_all(prev_latest):
    hdrs = {'Referer': 'https://funddb.cn/', 'Origin': 'https://funddb.cn'}
    prev_sent = (prev_latest or {}).get('sentiment') or {}
    prev_macro = (prev_latest or {}).get('macro') or {}
    prev_nt_pos = ((prev_latest or {}).get('national_team') or {}).get('pos')

    def stale_copy(item):
        return dict(item, stale=True) if item else None

    cn_fg = stale_copy(prev_sent.get('cn_fg'))
    us_fg = stale_copy((prev_sent.get('us_vix') or {}).get('cnn_fg'))
    eb_temp = stale_copy(prev_macro.get('eb_temp'))
    bonds = dict(
        stale=True,
        us10y=prev_macro.get('us10y'),
        us10y_bp=prev_macro.get('us10y_bp'),
        us_real=prev_macro.get('us_real'),
        cn10y=prev_macro.get('cn10y'),
        cn10y_bp=prev_macro.get('cn10y_bp'),
        date=prev_macro.get('bonds_date', ''),
    )
    nt_pos = stale_copy(prev_nt_pos)
    if nt_pos and nt_pos.get('flow_round') is not None:
        nt_pos['cost_pct'] = round(max(0, nt_pos['flow_round'] / NT_COST_CAP_YI * 100), 1)

    # 1. A股恐贪
    try:
        d = json.loads(fetch('https://ai2.jiucaishuo.com/api/fear-greed', hdrs, timeout=12, retries=2).decode('utf-8'))
        if d.get('has_data') and d.get('value') is not None:
            keep_map = {'volatility': '50ETF波指', 'bx': '股债回报差', 'premium': '300升贴水', 'strength': '新高占比'}
            factors = []
            for f in (d.get('factors') or []):
                fk = f.get('key')
                if fk in keep_map and f.get('series'):
                    last = f['series'][-1]
                    factors.append(dict(key=fk, label=keep_map[fk], value=last.get('value'), unit=f.get('unit', '')))
            cn_fg = dict(
                value=round(float(d['value']), 2),
                desc=d.get('desc', ''),
                color=d.get('color', '#64748b'),
                date=d.get('date', ''),
                changes=d.get('changes') or {},
                deltas=d.get('deltas') or {},
                factors=factors,
            )
    except Exception as e:
        print(f'[CN FG fallback] {e}')

    # 2. 海外 CNN 恐贪
    try:
        d2 = json.loads(fetch('https://ai2.jiucaishuo.com/api/fear-greed/overseas', hdrs, timeout=12, retries=2).decode('utf-8'))
        if d2.get('has_data') and d2.get('value') is not None:
            us_fg = dict(
                value=round(float(d2['value']), 1),
                desc=d2.get('desc', ''),
                color=d2.get('color', '#64748b'),
                date=d2.get('date', ''),
                changes=d2.get('changes') or {},
            )
    except Exception as e:
        print(f'[US FG fallback] {e}')

    # 3. 股债性价比温度
    try:
        d3 = json.loads(fetch('https://ai2.jiucaishuo.com/api/equity-bond/temperature', hdrs, timeout=12, retries=2).decode('utf-8'))
        if d3.get('score') is not None:
            eb_temp = dict(
                name=d3.get('name', '中证800'),
                score=d3.get('score'),
                label=d3.get('label', ''),
                advice=d3.get('advice', ''),
                prob_3y=d3.get('prob_3y', ''),
                level_desc=d3.get('level_desc', ''),
            )
    except Exception as e:
        print(f'[EB temp fallback] {e}')

    # 4. 中美 10Y 收益率 & 美债 10Y 实际利率
    try:
        d4 = json.loads(fetch('https://ai2.jiucaishuo.com/api/equity-bond/national?years=1', hdrs, timeout=12, retries=2).decode('utf-8'))
        lat = d4.get('latest') or {}
        ser = d4.get('series') or []
        prev = ser[-2] if len(ser) >= 2 else {}
        if lat.get('us_yield') is not None or lat.get('china') is not None:
            us10 = float(lat['us_yield']) if lat.get('us_yield') is not None else None
            us10_prev = float(prev['us_yield']) if prev.get('us_yield') is not None else None
            us_real = float(lat['us']) if lat.get('us') is not None else None
            cn10 = float(lat['china']) if lat.get('china') is not None else None
            cn10_prev = float(prev['china']) if prev.get('china') is not None else None
            bonds = dict(
                date=lat.get('date', ''),
                ranges=dict(us10y=rate_context(ser, 'us_yield'), us_real=rate_context(ser, 'us'),
                            cn10y=rate_context(ser, 'china')),
                us10y=round(us10, 2) if us10 is not None else None,
                us10y_bp=round((us10 - us10_prev) * 100, 1) if (us10 is not None and us10_prev is not None) else None,
                us_real=round(us_real, 2) if us_real is not None else None,
                cn10y=round(cn10, 2) if cn10 is not None else None,
                cn10y_bp=round((cn10 - cn10_prev) * 100, 1) if (cn10 is not None and cn10_prev is not None) else None,
            )
    except Exception as e:
        print(f'[Bonds fallback] {e}')

    # 5. 国家队 18 只核心宽基仓位追踪
    try:
        raw = fetch('https://ai2.jiucaishuo.com/api/tools/national-team-etf', hdrs, timeout=18, retries=2)
        d5 = json.loads(raw.decode('utf-8')).get('data') or {}
        etfs = d5.get('etfs') or []
        if etfs:
            daily_mv = defaultdict(float)
            daily_flow = defaultdict(float)
            daily_cnt = defaultdict(int)
            by_idx = defaultdict(lambda: {'mv': 0.0, 'flow5': 0.0, 'flow20': 0.0})

            for e in etfs:
                pts = [p for p in (e.get('points') or []) if (p.get('fe') or 0) > 0 and (p.get('nav') or 0) > 0]
                prev_nat = None
                for p in pts:
                    dt = str(p.get('date', ''))[:10]
                    nav = float(p['nav'])
                    nat_fe = float(p.get('nat_fe') or 0)
                    daily_mv[dt] += nat_fe * nav / 1e8
                    daily_cnt[dt] += 1
                    if prev_nat is not None:
                        daily_flow[dt] += (nat_fe - prev_nat) * nav / 1e8
                    prev_nat = nat_fe

                if pts:
                    grp = e.get('index', '其他')
                    if grp in ('上证50', '上证180'):
                        grp = '上证50/180'
                    by_idx[grp]['mv'] += float(pts[-1].get('nat_fe') or 0) * float(pts[-1]['nav']) / 1e8
                    for j in range(max(1, len(pts) - 5), len(pts)):
                        by_idx[grp]['flow5'] += (float(pts[j].get('nat_fe') or 0) - float(pts[j - 1].get('nat_fe') or 0)) * float(pts[j]['nav']) / 1e8
                    for j in range(max(1, len(pts) - 20), len(pts)):
                        by_idx[grp]['flow20'] += (float(pts[j].get('nat_fe') or 0) - float(pts[j - 1].get('nat_fe') or 0)) * float(pts[j]['nav']) / 1e8

            valid = sorted(dt for dt, c in daily_cnt.items() if c >= 15)
            if valid:
                last_dt = valid[-1]
                peak_dt = max(valid, key=lambda x: daily_mv[x])
                trough_dt = min(valid, key=lambda x: daily_mv[x])
                last_mv = round(daily_mv[last_dt], 0)
                peak_mv = round(daily_mv[peak_dt], 0)
                trough_mv = round(daily_mv[trough_dt], 0)
                pos_pct = round(last_mv / peak_mv * 100, 1) if peak_mv > 0 else 0.0
                remain_yi = round(max(0.0, peak_mv - last_mv), 0)

                flow_1d = round(daily_flow[last_dt], 1)
                flow_5d = round(sum(daily_flow[x] for x in valid[-5:]), 1)
                flow_20d = round(sum(daily_flow[x] for x in valid[-20:]), 1)
                trough_i = valid.index(trough_dt)
                flow_round = round(sum(daily_flow[x] for x in valid[trough_i + 1:]), 0)
                cost_pct = round(max(0.0, flow_round / NT_COST_CAP_YI * 100), 1)
                cost_remain = round(max(0.0, NT_COST_CAP_YI - flow_round), 0)

                # 计算自 2026-10-01 主扫货期起已历经月数
                try:
                    last_d = datetime.strptime(last_dt, '%Y-%m-%d')
                    main_months = round((last_d - datetime(2026, 10, 1)).days / 30.0, 1)
                except Exception:
                    main_months = 2.5

                step = max(1, len(valid) // 65)
                keep = set(range(0, len(valid), step))
                keep.update([0, len(valid) - 1, valid.index(peak_dt), trough_i])
                curve = [{'d': valid[i], 'v': round(daily_mv[valid[i]], 0)} for i in sorted(keep)]

                sectors = [
                    dict(name=g, mv=round(v['mv'], 0), flow5=round(v['flow5'], 1), flow20=round(v['flow20'], 1))
                    for g, v in sorted(by_idx.items(), key=lambda x: -x[1]['mv'])
                ]

                if flow_5d <= -300 or (pos_pct >= 80 and flow_5d <= -100):
                    pos_status, pos_label = 'sell', '⚠ 国家队减仓撤退 · 警惕高位止盈'
                elif flow_5d >= 200 or flow_1d >= 100:
                    pos_status, pos_label = 'buy', '⚡ 国家队持续加仓托底'
                elif flow_5d <= -80:
                    pos_status, pos_label = 'trim', '国家队小幅减持'
                else:
                    pos_status, pos_label = 'hold', '国家队稳步持仓中'

                nt_pos = dict(
                    etf_count=len(etfs),
                    latest_date=last_dt,
                    latest_mv=last_mv,
                    peak_mv=peak_mv,
                    peak_date=peak_dt,
                    trough_mv=trough_mv,
                    trough_date=trough_dt,
                    pos_pct=pos_pct,
                    remain_yi=remain_yi,
                    cost_cap_yi=NT_COST_CAP_YI,
                    cost_pct=cost_pct,
                    cost_remain_yi=cost_remain,
                    main_months=main_months,
                    flow_1d=flow_1d,
                    flow_5d=flow_5d,
                    flow_20d=flow_20d,
                    flow_round=flow_round,
                    sectors=sectors,
                    curve=curve,
                    status=pos_status,
                    label=pos_label,
                )
    except Exception as e:
        print(f'[NT Pos fallback] {e}')

    return cn_fg, us_fg, eb_temp, bonds, nt_pos


def _a_share_elapsed_ratio():
    now = now_cst()
    if now.weekday() >= 5:
        return 1.0, False
    mins = now.hour * 60 + now.minute
    if 570 <= mins < 690:
        return max(mins - 570, 10) / 240.0, True
    if 690 <= mins < 780:
        return 120.0 / 240.0, True
    if 780 <= mins < 900:
        return min(120 + (mins - 780), 240) / 240.0, True
    return 1.0, False


def _resolve_quote(cfg, quotes, pk):
    """返回价格、涨跌幅、原始报价时间、来源状态和代码。仅主报价可用于判断档位。"""
    code = cfg['sina_code']
    q = quotes.get(code) or {}
    if _positive(q.get('price')):
        return q['price'], q.get('chg_pct'), q.get('quote_time') or '', 'quoted', code
    proxy = cfg.get('sina_fallback')
    fq = quotes.get(proxy) or {}
    if proxy and _positive(fq.get('price')):
        return round(fq['price'] * GOLD_FALLBACK_SCALE, 2), None, fq.get('quote_time') or '', 'proxy', proxy
    if _positive(pk.get('prev_close')):
        return pk['prev_close'], None, pk.get('prev_date') or '', 'fallback', 'prev_close'
    return None, None, '', 'missing', ''


def rate_context(series, key):
    values = [_number(row.get(key)) for row in series]
    values = [n for n in values if n is not None][-250:]
    if len(values) < 60:
        return None
    ordered = sorted(values)
    def quantile(p):
        return round(ordered[int((len(values) - 1) * p)], 2)
    return dict(count=len(values), low=quantile(.2), high=quantile(.8),
                bp20=round((values[-1] - values[-21]) * 100, 1))


def build_snapshot(force_peaks=False):
    prev_latest = load_json_safe(LATEST_F)

    codes = set()
    for cfg in ASSETS.values():
        if cfg.get('sina_code'):
            codes.add(cfg['sina_code'])
        if cfg.get('sina_fallback'):
            codes.add(cfg['sina_fallback'])
        if cfg.get('ref_sina'):
            codes.add(cfg['ref_sina'])
        if cfg.get('cn_etf'):
            codes.add(cfg['cn_etf'][0])
            codes.add(cfg['cn_etf'][1])
    for nt in NATIONAL_TEAM:
        codes.add(nt['code'])
    codes.update(['znb_VIX', 'DINIW', 'fx_susdcnh'])

    quotes = {}
    try:
        quotes = sina_batch(sorted(codes))
    except Exception as e:
        print(f'[Sina batch ERR] {e}')

    if not quotes.get('gds_AUTD'):
        try:
            direct = sina_batch(['gds_AUTD']).get('gds_AUTD')
            if direct:
                quotes['gds_AUTD'] = direct
        except Exception as exc:
            print(f'[gold retry] {exc}')
    peaks = refresh_peaks(force=force_peaks, quotes=quotes)
    assets_pk = peaks.get('assets', {})
    nt_pk = peaks.get('national_team', {})
    vix_pk = peaks.get('vix', {})

    assets_out = {}
    for key, cfg in ASSETS.items():
        pk = assets_pk.get(key, {})
        price, chg_pct, quote_time, status, source = _resolve_quote(cfg, quotes, pk)
        hist_status = history_status(pk)
        hist_source = GOLD_HISTORY_SOURCE if key == 'gold' else cfg['kline_src'][1]

        rq = quotes.get(cfg['ref_sina']) if cfg.get('ref_sina') else None
        ref_info = None
        if rq:
            ref_info = dict(
                label=cfg.get('ref_label', ''),
                prefix=cfg.get('ref_prefix', ''),
                dec=cfg.get('ref_dec', 2),
                price=rq['price'],
                chg_pct=rq.get('chg_pct'),
            )

        xau_cny = None
        if key == 'gold':
            xau = quotes.get('hf_XAU') or {}
            cnh = quotes.get('fx_susdcnh') or {}
            if _positive(xau.get('price')) and _positive(cnh.get('price')):
                cny_price = round((xau['price'] * cnh['price']) / OZ_TO_GRAM, 2)
                prev_cny = (xau['prev'] * cnh['prev']) / OZ_TO_GRAM if (_positive(xau.get('prev')) and _positive(cnh.get('prev'))) else None
                xau_cny_chg = round((cny_price - prev_cny) / prev_cny * 100, 2) if _positive(prev_cny) else xau.get('chg_pct')
                xau_cny = dict(
                    price=cny_price,
                    chg_pct=xau_cny_chg,
                    xau_usd=round(xau['price'], 1),
                    usdcnh=round(cnh['price'], 4),
                    quote_time=xau.get('quote_time') or '',
                )

        qdii_etf = None
        if cfg.get('cn_etf') and status == 'quoted' and chg_pct is not None:
            etf_sym, nav_sym, ticker = cfg['cn_etf']
            eq = quotes.get(etf_sym)
            nq = quotes.get(nav_sym)
            if eq and nq and eq.get('price') and nq.get('price'):
                nav_val = nq['price']
                nav_dt = nq.get('quote_date', '')
                idx_dt = (quote_time or '')[:10]
                est_iopv = nav_val * (1 + chg_pct / 100.0) if (idx_dt and nav_dt and idx_dt > nav_dt) else nav_val
                prem = round((eq['price'] - est_iopv) / est_iopv * 100, 2) if est_iopv > 0 else None
                qdii_etf = dict(
                    ticker=ticker, quote_time=eq.get('quote_time'),
                    price=eq['price'],
                    nav=nav_val,
                    nav_date=nav_dt,
                    est_iopv=round(est_iopv, 4),
                    premium_pct=prem,
                )

        peak = pk.get('peak')
        peak_date = pk.get('peak_date', '')
        low = pk.get('low')
        low_date = pk.get('low_date', '')
        ma250 = pk.get('ma250')
        if status == 'quoted' and peak and price > peak:
            peak = price
            peak_date = quote_time[:10]
        if status == 'quoted' and low and price < low:
            low = price
            low_date = quote_time[:10]

        dd = round((peak - price) / peak * 100, 2) if (peak and price) else None
        up_from_low = round((price - low) / low * 100, 2) if (low and price) else None
        vs_ma250 = round((price - ma250) / ma250 * 100, 2) if (ma250 and price) else None
        range_pos = None
        if peak and low and price and peak > low:
            range_pos = round(max(0.0, min(100.0, (price - low) / (peak - low) * 100)), 1)

        mode = cfg['mode']
        can_evaluate = status == 'quoted' and (mode == 'price' or (mode == 'dd' and hist_status == 'ok'))
        trig_list = []
        trig_hit = None
        next_trig = None
        dist_to_next_pct = None

        for t in cfg.get('triggers', []):
            item = dict(t)
            item['ex_key'] = f"{key}_{t['id']}"
            if mode == 'price':
                target_p = t['price']
                item['target_price'] = target_p
                item['hit'] = can_evaluate and price <= target_p
                item['dd_from_peak'] = round((peak - target_p) / peak * 100, 1) if peak else None
            elif mode == 'dd':
                target_p = peak * (1 - t['dd']) if hist_status == 'ok' else None
                item['target_price'] = round(target_p, cfg['dec']) if target_p is not None else None
                # 浮点计算有尾差（如 1.14 × 0.85），展示用回撤与目标价都不能拿来触发。
                item['hit'] = can_evaluate and price <= target_p + peak * 1e-12
                item['dd_from_peak'] = round(t['dd'] * 100, 1)
            else:
                item['target_price'] = None
                item['hit'] = False
            trig_list.append(item)

        for t in reversed(trig_list):
            if t['hit']:
                trig_hit = t
                break
        if can_evaluate:
            next_trig = next((t for t in trig_list if not t['hit']), None)
            if next_trig:
                target = next_trig['price'] if mode == 'price' else peak * (1 - next_trig['dd'])
                dist_to_next_pct = round((target - price) / price * 100, 2)

        assets_out[key] = dict(
            key=key,
            name=cfg['name'],
            subtitle=cfg['subtitle'],
            pool=cfg['pool'],
            mode=mode,
            unit=cfg.get('unit', ''),
            prefix=cfg.get('prefix', ''),
            dec=cfg['dec'],
            anchor_label=cfg['anchor_label'],
            dca_text=cfg['dca_text'],
            note=cfg.get('note'),
            price=price,
            chg_pct=chg_pct,
            quote_time=quote_time,
            session_low=(quotes.get(cfg['sina_code']) or {}).get('session_low') if status == 'quoted' else None,
            quote_status=status,
            quote_source=source,
            history_source=hist_source,
            history_date=pk.get('prev_date', ''),
            history_status=hist_status,
            ref=ref_info,
            qdii_etf=qdii_etf,
            peak=peak,
            peak_date=peak_date,
            low=low,
            low_date=low_date,
            ma250=ma250,
            drawdown=dd,
            up_from_low=up_from_low,
            vs_ma250=vs_ma250,
            range_pos=range_pos,
            trig_list=trig_list,
            trig_hit=trig_hit,
            next_trig=next_trig,
            dist_to_next_pct=dist_to_next_pct,
        )
        if key == 'gold':
            assets_out[key]['xau_cny'] = xau_cny
        if key == 'gold':
            assets_out[key]['history_basis'] = pk.get('history_basis')

    # 盘中 4 宽基量比
    pace_ratio, is_trading = _a_share_elapsed_ratio()
    tot_amt_yi = 0.0
    tot_est_yi = 0.0
    tot_avg20_yi = 0.0
    spike_down_cnt = 0
    avg_chg_sum = 0.0
    nt_complete = True
    today = now_cst().date().isoformat()
    for nt in NATIONAL_TEAM:
        code = nt['code']
        q = quotes.get(code) or {}
        pk = nt_pk.get(code, {})
        chg_pct = q.get('chg_pct')
        amt_yi = q.get('amount_yi') or 0.0
        avg20_yi = pk.get('avg20_yi') or 0.0
        if (chg_pct is None or q.get('quote_date') != today or amt_yi <= 0
                or avg20_yi <= 0 or pk.get('stale')):
            nt_complete = False
        est_yi = round(amt_yi / pace_ratio, 2) if (is_trading and amt_yi > 0) else amt_yi
        vol_ratio = round(est_yi / avg20_yi, 2) if avg20_yi > 0 else None
        if vol_ratio is not None and vol_ratio >= 1.8 and chg_pct is not None and chg_pct <= 0.3:
            spike_down_cnt += 1
        tot_amt_yi += amt_yi
        tot_est_yi += est_yi
        tot_avg20_yi += avg20_yi
        avg_chg_sum += chg_pct or 0.0

    tot_ratio = round(tot_est_yi / tot_avg20_yi, 2) if nt_complete and tot_avg20_yi > 0 else None
    avg_chg = avg_chg_sum / len(NATIONAL_TEAM) if NATIONAL_TEAM else 0.0
    if not is_trading:
        live_status, live_label = 'calm', '非交易时段'
    elif not nt_complete:
        live_status, live_label = 'calm', '盘中行情不完整'
    elif (tot_ratio is not None and tot_ratio >= 1.6 and avg_chg <= 0.2) or spike_down_cnt >= 2:
        live_status, live_label = 'support', '宽基 ETF 放量'
    else:
        live_status, live_label = 'calm', '盘中平稳'

    # 韭圈儿宏观/情绪/国家队仓位
    cn_fg, us_cnn_fg, eb_temp, bonds, nt_pos = fetch_jiuquan_all(prev_latest)

    national_team_out = dict(
        is_trading=is_trading,
        tot_amt_yi=round(tot_amt_yi, 1),
        tot_est_yi=round(tot_est_yi, 1),
        tot_avg20_yi=round(tot_avg20_yi, 1),
        tot_ratio=tot_ratio,
        status=live_status,
        label=live_label,
        pos=nt_pos,
    )

    dxy_q = quotes.get('DINIW')
    cnh_q = quotes.get('fx_susdcnh')
    macro_out = dict(
        ranges=(bonds or {}).get('ranges') or {},
        us10y=(bonds or {}).get('us10y'),
        us10y_bp=(bonds or {}).get('us10y_bp'),
        us_real=(bonds or {}).get('us_real'),
        cn10y=(bonds or {}).get('cn10y'),
        cn10y_bp=(bonds or {}).get('cn10y_bp'),
        bonds_date=(bonds or {}).get('date', ''),
        bonds_stale=bool((bonds or {}).get('stale')),
        dxy=round(dxy_q['price'], 2) if dxy_q else None,
        dxy_chg=dxy_q['chg_pct'] if dxy_q else None,
        usdcnh=round(cnh_q['price'], 4) if cnh_q else None,
        usdcnh_chg=cnh_q['chg_pct'] if cnh_q else None,
        eb_temp=eb_temp,
    )

    vq = quotes.get('znb_VIX')
    vix_val = round(vq['price'], 2) if vq else vix_pk.get('prev_close')
    vix_chg = vq.get('chg') if vq else None
    vix_chg_pct = vq.get('chg_pct') if vq else None
    vix_time = vq.get('quote_time', '') if vq else vix_pk.get('prev_date', '')
    vix_high = vix_pk.get('peak')
    vix_low = vix_pk.get('low')
    vix_ma = vix_pk.get('ma250')
    if vix_val is not None:
        if vix_high and vix_val > vix_high:
            vix_high = vix_val
        if vix_low and vix_val < vix_low:
            vix_low = vix_val

    if vix_val is None:
        vix_zone, vix_label, vix_tip = 'normal', '暂无数据', '等待行情连接'
    elif vix_val >= 30:
        vix_zone, vix_label, vix_tip = 'panic', '极端恐慌', '⚡ 美股黄金坑情绪信号，盯紧标普/纳指加仓线'
    elif vix_val >= 20:
        vix_zone, vix_label, vix_tip = 'elevated', '恐慌升温', '波动率抬升，留意标普/纳指逼近触发档位'
    elif vix_val >= 15:
        vix_zone, vix_label, vix_tip = 'normal', '常态震荡', '情绪中性，维持标普等权定投、大仓位继续等坑'
    else:
        vix_zone, vix_label, vix_tip = 'calm', '低波偏贪', '市场偏自满，严守纪律切勿高位追涨科技股'

    us_vix_out = dict(
        value=vix_val,
        chg=vix_chg,
        chg_pct=vix_chg_pct,
        quote_time=vix_time,
        quote_status='quoted' if vq else 'fallback' if vix_val is not None else 'missing',
        high250=vix_high,
        high250_date=vix_pk.get('peak_date', ''),
        low250=vix_low,
        low250_date=vix_pk.get('low_date', ''),
        ma250=vix_ma,
        zone=vix_zone,
        label=vix_label,
        tip=vix_tip,
        cnn_fg=us_cnn_fg,
    )

    cn_fg_out = None
    if cn_fg and cn_fg.get('value') is not None:
        v = cn_fg['value']
        if v < 25:
            cn_zone, cn_tip = 'fear', '⚡ 极度恐惧区间，契合左侧逢跌分批布局'
        elif v < 40:
            cn_zone, cn_tip = 'cool', '情绪偏冷，拿稳底仓，跌向 4620/4330 复核行情'
        elif v < 60:
            cn_zone, cn_tip = 'neutral', '情绪中性，红利分批建仓，A500 按点位纪律等待'
        elif v < 75:
            cn_zone, cn_tip = 'warm', '情绪偏热，切忌追高，保持现有底仓观察'
        else:
            cn_zone, cn_tip = 'greed', '⚠ 极度贪婪过热，警惕回调、考虑分批兑现利润'
        cn_fg_out = dict(cn_fg, zone=cn_zone, tip=cn_tip)

    payload = dict(
        schema_version=2,
        source='github-snapshot',
        updated_at=now_cst().strftime('%Y-%m-%d %H:%M:%S CST'),
        peaks_updated=peaks.get('updated_at', ''),
        cycle_tag='康波萧条尾声 → 2028–2030 新周期前夜',
        assets=assets_out,
        national_team=national_team_out,
        sentiment=dict(cn_fg=cn_fg_out, us_vix=us_vix_out),
        macro=macro_out,
    )

    with open(LATEST_F, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"[done] 写入 {LATEST_F} ({LATEST_F.stat().st_size} bytes) @ {payload['updated_at']}")
    return payload


if __name__ == '__main__':
    force = '--force-peaks' in sys.argv
    build_snapshot(force_peaks=force)
