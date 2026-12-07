"""
Write to the Station: the menu's feedback form.

Delivered through the system's sendmail, the same way cron's MAILTO reaches the station, so
there is no SMTP configuration to keep. The form is public, so it is kept small and slow:
a length cap, a honeypot field people never see, a per-visitor and a station-wide rate limit,
and a reply-to address only if it looks like an address (which also keeps newlines, and so
extra headers, out of it).
"""
import re
import subprocess
from email.message import EmailMessage

from django.core.cache import cache
from django.http import JsonResponse
from django.views.decorators.http import require_POST

TO = 'krishna@whatupsf.com'
SENDMAIL = '/usr/sbin/sendmail'
MAX_CHARS = 4000
PER_VISITOR = 3          # messages per visitor per window
WINDOW_S = 600
PER_HOUR = 30            # messages per hour from everyone together
EMAIL_RE = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')


@require_POST
def feedback(request):
    # Only bots fill in the field the page hides. Tell them it worked.
    if request.POST.get('website'):
        return JsonResponse({'ok': True})

    message = (request.POST.get('message') or '').strip()
    reply_to = (request.POST.get('email') or '').strip()
    if not message:
        return JsonResponse({'ok': False, 'error': 'empty'}, status=400)
    if len(message) > MAX_CHARS:
        return JsonResponse({'ok': False, 'error': 'too long'}, status=400)
    if reply_to and (len(reply_to) > 254 or not EMAIL_RE.match(reply_to)):
        return JsonResponse({'ok': False, 'error': 'email'}, status=400)

    if not _allow(f'feedback:{_visitor(request)}', PER_VISITOR, WINDOW_S) or not _allow('feedback:all', PER_HOUR, 3600):
        return JsonResponse({'ok': False, 'error': 'slow down'}, status=429)

    msg = EmailMessage()
    msg['To'] = TO
    msg['Subject'] = 'Write to the Station — WhatUpSF'
    if reply_to:
        msg['Reply-To'] = reply_to
    agent = request.META.get('HTTP_USER_AGENT', '')[:200]
    msg.set_content(f"{message}\n\n--\nFrom the WhatUpSF menu.\nReply to: {reply_to or '(not given)'}\nBrowser: {agent}\n")
    try:
        subprocess.run([SENDMAIL, '-t', '-oi'], input=msg.as_bytes(), timeout=20, check=True)
    except (OSError, subprocess.SubprocessError):
        return JsonResponse({'ok': False, 'error': 'not sent'}, status=503)
    return JsonResponse({'ok': True})


def _visitor(request):
    """The visitor's address. nginx sits in front, so it is the first X-Forwarded-For hop."""
    forwarded = request.META.get('HTTP_X_FORWARDED_FOR', '')
    return forwarded.split(',')[0].strip() or request.META.get('REMOTE_ADDR', '')


def _allow(key, limit, window):
    """Count one more against `key`; False once `limit` is passed within `window` seconds."""
    cache.add(key, 0, window)
    try:
        return cache.incr(key) <= limit
    except ValueError:
        # Expired between add and incr: this is the first in a new window.
        cache.set(key, 1, window)
        return True
