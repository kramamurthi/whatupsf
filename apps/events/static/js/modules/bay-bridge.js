/**
 * Bay Bridge — the first play's way into San Francisco, and the bridge it drives over.
 *
 * The first play of a visit starts on the new East Span, westbound, just short of Yerba Buena
 * Island. It passes the self-anchored suspension tower, goes through the island's tunnel on
 * the upper deck, and comes out over the West Span with the city ahead. From the end of the
 * bridge on, it is an ordinary flight to the venue (flyover.js).
 *
 * Like landmarks.js, the structure is built from real positions (OpenStreetMap: the deck
 * centrelines, the SAS tower, West Span towers W2–W6 and anchorages W1, W4, W7) plus published
 * dimensions, and comes out in the same line format: `position` z is metres above `base`,
 * which here is always 0, sea level. It is drawn in the West Span's silver, not International
 * Orange.
 *
 * Nobody publishes a deck profile, so deck heights are estimates from clearances. They are
 * what keeps the drive, the traffic and the route line on the road instead of in the bay.
 */
import { toLocal } from './cityscape.js';

export const BRIDGE_SILVER = 0xc4ccd4;

// Westbound centreline, Oakland to the I-80 ramp past the SF anchorage: the East Span, the
// Yerba Buena transition, the tunnel, and the West Span's upper deck. OSM, simplified to 1m.
const WESTBOUND = [
    [37.822189, -122.327757], [37.822075, -122.329161], [37.821948, -122.330473], [37.821801, -122.331781],
    [37.821635, -122.33308], [37.819194, -122.349796], [37.819066, -122.350605], [37.818968, -122.351083],
    [37.818816, -122.351717], [37.818639, -122.352337], [37.818436, -122.352947], [37.818205, -122.353542],
    [37.81795, -122.354123], [37.817674, -122.354682], [37.817375, -122.355225], [37.814388, -122.360446],
    [37.814138, -122.360846], [37.813815, -122.361317], [37.81334, -122.361897], [37.812851, -122.362415],
    [37.81151, -122.363652], [37.810474, -122.364722], [37.786203, -122.390731], [37.785831, -122.391231],
    [37.785473, -122.39183], [37.785033, -122.392672], [37.784691, -122.393302], [37.784308, -122.393895],
    [37.783173, -122.395361],
];
// Eastbound East Span deck, Yerba Buena Island to Oakland.
const EASTBOUND = [
    [37.811311, -122.363778], [37.812074, -122.362978], [37.812396, -122.362609], [37.812763, -122.362153],
    [37.813371, -122.361316], [37.813932, -122.360432], [37.81715, -122.354804], [37.817444, -122.354254],
    [37.817648, -122.353832], [37.817964, -122.353088], [37.818182, -122.352486], [37.818373, -122.351874],
    [37.81861, -122.350932], [37.818781, -122.34999], [37.821178, -122.333602], [37.82136, -122.332283],
    [37.821561, -122.330629], [37.821722, -122.329012], [37.821831, -122.327715],
];

const SAS_TOWER = [37.815265, -122.358506];
const SAS_TOP = 160;
const SAS_SPANS = [385, 180];             // tower to pier E1 (west), and to pier E2 (east)
const TUNNEL = [[37.810156, -122.365072], [37.808983, -122.366323]];   // east, west portal
const W = {
    1: [37.786379, -122.390512],          // SF anchorage, Rincon Hill
    2: [37.790753, -122.385823],
    3: [37.795588, -122.380648],
    4: [37.79819, -122.37786],            // centre anchorage
    5: [37.800787, -122.37508],
    6: [37.805622, -122.3699],
    7: [37.808182, -122.367156],          // Yerba Buena anchorage
};
const WS_TOWER_TOP = 160;
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

// Upper (westbound) deck height above the bay, at points along it; linear in between.
const PROFILE = [
    [WESTBOUND[0], 30],
    [[37.819194, -122.349796], 44],
    [SAS_TOWER, 50],
    [[37.813775, -122.360198], 56],       // pier E1, on the island
    [TUNNEL[0], 68],
    [TUNNEL[1], 69],
    [W[7], 69], [mid(W[6], W[7]), 70], [W[6], 70], [mid(W[5], W[6]), 75], [W[5], 70],
    [W[4], 68], [W[3], 70], [mid(W[2], W[3]), 75], [W[2], 70], [W[1], 58],
    [[37.785473, -122.39183], 42],
    [WESTBOUND[WESTBOUND.length - 1], 27],
];

const DECK_HALF = 12.5;       // East Span decks, each
const GIRDER = 5;             // East Span box girder depth
const SKYWAY_PIER_M = 160;
const TRUSS_HALF = 11;        // West Span stiffening truss
const TRUSS_DEPTH = 11;       // both decks sit inside it
const PANEL = 15.24;
const CABLE_HALF = 12.5;
const TUNNEL_HALF = 9;        // 58ft wide, 76ft high, upper deck about halfway up
const TUNNEL_FLOOR = -12;
const TUNNEL_SPRING = 2;
const TUNNEL_CROWN = 11;
const UPWARD = 0.35;
const LOWER_DECK = 9;         // eastbound runs this far under the westbound, tunnel and West Span
const LANE_M = 4.4;           // an oncoming vehicle's lane, right of the eastbound centreline

// --- the drive ---------------------------------------------------------------------------
const START_BEFORE_TOWER_M = 500;
const EYE_ABOVE_DECK = 4;
const DECK_CATCH_M = 25;      // how far off the centreline still counts as on the deck
const DRIVE_HAZE = 1000;      // fog behaves as if this high: the skyline is 3–4km off
const CRUISE = 380;           // m/s over the open West Span
const CITY_RUN_S = 9;         // roughly how long the streets take, after the bridge

/** A polyline in local metres with arc length, projection and lookup. */
class Line {
    constructor(latlngs) {
        this.latlngs = latlngs;
        this.pts = latlngs.map(([a, b]) => toLocal(a, b));
        this.cum = [0];
        for (let i = 1; i < this.pts.length; i++) {
            const [ax, ay] = this.pts[i - 1];
            const [bx, by] = this.pts[i];
            this.cum.push(this.cum[i - 1] + Math.hypot(bx - ax, by - ay));
        }
        this.length = this.cum[this.cum.length - 1];
    }

    /** Nearest point: distance along, and signed distance off (positive to the left). */
    project(x, y) {
        let best = { s: 0, d: Infinity, abs: Infinity };
        for (let i = 1; i < this.pts.length; i++) {
            const [ax, ay] = this.pts[i - 1];
            const [bx, by] = this.pts[i];
            const dx = bx - ax, dy = by - ay;
            const len = this.cum[i] - this.cum[i - 1];
            if (len < 1e-9) continue;
            const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (len * len)));
            const px = ax + dx * t, py = ay + dy * t;
            const abs = Math.hypot(x - px, y - py);
            if (abs < best.abs) {
                const side = dx * (y - ay) - dy * (x - ax) >= 0 ? 1 : -1;
                best = { s: this.cum[i - 1] + len * t, d: side * abs, abs };
            }
        }
        return best;
    }

    index(s) {
        let i = 1;
        while (i < this.cum.length - 1 && this.cum[i] < s) i++;
        return i;
    }

    at(s) {
        const i = this.index(s);
        const [ax, ay] = this.pts[i - 1];
        const [bx, by] = this.pts[i];
        const t = Math.max(0, Math.min(1, (s - this.cum[i - 1]) / (this.cum[i] - this.cum[i - 1] || 1)));
        return [ax + (bx - ax) * t, ay + (by - ay) * t];
    }

    latlngAt(s) {
        const i = this.index(s);
        const [a, b] = [this.latlngs[i - 1], this.latlngs[i]];
        const t = Math.max(0, Math.min(1, (s - this.cum[i - 1]) / (this.cum[i] - this.cum[i - 1] || 1)));
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }

    /** Unit direction of travel and its left-hand normal at s. */
    frame(s) {
        const i = this.index(s);
        const [ax, ay] = this.pts[i - 1];
        const [bx, by] = this.pts[i];
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const u = [(bx - ax) / len, (by - ay) / len];
        return { u, n: [-u[1], u[0]] };
    }

    /** A point `off` metres to the left of the line at s, at height z. */
    offset(s, off, z) {
        const [x, y] = this.at(s);
        const { n } = this.frame(s);
        return [x + n[0] * off, y + n[1] * off, z];
    }
}

let cached = null;
function geometry() {
    if (cached) return cached;
    const wb = new Line(WESTBOUND);
    const eb = new Line(EASTBOUND);
    const sOn = (ll) => wb.project(...toLocal(...ll)).s;
    const profile = PROFILE.map(([ll, z]) => [sOn(ll), z]).sort((a, b) => a[0] - b[0]);
    const deck = (s) => {
        if (s <= profile[0][0]) return profile[0][1];
        for (let i = 1; i < profile.length; i++) {
            const [s1, z1] = profile[i];
            if (s <= s1) {
                const [s0, z0] = profile[i - 1];
                return z0 + ((z1 - z0) * (s - s0)) / (s1 - s0 || 1);
            }
        }
        return profile[profile.length - 1][1];
    };
    cached = {
        wb, eb, deck,
        tower: sOn(SAS_TOWER),
        tunnel: TUNNEL.map(sOn),
        w: Object.fromEntries(Object.entries(W).map(([k, ll]) => [k, sOn(ll)])),
        // The eastbound deck runs alongside, at the same height as the westbound one abreast of it.
        ebDeck: (s) => deck(wb.project(...eb.at(s)).s),
    };
    return cached;
}

/**
 * The first play's drive, from the East Span to the end of the bridge.
 *
 * @returns {{
 *   points: Array<[lat, lng]>, end: {lat, lng}, endHeading: number,
 *   deckAt: Function, eye: number, haze: number,
 *   marks: {tower, tunnel, reveal, end}, speeds: Function
 * }}
 *   points    the westbound deck, start to finish; the route to the venue carries on from `end`
 *   endHeading compass degrees at the end, so routing starts on the right carriageway
 *   deckAt    (x, y) => road height in metres where (x, y) is on the westbound deck, else null
 *   oncomingAt (x, y) => [x, y, z] for traffic heading the other way, which is never on the
 *             upper deck: alongside on the East Span's eastbound deck, then underneath on the
 *             lower deck through the tunnel and over the West Span; null off the bridge
 *   marks     distances along the drive: passing the tower, into the tunnel, out of it (the
 *             reveal), and the end of the bridge
 *   speeds    (endS) => (s => m/s): unhurried past the tower and through the tunnel, slowest
 *             as the city comes into view, then fast across the West Span
 */
export function bayBridgeDrive() {
    const g = geometry();
    const s0 = g.tower - START_BEFORE_TOWER_M;
    const startLL = g.wb.latlngAt(s0);
    const points = [startLL, ...WESTBOUND.filter((_, i) => g.wb.cum[i] > s0)];
    const last = WESTBOUND[WESTBOUND.length - 1];
    const { u } = g.wb.frame(g.wb.length);
    const marks = {
        tower: g.tower - s0,
        tunnel: g.tunnel[0] - s0,
        reveal: g.tunnel[1] - s0,
        end: g.wb.length - s0,
    };
    return {
        points,
        end: { lat: last[0], lng: last[1] },
        endHeading: ((Math.atan2(u[0], u[1]) * 180) / Math.PI + 360) % 360,
        eye: EYE_ABOVE_DECK,
        haze: DRIVE_HAZE,
        marks,
        deckAt(x, y) {
            const p = g.wb.project(x, y);
            if (Math.abs(p.d) > DECK_CATCH_M || p.s <= 0 || p.s >= g.wb.length) return null;
            return g.deck(p.s);
        },
        oncomingAt(x, y) {
            const p = g.wb.project(x, y);
            if (Math.abs(p.d) > DECK_CATCH_M || p.s <= 0 || p.s >= g.wb.length) return null;
            // Alongside where the two East Span decks are apart; where they close up towards
            // the island, eastbound is already on the lower level, under the westbound.
            if (p.s < g.tunnel[0]) {
                const q = g.eb.project(...g.wb.at(p.s));
                const abreast = q.s > 1 && q.s < g.eb.length - 1;   // not just its nearest end
                if (abreast && q.abs >= 2 * DECK_HALF) return g.eb.offset(q.s, -LANE_M, g.ebDeck(q.s));
            }
            return [x, y, g.deck(p.s) - LOWER_DECK];
        },
        speeds(endS) {
            const city = Math.max(50, Math.min(700, (Math.max(0, endS - marks.end) / CITY_RUN_S) * 1.25));
            const knots = [
                [0, 135], [marks.tower, 125], [marks.tunnel - 150, 105], [marks.reveal, 80],
                [marks.reveal + 250, 80], [marks.reveal + 1000, CRUISE], [marks.end - 700, CRUISE],
                [marks.end, city],
            ];
            return (s) => {
                if (s >= knots[knots.length - 1][0]) return city;
                let i = 1;
                while (s > knots[i][0]) i++;
                const [a, va] = knots[i - 1];
                const [b, vb] = knots[i];
                const t = Math.max(0, Math.min(1, (s - a) / (b - a || 1)));
                return va + (vb - va) * t * t * (3 - 2 * t);
            };
        },
    };
}

// --- the structure -----------------------------------------------------------------------

/**
 * Silver line work for the whole bridge in view of the drive, in landmarks.js's format.
 * @param {Function} heightAt  (x, y) => ground metres, for the anchorages on land
 */
export function bayBridgeLines(heightAt) {
    const g = geometry();
    const pos = [];
    const normal = [];
    const seg = (a, b) => pos.push(...a, ...b);
    const build = (make) => {
        const from = pos.length;
        const outward = make();
        for (let i = from; i < pos.length; i += 3) {
            const [nx, ny] = outward(pos[i], pos[i + 1]);
            const len = Math.hypot(nx, ny, UPWARD);
            normal.push(nx / len, ny / len, UPWARD / len);
        }
    };
    // Out from a deck's centreline towards whichever side a vertex is on.
    const awayFrom = (line, half) => (x, y) => {
        const p = line.project(x, y);
        const { n } = line.frame(p.s);
        const k = Math.max(-1, Math.min(1, p.d / half));
        return [n[0] * k, n[1] * k];
    };

    build(() => {
        boxGirder(seg, g.wb, g.deck, 0, g.tunnel[0]);
        skywayPiers(seg, g.wb, g.deck, g.tower - SAS_SPANS[1], 0);
        return awayFrom(g.wb, DECK_HALF);
    });
    build(() => {
        const towerS = g.eb.project(...toLocal(...SAS_TOWER)).s;
        boxGirder(seg, g.eb, g.ebDeck, 0, g.eb.length);
        skywayPiers(seg, g.eb, g.ebDeck, towerS + SAS_SPANS[1], g.eb.length);
        return awayFrom(g.eb, DECK_HALF);
    });
    build(() => sasTower(seg, g));
    build(() => {
        tunnel(seg, g);
        westSpan(seg, g, heightAt);
        return awayFrom(g.wb, TRUSS_HALF);
    });
    return {
        position: Float32Array.from(pos),
        base: new Float32Array(pos.length / 3),
        normal: Float32Array.from(normal),
    };
}

/** An East Span deck: top edges, girder bottom, and a rib every 40m. */
function boxGirder(seg, line, deck, from, to) {
    const step = 20;
    let prev = null;
    for (let s = from, k = 0; s <= to + 1e-6; s += step, k++) {
        const z = deck(s);
        const ring = [
            line.offset(s, -DECK_HALF, z), line.offset(s, DECK_HALF, z),
            line.offset(s, DECK_HALF - 3, z - GIRDER), line.offset(s, -DECK_HALF + 3, z - GIRDER),
        ];
        if (prev) for (let i = 0; i < 4; i++) seg(prev[i], ring[i]);
        if (k % 2 === 0) for (let i = 0; i < 4; i++) seg(ring[i], ring[(i + 1) % 4]);
        prev = ring;
    }
}

/** Skyway piers every 160m between two distances along a deck, whichever order they come in. */
function skywayPiers(seg, line, deck, a, b) {
    const dir = b > a ? 1 : -1;
    for (let s = a + dir * SKYWAY_PIER_M; dir > 0 ? s < b : s > b; s += dir * SKYWAY_PIER_M) {
        const top = deck(s) - GIRDER;
        for (const off of [-6, 6]) seg(line.offset(s, off, 0), line.offset(s, off, top));
        seg(line.offset(s, -8, top), line.offset(s, 8, top));
        seg(line.offset(s, -6, top * 0.45), line.offset(s, 6, top * 0.45));
    }
}

/** The single SAS tower between the decks, and its cable dropping to both ends of each deck. */
function sasTower(seg, g) {
    const [cx, cy] = toLocal(...SAS_TOWER);
    const { u, n } = g.wb.frame(g.tower);
    const at = (a, c, z) => [cx + u[0] * a + n[0] * c, cy + u[1] * a + n[1] * c, z];
    // Four legs, 10m square at the base narrowing to 6m, joined by shear links.
    const half = (z) => 5 - 2 * (z / SAS_TOP);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const ring = (z) => corners.map(([a, c]) => at(a * half(z), c * half(z), z));
    for (let k = 0; k < 4; k++) seg(ring(0)[k], ring(SAS_TOP)[k]);
    for (let z = 0; z <= SAS_TOP; z += 20) {
        const r = ring(z);
        for (let k = 0; k < 4; k++) seg(r[k], r[(k + 1) % 4]);
    }

    // Each deck's cable plane runs along its edge nearest the tower, from the saddle down to
    // the deck at pier E1 (west) and pier E2 (east), with suspenders every panel.
    for (const [line, deck, westward] of [[g.wb, g.deck, 1], [g.eb, g.ebDeck, -1]]) {
        const p = line.project(cx, cy);
        const inner = Math.sign(p.d) * DECK_HALF;
        const saddle = at(0, Math.sign(p.d) * 2, SAS_TOP - 4);
        for (const [side, span] of [[westward, SAS_SPANS[0]], [-westward, SAS_SPANS[1]]]) {
            let prev = saddle;
            for (let d = PANEL; d <= span + 1e-6; d += PANEL) {
                const s = p.s + side * d;
                const z0 = deck(s);
                const f = 1 - d / span;
                const z = z0 + (SAS_TOP - 4 - z0) * f * f;
                const pt = line.offset(s, inner, z);
                seg(prev, pt);
                if (z - z0 > 2) seg(pt, line.offset(s, inner, z0));
                prev = pt;
            }
        }
    }
    return (x, y) => {
        const dx = x - cx, dy = y - cy;
        const r = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, r / 8);
        return [(dx / r) * k, (dy / r) * k];
    };
}

/** Yerba Buena tunnel: a portal at each end and ribs inside, the upper deck halfway up. */
function tunnel(seg, g) {
    const [a, b] = g.tunnel;
    const arch = [];
    for (let k = 0; k <= 12; k++) {
        const t = Math.PI * (k / 12);
        arch.push([-Math.cos(t) * TUNNEL_HALF, TUNNEL_SPRING + Math.sin(t) * (TUNNEL_CROWN - TUNNEL_SPRING)]);
    }
    const profile = [[-TUNNEL_HALF, TUNNEL_FLOOR], ...arch, [TUNNEL_HALF, TUNNEL_FLOOR]];
    const rib = (s) => {
        const z = g.deck(s);
        const pts = profile.map(([c, dz]) => g.wb.offset(s, c, z + dz));
        for (let i = 1; i < pts.length; i++) seg(pts[i - 1], pts[i]);
        return pts;
    };
    let prev = null;
    const n = Math.max(2, Math.round((b - a) / 15));
    for (let k = 0; k <= n; k++) {
        const ring = rib(a + ((b - a) * k) / n);
        // Springlines and crown run the length of the bore.
        if (prev) for (const i of [1, 7, 13]) seg(prev[i], ring[i]);
        prev = ring;
    }
    // Portal faces, a little proud of the bore.
    for (const s of [a, b]) {
        const z = g.deck(s);
        const face = [[-15, TUNNEL_FLOOR], [-15, TUNNEL_CROWN + 5], [15, TUNNEL_CROWN + 5], [15, TUNNEL_FLOOR]]
            .map(([c, dz]) => g.wb.offset(s, c, z + dz));
        for (let i = 1; i < face.length; i++) seg(face[i - 1], face[i]);
    }
}

/** The West Span: two suspension bridges end to end, meeting at the centre anchorage. */
function westSpan(seg, g, heightAt) {
    const { wb, deck, w } = g;
    // Along the span, s runs from Yerba Buena (W7) to San Francisco (W1).
    const from = w[7];
    const to = w[1];

    // Double-deck stiffening truss.
    let prev = null;
    for (let s = from, k = 0; s <= to + 1e-6; s += PANEL, k++) {
        const z = deck(s) + 1;
        const cut = [-1, 1].map((side) => ({
            top: wb.offset(s, side * TRUSS_HALF, z),
            bot: wb.offset(s, side * TRUSS_HALF, z - TRUSS_DEPTH),
        }));
        for (let i = 0; i < 2; i++) {
            const c = cut[i];
            seg(c.top, c.bot);
            if (prev) {
                const p = prev[i];
                seg(p.top, c.top);
                seg(p.bot, c.bot);
                seg(k % 2 ? p.top : p.bot, k % 2 ? c.bot : c.top);
            }
        }
        if (k % 4 === 0) seg(cut[0].bot, cut[1].bot);
        prev = cut;
    }

    // Towers W2, W3, W5, W6: two legs outside the truss, struts, X-bracing above the deck.
    for (const k of [2, 3, 5, 6]) {
        const s = w[k];
        const zd = deck(s);
        const struts = [20, zd - TRUSS_DEPTH - 2, zd + 18, zd + 45, zd + 70, WS_TOWER_TOP - 2];
        const leg = (side, z) => {
            const c = side * (CABLE_HALF + 1.5);
            const d = 3 - 1.2 * (z / WS_TOWER_TOP);
            return [wb.offset(s - d, c - 1.5, z), wb.offset(s + d, c - 1.5, z), wb.offset(s + d, c + 1.5, z), wb.offset(s - d, c + 1.5, z)];
        };
        for (const side of [-1, 1]) {
            for (let i = 0; i < 4; i++) seg(leg(side, 0)[i], leg(side, WS_TOWER_TOP)[i]);
            for (const z of [0, ...struts]) {
                const r = leg(side, z);
                for (let i = 0; i < 4; i++) seg(r[i], r[(i + 1) % 4]);
            }
        }
        const inner = CABLE_HALF;
        for (const z of struts) seg(wb.offset(s, -inner, z), wb.offset(s, inner, z));
        for (let i = 2; i < struts.length - 1; i++) {
            seg(wb.offset(s, -inner, struts[i]), wb.offset(s, inner, struts[i + 1]));
            seg(wb.offset(s, inner, struts[i]), wb.offset(s, -inner, struts[i + 1]));
        }
    }

    // Main cables over W7 → W6 → W5 → W4 → W3 → W2 → W1, both sides.
    const anchorTop = (s) => deck(s) + 6;
    const supports = [
        [w[7], anchorTop(w[7])], [w[6], WS_TOWER_TOP - 2], [w[5], WS_TOWER_TOP - 2],
        [w[4], deck(w[4]) + 20], [w[3], WS_TOWER_TOP - 2], [w[2], WS_TOWER_TOP - 2], [w[1], anchorTop(w[1])],
    ];
    const cable = (s) => {
        for (let i = 1; i < supports.length; i++) {
            const [s0, z0] = supports[i - 1];
            const [s1, z1] = supports[i];
            if (s > s1) continue;
            const t = (s - s0) / (s1 - s0);
            // Main spans (between two towers) hang to just above the deck at midspan; side
            // spans run nearly straight down to their anchorages.
            if (i === 2 || i === 5) {
                const low = deck((s0 + s1) / 2) + 4;
                return low + (z0 - low) * (2 * t - 1) * (2 * t - 1);
            }
            return z0 + (z1 - z0) * t - 14 * t * (1 - t);
        }
        return supports[supports.length - 1][1];
    };
    for (const side of [-1, 1]) {
        const c = side * CABLE_HALF;
        let last = null;
        for (let s = from; s <= to + 1e-6; s += 8) {
            const pt = wb.offset(s, c, cable(s));
            if (last) seg(last, pt);
            last = pt;
        }
        for (let s = from + PANEL; s < to; s += PANEL) {
            const z = cable(s);
            const zd = deck(s) + 1;
            if (z - zd > 3) seg(wb.offset(s, c, z), wb.offset(s, c, zd));
        }
    }

    // Anchorages: the centre one in the bay, and one on land at each end.
    const block = (s, along, across, z0, z1) => {
        const r = (z) => [[-along, -across], [along, -across], [along, across], [-along, across]]
            .map(([a, c]) => wb.offset(s + a, c, z));
        const lo = r(z0);
        const hi = r(z1);
        for (let i = 0; i < 4; i++) {
            seg(lo[i], lo[(i + 1) % 4]);
            seg(hi[i], hi[(i + 1) % 4]);
            seg(lo[i], hi[i]);
        }
        const waist = r((z0 + z1) / 2);
        for (let i = 0; i < 4; i++) seg(waist[i], waist[(i + 1) % 4]);
    };
    // The centre anchorage stops under the roadway; the cables cross it on saddle posts.
    const zc = deck(w[4]);
    block(w[4], 30, 20, 0, zc - TRUSS_DEPTH);
    for (const side of [-1, 1]) {
        const c = side * CABLE_HALF;
        for (const a of [-8, 8]) seg(wb.offset(w[4] + a, c, zc + 1), wb.offset(w[4], c, zc + 20));
    }
    for (const k of [1, 7]) {
        const [x, y] = wb.at(w[k]);
        block(w[k], 15, 15, heightAt(x, y), anchorTop(w[k]));
    }
}
