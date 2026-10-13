/**
 * Arrival — what the camera does at the destination, as pure geometry.
 *
 *   1. Coast in along the street, overshoot the stopping point and settle back onto it
 *      (a damped spring, so speed carries through from the flight without a jolt), turning
 *      to face the venue's marquee across the street.
 *   2. Hold on the marquee.
 *   3. Sink to street level, then lift straight up like a rocket, still facing the marquee.
 *      Only once clear of 200ft does it start turning north-up and looking down, arriving
 *      at 2000ft straight over the venue.
 *
 * Which side of the venue is its front is not in any data we have. The route does know which
 * street the venue is reached from: the router snaps the destination to the nearest road,
 * so the marquee goes on the footprint's face towards that road.
 */
import { HIGH_M, FT, easeInOut, lerpHeading, lookAt } from './flight-path.js';

export const BOARD_W = 11;          // marquee board, metres
export const BOARD_H = 5.4;
const BOARD_BASE = 4.2;             // height of its lower edge above the pavement
const EYE_HEIGHT = 4.5;             // camera height when parked in front of it
const VFOV_DEG = 55;
const CROUCH_M = 0.4;               // how low it sinks before lift-off
const CLEAR_M = 200 * FT;           // no looking down before this
const SINK = 0.16;                  // share of the lift spent sinking
const SIDEWALK_M = 2.4;             // sidewalk centre, out from the building line
const STREET_FALLBACK_M = 9;        // facade to road centre when the route cannot tell us

const clamp01 = (t) => Math.max(0, Math.min(1, t));
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Position under a damped spring released at x0 with velocity v0, after t seconds.
 * zeta < 1 overshoots and rings down; zeta >= 1 settles without overshooting.
 */
export function spring(x0, v0, target, t, omega, zeta) {
    const a = x0 - target;
    if (zeta >= 1) return target + (a + (v0 + omega * a) * t) * Math.exp(-omega * t);
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const b = (v0 + zeta * omega * a) / wd;
    return target + Math.exp(-zeta * omega * t) * (a * Math.cos(wd * t) + b * Math.sin(wd * t));
}

/**
 * Where the marquee hangs and where the camera parks.
 *
 * @param {[x, y]} venue      venue point, local metres
 * @param {[x, y]} roadEnd    where the route ends (the road the venue is reached from)
 * @param {[dx, dy]} travel   unit direction of travel at the end of the route
 * @param {Cityscape} city
 * @param {number} aspect     viewport width / height
 */
export function planArrival({ venue, roadEnd, travel, city, aspect }) {
    const [vx, vy] = venue;

    // Outward normal of the facade: from the venue towards its street. When the venue point
    // already sits on the road, assume it is on the right, where you would pull up.
    let nx = roadEnd[0] - vx;
    let ny = roadEnd[1] - vy;
    let len = Math.hypot(nx, ny);
    if (len < 4) {
        nx = -travel[1];
        ny = travel[0];
        len = 1;
    }
    nx /= len;
    ny /= len;

    // Walk out from the venue point to the edge of its footprint.
    let fx = vx, fy = vy;
    const ring = city.buildingAt(vx, vy);
    if (ring) {
        const t = rayExit(vx, vy, nx, ny, ring);
        if (t != null && t < 60) { fx = vx + nx * t; fy = vy + ny * t; }
    }
    const ground = city.heightAt(fx, fy);

    // Both sidewalks run along the facade: one at its foot, one mirrored across the road.
    const toRoad = (roadEnd[0] - fx) * nx + (roadEnd[1] - fy) * ny;
    const road = toRoad > 5 ? toRoad : STREET_FALLBACK_M;
    const street = {
        along: [-ny, nx],
        near: [fx + nx * SIDEWALK_M, fy + ny * SIDEWALK_M],
        far: [fx + nx * (2 * road - SIDEWALK_M), fy + ny * (2 * road - SIDEWALK_M)],
        facade: [fx, fy],
    };

    const marquee = {
        x: fx + nx * 0.8,
        y: fy + ny * 0.8,
        z: ground + BOARD_BASE + BOARD_H / 2,
        normal: [nx, ny],
    };

    // Stand off far enough that the board fills most of the frame on any screen shape.
    const vfov = (VFOV_DEG * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
    const byWidth = BOARD_W / 2 / Math.tan((0.72 * hfov) / 2);
    const byHeight = BOARD_H / 2 / Math.tan((0.42 * vfov) / 2);
    const standoff = Math.max(16, Math.min(60, Math.max(byWidth, byHeight)));
    const sx = marquee.x + nx * standoff;
    const sy = marquee.y + ny * standoff;
    const stop = { x: sx, y: sy, z: city.heightAt(sx, sy) + EYE_HEIGHT };
    const look = lookAt([stop.x, stop.y, stop.z], [marquee.x, marquee.y, marquee.z]);

    return {
        marquee,
        stop: { ...stop, heading: look.heading, tilt: look.tilt },
        street,
        venueGround: city.heightAt(vx, vy),
        venue: { x: vx, y: vy },
    };
}

/** Distance along a ray from inside a ring to where it leaves it. */
function rayExit(ox, oy, dx, dy, ring) {
    let best = null;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const ex = ring[i][0] - ax;
        const ey = ring[i][1] - ay;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((ax - ox) * ey - (ay - oy) * ex) / den;
        const u = ((ax - ox) * dy - (ay - oy) * dx) / den;
        if (t > 0 && u >= 0 && u <= 1 && (best == null || t < best)) best = t;
    }
    return best;
}

/**
 * The coast-in: springs from the flight's last state onto the parking spot. Lateral motion
 * rings (the overshoot); height settles without dipping below the target, so the camera
 * never noses into the pavement.
 *
 * @param {{x, y, z}} from      pose where the flight handed over
 * @param {[vx, vy]} velocity   ground velocity at hand-over, m/s
 * @param {{x, y, z}} lookFrom  where the camera was looking at hand-over
 */
export function coastPose(plan, from, velocity, lookFrom, t) {
    const { stop, marquee } = plan;
    const x = spring(from.x, velocity[0], stop.x, t, 1.9, 0.42);
    const y = spring(from.y, velocity[1], stop.y, t, 1.9, 0.42);
    const z = spring(from.z, 0, stop.z, t, 1.6, 1);
    // Eyes swing from the road ahead onto the marquee in the first couple of seconds.
    const w = easeInOut(clamp01(t / 1.8));
    const target = [
        lerp(lookFrom.x, marquee.x, w),
        lerp(lookFrom.y, marquee.y, w),
        lerp(lookFrom.z, marquee.z, w),
    ];
    const look = lookAt([x, y, z], target);
    return { x, y, z, heading: look.heading, tilt: look.tilt, agl: z - (stop.z - EYE_HEIGHT) };
}

/**
 * Lift-off, 0 <= t <= 1: sink to the pavement, then rocket straight up. Turning and tilting
 * are keyed to altitude, not time, so nothing turns until the camera is clear of 200ft.
 */
export function liftPose(plan, from, t) {
    const { venue, venueGround } = plan;
    const ground0 = from.z - from.agl;
    let z;
    if (t < SINK) {
        z = lerp(from.z, ground0 + CROUCH_M, easeInOut(t / SINK));
    } else {
        // Heavy off the ground, accelerating, easing into the top.
        const u = (t - SINK) / (1 - SINK);
        const rise = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        z = lerp(ground0 + CROUCH_M, venueGround + HIGH_M, rise);
    }
    const above = z - ground0;
    const turn = easeInOut(clamp01((above - CLEAR_M) / (HIGH_M * 0.85 - CLEAR_M)));
    const x = lerp(from.x, venue.x, turn);
    const y = lerp(from.y, venue.y, turn);
    const groundAt = lerp(ground0, venueGround, turn);
    // From the parked gaze (a touch upward, at the board) to level by 200ft, so the marquee
    // drops away below like a lift going up; only then down towards the map.
    const level = lerp(from.tilt, Math.PI / 2, easeInOut(clamp01(above / CLEAR_M)));
    return {
        x, y, z,
        heading: lerpHeading(from.heading, 0, turn),
        tilt: lerp(level, 0, turn),
        agl: z - groundAt,
    };
}
