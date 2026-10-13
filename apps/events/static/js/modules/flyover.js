/**
 * Flyover — the city as green vector lines, and the flight from one venue to the next.
 *
 * Two modes share one WebGL canvas:
 *
 *   overview  The canvas lives in a Leaflet pane between the tiles and the markers, and a
 *             camera looking straight down is placed so the ground plane lands pixel-for-pixel
 *             on Leaflet's map. Buildings are laid flat on that plane (no terrain), so their
 *             footprints sit on the streets and their roofs lean out slightly with height.
 *             Drawn faintly, only when the map moves.
 *
 *   flight    The canvas is lifted out above the map, Leaflet fades away, the buildings stand
 *             on real terrain, and the camera flies the FlightPath. On landing the camera
 *             climbs until its view matches the 2D map exactly, and the map fades back in.
 *
 * Leaflet's zoom is never touched. The landing re-centres the (hidden) map on the
 * destination with the same fixed zoom it already has; the 3D camera does all the scaling.
 *
 * Three.js and the city data are loaded lazily after the map is already usable. If either
 * fails, or WebGL is missing, the app behaves exactly as it did without this module.
 */
import { Cityscape, toLocal, metresPerPixel } from './cityscape.js';
import { FlightPath, HIGH_M, easeInOut, lerpHeading } from './flight-path.js';
import { fetchRoute } from './route.js';
import { SELECTED } from './markers.js';

const THREE_URL = 'https://unpkg.com/three@0.170.0/build/three.module.min.js';
const DATA_URL = '/static/data/sf_cityscape.bin?v=20261013a';

const FOV_DEG = 55;
const PHOSPHOR = 0x39ff6a;
const ROUTE = 0xc8ffd6;

// Brightness per layer: [overview, flight].
const LEVELS = {
    grid: [0.03, 0.34],
    buildings: [0.05, 0.65],
    route: [0.9, 1.0],
    beacon: [0.9, 1.0],
};

const INTRO_MS = 3200;        // map rotates away and the camera takes up its 2000ft hold
const LAND_MS = 2600;         // climb from 2000ft to the map's own scale, map fades back
const SKIP_LAND_MS = 1100;
const flightMs = (metres) => Math.max(9000, Math.min(24000, 6000 + metres / 0.28));
const easeInOutSine = (t) => (1 - Math.cos(Math.PI * t)) / 2;
const lerp = (a, b, t) => a + (b - a) * t;

const VERTEX = `
    attribute float base;
    uniform float uTerrain;
    uniform vec3 uUnit;
    varying float vDepth;
    void main() {
        vec3 p = vec3(position.xy * uUnit.xy, (position.z + base * uTerrain) * uUnit.z);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
    }
`;
const FRAGMENT = `
    uniform vec3 uColor;
    uniform float uOpacity;
    uniform float uFogNear;
    uniform float uFogFar;
    varying float vDepth;
    void main() {
        float fade = 1.0 - smoothstep(uFogNear, uFogFar, vDepth);
        gl_FragColor = vec4(uColor, uOpacity * fade);
    }
`;

export class Flyover {
    static supported() {
        try {
            const c = document.createElement('canvas');
            return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
        } catch (e) {
            return false;
        }
    }

    /**
     * @param {MapManager} mapManager
     * @param {HTMLElement} host  the element the map fills; the flight canvas goes here
     * @param {string} stadiaKey
     */
    constructor({ mapManager, host, stadiaKey }) {
        this.mm = mapManager;
        this.host = host;
        this.stadiaKey = stadiaKey;
        this.ready = false;
        this.flying = false;
        this.flightId = 0;
        this.mix = 0;                       // 0 = overview, 1 = flight
        this.mapOpacity = 1;
        this.pose = null;
        this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    }

    get canFly() {
        return this.ready && !this.reducedMotion;
    }

    async init() {
        const [THREE, city] = await Promise.all([import(THREE_URL), Cityscape.load(DATA_URL)]);
        this.THREE = THREE;
        this.city = city;

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
        renderer.setClearColor(0x000000, 0);
        // One device pixel per CSS pixel: 1px vector lines stay legible on dense screens, and
        // it is a third of the fill cost on a phone.
        renderer.setPixelRatio(1);
        this.renderer = renderer;
        this.canvas = renderer.domElement;
        this.canvas.className = 'cityscape';

        this.scene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 1, 40000);
        this.camera.rotation.order = 'ZXY';

        this.shared = {
            uTerrain: { value: 0 },
            uFogNear: { value: 1e9 },
            uFogFar: { value: 2e9 },
        };
        const quantised = new THREE.Vector3(city.coordUnit, city.coordUnit, city.heightUnit);
        this.materials = {
            grid: this.material(PHOSPHOR, quantised),
            buildings: this.material(PHOSPHOR, quantised),
            route: this.material(ROUTE, new THREE.Vector3(1, 1, 1)),
            beacon: this.material(SELECTED, new THREE.Vector3(1, 1, 1)),
            origin: this.material(PHOSPHOR, new THREE.Vector3(1, 1, 1)),
        };

        const terrain = city.terrainLines();
        this.scene.add(this.lines(terrain.position, terrain.base, this.materials.grid, THREE.Int16BufferAttribute));

        // Each chunk carries a hand-set bounding sphere in world metres: the raw attribute is
        // quantised, so the one Three.js would compute is meaningless for frustum culling.
        for (const chunk of city.buildingChunks()) {
            const obj = this.lines(chunk.position, chunk.base, this.materials.buildings, THREE.Int16BufferAttribute);
            obj.geometry.boundingSphere = new THREE.Sphere(
                new THREE.Vector3(chunk.cx, chunk.cy, chunk.maxTop / 2),
                Math.hypot(1000 / Math.SQRT2 + 200, chunk.maxTop / 2));
            this.scene.add(obj);
        }

        this.flightLayers = new THREE.Group();
        this.scene.add(this.flightLayers);

        this.hud = this.buildHud();
        this.host.appendChild(this.hud);

        const map = this.mm.map;
        this.pane = map.createPane('wirePane');
        this.pane.style.zIndex = 300;               // above tiles (200), below every marker
        this.pane.style.pointerEvents = 'none';
        this.pane.appendChild(this.canvas);
        map.on('move zoom viewreset', () => this.renderOverview());
        map.on('resize', () => this.renderOverview());

        this.canvas.addEventListener('click', () => this.skip());
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.skip(); });

        this.ready = true;
        this.applyLevels();
        this.renderOverview();
        requestAnimationFrame(() => this.canvas.classList.add('is-in'));
    }

    material(color, unit) {
        const T = this.THREE;
        return new T.ShaderMaterial({
            uniforms: {
                ...this.shared,
                uUnit: { value: unit },
                uColor: { value: new T.Color(color) },
                uOpacity: { value: 0 },
            },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            blending: T.AdditiveBlending,
        });
    }

    lines(position, base, material, Attr, strip = false) {
        const T = this.THREE;
        const geometry = new T.BufferGeometry();
        geometry.setAttribute('position', new Attr(position, 3));
        geometry.setAttribute('base', new Attr(base, 1));
        return strip ? new T.Line(geometry, material) : new T.LineSegments(geometry, material);
    }

    applyLevels() {
        for (const [name, [lo, hi]] of Object.entries(LEVELS)) {
            this.materials[name].uniforms.uOpacity.value = lerp(lo, hi, this.mix);
        }
        this.materials.origin.uniforms.uOpacity.value = this.materials.route.uniforms.uOpacity.value;
        this.shared.uTerrain.value = this.mix;
    }

    // --- overview ---------------------------------------------------------------

    /** Camera pose that reproduces the Leaflet view exactly on the z = 0 plane. */
    overviewPose() {
        const map = this.mm.map;
        const c = map.getCenter();
        const [x, y] = toLocal(c.lat, c.lng);
        const viewH = map.getSize().y * metresPerPixel(map.getZoom());
        const z = viewH / 2 / Math.tan((FOV_DEG * Math.PI) / 360);
        return { x, y, z, heading: 0, tilt: 0, agl: z };
    }

    renderOverview() {
        if (!this.ready || this.flying) return;
        const map = this.mm.map;
        L.DomUtil.setPosition(this.canvas, map.containerPointToLayerPoint([0, 0]));
        this.resize(map.getSize());
        this.pose = this.overviewPose();
        this.draw();
    }

    resize(size) {
        if (this.size && this.size.x === size.x && this.size.y === size.y) return;
        this.size = { x: size.x, y: size.y };
        this.renderer.setSize(size.x, size.y);
        this.camera.aspect = size.x / size.y;
        this.camera.updateProjectionMatrix();
    }

    draw() {
        const { x, y, z, heading, tilt, agl } = this.pose;
        this.camera.position.set(x, y, z);
        this.camera.rotation.set(tilt, 0, -heading, 'ZXY');
        // Fog only in flight: distance haze is how vector graphics show depth, and without it
        // a few thousand far-off rooflines add up to a solid bar of light on the horizon.
        const near = 250 + agl * 1.5;
        const far = 1600 + agl * 5;
        this.shared.uFogNear.value = lerp(1e8, near, this.mix);
        this.shared.uFogFar.value = lerp(2e8, far, this.mix);
        this.renderer.render(this.scene, this.camera);
    }

    // --- flight -----------------------------------------------------------------

    /**
     * Fly from one venue to another along the fastest driving route. Resolves when the 2D map
     * is back. A newer call supersedes an older one mid-air, starting from wherever the
     * camera is.
     *
     * @param {{lat, lng, venue}} from
     * @param {{lat, lng, venue}} to
     */
    async fly(from, to) {
        const id = ++this.flightId;
        try {
            await this.flight(id, from, to);
        } catch (err) {
            // Whatever broke, never leave the user staring at a hidden map.
            if (id === this.flightId && this.flying) this.exitFlight();
            throw err;
        }
    }

    async flight(id, from, to) {
        const route = await fetchRoute(this.stadiaKey, from, to);
        if (id !== this.flightId) return;

        // Straight line if routing is unavailable: still a flight, just not along streets.
        const latlngs = route ? route.points : [[from.lat, from.lng], [to.lat, to.lng]];
        this.mm.showRoute(latlngs, to.venue);
        if (!this.canFly) return;

        const local = [toLocal(from.lat, from.lng), ...latlngs.map(([a, b]) => toLocal(a, b)), toLocal(to.lat, to.lng)];
        const path = new FlightPath(local, (x, y) => this.city.heightAt(x, y));
        this.buildFlightLayers(local, path);
        this.target = { ...to, route };

        this.enterFlight();
        this.skipped = false;
        this.landOn = null;

        // 3. Swing the map away and take up the 2000ft hold behind the source.
        const startPose = this.pose;
        const startMix = this.mix;
        const startOpacity = this.mapOpacity;
        const hold = path.poseAt(0);
        const ok = await this.animate(id, INTRO_MS, (t) => {
            const e = easeInOut(t);
            this.pose = lerpPose(startPose, hold, e);
            this.mix = lerp(startMix, 1, e);
            this.setMapOpacity(startOpacity * (1 - Math.min(1, t * 2.2)));
            this.updateHud(path, 0);
        });
        if (!ok) return;

        // 4. The dive, the street-level run, the climb, the turn to north.
        if (!this.skipped) {
            const duration = flightMs(path.length);
            const flown = await this.animate(id, duration, (t) => {
                const s = path.length * easeInOutSine(t);
                this.pose = path.poseAt(s);
                this.updateHud(path, s);
            });
            if (!flown) return;
        }

        await this.land(id, this.landOn || to, this.skipped ? SKIP_LAND_MS : LAND_MS);
    }

    /** Keep climbing until the 3D view is the 2D map, then hand back to Leaflet. */
    async land(id, to, duration) {
        this.mm.centerOn([to.lat, to.lng]);
        const finalPose = this.overviewPose();
        const startPose = this.pose;
        const startMix = this.mix;
        const ok = await this.animate(id, duration, (t) => {
            const e = easeInOut(t);
            this.pose = lerpPose(startPose, finalPose, e);
            this.mix = lerp(startMix, 0, e);
            this.setMapOpacity(Math.max(0, (t - 0.5) / 0.5));
        }, { skippable: false });
        if (!ok) return;
        this.exitFlight();
    }

    setMapOpacity(opacity) {
        this.mapOpacity = opacity;
        this.mm.setMapOpacity(opacity);
    }

    /**
     * Tap or Escape during a flight: cut to the landing. `landOn` redirects it, for when the
     * music has moved somewhere else mid-flight and the map should follow the music.
     */
    skip(landOn = null) {
        if (!this.flying) return;
        this.skipped = true;
        if (landOn) this.landOn = landOn;
    }

    /**
     * Run a frame callback over `duration`. Resolves true when it completes or is skipped
     * (the caller moves on), false when a newer flight has taken over (the caller stops).
     */
    animate(id, duration, frame, { skippable = true } = {}) {
        return new Promise((resolve) => {
            const start = performance.now();
            const tick = () => {
                if (id !== this.flightId) return resolve(false);
                if (skippable && this.skipped) return resolve(true);
                const t = Math.min(1, (performance.now() - start) / duration);
                frame(t);
                this.applyLevels();
                this.draw();
                if (t < 1) requestAnimationFrame(tick);
                else resolve(true);
            };
            requestAnimationFrame(tick);
        });
    }

    enterFlight() {
        if (this.flying) return;
        this.flying = true;
        // Out of the Leaflet pane and above the map, full size of the city window.
        this.canvas.style.transform = '';
        this.host.appendChild(this.canvas);
        this.canvas.classList.add('is-flying');
        this.hud.classList.add('is-on');
        this.resize(this.mm.map.getSize());
    }

    exitFlight() {
        this.flying = false;
        this.canvas.classList.remove('is-flying');
        this.hud.classList.remove('is-on');
        this.pane.appendChild(this.canvas);
        this.setMapOpacity(1);
        this.mix = 0;
        this.applyLevels();
        this.renderOverview();
    }

    /** Route line draped 3m over the ground, plus a beacon at each venue. */
    buildFlightLayers(local, path) {
        const T = this.THREE;
        for (const child of [...this.flightLayers.children]) {
            child.geometry.dispose();
            this.flightLayers.remove(child);
        }

        // Densify so the line follows the terrain rather than cutting through hills.
        const pos = [];
        const base = [];
        for (let i = 1; i < local.length; i++) {
            const [ax, ay] = local[i - 1];
            const [bx, by] = local[i];
            const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 10));
            for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
                const x = lerp(ax, bx, k / steps);
                const y = lerp(ay, by, k / steps);
                pos.push(x, y, 3);
                base.push(this.city.heightAt(x, y));
            }
        }
        this.flightLayers.add(this.lines(Float32Array.from(pos), Float32Array.from(base), this.materials.route, T.Float32BufferAttribute, true));
        this.flightLayers.add(this.beacon(local[0], this.materials.origin));
        this.flightLayers.add(this.beacon(local[local.length - 1], this.materials.beacon));
    }

    /** A mast and two rings: findable from 2000ft and from a block away. */
    beacon([x, y], material) {
        const T = this.THREE;
        const g = this.city.heightAt(x, y);
        const pos = [x, y, 0, x, y, HIGH_M * 0.6];
        for (const [r, z] of [[40, 2], [18, 60]]) {
            for (let k = 0; k < 24; k++) {
                const a0 = (k / 24) * Math.PI * 2;
                const a1 = ((k + 1) / 24) * Math.PI * 2;
                pos.push(x + r * Math.cos(a0), y + r * Math.sin(a0), z, x + r * Math.cos(a1), y + r * Math.sin(a1), z);
            }
        }
        const base = new Float32Array(pos.length / 3).fill(g);
        return this.lines(Float32Array.from(pos), base, material, T.Float32BufferAttribute);
    }

    // --- HUD --------------------------------------------------------------------

    buildHud() {
        const el = document.createElement('div');
        el.className = 'flyhud';
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = `
            <div class="flyhud__dest"></div>
            <div class="flyhud__row"><span>ALT</span><b class="flyhud__alt"></b></div>
            <div class="flyhud__row"><span>DST</span><b class="flyhud__dst"></b></div>
            <div class="flyhud__hint">TAP TO SKIP</div>`;
        this.hudDest = el.querySelector('.flyhud__dest');
        this.hudAlt = el.querySelector('.flyhud__alt');
        this.hudDst = el.querySelector('.flyhud__dst');
        return el;
    }

    updateHud(path, s) {
        this.hudDest.textContent = `▸ ${(this.target?.venue || '').toUpperCase()}`;
        const ft = Math.max(0, Math.round(this.pose.agl / 0.3048));
        this.hudAlt.textContent = `${String(Math.min(ft, 9999)).padStart(4, '0')} FT`;
        const miles = Math.max(0, path.length - Math.max(s, path.sourceS)) / 1609.34;
        this.hudDst.textContent = `${miles.toFixed(2)} MI`;
    }
}

function lerpPose(a, b, t) {
    return {
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        heading: lerpHeading(a.heading, b.heading, t),
        tilt: lerp(a.tilt, b.tilt, t),
        agl: lerp(a.agl, b.agl, t),
    };
}
