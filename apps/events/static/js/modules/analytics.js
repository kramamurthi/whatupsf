/**
 * Analytics — which views people use, and how long they stay in each.
 *
 * Anonymous by construction: a random id per tab session (sessionStorage, so it survives the
 * reload a view switch causes, and nothing else), the view, and seconds. No cookies, no IP,
 * no user agent; the server (views/analytics_view.py) stores only what is sent here.
 *
 * Two clocks, both attributed to the current view:
 *   vis    seconds the page was actually visible
 *   play   seconds music was playing (screen off included: that is still listening)
 *
 * Reported with sendBeacon, so it survives the page going away: on 'open', when the tab is
 * hidden or left, just before a view switch, and every HEARTBEAT_MS as a backstop for phones
 * that kill a tab without telling it.
 */

const ENDPOINT = '/api/beat';
const SID_KEY = 'whatupsf.sid';
const HEARTBEAT_MS = 60000;

class Analytics {
    start(view) {
        this.view = view;
        this.sid = sessionId();
        this.vis = 0;
        this.play = 0;
        this.visibleSince = document.visibilityState === 'visible' ? performance.now() : null;
        this.playingSince = null;
        this.send('open');

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.send('hide');
            else this.visibleSince = performance.now();
        });
        window.addEventListener('pagehide', () => this.send('leave'));
        setInterval(() => this.send('beat'), HEARTBEAT_MS);
    }

    setPlaying(playing) {
        if (!this.sid) return;
        this.settle();
        this.playingSince = playing ? performance.now() : null;
    }

    /** About to reload into another view: report this one's time and the move. */
    switchTo(view) {
        if (this.sid) this.send('switch', { to: view });
    }

    /** Move the running clocks into the totals, and restart them from now. */
    settle() {
        const now = performance.now();
        if (this.visibleSince != null) {
            this.vis += now - this.visibleSince;
            this.visibleSince = document.visibilityState === 'visible' ? now : null;
        }
        if (this.playingSince != null) {
            this.play += now - this.playingSince;
            this.playingSince = now;
        }
    }

    send(ev, extra = {}) {
        if (!this.sid) return;
        this.settle();
        const vis = Math.round(this.vis / 1000);
        const play = Math.round(this.play / 1000);
        // Only 'open' and 'switch' mean something with no time attached; an empty heartbeat,
        // or the 'leave' that follows a 'hide', is not worth a line.
        if (!vis && !play && ev !== 'open' && ev !== 'switch') return;
        this.vis = 0;
        this.play = 0;
        const body = JSON.stringify({ sid: this.sid, view: this.view, ev, vis, play, ...extra });
        try {
            if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'application/json' }))) return;
            fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(() => {});
        } catch (err) {
            // Analytics never get in the way of the site.
        }
    }
}

function sessionId() {
    try {
        let sid = window.sessionStorage.getItem(SID_KEY);
        if (!sid) {
            sid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
            window.sessionStorage.setItem(SID_KEY, sid);
        }
        return sid;
    } catch (err) {
        return Math.random().toString(16).slice(2, 18).padEnd(16, '0');
    }
}

export const analytics = new Analytics();
