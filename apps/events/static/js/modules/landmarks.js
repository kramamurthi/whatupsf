/**
 * Landmarks — the Golden Gate Bridge and Sutro Tower, the only two structures in the city
 * drawn in International Orange instead of phosphor green.
 *
 * Neither is in the baked cityscape (one is a bridge, the other a lattice), so both are built
 * here from a handful of real dimensions, anchored on their OpenStreetMap positions so they sit
 * on the basemap's own drawing of them.
 *
 * Output is plain line-segment pairs in cityscape's local metres, in the same two-attribute
 * format as everything else: `position` z is height above `base`, and `base` is the ground the
 * structure stands on, so the shader can lay them flat for the map or stand them on terrain
 * for the flight.
 *
 * They are also the only line work that is lit. Lines have no surface, so each vertex gets a
 * stand-in normal pointing out from the structure's centre line (the bridge's axis, the
 * tower's spine) and a little upwards: the sunward side of the bridge glows and the far side
 * falls into shade, and a highlight slides along the members as the camera moves.
 */
import { toLocal } from './cityscape.js';

/** The bridge's own paint colour. */
export const INTERNATIONAL_ORANGE = 0xc0362c;

// --- Golden Gate Bridge -----------------------------------------------------------------
// Tower centres from the OSM tower outlines; everything else is published dimensions.
export const GG_SOUTH_TOWER = [37.81402, -122.47791];
export const GG_NORTH_TOWER = [37.82552, -122.47925];
const GG_SIDE_SPAN = 343;               // tower to anchorage, both ends
const GG_APPROACH = [320, 410];         // deck beyond each anchorage, south and north
const GG_HALF_WIDTH = 13.7;             // cable planes are 27.4m apart
const GG_TOWER_TOP = 227;
const GG_CABLE_TOP = 222;               // saddles, just under the tower caps
const GG_CABLE_LOW = 75;                // midspan, a few metres over the roadway
export const GG_DECK = 67;
const GG_TRUSS = 7.6;                   // stiffening truss under the roadway
const GG_PANEL = 15.24;                 // suspenders every 50ft
// Portal struts above the deck, at the heights OSM records the towers' sections changing.
const GG_STRUTS = [74, 123, 162, 195, 225];

// --- Sutro Tower ------------------------------------------------------------------------
export const SUTRO = [37.75525, -122.45285];
const SUTRO_LEG_BEARINGS = [30, 161, 259];   // degrees, from the OSM leg triangle
export const SUTRO_TOP = 298;
const SUTRO_DECK_TOP = 232;             // the legs end here; the masts carry on
// Leg radius from the tower's centre line at height: wide on the hill, pinched at the waist,
// flaring again to the top platform.
const SUTRO_PROFILE = [[0, 27], [60, 20], [150, 8.5], [190, 11], [SUTRO_DECK_TOP, 15]];
const SUTRO_RINGS = [0, 30, 60, 105, 150, 190, SUTRO_DECK_TOP];

/**
 * @param {Function} heightAt  (x, y) => ground metres, from the cityscape
 * @returns {{position: Float32Array, base: Float32Array}}
 */
export function landmarkLines(heightAt) {
    const pos = [];
    const base = [];
    const normal = [];
    const seg = (a, b, g = 0) => {
        pos.push(...a, ...b);
        base.push(g, g);
    };
    // Each structure returns how to point a normal out of it; apply it to what it added.
    const build = (make) => {
        const from = pos.length;
        const outward = make();
        for (let i = from; i < pos.length; i += 3) {
            const [nx, ny] = outward(pos[i], pos[i + 1]);
            const len = Math.hypot(nx, ny, UPWARD);
            normal.push(nx / len, ny / len, UPWARD / len);
        }
    };
    build(() => goldenGate(seg));
    build(() => sutroTower(seg, heightAt));
    return { position: Float32Array.from(pos), base: Float32Array.from(base), normal: Float32Array.from(normal) };
}

// How much every stand-in normal leans up, so tops catch a high sun.
const UPWARD = 0.35;

const VERTEX = `
    attribute float base;
    uniform float uTerrain;
    varying vec3 vNormal;
    varying vec3 vWorld;
    varying float vDepth;
    void main() {
        vec3 p = vec3(position.xy, position.z + base * uTerrain);
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        vNormal = normal;
        vec4 mv = viewMatrix * world;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
    }
`;
const FRAGMENT = `
    uniform vec3 uColor;
    uniform vec3 uLight;
    uniform vec3 uLightDir;
    uniform float uLightI;
    uniform float uAmbient;
    uniform float uOpacity;
    uniform float uFogNear;
    uniform float uFogFar;
    varying vec3 vNormal;
    varying vec3 vWorld;
    varying float vDepth;
    void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(cameraPosition - vWorld);
        float diffuse = max(dot(n, uLightDir), 0.0);
        float spec = pow(max(dot(reflect(-uLightDir, n), v), 0.0), 14.0);
        vec3 c = uColor * (uAmbient + diffuse * uLightI * uLight) + uLight * spec * 0.55 * uLightI;
        float fade = 1.0 - smoothstep(uFogNear, uFogFar, vDepth);
        gl_FragColor = vec4(c, uOpacity * fade);
    }
`;

/**
 * The lit material for landmarkLines() (and the Bay Bridge, in its own colour). `shared`
 * carries the terrain switch the rest of the line work uses; fog and opacity are its own.
 */
export function landmarkMaterial(THREE, shared, color = INTERNATIONAL_ORANGE) {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTerrain: shared.uTerrain,
            // Raw sRGB: this shader writes straight to the screen, so the usual conversion to
            // linear would only darken the paint to maroon.
            uColor: { value: new THREE.Color().setHex(color, THREE.LinearSRGBColorSpace) },
            uLight: { value: new THREE.Color(1, 1, 1) },
            uLightDir: { value: new THREE.Vector3(0, 0, 1) },
            uLightI: { value: 1 },
            uAmbient: { value: 0.35 },
            uOpacity: { value: 0 },
            uFogNear: { value: 1e9 },
            uFogFar: { value: 2e9 },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthWrite: false,
        // Painted, not glowing: added onto the water, International Orange would wash pink.
        blending: THREE.NormalBlending,
    });
}

/** Copy a sunLight() result into a landmarkMaterial(). */
export function lightLandmarks(material, light) {
    const u = material.uniforms;
    u.uLight.value.setRGB(...light.color);
    u.uLightDir.value.set(...light.direction);
    u.uLightI.value = light.intensity;
    u.uAmbient.value = light.ambient;
}

function goldenGate(seg) {
    const S = toLocal(...GG_SOUTH_TOWER);
    const N = toLocal(...GG_NORTH_TOWER);
    const L = Math.hypot(N[0] - S[0], N[1] - S[1]);
    const u = [(N[0] - S[0]) / L, (N[1] - S[1]) / L];
    const n = [u[1], -u[0]];
    // s runs along the bridge from the south tower; side is -1 (west) or +1 (east).
    const at = (s, side, z) => [S[0] + u[0] * s + n[0] * side * GG_HALF_WIDTH, S[1] + u[1] * s + n[1] * side * GG_HALF_WIDTH, z];

    const sStart = -GG_SIDE_SPAN - GG_APPROACH[0];
    const sEnd = L + GG_SIDE_SPAN + GG_APPROACH[1];
    // The roadway is crowned a few metres at midspan.
    const deck = (s) => GG_DECK + (s > 0 && s < L ? 3 * Math.sin((Math.PI * s) / L) : 0);
    const cable = (s) => {
        if (s >= 0 && s <= L) {
            const t = (2 * s) / L - 1;
            return GG_CABLE_LOW + (GG_CABLE_TOP - GG_CABLE_LOW) * t * t;
        }
        // Side spans: near-straight runs down to the anchorages, with a little sag.
        const t = s < 0 ? -s / GG_SIDE_SPAN : (s - L) / GG_SIDE_SPAN;
        return GG_CABLE_TOP + (GG_DECK + 4 - GG_CABLE_TOP) * t - 18 * t * (1 - t);
    };

    for (const side of [-1, 1]) {
        // Roadway edge, truss bottom chord, and the truss zig-zag between them.
        let prev = null;
        for (let s = sStart, k = 0; s <= sEnd + 1e-6; s += GG_PANEL, k++) {
            const top = at(s, side, deck(s));
            const bot = at(s, side, deck(s) - GG_TRUSS);
            if (prev) {
                seg(prev.top, top);
                seg(prev.bot, bot);
                seg(k % 2 ? prev.top : prev.bot, k % 2 ? bot : top);
            }
            seg(top, bot);
            prev = { top, bot };
        }

        // Main cable, sampled finely enough to read as a curve.
        const cableFrom = -GG_SIDE_SPAN;
        const cableTo = L + GG_SIDE_SPAN;
        const steps = Math.ceil((cableTo - cableFrom) / 8);
        for (let i = 0; i < steps; i++) {
            const a = cableFrom + ((cableTo - cableFrom) * i) / steps;
            const b = cableFrom + ((cableTo - cableFrom) * (i + 1)) / steps;
            seg(at(a, side, cable(a)), at(b, side, cable(b)));
        }

        // Suspenders, wherever the cable is above the deck.
        for (let s = cableFrom + GG_PANEL; s < cableTo; s += GG_PANEL) {
            if (Math.abs(s) < GG_PANEL / 2 || Math.abs(s - L) < GG_PANEL / 2) continue;
            if (cable(s) - deck(s) > 3) seg(at(s, side, cable(s)), at(s, side, deck(s)));
        }
    }

    // Anchorage blocks where the cables come down.
    for (const s of [-GG_SIDE_SPAN, L + GG_SIDE_SPAN]) {
        const corners = [[-14, -1.6], [14, -1.6], [14, 1.6], [-14, 1.6]].map(([ds, sd]) => [s + ds, sd]);
        for (let i = 0; i < 4; i++) {
            const [s0, sd0] = corners[i];
            const [s1, sd1] = corners[(i + 1) % 4];
            seg(at(s0, sd0, 0), at(s1, sd1, 0));
            seg(at(s0, sd0, GG_DECK + 8), at(s1, sd1, GG_DECK + 8));
            seg(at(s0, sd0, 0), at(s0, sd0, GG_DECK + 8));
        }
    }

    for (const s of [0, L]) tower(seg, at, s);

    // Out from the bridge's axis towards whichever side a vertex is on.
    return (x, y) => {
        const side = Math.max(-1, Math.min(1, ((x - S[0]) * n[0] + (y - S[1]) * n[1]) / GG_HALF_WIDTH));
        return [n[0] * side, n[1] * side];
    };
}

/** One Golden Gate tower: two tapering legs, portal struts above the deck, an X below it. */
function tower(seg, at, s) {
    // Each leg is a box whose depth along the bridge narrows towards the top.
    const depth = (z) => 16 - 7 * (z / GG_TOWER_TOP);
    const thick = 0.75;    // in half-widths: how far the leg extends across the bridge
    const legs = [-1, 1].map((side) => {
        const inner = side * (1 - thick / 2);
        const outer = side * (1 + thick / 2);
        return { inner, outer };
    });
    const levels = [0, 21, GG_DECK - GG_TRUSS, ...GG_STRUTS.slice(0, -1), GG_TOWER_TOP];
    for (const { inner, outer } of legs) {
        const box = (z) => {
            const d = depth(z) / 2;
            return [at(s - d, inner, z), at(s + d, inner, z), at(s + d, outer, z), at(s - d, outer, z)];
        };
        for (let k = 0; k < 4; k++) seg(box(0)[k], box(GG_TOWER_TOP)[k]);
        for (const z of levels) {
            const r = box(z);
            for (let k = 0; k < 4; k++) seg(r[k], r[(k + 1) % 4]);
        }
    }
    // Portal struts span the gap between the legs' inner faces, front and back.
    const [w, e] = [legs[0].inner, legs[1].inner];
    for (const z of GG_STRUTS) {
        for (const dz of [0, -9]) {
            const d = depth(z + dz) / 2;
            seg(at(s - d, w, z + dz), at(s - d, e, z + dz));
            seg(at(s + d, w, z + dz), at(s + d, e, z + dz));
        }
    }
    // Under the deck, a single big X on each face.
    const lo = 21;
    const hi = GG_DECK - GG_TRUSS;
    for (const sign of [-1, 1]) {
        const d = (sign * depth(lo)) / 2;
        seg(at(s + d, w, lo), at(s + d, e, hi));
        seg(at(s + d, e, lo), at(s + d, w, hi));
    }
}

function sutroTower(seg, heightAt) {
    const [cx, cy] = toLocal(...SUTRO);
    const ground = heightAt(cx, cy);
    const radius = (z) => {
        for (let i = 1; i < SUTRO_PROFILE.length; i++) {
            const [z0, r0] = SUTRO_PROFILE[i - 1];
            const [z1, r1] = SUTRO_PROFILE[i];
            if (z <= z1) return r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
        }
        return SUTRO_PROFILE[SUTRO_PROFILE.length - 1][1];
    };
    const dirs = SUTRO_LEG_BEARINGS.map((b) => [Math.sin((b * Math.PI) / 180), Math.cos((b * Math.PI) / 180)]);
    const leg = (i, z) => [cx + dirs[i][0] * radius(z), cy + dirs[i][1] * radius(z), z];
    const s = (a, b) => seg(a, b, ground);

    // Legs, in short straight pieces so the waist reads as a curve.
    const heights = [];
    for (let z = 0; z <= SUTRO_DECK_TOP; z += 12) heights.push(z);
    if (heights[heights.length - 1] !== SUTRO_DECK_TOP) heights.push(SUTRO_DECK_TOP);
    for (let i = 0; i < 3; i++) {
        for (let k = 1; k < heights.length; k++) s(leg(i, heights[k - 1]), leg(i, heights[k]));
    }

    // Horizontal rings, and cross-bracing on each face between them: the lattice look.
    for (const z of SUTRO_RINGS) for (let i = 0; i < 3; i++) s(leg(i, z), leg((i + 1) % 3, z));
    for (let k = 1; k < SUTRO_RINGS.length; k++) {
        const z0 = SUTRO_RINGS[k - 1];
        const z1 = SUTRO_RINGS[k];
        for (let i = 0; i < 3; i++) {
            const j = (i + 1) % 3;
            s(leg(i, z0), leg(j, z1));
            s(leg(j, z0), leg(i, z1));
        }
    }

    // The two crossarm decks: the waist platform and the top one, each a triangle of beams
    // reaching out past the legs.
    for (const [z, reach] of [[150, 2.1], [SUTRO_DECK_TOP, 2.3]]) {
        const p = (i) => [cx + dirs[i][0] * radius(z) * reach, cy + dirs[i][1] * radius(z) * reach, z];
        for (let i = 0; i < 3; i++) {
            s(p(i), p((i + 1) % 3));
            s(leg(i, z), p(i));
        }
    }

    // Three masts carry on straight up from the leg tops, braced to each other.
    const mast = (i, z) => {
        const [x, y] = leg(i, SUTRO_DECK_TOP);
        return [x, y, z];
    };
    for (let i = 0; i < 3; i++) s(mast(i, SUTRO_DECK_TOP), mast(i, SUTRO_TOP));
    for (const z of [255, 278, SUTRO_TOP]) for (let i = 0; i < 3; i++) s(mast(i, z), mast((i + 1) % 3, z));

    // Out from the tower's spine.
    return (x, y) => {
        const dx = x - cx;
        const dy = y - cy;
        const r = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, r / 10);
        return [(dx / r) * k, (dy / r) * k];
    };
}
