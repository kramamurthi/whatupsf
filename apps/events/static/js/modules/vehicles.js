/**
 * Vehicles — San Francisco traffic on the flyover's route, both directions.
 *
 * Solid, flat-shaded low-poly models in real livery: the only filled objects in a wireframe
 * city, so they read instantly. The mix, per ten vehicles:
 *
 *   1  SFPD black-and-white, red/blue light bar strobing
 *   1  SFMTA articulated bus (New Flyer 60'), bending at the bellows on corners
 *   3  Waymo Jaguar, roof sensor head spinning
 *   5  Japanese fastbacks: Supra Mk IV, 300ZX Z32, Integra Type R
 *
 * Model frame: +y forward, +x right, +z up, origin on the ground at the vehicle's centre.
 * Geometry and materials are shared per Three.js instance, so a few dozen vehicles cost a
 * few hundred small draw calls and nothing is allocated per frame.
 */

const LANE_OFFSET_M = 4.4;          // lane centre from the route's centreline
const SPACING_M = [120, 280];        // gap between vehicles, per direction
const SPEED_MS = [11, 17];           // 25–38 mph
const BUS_SPEED_MS = [8, 11];
const MAX_PER_DIRECTION = 24;
// Turns: every vehicle slows to what the corner allows, braking before it and pulling away
// after. Speeds above are for the straight; a right angle comes down to about 5 m/s and a
// U-turn to under 4.
const PACE_STEP_M = 2;
const TURN_WINDOW_M = 12;           // the bend is measured over this much road either side
const REF_SPEED = 14;
const LATERAL = 2.5;                // m/s²
const BRAKE = 2.5;                  // m/s²
// Arcade proportions: true-size cars are specks from 100ft.
const SCALE = 1.4;

const MIX = [
    ['sfpd', 1],
    ['bus', 1],
    ['waymo', 3],
    ['supra', 5 / 3],
    ['z32', 5 / 3],
    ['integra', 5 / 3],
];

// Bus sections, metres before scaling: front body, bellows, rear body.
const BUS_FRONT = 10.6;
const BUS_JOINT = 1.1;
const BUS_REAR = 7.6;

export class Traffic {
    /**
     * @param THREE  the Three.js module
     * @param {Array<[x, y]>} route  source to destination, local metres
     * @param {Function} heightAt    (x, y) => ground metres
     * @param {Function} [oncomingAt]  (x, y) => [x, y, z] or null: where an oncoming vehicle
     *   whose lane is at (x, y) really is, for roads whose other direction runs somewhere
     *   else (the Bay Bridge's eastbound deck); null leaves it in the lane
     */
    constructor(THREE, route, heightAt, { oncomingAt = null } = {}) {
        this.THREE = THREE;
        this.heightAt = heightAt;
        this.oncomingAt = oncomingAt;
        this.kit = kit(THREE);
        this.group = new THREE.Group();

        // Arc-length table along the route.
        this.pts = route;
        this.cum = [0];
        for (let i = 1; i < route.length; i++) {
            this.cum.push(this.cum[i - 1] + Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]));
        }
        this.length = this.cum[this.cum.length - 1];
        this.buildPace();

        this.vehicles = [];
        const rand = mulberry32(Math.round(this.length * 1000));
        const total = MIX.reduce((sum, [, w]) => sum + w, 0);
        const pick = () => {
            let r = rand() * total;
            for (const [kind, w] of MIX) if ((r -= w) < 0) return kind;
            return MIX[MIX.length - 1][0];
        };
        // dir -1: oncoming, towards the route's start, in the lane on the flyover's left.
        // dir +1: same way as the flyover, on its right; it overtakes them.
        for (const dir of [-1, 1]) {
            let n = 0;
            for (let s = 30 + rand() * 90; s < this.length - 20 && n < MAX_PER_DIRECTION;
                s += SPACING_M[0] + rand() * (SPACING_M[1] - SPACING_M[0]), n++) {
                const kind = pick();
                const v = this.build(kind);
                const [lo, hi] = kind === 'bus' ? BUS_SPEED_MS : SPEED_MS;
                v.s0 = s;
                v.w0 = this.paceAt(s);
                v.dir = dir;
                v.speed = lo + rand() * (hi - lo);
                for (const part of v.parts) {
                    part.scale.setScalar(SCALE);
                    this.group.add(part);
                }
                this.vehicles.push(v);
            }
        }
    }

    /** Position everything for time t (seconds since the flight began). */
    update(t) {
        const k = this.kit;
        // Alternating red/blue, double-flash, like the real thing.
        const phase = (t * 6) % 2;
        const flash = (phase % 1) < 0.5;
        k.red.color.setHex(phase < 1 && flash ? 0xff1f2e : 0x3a0608);
        k.blue.color.setHex(phase >= 1 && flash ? 0x2f6bff : 0x060c33);

        for (const v of this.vehicles) {
            let w = (v.w0 + v.dir * v.speed * t) % this.paceLength;
            if (w < 0) w += this.paceLength;
            const s = this.distanceAt(w);
            this.put(v.parts[0], s, v.dir);
            if (v.sensor) v.sensor.rotation.z = t * 7;
            if (v.kind === 'bus') {
                // The rear section follows the road behind, so the bus bends round corners.
                const back = -v.dir * SCALE;
                this.put(v.parts[1], s + back * (BUS_FRONT / 2 + BUS_JOINT / 2), v.dir);
                this.put(v.parts[2], s + back * (BUS_FRONT / 2 + BUS_JOINT + BUS_REAR / 2), v.dir);
            }
        }
    }

    /** Stand a model at distance s along the route, in the lane for its direction. */
    put(obj, s, dir) {
        s = Math.max(0, Math.min(this.length, s));
        const [x, y, dx, dy] = this.at(s);
        // Travel direction is (dx, dy) * dir; the lane is to the right of that.
        const tx = dx * dir, ty = dy * dir;
        const ox = x + ty * LANE_OFFSET_M;
        const oy = y - tx * LANE_OFFSET_M;
        const moved = dir < 0 && this.oncomingAt ? this.oncomingAt(ox, oy) : null;
        if (moved) obj.position.set(...moved);
        else obj.position.set(ox, oy, this.heightAt(ox, oy));
        obj.rotation.z = Math.atan2(-tx, ty);
    }

    /**
     * The route as "straight-line time": paceAt(s) is how far a vehicle doing REF_SPEED on the
     * straight would have gone by the time it reaches s, slowing for the turns on the way. A
     * vehicle advancing steadily in pace advances along the road at the corner-limited speed.
     */
    buildPace() {
        const n = Math.max(2, Math.ceil(this.length / PACE_STEP_M) + 1);
        const ds = this.length / (n - 1);
        const v = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const s = i * ds;
            const a = this.point(Math.max(0, s - TURN_WINDOW_M));
            const p = this.point(s);
            const b = this.point(Math.min(this.length, s + TURN_WINDOW_M));
            const h1 = Math.atan2(p[0] - a[0], p[1] - a[1]);
            const h2 = Math.atan2(b[0] - p[0], b[1] - p[1]);
            let turn = Math.abs(h2 - h1);
            if (turn > Math.PI) turn = 2 * Math.PI - turn;
            const radius = (2 * TURN_WINDOW_M) / Math.max(turn, 1e-6);
            v[i] = Math.min(REF_SPEED, Math.sqrt(LATERAL * radius));
        }
        for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * BRAKE * ds));
        for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * BRAKE * ds));
        const pace = new Float64Array(n);
        for (let i = 1; i < n; i++) pace[i] = pace[i - 1] + (ds * REF_SPEED * 2) / (v[i - 1] + v[i]);
        this.pace = pace;
        this.paceStep = ds;
        this.paceLength = pace[n - 1] || 1;
    }

    paceAt(s) {
        const f = Math.max(0, Math.min(this.pace.length - 1, s / this.paceStep));
        const i = Math.min(this.pace.length - 2, Math.floor(f));
        return this.pace[i] + (this.pace[i + 1] - this.pace[i]) * (f - i);
    }

    distanceAt(w) {
        const pace = this.pace;
        let lo = 0, hi = pace.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (pace[mid] <= w) lo = mid; else hi = mid;
        }
        const span = pace[hi] - pace[lo] || 1;
        return (lo + (w - pace[lo]) / span) * this.paceStep;
    }

    /** Point and unit direction at distance s, direction averaged over a car length. */
    at(s) {
        const a = this.point(Math.max(0, s - 6));
        const b = this.point(Math.min(this.length, s + 6));
        const p = this.point(s);
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [p[0], p[1], (b[0] - a[0]) / len, (b[1] - a[1]) / len];
    }

    point(s) {
        let lo = 0, hi = this.cum.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (this.cum[mid] <= s) lo = mid; else hi = mid;
        }
        const seg = this.cum[hi] - this.cum[lo] || 1;
        const f = (s - this.cum[lo]) / seg;
        const [ax, ay] = this.pts[lo];
        const [bx, by] = this.pts[hi];
        return [ax + (bx - ax) * f, ay + (by - ay) * f];
    }

    // --- models -----------------------------------------------------------------

    build(kind) {
        if (kind === 'bus') return this.bus();
        const root = new this.THREE.Group();
        const add = this.adder(root);
        const v = { kind, parts: [root] };
        if (kind === 'sfpd') this.sfpd(add);
        else if (kind === 'waymo') v.sensor = this.waymo(add, root);
        else this.fastback(add, kind);
        this.beam(root);
        return v;
    }

    adder(parent) {
        return (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1, into = parent) => {
            const m = new this.THREE.Mesh(geo, mat);
            m.position.set(x, y, z);
            m.scale.set(sx, sy, sz);
            into.add(m);
            return m;
        };
    }

    sfpd(add) {
        const k = this.kit;
        // Black nose and tail, white doors: the San Francisco black-and-white.
        add(k.box, k.black, 0, 1.95, 0.72, 1.96, 1.1, 0.66);
        add(k.box, k.white, 0, 0.1, 0.72, 1.98, 2.6, 0.7);
        add(k.box, k.black, 0, -1.9, 0.72, 1.96, 1.2, 0.66);
        add(k.box, k.glass, 0, -0.2, 1.36, 1.72, 2.4, 0.62);
        add(k.box, k.white, 0, -0.3, 1.69, 1.7, 2.0, 0.06);
        // Light bar: red on the driver's side, blue on the passenger's.
        add(k.box, k.bar, 0, 0.15, 1.78, 1.5, 0.3, 0.1);
        add(k.box, k.red, -0.4, 0.15, 1.88, 0.66, 0.26, 0.16);
        add(k.box, k.blue, 0.4, 0.15, 1.88, 0.66, 0.26, 0.16);
        this.lightsAndWheels(add, 2.5, 1.55);
    }

    waymo(add, root) {
        const k = this.kit;
        add(k.box, k.pearl, 0, 0.1, 0.74, 1.98, 4.5, 0.72);
        add(k.box, k.glass, 0, -0.35, 1.32, 1.7, 2.5, 0.52);
        add(k.box, k.pearl, 0, -0.45, 1.6, 1.6, 2.0, 0.06);
        // The roof dome, and the spinning sensor head inside its top.
        add(k.cyl, k.pearl, 0, -0.2, 1.78, 0.62, 0.62, 0.32);
        const sensor = new this.THREE.Group();
        sensor.position.set(0, -0.2, 2.02);
        root.add(sensor);
        add(k.cyl, k.dark, 0, 0, 0, 0.5, 0.5, 0.18, sensor);
        add(k.box, k.teal, 0, 0.22, 0, 0.22, 0.08, 0.14, sensor);
        add(k.box, k.teal, 0, -0.22, 0, 0.22, 0.08, 0.14, sensor);
        // Fender sensors either side of the bonnet.
        add(k.cyl, k.dark, -1.02, 1.6, 1.0, 0.18, 0.18, 0.16);
        add(k.cyl, k.dark, 1.02, 1.6, 1.0, 0.18, 0.18, 0.16);
        this.lightsAndWheels(add, 2.35, 1.5);
        return sensor;
    }

    /** Low wedge body, fastback greenhouse; each model its own colour and details. */
    fastback(add, kind) {
        const k = this.kit;
        const spec = FASTBACKS[kind];
        add(k[`${kind}Body`], k[kind], 0, 0, 0);
        add(k[`${kind}Cabin`], k.glass, 0, 0, 0);
        if (spec.wing) {
            // Rear wing on two posts.
            add(k.box, k[kind], 0, -2.02, spec.wing, 1.7, 0.36, 0.06);
            add(k.box, k.dark, -0.62, -2.02, spec.wing - 0.12, 0.06, 0.2, 0.22);
            add(k.box, k.dark, 0.62, -2.02, spec.wing - 0.12, 0.06, 0.2, 0.22);
        }
        if (spec.ttop) {
            // The Z32's T-top: two dark glass panels either side of a body-colour bar.
            add(k.box, k.glass, -0.38, -0.15, spec.roof + 0.01, 0.52, 0.9, 0.03);
            add(k.box, k.glass, 0.38, -0.15, spec.roof + 0.01, 0.52, 0.9, 0.03);
        }
        this.lightsAndWheels(add, spec.nose, spec.axle, 0.62);
    }

    /** Two rigid sections and the bellows between them, each placed on the road separately. */
    bus() {
        const k = this.kit;
        const T = this.THREE;
        const front = new T.Group();
        const joint = new T.Group();
        const rear = new T.Group();
        const section = (root, length, isFront) => {
            const add = this.adder(root);
            add(k.box, k.busSilver, 0, 0, 1.75, 2.55, length, 2.7);
            add(k.box, k.busRed, 0, 0, 0.72, 2.57, length - 0.1, 0.6);
            add(k.box, k.glass, 0, 0, 2.05, 2.58, length - 0.6, 0.95);
            add(k.box, k.busSilver, 0, 0, 3.18, 2.2, length * 0.6, 0.22);
            for (const side of [-1, 1]) {
                const axle = isFront ? [length / 2 - 2.3, -length / 2 + 2.6] : [-length / 2 + 2.0];
                for (const a of axle) add(k.box, k.tyre, side * 1.18, a, 0.5, 0.32, 1.0, 1.0);
            }
            if (isFront) {
                // Windscreen, the glowing destination sign above it, headlights.
                add(k.box, k.glass, 0, length / 2 + 0.01, 1.95, 2.3, 0.04, 1.4);
                add(k.box, k.sign, 0, length / 2 + 0.02, 2.95, 1.9, 0.04, 0.3);
                for (const side of [-1, 1]) add(k.box, k.head, side * 0.95, length / 2 + 0.02, 0.85, 0.36, 0.04, 0.16);
                this.beam(root, length / 2 - 0.1);
            } else {
                for (const side of [-1, 1]) add(k.box, k.tail, side * 1.0, -length / 2 - 0.02, 0.95, 0.3, 0.04, 0.3);
            }
        };
        section(front, BUS_FRONT, true);
        section(rear, BUS_REAR, false);
        const bellows = this.adder(joint);
        for (let i = -2; i <= 2; i++) bellows(k.box, i % 2 ? k.dark : k.bar, 0, i * 0.2, 1.7, 2.35, 0.2, 2.6);
        return { kind: 'bus', parts: [front, joint, rear] };
    }

    /** Headlight pool on the road ahead: what makes a vehicle findable at night from above. */
    beam(root, nose = 2.4) {
        const beam = new this.THREE.Mesh(this.kit.beam, this.kit.beamMat);
        beam.position.set(0, nose, 0.06);
        root.add(beam);
    }

    lightsAndWheels(add, nose, axle, lampZ = 0.84) {
        const k = this.kit;
        for (const side of [-1, 1]) {
            add(k.box, k.head, side * 0.7, nose + 0.01, lampZ, 0.42, 0.04, 0.14);
            add(k.box, k.tail, side * 0.7, -nose - 0.01, lampZ + 0.04, 0.46, 0.04, 0.12);
            for (const end of [-1, 1]) add(k.box, k.tyre, side * 0.92, end * axle, 0.34, 0.28, 0.68, 0.68);
        }
    }

    dispose() {
        this.group.removeFromParent();
    }
}

/**
 * Side profiles as [forward, up] in metres, extruded across the car's width. Real-world
 * dimensions, simplified to the silhouette that tells them apart.
 */
const FASTBACKS = {
    // Mk IV Supra: long round nose, rounded tail, the big hoop wing. Renaissance red.
    supra: {
        color: 0xc8161d, width: 1.81, nose: 2.25, axle: 1.27, wing: 1.2, roof: 1.27,
        body: [[-2.25, 0.3], [2.2, 0.3], [2.3, 0.5], [2.1, 0.72], [0.8, 0.9], [-1.9, 0.98], [-2.28, 0.86], [-2.3, 0.45]],
        cabin: [[0.85, 0.88], [0.05, 1.27], [-0.75, 1.27], [-1.95, 0.97]],
    },
    // 300ZX Z32: wide, low and short-nosed, flat roof with T-tops. Super blue.
    z32: {
        color: 0x1f4fbf, width: 1.8, nose: 2.15, axle: 1.24, roof: 1.25, ttop: true,
        body: [[-2.15, 0.3], [2.1, 0.3], [2.2, 0.48], [2.0, 0.7], [0.65, 0.86], [-2.0, 0.92], [-2.2, 0.82], [-2.2, 0.42]],
        cabin: [[0.7, 0.84], [0.0, 1.25], [-0.9, 1.25], [-2.05, 0.91]],
    },
    // Integra Type R (DC2): short hatch, upright tail, small wing. Championship white is
    // the Waymo's colour already, so Phoenix yellow.
    integra: {
        color: 0xf2c200, width: 1.7, nose: 2.12, axle: 1.29, wing: 1.28, roof: 1.32,
        body: [[-2.1, 0.3], [2.05, 0.3], [2.15, 0.52], [1.95, 0.76], [0.75, 0.9], [-1.95, 0.98], [-2.12, 0.9], [-2.15, 0.45]],
        cabin: [[0.8, 0.88], [0.05, 1.32], [-1.5, 1.3], [-2.0, 0.97]],
    },
};

/** Shared geometry and materials, built once per Three.js instance. */
const kits = new WeakMap();
function kit(T) {
    if (kits.has(T)) return kits.get(T);
    const lambert = (color) => new T.MeshLambertMaterial({ color, flatShading: true });
    const glow = (color) => new T.MeshBasicMaterial({ color, toneMapped: false });
    const k = {
        box: new T.BoxGeometry(1, 1, 1),
        cyl: new T.CylinderGeometry(1, 1, 1, 14).rotateX(Math.PI / 2),
        black: lambert(0x121316),
        white: lambert(0xeef0f2),
        pearl: lambert(0xf4f5f7),
        glass: lambert(0x1a2533),
        dark: lambert(0x1c1e22),
        tyre: lambert(0x0b0b0c),
        bar: lambert(0x2a2c30),
        busSilver: lambert(0xc9cdd3),
        busRed: lambert(0xc8102e),
        red: glow(0xff1f2e),
        blue: glow(0x2f6bff),
        teal: glow(0x1de9d6),
        head: glow(0xfff6e0),
        tail: glow(0xff2a1a),
        sign: glow(0xffb020),
        // A flat fan, apex at the bumper, widening down the road.
        beam: new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute([
            -0.8, 0, 0, 0.8, 0, 0, 3.2, 11, 0,
            -0.8, 0, 0, 3.2, 11, 0, -3.2, 11, 0,
        ], 3)),
        beamMat: new T.MeshBasicMaterial({
            color: 0xfff1cc, transparent: true, opacity: 0.22, depthWrite: false,
            blending: T.AdditiveBlending, side: T.DoubleSide, toneMapped: false,
        }),
    };
    for (const [name, spec] of Object.entries(FASTBACKS)) {
        k[name] = lambert(spec.color);
        k[`${name}Body`] = prism(T, spec.body, spec.width);
        k[`${name}Cabin`] = prism(T, spec.cabin, spec.width - 0.2);
    }
    kits.set(T, k);
    return k;
}

/**
 * Extrude a side profile ([forward, up] points) across `width`, centred, into the model frame:
 * profile forward -> +y, profile up -> +z, extrusion -> x.
 */
function prism(T, profile, width) {
    const shape = new T.Shape(profile.map(([f, u]) => new T.Vector2(f, u)));
    const geo = new T.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
    geo.applyMatrix4(new T.Matrix4().set(
        0, 0, 1, -width / 2,
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 0, 1));
    geo.computeVertexNormals();
    return geo;
}

/** Small seeded PRNG, so a given route always gets the same traffic. */
function mulberry32(seed) {
    return () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
