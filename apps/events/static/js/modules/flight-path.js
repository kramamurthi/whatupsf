/**
 * FlightPath — the camera's line from one venue to the next, as pure geometry.
 *
 * The shape, in the order the camera experiences it:
 *   1. Hold at 2000ft, half a mile *behind* the source venue — back along the line of the
 *      route's first stretch — looking at the source.
 *   2. Dive towards the source, levelling out 100ft above the ground as it passes over.
 *   3. Follow the route at 100ft, slowing as the destination comes up.
 * The arrival itself (overshoot, marquee, lift-off) is arrival.js; this ends at the street.
 *
 * Positions are in cityscape's local metres; altitudes are above the smoothed ground.
 * Orientation is (heading, tilt): heading is a compass bearing in radians, tilt is 0 for
 * looking straight down and π/2 for looking at the horizon.
 */

export const FT = 0.3048;
export const HIGH_M = 2000 * FT;
export const LOW_M = 100 * FT;
export const LEG_M = 804.672;          // half a mile

const STEP_M = 4;                       // resampling interval
const CORNER_SMOOTH_M = 28;             // how much street corners are rounded off
const GROUND_WINDOW_M = 120;            // look-ahead for hills, so the camera climbs early
const LOOK_NEAR_M = 140;                // how far ahead it looks when low
const HEADING_SAMPLE_M = 80;            // stretch of route that defines "direction of travel"

export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const lerp = (a, b, t) => a + (b - a) * t;

/** Interpolate between two compass headings the short way round. */
export function lerpHeading(a, b, t) {
    let d = (b - a) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    return a + d * t;
}

/** Heading and tilt for a camera at `from` looking at `to` (both [x, y, z]). */
export function lookAt(from, to) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const run = Math.hypot(dx, dy);
    return {
        heading: Math.atan2(dx, dy),
        tilt: Math.PI / 2 - Math.atan2(from[2] - to[2], Math.max(run, 1e-3)),
        run,
    };
}

/** Resample a polyline at a fixed spacing. */
function resample(points, step) {
    const xs = [points[0][0]];
    const ys = [points[0][1]];
    let carry = 0;
    for (let i = 1; i < points.length; i++) {
        const [ax, ay] = points[i - 1];
        const [bx, by] = points[i];
        const len = Math.hypot(bx - ax, by - ay);
        let d = step - carry;
        while (d <= len) {
            xs.push(ax + ((bx - ax) * d) / len);
            ys.push(ay + ((by - ay) * d) / len);
            d += step;
        }
        carry = len - (d - step);
    }
    const [lx, ly] = points[points.length - 1];
    if (Math.hypot(lx - xs[xs.length - 1], ly - ys[ys.length - 1]) > 1e-6) {
        xs.push(lx);
        ys.push(ly);
    }
    return { xs: Float64Array.from(xs), ys: Float64Array.from(ys) };
}

/** Repeated box blur (≈ gaussian) with clamped ends. */
function smooth(values, radius, passes = 3) {
    let src = Float64Array.from(values);
    const n = src.length;
    for (let p = 0; p < passes; p++) {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            let sum = 0;
            for (let k = -radius; k <= radius; k++) sum += src[Math.max(0, Math.min(n - 1, i + k))];
            out[i] = sum / (2 * radius + 1);
        }
        src = out;
    }
    return src;
}

function runningMax(values, radius) {
    const n = values.length;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let m = -Infinity;
        for (let k = Math.max(0, i - radius); k <= Math.min(n - 1, i + radius); k++) m = Math.max(m, values[k]);
        out[i] = m;
    }
    return out;
}

export class FlightPath {
    /**
     * @param {Array<[x, y]>} route  source venue first, destination venue last, local metres
     * @param {Function} heightAt   (x, y) => ground metres
     */
    constructor(route, heightAt) {
        const [sx, sy] = route[0];

        // Direction of travel: where the route is heading once it gets going, not the first
        // few metres of kerb-side wiggle.
        let hx = 0, hy = 0, walked = 0;
        for (let i = 1; i < route.length && walked < HEADING_SAMPLE_M; i++) {
            const dx = route[i][0] - route[i - 1][0];
            const dy = route[i][1] - route[i - 1][1];
            hx += dx; hy += dy; walked += Math.hypot(dx, dy);
        }
        if (Math.hypot(hx, hy) < 1e-6) { hx = 0; hy = 1; }
        const norm = Math.hypot(hx, hy);
        const start = [sx - (hx / norm) * LEG_M, sy - (hy / norm) * LEG_M];

        const { xs, ys } = resample([start, ...route], STEP_M);
        const n = xs.length;
        this.n = n;
        this.length = (n - 1) * STEP_M;
        this.sourceS = LEG_M;

        // Round off corners, then pin both ends back onto the venues exactly.
        const r = Math.round(CORNER_SMOOTH_M / STEP_M);
        this.x = smooth(xs, r);
        this.y = smooth(ys, r);
        const pin = Math.min(n, 4 * r);
        for (let i = 0; i < pin; i++) {
            const w = 1 - i / pin;
            this.x[i] = lerp(this.x[i], xs[i], w);
            this.y[i] = lerp(this.y[i], ys[i], w);
            this.x[n - 1 - i] = lerp(this.x[n - 1 - i], xs[n - 1 - i], w);
            this.y[n - 1 - i] = lerp(this.y[n - 1 - i], ys[n - 1 - i], w);
        }

        // Ground under the path: the highest point within a window, smoothed, so the camera
        // starts climbing before a hill rather than ploughing into it.
        const ground = new Float64Array(n);
        for (let i = 0; i < n; i++) ground[i] = heightAt(this.x[i], this.y[i]);
        const g = Math.round(GROUND_WINDOW_M / STEP_M);
        this.ground = smooth(runningMax(ground, g), g, 2);
    }

    /** Altitude above ground: the dive, then street level to the end. */
    agl(s) {
        return lerp(HIGH_M, LOW_M, easeInOut(clamp01(s / LEG_M)));
    }

    /**
     * How fast to fly, as a time ↔ distance table up to `endS`: accelerate out of the hold,
     * cruise, and brake to `endSpeed` so the arrival can pick up without a jolt. Short trips
     * never reach cruise and simply peak in the middle.
     *
     * Cruise scales with the music: `tempo` is the incoming song's BPM, against 120 as the
     * reference, so a 90 BPM ballad drifts across the city and a 170 BPM punk song tears.
     *
     * `seconds`, if given, overrides all that: acceleration and cruise are scaled together
     * until the run takes exactly that long, whatever the distance. The start and end speeds
     * stay put, so the hand-offs either side are unchanged.
     */
    timeline(endS, { accel = 55, startSpeed = 15, endSpeed = 22, tempo = 120, seconds = null } = {}) {
        const base = Math.max(70, Math.min(220, endS / 7));
        const n = Math.max(2, Math.ceil(endS / STEP_M) + 1);
        const ds = endS / (n - 1);
        const build = (cruise, acc) => {
            const speed = (s) => Math.min(cruise,
                Math.sqrt(startSpeed * startSpeed + 2 * acc * s),
                Math.sqrt(endSpeed * endSpeed + 2 * acc * Math.max(0, endS - s)));
            const times = new Float64Array(n);
            for (let i = 1; i < n; i++) times[i] = times[i - 1] + ds / speed((i - 0.5) * ds);
            return times;
        };

        let times;
        if (seconds) {
            // Duration falls monotonically as k rises, so bisect on it (in log space).
            let lo = Math.log(0.02);
            let hi = Math.log(60);
            for (let it = 0; it < 40; it++) {
                const mid = (lo + hi) / 2;
                const k = Math.exp(mid);
                times = build(base * k, accel * k);
                if (times[n - 1] > seconds) lo = mid; else hi = mid;
            }
        } else {
            times = build(Math.max(55, Math.min(290, (base * tempo) / 120)), accel);
        }
        return {
            duration: times[n - 1],
            endSpeed,
            /** Distance flown after t seconds. */
            sAt(t) {
                if (t >= times[n - 1]) return endS;
                let lo = 0, hi = n - 1;
                while (hi - lo > 1) {
                    const mid = (lo + hi) >> 1;
                    if (times[mid] <= t) lo = mid; else hi = mid;
                }
                return (lo + (t - times[lo]) / (times[hi] - times[lo])) * ds;
            },
        };
    }

    sample(s) {
        const f = Math.max(0, Math.min(this.n - 1, s / STEP_M));
        const i = Math.min(this.n - 2, Math.floor(f));
        const t = f - i;
        return {
            x: lerp(this.x[i], this.x[i + 1], t),
            y: lerp(this.y[i], this.y[i + 1], t),
            ground: lerp(this.ground[i], this.ground[i + 1], t),
        };
    }

    /** Camera pose at distance s along the path. */
    poseAt(s) {
        s = Math.max(0, Math.min(this.length, s));
        const here = this.sample(s);
        const agl = this.agl(s);
        const z = here.ground + agl;

        // Look further ahead the higher it flies: at the start that is exactly the source
        // venue, half a mile ahead; skimming the street it is a block or so.
        const lift = (agl - LOW_M) / (HIGH_M - LOW_M);
        const ahead = this.sample(s + lerp(LOOK_NEAR_M, LEG_M, lift));
        const look = lookAt([here.x, here.y, z], [ahead.x, ahead.y, ahead.ground]);
        if (look.run < 1e-3) look.heading = this.lastHeading ?? 0;
        this.lastHeading = look.heading;
        return { x: here.x, y: here.y, z, heading: look.heading, tilt: look.tilt, agl };
    }

    /** Unit direction of travel at distance s, from the smoothed path. */
    directionAt(s) {
        const a = this.sample(s - STEP_M);
        const b = this.sample(s + STEP_M);
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return [(b.x - a.x) / len, (b.y - a.y) / len];
    }
}
