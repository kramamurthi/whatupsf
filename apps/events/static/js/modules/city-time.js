/**
 * CityTime — what time it is in San Francisco, for a map that only ever shows now.
 *
 * There is no scrubbing and no time control. This exists because the marker language is
 * time-dependent (live / upcoming / past / quiet), so something has to keep telling the map
 * that the clock has moved on.
 */

const HOUR = 60;
const DAY = 24 * HOUR;

// How often the city re-reads the clock. The states this drives change on set boundaries
// rather than continuously, so half a minute is plenty and costs nothing.
const TICK_MS = 30000;

// Anything before 6am belongs to the previous evening as far as nightlife is concerned, so it
// sits at the top of a continuous scale rather than wrapping back to the start of the day.
// Without this, a 12:30 AM set sorts before a 7 PM one and the whole evening reads backwards.
const WRAP_BEFORE = 6 * HOUR;

/** Put a minutes-since-midnight value onto the continuous evening scale. */
export function toCityMinutes(minutes) {
    if (minutes === null || minutes === undefined) return null;
    return minutes < WRAP_BEFORE ? minutes + DAY : minutes;
}

/** Format a scale value as "8 PM" / "8:15 PM". */
export function formatClock(minutes) {
    const h24 = Math.floor(minutes / HOUR) % 24;
    const m = Math.round(minutes) % HOUR;
    const suffix = h24 < 12 ? 'AM' : 'PM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Minutes since midnight in San Francisco, wherever the visitor happens to be. */
export function nowMinutesSF() {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(new Date());
    const get = (t) => parseInt(parts.find((p) => p.type === t)?.value ?? '0', 10);
    return (get('hour') % 24) * HOUR + get('minute');
}

/** The real clock, on the evening scale. */
export function nowCityMinutes() {
    return toCityMinutes(nowMinutesSF());
}

export class CityTime {
    /** @param {Function} onChange called when the clock has moved the city on */
    constructor({ onChange } = {}) {
        this.onChange = onChange || (() => {});
        this.ticker = setInterval(() => this.onChange(), TICK_MS);
    }

    /** The time the map reflects, which is always the present one. */
    getMinutes() {
        return nowCityMinutes();
    }

    stop() {
        clearInterval(this.ticker);
        this.ticker = null;
    }
}
