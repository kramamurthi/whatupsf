"""
View analytics: which of the three views people use, and for how long.

The page (static/js/modules/analytics.js) reports anonymous session ids and seconds; this
appends one JSON line per report to a monthly file outside the repo, and
`manage.py view_report` reads them back. Nothing about the visitor (address, browser) is
stored — only what the page sends, after checking it.

No database on purpose: the site serves without one, and so does this.
"""
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from django.core.cache import cache
from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

# Outside the repo and outside static files. Override with WHATUPSF_ANALYTICS_DIR.
ANALYTICS_DIR = Path(os.environ.get('WHATUPSF_ANALYTICS_DIR', Path.home() / 'whatupsf_analytics'))

VIEWS = {'pan', 'concrete', 'matrix'}
EVENTS = {'open', 'beat', 'hide', 'leave', 'switch'}
SID_RE = re.compile(r'^[0-9a-f]{8,32}$')
MAX_SECONDS = 3600           # more than this in one report is not a person
MAX_BODY = 512
PER_SESSION_HOUR = 240       # reports per session per hour; a heartbeat a minute is 60


def log_path(when):
    return ANALYTICS_DIR / f'views-{when:%Y-%m}.jsonl'


# sendBeacon cannot send a CSRF header. Nothing here acts on a visitor's behalf, and the
# payload is checked field by field, so the exemption costs nothing.
@csrf_exempt
@require_POST
def beat(request):
    if len(request.body) > MAX_BODY:
        return HttpResponse(status=400)
    try:
        data = json.loads(request.body)
    except ValueError:
        return HttpResponse(status=400)
    if not isinstance(data, dict):
        return HttpResponse(status=400)

    sid = data.get('sid')
    view = data.get('view')
    ev = data.get('ev')
    if not (isinstance(sid, str) and SID_RE.match(sid)) or view not in VIEWS or ev not in EVENTS:
        return HttpResponse(status=400)
    record = {'sid': sid, 'view': view, 'ev': ev, 'vis': _seconds(data.get('vis')), 'play': _seconds(data.get('play'))}
    if ev == 'switch':
        if data.get('to') not in VIEWS:
            return HttpResponse(status=400)
        record['to'] = data['to']

    if not _allow(f'beat:{sid}', PER_SESSION_HOUR, 3600):
        return HttpResponse(status=429)

    now = datetime.now(timezone.utc)
    record = {'ts': now.isoformat(timespec='seconds'), **record}
    try:
        ANALYTICS_DIR.mkdir(parents=True, exist_ok=True)
        with open(log_path(now), 'a') as f:
            f.write(json.dumps(record, separators=(',', ':')) + '\n')
    except OSError:
        # Analytics never break the site; a lost line is fine.
        pass
    return HttpResponse(status=204)


def _seconds(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return max(0, min(MAX_SECONDS, int(value)))


def _allow(key, limit, window):
    cache.add(key, 0, window)
    try:
        return cache.incr(key) <= limit
    except ValueError:
        cache.set(key, 1, window)
        return True
