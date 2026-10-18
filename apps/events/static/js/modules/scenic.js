/**
 * Scenic — the unlockable flights, as pure geometry: a camera pose for every moment.
 *
 *   sutroScan        five tracks in: a helix round Sutro Tower, from its feet to above its
 *                    masts, closing in as it climbs.
 *   sailUnderBridge  ten tracks in: 10ft above the water, starting just south of Alcatraz
 *                    heading north, a left turn that brings the Golden Gate Bridge round into
 *                    view, then a run across the bay and under the middle of the span.
 *
 * Each returns { label, duration, haze, focus, poseAt(seconds) }. `haze` is the altitude the
 * fog should behave as if the camera were at — both flights are about seeing a landmark from
 * far off, so they see further than a street-level run does. `focus` is the point the HUD
 * measures distance to. Poses use the same (x, y, z, heading, tilt, agl) as FlightPath.
 */
import { toLocal } from './cityscape.js';
import { lookAt, easeInOut, FT } from './flight-path.js';
import { SUTRO, SUTRO_TOP, GG_SOUTH_TOWER, GG_NORTH_TOWER, GG_DECK } from './landmarks.js';

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const smoothstep = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
};

// --- Sutro Tower ------------------------------------------------------------------------
const SCAN_S = 22;
const SCAN_TURNS = 2;
const SCAN_RADIUS = [190, 125];          // metres from the spine, bottom and top
const SCAN_HEIGHT = [10, SUTRO_TOP + 45]; // camera above the tower's base
const SCAN_LOOK = [70, 255];             // where on the tower it looks, bottom and top

/**
 * @param {Cityscape} city
 * @param {object} light  sunLight(); the scan starts on the lit side
 */
export function sutroScan(city, light) {
    const [cx, cy] = toLocal(...SUTRO);
    const g = city.heightAt(cx, cy);
    const start = Math.atan2(light.direction[0], light.direction[1]);
    return {
        label: 'SUTRO TOWER',
        duration: SCAN_S,
        haze: 700,
        focus: [cx, cy],
        poseAt(sec) {
            const u = clamp01(sec / SCAN_S);
            const climb = easeInOut(u);
            // Half steady, half eased: it never quite stops turning, but starts and ends gently.
            const around = start + SCAN_TURNS * 2 * Math.PI * (0.5 * u + 0.5 * climb);
            const r = lerp(SCAN_RADIUS[0], SCAN_RADIUS[1], climb);
            const x = cx + Math.sin(around) * r;
            const y = cy + Math.cos(around) * r;
            const ground = city.heightAt(x, y);
            const z = Math.max(g + lerp(SCAN_HEIGHT[0], SCAN_HEIGHT[1], climb), ground + 6);
            const look = lookAt([x, y, z], [cx, cy, g + lerp(SCAN_LOOK[0], SCAN_LOOK[1], climb)]);
            return { x, y, z, heading: look.heading, tilt: look.tilt, agl: z - ground };
        },
    };
}

// --- Under the Golden Gate --------------------------------------------------------------
const SAIL_S = 32;
const SAIL_START = [37.8212, -122.4232];  // just south of Alcatraz
const SAIL_EYE = 10 * FT;
const TURN_RADIUS = 260;
const BEYOND_M = 220;                     // carries on past the span before it lifts off
const STEP_M = 4;
// Radians above the horizon under the deck: enough for the span to sweep out of the top of
// the frame, not so much that the water leaves the bottom of it.
const LOOK_UP_MAX = 0.45;

export function sailUnderBridge() {
    const [px, py] = toLocal(...SAIL_START);
    const S = toLocal(...GG_SOUTH_TOWER);
    const N = toLocal(...GG_NORTH_TOWER);
    const mid = [(S[0] + N[0]) / 2, (S[1] + N[1]) / 2];

    // A left turn from due north on a circle whose centre is west of the start. Find the
    // sweep at which the boat is heading straight for midspan, so the run is a straight line
    // through the middle of the bridge.
    const cx = px - TURN_RADIUS;
    const at = (phi) => [cx + TURN_RADIUS * Math.cos(phi), py + TURN_RADIUS * Math.sin(phi)];
    const heading = (phi) => [-Math.sin(phi), Math.cos(phi)];
    const miss = (phi) => {
        const [ex, ey] = at(phi);
        const [dx, dy] = heading(phi);
        return dx * (mid[1] - ey) - dy * (mid[0] - ex);
    };
    let lo = 0.05, hi = Math.PI;
    for (let i = 0; i < 50; i++) {
        const m = (lo + hi) / 2;
        if (Math.sign(miss(m)) === Math.sign(miss(lo))) lo = m; else hi = m;
    }
    const sweep = (lo + hi) / 2;
    const [dx, dy] = heading(sweep);

    // The course, sampled every STEP_M: the arc, then the straight through midspan and beyond.
    const pts = [];
    const arcLen = TURN_RADIUS * sweep;
    for (let s = 0; s < arcLen; s += STEP_M) pts.push(at(s / TURN_RADIUS));
    const exit = at(sweep);
    const straight = Math.hypot(mid[0] - exit[0], mid[1] - exit[1]) + BEYOND_M;
    for (let s = 0; s <= straight; s += STEP_M) pts.push([exit[0] + dx * s, exit[1] + dy * s]);
    const n = pts.length;
    const length = (n - 1) * STEP_M;
    const underS = arcLen + straight - BEYOND_M;

    // Unhurried through the turn and under the bridge; the open bay in between goes by fast.
    // The open-water speed is whatever makes the whole thing take SAIL_S.
    const base = (s) => s < arcLen ? 70 : s < underS ? lerp(70, 38, smoothstep(arcLen, underS - 250, s)) : 42;
    const open = (s) => smoothstep(arcLen - 40, arcLen + 500, s) * (1 - smoothstep(underS - 1000, underS - 250, s));
    const table = (k) => {
        const times = new Float64Array(n);
        for (let i = 1; i < n; i++) {
            const s = (i - 0.5) * STEP_M;
            times[i] = times[i - 1] + STEP_M / (base(s) + k * open(s));
        }
        return times;
    };
    let kLo = 0, kHi = 5000, times = table(0);
    if (times[n - 1] > SAIL_S) {
        for (let i = 0; i < 40; i++) {
            const k = (kLo + kHi) / 2;
            times = table(k);
            if (times[n - 1] > SAIL_S) kLo = k; else kHi = k;
        }
    }
    const duration = times[n - 1];

    const sAt = (sec) => {
        if (sec >= duration) return length;
        let a = 0, b = n - 1;
        while (b - a > 1) {
            const m = (a + b) >> 1;
            if (times[m] <= sec) a = m; else b = m;
        }
        return (a + (sec - times[a]) / (times[b] - times[a])) * STEP_M;
    };
    const point = (s) => {
        const f = Math.max(0, Math.min(n - 1, s / STEP_M));
        const i = Math.min(n - 2, Math.floor(f));
        const t = f - i;
        return [lerp(pts[i][0], pts[i + 1][0], t), lerp(pts[i][1], pts[i + 1][1], t)];
    };

    return {
        label: 'GOLDEN GATE',
        duration,
        haze: 900,
        focus: mid,
        poseAt(sec) {
            const s = sAt(sec);
            const [x, y] = point(s);
            const [ax, ay] = point(s - 6);
            const [bx, by] = point(s + 6);
            // A gentle swell under the keel.
            const z = SAIL_EYE + 0.25 * Math.sin(sec * 1.7) + 0.12 * Math.sin(sec * 2.9);
            // Eyes on the horizon, lifting to the deck overhead as the span comes over, then
            // back down to the open Pacific.
            const toGo = underS - s;
            const up = toGo > 0
                ? Math.min(LOOK_UP_MAX, Math.atan2(GG_DECK - z, toGo)) * smoothstep(2200, 700, toGo)
                : LOOK_UP_MAX * (1 - smoothstep(0, 260, -toGo));
            return {
                x, y, z,
                heading: Math.atan2(bx - ax, by - ay),
                tilt: Math.PI / 2 + up + 0.012 * Math.sin(sec * 1.3),
                agl: z,
            };
        },
    };
}
