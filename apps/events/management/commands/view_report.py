"""
Which views people use, and how long they stay: read back what analytics_view.beat logged.

    manage.py view_report             # the last 30 days
    manage.py view_report --days 7
    manage.py view_report --days 0    # everything on file

A session is one browser tab (analytics.js). Its time is split by the view it was spent in,
so a session that starts in Pan and switches to the Matrix counts towards both.
"""
import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from statistics import median

from django.core.management.base import BaseCommand

from apps.events.views.analytics_view import ANALYTICS_DIR

NAMES = {'pan': 'Catch Me if you Pan', 'concrete': 'There Will be Concrete', 'matrix': 'Escape from the Matrix'}


class Command(BaseCommand):
    help = 'Report view usage and time spent per view from the analytics log.'

    def add_arguments(self, parser):
        parser.add_argument('--days', type=int, default=30, help='how far back to look (0 for all)')

    def handle(self, *args, days, **options):
        since = datetime.now(timezone.utc) - timedelta(days=days) if days else None
        records = list(read(since))
        if not records:
            self.stdout.write(f'No analytics yet in {ANALYTICS_DIR}.')
            return

        # Per session: time per view, the view it opened in, and its switches.
        vis = defaultdict(lambda: defaultdict(int))
        play = defaultdict(lambda: defaultdict(int))
        landed = {}
        switches = defaultdict(int)
        for r in sorted(records, key=lambda r: r['ts']):
            sid, view = r['sid'], r['view']
            vis[sid][view] += r.get('vis', 0)
            play[sid][view] += r.get('play', 0)
            if r['ev'] == 'open':
                landed.setdefault(sid, view)
            if r['ev'] == 'switch':
                switches[(view, r['to'])] += 1

        first = min(r['ts'] for r in records)[:10]
        last = max(r['ts'] for r in records)[:10]
        self.stdout.write(f'{len(vis)} sessions, {first} to {last} (UTC)\n')

        header = f"{'View':<24}{'Sessions':>9}{'Landed':>8}{'Switched in':>12}{'Median visible':>16}{'Total visible':>15}{'Median listening':>18}{'Total listening':>17}"
        self.stdout.write(header)
        self.stdout.write('-' * len(header))
        ranked = []
        for view in NAMES:
            sessions = [sid for sid in vis if view in vis[sid]]
            visible = [vis[sid][view] for sid in sessions]
            listening = [play[sid][view] for sid in sessions]
            came_in = sum(n for (_, to), n in switches.items() if to == view)
            ranked.append((median(visible) if visible else 0, view))
            self.stdout.write(
                f'{NAMES[view]:<24}{len(sessions):>9}{sum(1 for v in landed.values() if v == view):>8}{came_in:>12}'
                f'{clock(median(visible) if visible else 0):>16}{clock(sum(visible)):>15}'
                f'{clock(median(listening) if listening else 0):>18}{clock(sum(listening)):>17}'
            )

        if switches:
            self.stdout.write('\nSwitches')
            for (src, to), n in sorted(switches.items(), key=lambda kv: -kv[1]):
                self.stdout.write(f'  {NAMES[src]} -> {NAMES[to]}: {n}')

        best = max(ranked)
        if best[0]:
            self.stdout.write(f'\nLongest median visit: {NAMES[best[1]]} ({clock(best[0])} visible per session)')


def read(since):
    for path in sorted(ANALYTICS_DIR.glob('views-*.jsonl')):
        with open(path) as f:
            for line in f:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                if since and datetime.fromisoformat(r['ts']) < since:
                    continue
                yield r


def clock(seconds):
    seconds = int(round(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f'{h}:{m:02d}:{s:02d}' if h else f'{m}:{s:02d}'
