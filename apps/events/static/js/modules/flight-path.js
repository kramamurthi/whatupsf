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
 * A path can instead start already on the road (`lead: 0`) and ride a `road` — a raised
 * roadway such as the Bay Bridge — at eye height above its deck, easing back to street level
 * where the road gives out.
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
const ROAD_BLEND_M = 100;               // easing between riding a road and flying the street
const ROAD_LOOK_M = 300;                // riding a deck, eyes are on the road this far ahead
// Cornering, in a real car's terms. The run is that car sped up, so its corner speeds and the
// braking into them scale with how much faster than REAL_CRUISE it is going: a right angle
// still costs about 40% of the speed, a U-turn most of it, a freeway curve nothing.
const REAL_CRUISE = 13;                 // m/s, about 30mph
const REAL_LATERAL = 2.5;               // m/s², comfortable sideways acceleration
const REAL_BRAKE = 2.5;                 // m/s², braking into a turn and pulling out of it
const TURN_WINDOW_M = 12;               // a bend is measured over this much road either side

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
     * @param {number} [lead]       length of the high hold behind the source; 0 starts on the road
     * @param {Function} [road]     (x, y) => deck metres, or null off it: ride it, `eye` above
     * @param {number} [eye]
     */
    constructor(route, heightAt, { lead = LEG_M, road = null, eye = 4 } = {}) {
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
        const start = [sx - (hx / norm) * lead, sy - (hy / norm) * lead];

        const { xs, ys } = resample(lead > 0 ? [start, ...route] : route, STEP_M);
        const n = xs.length;
        this.n = n;
        this.length = (n - 1) * STEP_M;
        this.lead = lead;
        this.sourceS = lead;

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

        // How sharply the road itself bends (radians per metre), for slowing into turns. From
        // the route as driven, not the camera's rounded line, which makes every corner gentle.
        const w = Math.round(TURN_WINDOW_M / STEP_M);
        const kappa = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const a = Math.max(0, i - w);
            const b = Math.min(n - 1, i + w);
            if (a === i || b === i) continue;
            const h1 = Math.atan2(xs[i] - xs[a], ys[i] - ys[a]);
            const h2 = Math.atan2(xs[b] - xs[i], ys[b] - ys[i]);
            let turn = Math.abs(h2 - h1);
            if (turn > Math.PI) turn = 2 * Math.PI - turn;
            kappa[i] = turn / ((b - a) * STEP_M);
        }
        this.kappa = kappa;

        // Riding a road: the camera's height is the deck plus eye height wherever there is a
        // deck, street level elsewhere, eased between the two. `riding` is 1 on the deck.
        if (road) {
            const target = new Float64Array(n);
            const on = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const deck = road(this.x[i], this.y[i]);
                on[i] = deck == null ? 0 : 1;
                target[i] = deck == null ? this.ground[i] + LOW_M : deck + eye;
            }
            const b = Math.round(ROAD_BLEND_M / STEP_M);
            this.z = smooth(target, b);
            this.riding = smooth(on, b);
            this.eye = eye;
        }
    }

    /** Altitude above ground: the dive, then street level to the end. */
    agl(s) {
        if (this.lead <= 0) return LOW_M;
        return lerp(HIGH_M, LOW_M, easeInOut(clamp01(s / this.lead)));
    }

    /**
     * How fast to fly, as a time ↔ distance table up to `endS`: accelerate out of the hold,
     * cruise, and brake to `endSpeed` so the arrival can pick up without a jolt. Short trips
     * never reach cruise and simply peak in the middle. Along the way it slows for every turn
     * the way a car does (see REAL_CRUISE), hardest for U-turns.
     *
     * `speedAt`, if given, is the cruise at each distance instead of one number (m/s).
     *
     * Cruise scales with the music: `tempo` is the incoming song's BPM, against 120 as the
     * reference, so a 90 BPM ballad drifts across the city and a 170 BPM punk song tears.
     *
     * `seconds`, if given, overrides all that: acceleration and cruise are scaled together
     * until the run takes exactly that long, whatever the distance. The start and end speeds
     * stay put, so the hand-offs either side are unchanged.
     */
    timeline(endS, { accel = 55, startSpeed = 15, endSpeed = 22, tempo = 120, seconds = null, speedAt = null } = {}) {
        const base = Math.max(70, Math.min(220, endS / 7));
        const n = Math.max(2, Math.ceil(endS / STEP_M) + 1);
        const ds = endS / (n - 1);
        const build = (cruise, acc) => {
            // Corners first: each one's speed limit, braked into and accelerated out of.
            const lim = new Float64Array(n);
            const brake = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const s = i * ds;
                const top = speedAt ? speedAt(s) : cruise;
                const lapse = top / REAL_CRUISE;
                const turn = Math.sqrt(REAL_LATERAL / Math.max(this.curvatureAt(s), 1e-9));
                lim[i] = Math.min(top, lapse * turn);
                brake[i] = REAL_BRAKE * lapse * lapse;
            }
            for (let i = 1; i < n; i++) lim[i] = Math.min(lim[i], Math.sqrt(lim[i - 1] ** 2 + 2 * brake[i] * ds));
            for (let i = n - 2; i >= 0; i--) lim[i] = Math.min(lim[i], Math.sqrt(lim[i + 1] ** 2 + 2 * brake[i] * ds));
            // Then pulling away from the start and braking for the end.
            const speed = (i) => Math.max(1, Math.min(lim[i],
                Math.sqrt(startSpeed * startSpeed + 2 * acc * i * ds),
                Math.sqrt(endSpeed * endSpeed + 2 * acc * Math.max(0, endS - i * ds))));
            const times = new Float64Array(n);
            for (let i = 1; i < n; i++) times[i] = times[i - 1] + (2 * ds) / (speed(i - 1) + speed(i));
            return times;
        };

        let times;
        if (speedAt) {
            times = build(0, accel);
        } else if (seconds) {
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
        const out = {
            x: lerp(this.x[i], this.x[i + 1], t),
            y: lerp(this.y[i], this.y[i + 1], t),
            ground: lerp(this.ground[i], this.ground[i + 1], t),
        };
        if (this.z) {
            out.z = lerp(this.z[i], this.z[i + 1], t);
            out.riding = lerp(this.riding[i], this.riding[i + 1], t);
        }
        return out;
    }

    /** Camera pose at distance s along the path. */
    poseAt(s) {
        s = Math.max(0, Math.min(this.length, s));
        if (this.z) return this.ridePose(s);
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

    /** On a road: eyes on the deck well ahead, easing to the street run's look on the ground. */
    ridePose(s) {
        const here = this.sample(s);
        const ahead = this.sample(s + lerp(LOOK_NEAR_M, ROAD_LOOK_M, here.riding));
        const drop = lerp(LOW_M, this.eye, ahead.riding);
        const look = lookAt([here.x, here.y, here.z], [ahead.x, ahead.y, ahead.z - drop]);
        if (look.run < 1e-3) look.heading = this.lastHeading ?? 0;
        this.lastHeading = look.heading;
        return { x: here.x, y: here.y, z: here.z, heading: look.heading, tilt: look.tilt, agl: here.z - here.ground };
    }

    /** Curvature of the path at distance s, radians per metre. */
    curvatureAt(s) {
        const f = Math.max(0, Math.min(this.n - 1, s / STEP_M));
        const i = Math.min(this.n - 2, Math.floor(f));
        return lerp(this.kappa[i], this.kappa[i + 1], f - i);
    }

    /** Unit direction of travel at distance s, from the smoothed path. */
    directionAt(s) {
        const a = this.sample(s - STEP_M);
        const b = this.sample(s + STEP_M);
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        return [(b.x - a.x) / len, (b.y - a.y) / len];
    }
}
