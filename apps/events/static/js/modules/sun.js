/**
 * Sun — where the sun is over San Francisco right now, and the light it puts on the only
 * things in the city that are lit: the water, the Golden Gate Bridge and Sutro Tower.
 *
 * Position is the standard low-precision solar ephemeris (good to a fraction of a degree).
 * The light is deliberately a little unreal: it always comes from the sun's true compass
 * bearing, but never from lower than LIGHT_FLOOR above the horizon, so after sunset the same
 * direction carries on as a cool moonlight instead of the structures going dark — which is
 * when most people are looking.
 *
 * Directions are in cityscape's local frame: +x east, +y north, +z up.
 */

const RAD = Math.PI / 180;
export const SF = { lat: 37.7749, lng: -122.4194 };
const LIGHT_FLOOR = 12 * RAD;

/**
 * @returns {{altitude: number, azimuth: number}} radians; azimuth is a compass bearing
 *   (0 north, π/2 east), altitude is above the horizon (negative once it has set)
 */
export function sunPosition(date = new Date(), lat = SF.lat, lng = SF.lng) {
    const d = date.getTime() / 86400000 - 10957.5;              // days since J2000.0
    const g = (357.529 + 0.98560028 * d) * RAD;                 // mean anomaly
    const q = 280.459 + 0.98564736 * d;                         // mean longitude, degrees
    const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
    const e = (23.439 - 0.00000036 * d) * RAD;                  // obliquity
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24;
    const H = (gmst * 15 + lng) * RAD - ra;                     // local hour angle
    const phi = lat * RAD;
    const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
    const azimuth = Math.atan2(-Math.sin(H) * Math.cos(dec),
        Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(H));
    return { altitude, azimuth: (azimuth + 2 * Math.PI) % (2 * Math.PI) };
}

const smoothstep = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Cool, but not so blue that it drains the bridge's orange.
const MOON = [0.84, 0.88, 1.0];
const GOLDEN = [1.0, 0.6, 0.3];
const NOON = [1.0, 0.96, 0.88];

/**
 * The light for a sun position. Colours are [r, g, b] in 0..1.
 *   direction  unit vector towards the light
 *   color, intensity, ambient   for the bridge and the tower
 *   water, sheen                the bay's body colour, and the lighter blue it turns at a
 *                               glancing angle
 */
export function sunLight({ altitude, azimuth }) {
    const day = smoothstep(-6 * RAD, 6 * RAD, altitude);
    const golden = 1 - smoothstep(4 * RAD, 22 * RAD, altitude);
    const lit = Math.max(altitude, LIGHT_FLOOR);
    const c = Math.cos(lit);
    return {
        direction: [Math.sin(azimuth) * c, Math.cos(azimuth) * c, Math.sin(lit)],
        color: mix3(MOON, mix3(NOON, GOLDEN, golden), day),
        intensity: 0.75 + 0.4 * day,
        // More fill at night, so the structures still read as International Orange.
        ambient: 0.48 - 0.1 * day,
        water: mix3([0.05, 0.26, 0.6], [0.08, 0.42, 0.9], day),
        sheen: mix3([0.22, 0.42, 0.78], [0.42, 0.72, 1.0], day),
    };
}

/**
 * The moment to light the city for: now, unless the page was opened with `?sun=<timestamp>`
 * to look at another time of day (e.g. `?sun=2026-10-15T18:30`, in the browser's local time).
 */
export function lightingDate() {
    const override = new URLSearchParams(window.location.search).get('sun');
    if (override) {
        const d = new Date(override);
        if (!Number.isNaN(d.getTime())) return d;
    }
    return new Date();
}
