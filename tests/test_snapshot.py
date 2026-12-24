"""Offline checks for the GitHub Actions snapshot. All files are temporary."""
import io
import json
import tempfile
import unittest
from contextlib import ExitStack, redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from scripts import update_data as snapshot


TODAY = '2026-12-23'
STAMP = TODAY + ' 10:30:00'
HISTORY = dict(peak=100, ma250_n=250, prev_date='2026-12-22', prev_close=75)


def quote(price):
    return dict(price=price, quote_time=STAMP, quote_date=TODAY, chg_pct=-1)


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        ctx = ExitStack()
        self.addCleanup(ctx.close)
        tmp = Path(ctx.enter_context(tempfile.TemporaryDirectory()))
        ctx.enter_context(redirect_stdout(io.StringIO()))
        ctx.enter_context(patch.multiple(snapshot, LATEST_F=tmp / 'latest.json', PEAKS_F=tmp / 'peaks.json'))
        self.clock = ctx.enter_context(patch.object(snapshot, 'now_cst'))
        self.clock.return_value = datetime.fromisoformat(STAMP).replace(tzinfo=snapshot.CST)
        self.fetch = ctx.enter_context(patch.object(snapshot, 'fetch', return_value=b'{}'))
        ctx.enter_context(patch.object(snapshot.time, 'sleep'))

    def build(self, quotes, assets=None, nt=None):
        peaks = dict(assets=assets or {}, national_team=nt or {})
        with patch.object(snapshot, 'sina_batch', return_value=quotes), \
             patch.object(snapshot, 'refresh_peaks', return_value=peaks):
            result = snapshot.build_snapshot()
        self.assertEqual(result['schema_version'], 2)
        self.assertEqual(result, json.loads(snapshot.LATEST_F.read_text(encoding='utf-8')))
        return result

    def test_fallback_proxy_missing_do_not_trigger(self):
        assets = self.build({'sh518880': quote(6)}, {'spx': HISTORY})['assets']
        for key, status, source in [('gold', 'proxy', 'sh518880'), ('spx', 'fallback', 'prev_close'),
                                    ('a500', 'missing', '')]:
            a = assets[key]
            self.assertEqual((a['quote_status'], a['quote_source']), (status, source))
            self.assertIsNone(a['chg_pct'])
            self.assertFalse(any(t['hit'] for t in a['trig_list']))
            for field in ['trig_hit', 'next_trig', 'dist_to_next_pct']:
                self.assertIsNone(a[field])
        self.assertEqual(assets['gold']['price'], 632.4)
        self.assertIsNone(assets['gold']['history_basis'])
        self.assertEqual(assets['spx']['quote_time'], '2026-12-22')

    def test_direct_price_and_multiple_tiers(self):
        a = self.build({'sh000510': quote(4300)})['assets']['a500']
        self.assertEqual(a['quote_status'], 'quoted')
        self.assertEqual(a['quote_time'], STAMP)
        self.assertEqual([t['hit'] for t in a['trig_list']], [True, True, False])
        self.assertEqual(a['trig_hit']['id'], '4330')
        self.assertEqual(a['next_trig']['id'], '4000')

    def test_fallback_does_not_derive_qdii_premium_or_vix_change(self):
        quotes = {'sh513500': quote(2), 'f_513500': quote(1.9)}
        payload = self.build(quotes, {'spx': HISTORY})
        self.assertIsNone(payload['assets']['spx']['qdii_etf'])
        self.assertIsNone(payload['sentiment']['us_vix']['chg_pct'])
        self.assertEqual(payload['sentiment']['us_vix']['quote_status'], 'missing')
        quotes['gb_inx'] = quote(90)
        payload = self.build(quotes, {'spx': HISTORY})
        self.assertEqual(payload['assets']['spx']['qdii_etf']['premium_pct'], 5.26)

    def test_drawdown_uses_unrounded_boundary(self):
        assets = self.build({'gb_inx': quote(85.004), 'sh512890': quote(.969)},
                            {'spx': HISTORY, 'div_low': dict(HISTORY, peak=1.14)})['assets']
        self.assertEqual(assets['spx']['drawdown'], 15)
        self.assertIsNone(assets['spx']['trig_hit'])
        self.assertEqual(assets['div_low']['trig_hit']['id'], 'dd15')

    def test_missing_or_stale_history_blocks_drawdown_only(self):
        for change, expected in [({'stale': True}, 'stale'), ({'prev_date': '2026-12-15'}, 'stale'),
                                 ({'ma250_n': 249}, 'missing')]:
            a = self.build({'gb_inx': quote(70)}, {'spx': dict(HISTORY, **change)})['assets']['spx']
            self.assertEqual(a['history_status'], expected)
            self.assertIsNone(a['trig_hit'])
            self.assertIsNone(a['next_trig'])
            self.assertIsNone(a['trig_list'][0]['target_price'])

    def test_gold_cache_migration_and_conversion(self):
        old = dict(updated_at=self.clock.return_value.isoformat(),
                   assets={k: HISTORY for k in snapshot.ASSETS},
                   national_team={n['code']: {'stale': False} for n in snapshot.NATIONAL_TEAM},
                   vix={'peak': 20})
        snapshot.PEAKS_F.write_text(json.dumps(old), encoding='utf-8')
        with patch.object(snapshot, 'fetch_qq_kline', return_value=[]) as kline:
            failed = snapshot.refresh_peaks()
            self.assertNotIn('gold', failed['assets'])
            self.assertTrue(failed['assets']['spx']['stale'])
            kline.return_value = [dict(date=TODAY, close=8, amount_yi=10)] * 250
            new = snapshot.refresh_peaks(quotes={'gds_AUTD': quote(770), 'sh518880': quote(7)})
            gold = new['assets']['gold']
            self.assertEqual(gold['history_source'], '518880_scaled')
            self.assertEqual(gold['history_basis'], 'current')
            self.assertEqual(gold['peak'], 880)
            kline.reset_mock()
            snapshot.refresh_peaks()
            kline.assert_not_called()
            del gold['history_basis']
            snapshot.PEAKS_F.write_text(json.dumps(new), encoding='utf-8')
            refreshed = snapshot.refresh_peaks()['assets']['gold']
            self.assertEqual(refreshed['history_basis'], 'constant')
            self.assertEqual(refreshed['peak'], 843.2)

    def test_gold_history_uses_previous_pair_even_when_prices_move(self):
        rows = [dict(date=TODAY, close=8, amount_yi=10)] * 250
        with patch.object(snapshot, 'fetch_qq_kline', return_value=rows):
            for spot, etf in [(770, 7), (772, 7.1)]:
                quotes = {'gds_AUTD': dict(quote(spot), prev=750),
                          'sh518880': dict(quote(etf), prev=7.5)}
                with patch.object(snapshot, 'sina_batch', return_value=quotes):
                    assets = snapshot.build_snapshot(force_peaks=True)['assets']
                cached = json.loads(snapshot.PEAKS_F.read_text(encoding='utf-8'))['assets']['gold']
                self.assertEqual(cached['history_basis'], 'previous')
                self.assertEqual(assets['gold']['history_basis'], 'previous')
                self.assertEqual(assets['gold']['price'], spot)
                self.assertEqual(assets['gold']['peak'], 800)
                self.assertNotIn('history_basis', assets['spx'])

    def test_gold_history_does_not_mix_previous_and_current(self):
        quotes = {'gds_AUTD': dict(quote(770), prev=750), 'sh518880': dict(quote(7), prev=0)}
        self.assertEqual(snapshot._gold_history_scale(quotes), (110, 'current'))
        quotes['sh518880']['price'] = None
        self.assertEqual(snapshot._gold_history_scale(quotes), (105.4, 'constant'))

    def test_sina_rejects_zero_quotes_and_preserves_unknown_change(self):
        self.fetch.return_value = (
            'var hq_str_sh000510="Index,0,4200,0,0,0,0,0,0,0";'
            'var hq_str_gb_inx="S&P,7100,,2026-12-23 05:30:00";'
            'var hq_str_znb_VIX="VIX,17.2,,,,,2026-12-23,10:30:00";'
            'var hq_str_gds_AUTD="770,,,,,,10:30:00,,,,,,2026-12-23";'
        ).encode('gbk')
        quotes = snapshot.sina_batch(['sh000510', 'gb_inx', 'gds_AUTD', 'znb_VIX'])
        self.assertNotIn('sh000510', quotes)
        self.assertIsNone(quotes['gb_inx']['chg_pct'])
        self.assertIsNone(quotes['znb_VIX']['chg_pct'])
        self.assertIsNone(quotes['gds_AUTD']['chg_pct'])
        self.assertEqual(quotes['gds_AUTD']['quote_time'], STAMP)

    def test_intraday_volume_needs_four_quotes_and_market_hours(self):
        quotes = {n['code']: dict(quote(4), amount_yi=40) for n in snapshot.NATIONAL_TEAM}
        nt = {k: {'avg20_yi': 10} for k in quotes}
        self.assertEqual(self.build(quotes, nt=nt)['national_team']['status'], 'support')
        self.clock.return_value = self.clock.return_value.replace(hour=15, minute=0)
        self.assertEqual(self.build(quotes, nt=nt)['national_team']['label'], '非交易时段')
        self.clock.return_value = self.clock.return_value.replace(hour=10)
        quotes.pop('sh510300')
        self.assertIsNone(self.build(quotes, nt=nt)['national_team']['tot_ratio'])

    def test_historical_reference_is_not_a_cap(self):
        etf = {'points': [dict(date='2026-12-21', nav=1, fe=1, nat_fe=1),
                          dict(date='2026-12-22', nav=1, fe=1e11, nat_fe=1e11)]}
        self.fetch.return_value = json.dumps({'data': {'etfs': [etf] * 18}}).encode()
        nt = snapshot.fetch_jiuquan_all({})[-1]
        self.assertGreater(nt['cost_pct'], 100)


if __name__ == '__main__':
    unittest.main()
