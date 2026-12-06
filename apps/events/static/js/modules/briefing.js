/**
 * Briefing — the ship's computer, talking the user through their first flight.
 *
 * The first play comes into the city over the Bay Bridge and on to the show the map opened
 * on (the nearest, if location was shared). That flight is the whole tutorial, and this is
 * its voice: a teletype across the top of the screen, in the manner of MU/TH/UR on the Nostromo and a certain soft-spoken HAL, typing out
 * what is happening and making the case for actually going.
 *
 * Before the first play it stands by, telling the user what the play button will do. During
 * the flight it only speaks on cues from it (see Flyover's onPhase), each thing once.
 *
 * Kept terse on purpose: a few short lines at a time, never a wall of text over the city.
 */

const CHAR_MS = 24;           // teletype speed
const FAST_CHAR_MS = 6;       // when it has fallen behind the flight
const LINE_PAUSE_MS = 220;
const MAX_LINES = 3;
const LINGER_MS = 6000;       // after landing, before the terminal clears
const WALK_M_PER_MIN = 80;
const WALK_DETOUR = 1.3;      // crow-flies to actual walking distance, roughly

export class Briefing {
    /** @param {HTMLElement} host  the city window; the terminal is placed inside it */
    constructor(host) {
        this.el = document.createElement('div');
        this.el.className = 'term';
        this.el.setAttribute('role', 'log');
        this.el.setAttribute('aria-live', 'polite');
        host.appendChild(this.el);
        this.queue = [];
        this.typing = false;
        this.said = new Set();
        this.ctx = null;
    }

    /** On page load: what is on, and that the play button is where it starts. */
    standby({ acts }) {
        this.acts = acts;
        this.reset();
        this.say([this.standbyHeader(), { text: 'PRESS ▶ TO BEGIN', cls: 'hi' }]);
    }

    /** Still standing by, and now it knows where the user is: the same block, rewritten. */
    located({ venue, metres }) {
        if (this.ctx || !this.el.classList.contains('is-on')) return;
        const miles = metres / 1609.34;
        this.reset();
        this.say([
            this.standbyHeader(),
            { text: `NEAREST: ${venue.toUpperCase()} · ${miles < 0.1 ? '<0.1' : miles.toFixed(1)} MI` },
            { text: 'PRESS ▶ TO GO THERE', cls: 'hi' },
        ]);
    }

    standbyHeader() {
        const acts = this.acts;
        return { text: `${acts} ${acts === 1 ? 'ACT' : 'ACTS'} IN SF TONIGHT`, cls: 'dim' };
    }

    reset() {
        clearTimeout(this.clearTimer);
        this.queue = [];
        this.el.textContent = '';
        this.el.classList.add('is-on');
    }

    say(lines) {
        this.queue.push(...lines);
        this.pump();
    }

    /**
     * Arm the briefing for one flight.
     * @param {object} ctx  { track, metres, acts, venues, approach } — the destination track,
     *   how far away it is from the user in a straight line (null if unknown), how much is on
     *   tonight, and 'bay-bridge' when the flight comes in over the bridge
     */
    start(ctx) {
        this.ctx = ctx;
        this.said.clear();
        this.reset();
    }

    /** Arm the briefing for an unlocked scenic flight ('sutro' or 'sail'). */
    startScenic(kind, { track, listens }) {
        this.ctx = { kind, track, listens };
        this.said.clear();
        this.reset();
    }

    /** A cue from the flight. `info` may carry the route Flyover fetched. */
    cue(phase, info = {}) {
        if (!this.ctx || this.said.has(phase)) return;
        this.said.add(phase);
        if (info.route) this.ctx.route = info.route;
        if (info.redirected) this.ctx.redirected = true;
        // Skipped: the user wants the map, not the rest of the commentary.
        if (info.skipped) this.reset();
        const lines = this.script(phase);
        if (!lines) return;
        if (phase === 'done') this.clearTimer = setTimeout(() => this.end(), LINGER_MS);
        this.say(lines);
    }

    end() {
        clearTimeout(this.clearTimer);
        this.el.classList.remove('is-on');
        this.ctx = null;
        this.queue = [];
    }

    // --- the script -------------------------------------------------------------------

    script(phase) {
        if (this.ctx.kind) return this.scenicScript(phase);
        if (this.ctx.approach === 'bay-bridge') return this.bridgeScript(phase);
        const { track, acts, venues } = this.ctx;
        const venue = track.venue.toUpperCase();
        const walk = this.walk();

        switch (phase) {
            case 'depart':
                return [
                    { text: `${acts} ${acts === 1 ? 'ACT' : 'ACTS'} · ${venues} ${venues === 1 ? 'VENUE' : 'VENUES'}`, cls: 'dim' },
                    { text: `NEAREST: ${venue}` },
                ];
            case 'run':
                return [{ text: walk.text }];
            case 'arrive':
            case 'lift':
            case 'land':
                return this.arrivalScript(phase);
            case 'done':
                return this.doneScript();
            default:
                return null;
        }
    }

    /** At the venue, however the flight got there. */
    arrivalScript(phase) {
        const { track } = this.ctx;
        const artist = (track.artist || 'UNKNOWN ACT').toUpperCase();
        switch (phase) {
            case 'arrive':
                return [{ text: `${artist}${track.time ? ` · ${track.time.toUpperCase()}` : ''}`, cls: 'hi' }];
            case 'lift':
                return [{ text: `SORRY. YOU CAN'T STAY IN TONIGHT.`, cls: 'hal' }];
            default:
                return null;
        }
    }

    /** Back on the map: one line on where the music is, one on what to do next. */
    doneScript() {
        return [
            { text: this.ctx.redirected ? 'FOLLOWING THE MUSIC.' : `${this.ctx.track.venue.toUpperCase()} IS MARKED.` },
            { text: '▶▶ FOR ANOTHER SHOW', cls: 'hi' },
        ];
    }

    /** In over the Bay Bridge: the approach, the city coming into view, then the show. */
    bridgeScript(phase) {
        const { track, acts, venues, metres } = this.ctx;
        const venue = track.venue.toUpperCase();
        switch (phase) {
            case 'depart':
                return [
                    { text: 'INBOUND · BAY BRIDGE', cls: 'dim' },
                    { text: `${acts} ${acts === 1 ? 'ACT' : 'ACTS'} · ${venues} ${venues === 1 ? 'VENUE' : 'VENUES'} TONIGHT` },
                ];
            case 'reveal':
                return [
                    { text: 'SAN FRANCISCO.', cls: 'hi' },
                    { text: metres != null ? `${venue} · ${this.walk().text}` : `HEADING TO ${venue}` },
                ];
            case 'arrive':
            case 'lift':
            case 'land':
                return this.arrivalScript(phase);
            case 'done':
                return this.doneScript();
            default:
                return null;
        }
    }

    scenicScript(phase) {
        const { kind, track, listens } = this.ctx;
        const playing = { text: `▶ ${(track.artist || '').toUpperCase()} @ ${track.venue.toUpperCase()}`, cls: 'hi' };
        const sail = kind === 'sail';
        switch (phase) {
            case 'depart':
                return [
                    { text: `${listens} LISTENS · CLEARANCE ${sail ? 3 : 2}`, cls: 'dim' },
                    { text: sail ? 'SAILING UNDER THE GOLDEN GATE.' : 'CIRCLING SUTRO TOWER.' },
                ];
            case 'land':
                return [playing];
            case 'done':
                return [sail
                    ? { text: 'ALL CLEARANCES GRANTED. THE CITY IS YOURS.', cls: 'hal' }
                    : { text: 'NEXT CLEARANCE AT 10 TRANSMISSIONS.', cls: 'dim' }];
            default:
                return null;
        }
    }

    /** How far, said the way a person would plan it. */
    walk() {
        // Over the bridge the route is from the bridge, not from the user.
        const route = this.ctx.approach ? null : this.ctx.route;
        const miles = route?.miles ?? (this.ctx.metres * WALK_DETOUR) / 1609.34;
        const minutes = Math.max(1, Math.round(route?.minutes ?? (this.ctx.metres * WALK_DETOUR) / WALK_M_PER_MIN));
        const dist = miles < 0.1 ? '<0.1 MI' : `${miles.toFixed(1)} MI`;
        return { minutes, text: `${dist} · ${minutes} MIN WALK` };
    }

    // --- teletype ---------------------------------------------------------------------

    async pump() {
        if (this.typing) return;
        this.typing = true;
        while (this.queue.length) {
            const { text, cls } = this.queue.shift();
            const line = document.createElement('div');
            line.className = `term__line${cls ? ` term__line--${cls}` : ''}`;
            this.el.appendChild(line);
            while (this.el.children.length > MAX_LINES) this.el.firstChild.remove();
            this.el.querySelectorAll('.is-typing').forEach((l) => l.classList.remove('is-typing'));
            line.classList.add('is-typing');
            for (let i = 1; i <= text.length; i++) {
                line.textContent = text.slice(0, i);
                // Keep pace with the flight: a long backlog types faster rather than lagging.
                await wait(this.queue.length > 2 ? FAST_CHAR_MS : CHAR_MS);
            }
            await wait(this.queue.length > 2 ? 40 : LINE_PAUSE_MS);
        }
        this.typing = false;
    }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
