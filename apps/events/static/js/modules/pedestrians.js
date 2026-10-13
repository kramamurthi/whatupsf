/**
 * Pedestrians — a night-out crowd on the sidewalks outside the venue.
 *
 * People walk both ways along both sidewalks (arrival.planArrival works out where those are),
 * and a short line waits under the marquee. Low-poly and flat-shaded like the vehicles: box
 * torso, head, two legs and two arms that swing as they walk.
 *
 * Person frame: +y forward, +z up, feet on the ground at the origin.
 */

const STRETCH_M = 75;               // how far the sidewalks are populated either side
const NEAR_WALKERS = 18;
const FAR_WALKERS = 12;
const QUEUE = 7;
const SCALE = 1.12;                 // a touch over life size, to read from across the street

const SHIRTS = [0x15161a, 0x1f3a5f, 0xb3262e, 0xd9a521, 0xe9e6df, 0x2b8c86, 0x5b2a86, 0x7a7f87, 0x3d5a2a, 0xc4572a];
const LEGS = [0x1b1d22, 0x2a3446, 0x3b3b3b, 0x101010, 0x4a3b2a];
const SKIN = [0xf1c8a8, 0xd9a47e, 0xb8835a, 0x8d5a3b, 0x5e3a24];

export class Crowd {
    /**
     * @param THREE  the Three.js module
     * @param {{along, near, far, facade}} street  from arrival.planArrival
     * @param {Function} heightAt  (x, y) => ground metres
     * @param {number} seed
     */
    constructor(THREE, street, heightAt, seed = 1) {
        this.THREE = THREE;
        this.street = street;
        this.heightAt = heightAt;
        this.group = new THREE.Group();
        this.kit = kit(THREE);
        const rand = mulberry32(seed);
        this.people = [];

        const walkers = (origin, count) => {
            for (let i = 0; i < count; i++) {
                this.people.push({
                    ...this.person(rand),
                    origin,
                    offset: (rand() * 2 - 1) * STRETCH_M,
                    lateral: (rand() * 2 - 1) * 0.9,
                    dir: rand() < 0.5 ? -1 : 1,
                    speed: 1.0 + rand() * 0.6,
                    phase: rand() * Math.PI * 2,
                });
            }
        };
        walkers(street.near, NEAR_WALKERS);
        walkers(street.far, FAR_WALKERS);

        // The line for the door, along the building, just past the marquee.
        for (let i = 0; i < QUEUE; i++) {
            this.people.push({
                ...this.person(rand),
                origin: street.near,
                offset: 7 + i * 0.85 + rand() * 0.2,
                lateral: -1.2 + (rand() - 0.5) * 0.3,
                dir: -1,
                speed: 0,
                phase: rand() * Math.PI * 2,
            });
        }
    }

    update(t) {
        const [ax, ay] = this.street.along;
        for (const p of this.people) {
            let d = p.offset + p.dir * p.speed * t;
            d = ((d + STRETCH_M) % (2 * STRETCH_M) + 2 * STRETCH_M) % (2 * STRETCH_M) - STRETCH_M;
            // Lateral is measured towards the street from the sidewalk centre line.
            const x = p.origin[0] + ax * d + ay * p.lateral;
            const y = p.origin[1] + ay * d - ax * p.lateral;
            p.root.position.set(x, y, this.heightAt(x, y));
            const fx = ax * p.dir, fy = ay * p.dir;
            p.root.rotation.z = Math.atan2(-fx, fy);
            // Walk cycle; the queue only shifts its weight.
            const stride = p.speed ? Math.sin(t * p.speed * 5.2 + p.phase) * 0.55 : 0;
            p.legL.rotation.x = stride;
            p.legR.rotation.x = -stride;
            p.armL.rotation.x = -stride * 0.8;
            p.armR.rotation.x = stride * 0.8;
            p.root.position.z += p.speed ? Math.abs(Math.cos(t * p.speed * 5.2 + p.phase)) * 0.04 : 0;
            if (!p.speed) p.root.rotation.z += Math.sin(t * 0.7 + p.phase) * 0.15;
        }
    }

    person(rand) {
        const T = this.THREE;
        const k = this.kit;
        const pick = (list) => list[Math.floor(rand() * list.length)];
        const shirt = k.mat(pick(SHIRTS));
        const legs = k.mat(pick(LEGS));
        const skin = k.mat(pick(SKIN));
        const height = 0.92 + rand() * 0.16;

        const root = new T.Group();
        root.scale.setScalar(SCALE * height);
        const box = (mat, x, y, z, sx, sy, sz, parent = root) => {
            const m = new T.Mesh(k.box, mat);
            m.position.set(x, y, z);
            m.scale.set(sx, sy, sz);
            parent.add(m);
            return m;
        };
        // Limbs hang from pivots at hip and shoulder so they swing from the joint.
        const limb = (mat, x, z, len, w) => {
            const pivot = new T.Group();
            pivot.position.set(x, 0, z);
            root.add(pivot);
            box(mat, 0, 0, -len / 2, w, w, len, pivot);
            return pivot;
        };
        const legL = limb(legs, -0.11, 0.86, 0.86, 0.16);
        const legR = limb(legs, 0.11, 0.86, 0.86, 0.16);
        box(shirt, 0, 0, 1.17, 0.44, 0.24, 0.64);
        const armL = limb(shirt, -0.29, 1.45, 0.62, 0.12);
        const armR = limb(shirt, 0.29, 1.45, 0.62, 0.12);
        box(skin, 0, 0.01, 1.64, 0.22, 0.24, 0.26);
        this.group.add(root);
        return { root, legL, legR, armL, armR };
    }

    dispose() {
        this.group.removeFromParent();
    }
}

const kits = new WeakMap();
function kit(T) {
    if (kits.has(T)) return kits.get(T);
    const mats = new Map();
    const k = {
        box: new T.BoxGeometry(1, 1, 1),
        mat(color) {
            if (!mats.has(color)) mats.set(color, new T.MeshLambertMaterial({ color, flatShading: true }));
            return mats.get(color);
        },
    };
    kits.set(T, k);
    return k;
}

function mulberry32(seed) {
    return () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
