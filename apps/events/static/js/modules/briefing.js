/**
 * Briefing — the ship's computer, talking the user through their first flight.
 *
 * The first play comes into the city over the Bay Bridge and on to the show the map opened
 * on (the nearest, if location was shared). That flight is the whole tutorial, and this is
 * its voice: a teletype in the
 * corner, in the manner of MU/TH/UR on the Nostromo and a certain soft-spoken HAL, typing out
 * what is happening and making the case for actually going.
 *
 * Before the first play it stands by, telling the user what the play button will do. During
 * the flight it only speaks on cues from it (see Flyover's onPhase), each thing once.
 */

const CHAR_MS = 24;           // teletype speed
const FAST_CHAR_MS = 6;       // when it has fallen behind the flight
const LINE_PAUSE_MS = 220;
const MAX_LINES = 6;
const LINGER_MS = 9000;       // after landing, before the terminal clears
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
        this.say([...this.standbyHeader(), { text: 'PRESS ▶ TO BEGIN.', cls: 'hi' }]);
    }

    /** Still standing by, and now it knows where the user is: the same block, rewritten. */
    located({ venue, metres }) {
        if (this.ctx || !this.el.classList.contains('is-on')) return;
        const miles = metres / 1609.34;
        this.reset();
        this.say([
            ...this.standbyHeader(),
            { text: `NEAREST SIGNAL: ${venue.toUpperCase()} · ${miles < 0.1 ? '<0.1' : miles.toFixed(1)} MI` },
            { text: 'PRESS ▶ TO GO THERE.', cls: 'hi' },
        ]);
    }

    standbyHeader() {
        const acts = this.acts;
        return [
            { text: 'MU/TH/UR 415 · STANDING BY', cls: 'dim' },
            { text: `${acts} ${acts === 1 ? 'ACT' : 'ACTS'} ON STAGE IN SAN FRANCISCO TONIGHT.` },
        ];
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
                    { text: 'MU/TH/UR 415 · CITY INTERFACE', cls: 'dim' },
                    { text: 'READY FOR INQUIRY.' },
                    { text: '> WHAT IS PLAYING NEAR ME', cls: 'you' },
                    { text: `SCANNING SAN FRANCISCO ... ${acts} ${acts === 1 ? 'ACT' : 'ACTS'} AT ${venues} ${venues === 1 ? 'VENUE' : 'VENUES'}` },
                    { text: `NEAREST SIGNAL: ${venue}` },
                ];
            case 'run':
                return [
                    { text: `PLOTTING YOUR COURSE. ${walk.text}.` },
                    { text: walk.minutes <= 20 ? 'PROXIMITY IS ... UNUSUAL. THIS IS VERY CLOSE.' : 'WITHIN RANGE. A SHORT RIDE.' },
                ];
            case 'arrive':
            case 'lift':
            case 'land':
                return this.arrivalScript(phase);
            case 'done':
                return [
                    { text: this.ctx.redirected ? 'COURSE CHANGED. FOLLOWING THE MUSIC.' : `${venue} IS MARKED. YOUR ROUTE IS DRAWN.` },
                    { text: '[ ▶▶ ] FOR ANOTHER STAGE TONIGHT.', cls: 'hi' },
                ];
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
                return [
                    { text: `ARRIVED. ${artist}${track.time ? ` · ${track.time.toUpperCase()}` : ''}`, cls: 'hi' },
                    { text: 'SPECIAL ORDER 415:' },
                    { text: 'GET CREW TO THE SHOW. ALL OTHER PRIORITIES RESCINDED.' },
                ];
            case 'lift':
                return [
                    { text: `I'M SORRY. I'M AFRAID I CAN'T LET YOU STAY IN TONIGHT.`, cls: 'hal' },
                ];
            case 'land':
                return [
                    { text: 'RETURNING YOU TO THE MAP.', cls: 'dim' },
                ];
            default:
                return null;
        }
    }

    /** In over the Bay Bridge: the approach, the city coming into view, then the show. */
    bridgeScript(phase) {
        const { track, acts, venues, metres } = this.ctx;
        const venue = track.venue.toUpperCase();
        const artist = (track.artist || 'UNKNOWN ACT').toUpperCase();
        switch (phase) {
            case 'depart':
                return [
                    { text: 'MU/TH/UR 415 · CITY INTERFACE', cls: 'dim' },
                    { text: 'APPROACH: BAY BRIDGE · WESTBOUND · UPPER DECK' },
                    { text: `SCANNING SAN FRANCISCO ... ${acts} ${acts === 1 ? 'ACT' : 'ACTS'} AT ${venues} ${venues === 1 ? 'VENUE' : 'VENUES'}` },
                ];
            case 'run':
                return [{ text: 'EAST SPAN. YERBA BUENA ISLAND AHEAD.', cls: 'dim' }];
            case 'reveal':
                return [
                    { text: 'SAN FRANCISCO.', cls: 'hi' },
                    metres != null
                        ? { text: `NEAREST SIGNAL TO YOU: ${venue} · ${this.walk().text}` }
                        : { text: `SIGNAL ACQUIRED: ${venue}` },
                ];
            case 'arrive':
            case 'lift':
            case 'land':
                return this.arrivalScript(phase);
            case 'done':
                return [
                    { text: this.ctx.redirected ? 'COURSE CHANGED. FOLLOWING THE MUSIC.' : `${venue} IS MARKED. ${artist} TONIGHT.` },
                    { text: '[ ▶▶ ] FOR ANOTHER STAGE TONIGHT.', cls: 'hi' },
                ];
            default:
                return null;
        }
    }

    scenicScript(phase) {
        const { kind, track, listens } = this.ctx;
        const playing = { text: `NOW PLAYING: ${(track.artist || '').toUpperCase()} @ ${track.venue.toUpperCase()}`, cls: 'hi' };
        const sail = kind === 'sail';
        switch (phase) {
            case 'depart':
                return [
                    { text: `${listens} TRANSMISSIONS RECEIVED.`, cls: 'dim' },
                    { text: `CLEARANCE LEVEL ${sail ? 3 : 2} GRANTED.` },
                    ...(sail
                        ? [{ text: 'SAIL MODE · ALT 0010 FT' }, { text: 'COURSE 265 · THE GOLDEN GATE.' }]
                        : [{ text: 'DIVERTING TO SUTRO TOWER · 298 M' }, { text: 'COMMENCING HELICAL SCAN.' }]),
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
        return { minutes, text: `${dist} · ${minutes} MIN ON FOOT` };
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
