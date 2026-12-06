/**
 * Flyover — the city as green vector lines, and the flight from one venue to the next.
 * The Golden Gate Bridge and Sutro Tower are the exceptions, in their own International
 * Orange (landmarks.js). The bay is translucent blue water (water.js). Those three — the
 * water and the two landmarks — are the only things lit, by the real sun (sun.js).
 *
 * Besides the venue flight there are scenic flights (scenic.js), unlocked by listening:
 * a helix round Sutro Tower, and a sail under the Golden Gate. The first play's flight comes
 * into the city the way most people first see it, westbound over the Bay Bridge (bay-bridge.js),
 * which is drawn in silver.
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
 *             on real terrain, and the camera flies the FlightPath through two-way traffic
 *             (vehicles.js). At the venue it overshoots, settles in front of a marquee of
 *             tonight's bill with a crowd on the sidewalks (pedestrians.js), holds, sinks to
 *             the pavement and lifts straight up to 2000ft (arrival.js). On
 *             landing the camera climbs until its view matches the 2D map exactly, and the
 *             map fades back in.
 *
 * Leaflet's zoom is never touched. The landing re-centres the (hidden) map on the
 * destination with the same fixed zoom it already has; the 3D camera does all the scaling.
 *
 * On the map, the wireframe is foveated (foveation.js): fully drawn around the focus, gone by
 * the edge of the view. Flights see it whole.
 *
 * Three.js and the city data are loaded lazily after the map is already usable. If either
 * fails, or WebGL is missing, the app behaves exactly as it did without this module.
 */
import { Cityscape, toLocal, metresPerPixel } from './cityscape.js';
import { FlightPath, HIGH_M, easeInOut, lerpHeading } from './flight-path.js';
import { planArrival, coastPose, liftPose } from './arrival.js';
import { Marquee, billing } from './marquee.js';
import { Traffic } from './vehicles.js';
import { Crowd } from './pedestrians.js';
import { fetchRoute } from './route.js';
import { landmarkLines, landmarkMaterial, lightLandmarks } from './landmarks.js';
import { Water } from './water.js';
import { sunPosition, sunLight, lightingDate } from './sun.js';
import { sutroScan, sailUnderBridge } from './scenic.js';
import { bayBridgeDrive, bayBridgeLines, BRIDGE_SILVER } from './bay-bridge.js';
import { SELECTED } from './markers.js';

const THREE_URL = 'https://unpkg.com/three@0.170.0/build/three.module.min.js';
const DATA_URL = '/static/data/sf_cityscape.bin?v=20261017b';

const FOV_DEG = 55;
const PHOSPHOR = 0x39ff6a;
const ROUTE = 0xc8ffd6;
const SEABED = 0x2a8fd0;

// Brightness per layer: [overview, flight].
const LEVELS = {
    grid: [0.03, 0.34],
    buildings: [0.05, 0.65],
    route: [0.9, 1.0],
    beacon: [0.9, 1.0],
    landmarks: [0.3, 1.0],
    bridge: [0.3, 1.0],
    seabed: [0, 0.22],
};
const WATER_LEVELS = [0.4, 1.0];
// Water hazes out later than the line work: open water is what reads at a distance.
const WATER_FOG = 2.5;
const LIGHT_REFRESH_MS = 60000;   // the sun moves slowly; re-read it once a minute at most
const SCENIC_INTRO_MS = 3600;     // from the map down to the start of a scenic flight
// The bridge and Sutro Tower are seen from all over the city, so their haze starts this many
// times further out than everything else's.
const LANDMARK_FOG = 4;

// The whole flight takes FLIGHT_S, whatever the distance: the fixed stages below, and the
// dive-and-run between them flies at whatever speed fills the rest.
const FLIGHT_S = 24;
const INTRO_MS = 2400;        // map rotates away and the camera takes up its 2000ft hold
const ARRIVE_LEAD_M = 60;     // the flight hands over to the arrival this far from the end
const COAST_MS = 3000;        // overshoot and settle in front of the marquee
const HOLD_MS = 2400;         // look at the bill
const LIFT_MS = 4800;         // sink to the pavement, then rocket up to 2000ft over the venue
const LAND_MS = 3000;         // climb from 2000ft to the map's own scale, map fades back
const RUN_S = FLIGHT_S - (INTRO_MS + COAST_MS + HOLD_MS + LIFT_MS + LAND_MS) / 1000;
const SKIP_LAND_MS = 1400;
const DRIVE_INTRO_MS = 4200;  // from the map down onto the Bay Bridge's deck
const DRIVE_START_SPEED = 30; // the drive pulls away from rest rather than jumping to speed
const DRIVE_ACCEL = 120;      // m/s², and braking: it is going fast when it leaves the bridge
const DANCE_CHANCE = 0.2;     // share of arrivals where some of the line is dancing
const DEFAULT_BPM = 120;
const NIGHT = 0x07090d;
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, t) => {
    const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
    return x * x * (3 - 2 * x);
};

const VERTEX = `
    attribute float base;
    uniform float uTerrain;
    uniform vec3 uUnit;
    varying float vDepth;
    varying vec2 vXY;
    void main() {
        vec3 p = vec3(position.xy * uUnit.xy, (position.z + base * uTerrain) * uUnit.z);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vDepth = -mv.z;
        vXY = p.xy;
        gl_Position = projectionMatrix * mv;
    }
`;
const FRAGMENT = `
    uniform vec3 uColor;
    uniform float uOpacity;
    uniform float uFogNear;
    uniform float uFogFar;
    uniform vec2 uFocus;
    uniform vec2 uFovea;      // fully drawn inside x metres of the focus, gone beyond y
    uniform float uFoveate;   // 0 = drawn evenly, 1 = foveated
    varying float vDepth;
    varying vec2 vXY;
    void main() {
        float fade = 1.0 - smoothstep(uFogNear, uFogFar, vDepth);
        fade *= 1.0 - uFoveate * smoothstep(uFovea.x, uFovea.y, distance(vXY, uFocus));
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
        this.beaconFade = 1;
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

        // Only the solid props (cars, marquee) are lit or fogged by Three.js itself; the line
        // work does its own fog in the shader. Their light is fixed: the sun is only for the
        // water and the two landmarks.
        this.scene.add(new THREE.AmbientLight(0xffffff, 1.2));
        const key = new THREE.DirectionalLight(0xdfe8ff, 1.8);
        key.position.set(-0.4, -0.6, 1);
        this.scene.add(key);
        this.scene.fog = new THREE.Fog(NIGHT, 1e8, 2e8);

        this.water = new Water(THREE, city);
        this.scene.add(this.water.mesh);

        this.shared = {
            uTerrain: { value: 0 },
            uFogNear: { value: 1e9 },
            uFogFar: { value: 2e9 },
            uFocus: { value: new THREE.Vector2(0, 0) },
            uFovea: { value: new THREE.Vector2(1e8, 2e8) },
        };
        // Only the city itself is foveated; the route, beacons and seabed are drawn evenly.
        this.foveate = { value: 1 };
        const quantised = new THREE.Vector3(city.coordUnit, city.coordUnit, city.heightUnit);
        this.materials = {
            grid: this.material(PHOSPHOR, quantised, this.foveate),
            buildings: this.material(PHOSPHOR, quantised, this.foveate),
            route: this.material(ROUTE, new THREE.Vector3(1, 1, 1)),
            beacon: this.material(SELECTED, new THREE.Vector3(1, 1, 1)),
            origin: this.material(PHOSPHOR, new THREE.Vector3(1, 1, 1)),
            landmarks: landmarkMaterial(THREE, this.shared),
            bridge: landmarkMaterial(THREE, this.shared, BRIDGE_SILVER),
            seabed: this.material(SEABED, new THREE.Vector3(1, 1, 1)),
        };
        // Own fog uniforms, so the landmarks stay on the skyline after the buildings have hazed out.
        this.landmarkFog = [this.materials.landmarks.uniforms, this.materials.bridge.uniforms];
        this.surfaceAt = (x, y) => city.heightAt(x, y);

        // Seen through the water, so drawn before it.
        const bed = this.water.seabedLines();
        const seabed = this.lines(bed.position, bed.base, this.materials.seabed, THREE.Float32BufferAttribute);
        seabed.renderOrder = -2;
        this.scene.add(seabed);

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

        const marks = landmarkLines((x, y) => city.heightAt(x, y));
        const landmarks = this.lines(marks.position, marks.base, this.materials.landmarks, THREE.Float32BufferAttribute);
        landmarks.geometry.setAttribute('normal', new THREE.Float32BufferAttribute(marks.normal, 3));
        // Positions are heights above base, so Three.js's own bounds would be wrong in flight.
        landmarks.frustumCulled = false;
        this.scene.add(landmarks);

        const span = bayBridgeLines((x, y) => city.heightAt(x, y));
        const bridge = this.lines(span.position, span.base, this.materials.bridge, THREE.Float32BufferAttribute);
        bridge.geometry.setAttribute('normal', new THREE.Float32BufferAttribute(span.normal, 3));
        bridge.frustumCulled = false;
        this.scene.add(bridge);

        this.flightLayers = new THREE.Group();
        this.scene.add(this.flightLayers);
        this.props = { marquee: null, traffic: null, crowd: null };

        this.hud = this.buildHud();
        this.host.appendChild(this.hud);
        this.skipBtn = this.buildSkip();
        this.host.appendChild(this.skipBtn);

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
        this.updateLight(true);
        this.applyLevels();
        this.renderOverview();
        requestAnimationFrame(() => this.canvas.classList.add('is-in'));
    }

    material(color, unit, foveate = { value: 0 }) {
        const T = this.THREE;
        return new T.ShaderMaterial({
            uniforms: {
                ...this.shared,
                uFoveate: foveate,
                uUnit: { value: unit },
                uColor: { value: new T.Color(color) },
                uOpacity: { value: 0 },
            },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            transparent: true,
            // Lines never hide each other (no depth write), but the solid cars and the marquee
            // do hide the lines behind them.
            depthTest: true,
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
        // The destination beacon is for finding the venue from the air; parked in front of
        // it, it would just be a pole through the marquee.
        this.materials.beacon.uniforms.uOpacity.value *= this.beaconFade;
        this.shared.uTerrain.value = this.mix;
        // Foveation is for reading the map; a flight sees the whole city.
        this.foveate.value = 1 - this.mix;
    }

    /**
     * Where the map's focus is, from foveation.js: radii in metres, inside which the city is
     * fully drawn and beyond which it is gone. Redraws if asked (a pan redraws anyway).
     */
    setFocus({ lat, lng, inner, outer }, redraw = true) {
        if (!this.ready) return;
        this.shared.uFocus.value.set(...toLocal(lat, lng));
        this.shared.uFovea.value.set(inner, outer);
        if (redraw) this.renderOverview();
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
        // Scenic flights see further than a street-level run: they haze as if higher up.
        const haze = Math.max(agl, this.hazeFloor || 0);
        const near = 140 + haze * 1.7;
        const far = 950 + haze * 5.6;
        this.shared.uFogNear.value = this.scene.fog.near = lerp(1e8, near, this.mix);
        this.shared.uFogFar.value = this.scene.fog.far = lerp(2e8, far, this.mix);
        for (const fog of this.landmarkFog) {
            fog.uFogNear.value = lerp(1e8, near * LANDMARK_FOG, this.mix);
            fog.uFogFar.value = lerp(2e8, far * LANDMARK_FOG, this.mix);
        }
        this.updateLight();
        this.water.update(this.light, {
            time: performance.now() / 1000,
            opacity: lerp(WATER_LEVELS[0], WATER_LEVELS[1], this.mix),
            fogNear: lerp(1e8, near * WATER_FOG, this.mix),
            fogFar: lerp(2e8, far * WATER_FOG, this.mix),
        });
        if (this.flying) {
            const t = (performance.now() - this.flightStart) / 1000;
            this.props.traffic?.update(t);
            this.props.crowd?.update(t);
            this.props.marquee?.draw(t);
        }
        this.renderer.render(this.scene, this.camera);
    }

    /** Re-read the sun (at most once a minute) and light the water and landmarks with it. */
    updateLight(force = false) {
        const now = performance.now();
        if (!force && now - this.lightAt < LIGHT_REFRESH_MS) return;
        this.lightAt = now;
        this.light = sunLight(sunPosition(lightingDate()));
        lightLandmarks(this.materials.landmarks, this.light);
        lightLandmarks(this.materials.bridge, this.light);
    }

    // --- flight -----------------------------------------------------------------

    /**
     * Fly from one venue to another along the fastest driving route. Resolves when the 2D map
     * is back. A newer call supersedes an older one mid-air, starting from wherever the
     * camera is.
     *
     * @param {{lat, lng, venue}} from  a venue, or the user's own position
     * @param {{lat, lng, venue, bpm}} to
     * @param {Function} [onMix]  called with 0..1 as the old song should give way to the new:
     *   the old one carries the take-off, they cross over during the run, and the new one
     *   is at full strength by the time the marquee comes into view.
     * @param {Function} [onPhase]  called with ('depart' | 'run' | 'arrive' | 'lift' | 'land' |
     *   'done', info) as each stage begins; a skipped flight goes straight to 'land', with
     *   { skipped: true }. 'depart' carries the route, if one was found; 'done' says whether
     *   the flight was redirected.
     * @param {string} [costing]  routing mode, 'auto' or 'pedestrian'
     * @param {string} [approach]  'bay-bridge' ignores `from` and comes in westbound over the
     *   Bay Bridge instead, starting on its deck; onPhase also hears 'reveal' as the drive
     *   leaves the Yerba Buena tunnel with the city ahead
     */
    async fly(from, to, { onMix = () => {}, onPhase = () => {}, costing = 'auto', approach = null } = {}) {
        const id = ++this.flightId;
        this.onMix = onMix;
        this.onPhase = onPhase;
        this.costing = costing;
        this.approach = approach;
        this.mixed = 0;
        // Reset before the route lookup, so a skip that lands while it is in progress counts.
        this.skipped = false;
        this.landOn = null;
        this.busy = true;
        try {
            await this.flight(id, from, to);
        } catch (err) {
            // Whatever broke, never leave the user staring at a hidden map, or two songs.
            this.setMix(1);
            if (id === this.flightId && this.flying) this.exitFlight();
            throw err;
        } finally {
            if (id === this.flightId) {
                this.busy = false;
                this.hazeFloor = 0;
            }
        }
    }

    setMix(m) {
        this.mixed = Math.max(this.mixed, m);
        this.onMix(this.mixed);
    }

    async flight(id, from, to) {
        // Over the Bay Bridge, the drive is fixed and only the streets after it are routed.
        const drive = this.approach === 'bay-bridge' ? bayBridgeDrive() : null;
        const origin = drive ? drive.end : from;
        const route = await fetchRoute(this.stadiaKey, origin, to, { costing: this.costing, heading: drive?.endHeading });
        if (id !== this.flightId) return;

        // Straight line if routing is unavailable: still a flight, just not along streets.
        const street = route ? route.points : [[origin.lat, origin.lng], [to.lat, to.lng]];
        const latlngs = drive ? [...drive.points, ...street] : street;
        this.mm.showRoute(latlngs, to.venue);
        if (!this.canFly) {
            await this.animate(id, 3000, (t) => this.setMix(t), { render: false, skippable: false });
            return;
        }

        const local = [
            ...(drive ? [] : [toLocal(from.lat, from.lng)]),
            ...latlngs.map(([a, b]) => toLocal(a, b)),
            toLocal(to.lat, to.lng),
        ];
        const ground = (x, y) => this.city.heightAt(x, y);
        // Traffic, the route line and the beacons stand on the deck where there is one.
        this.surfaceAt = drive ? (x, y) => drive.deckAt(x, y) ?? ground(x, y) : ground;
        const path = new FlightPath(local, ground, drive ? { lead: 0, road: drive.deckAt, eye: drive.eye } : {});
        const endS = path.length - ARRIVE_LEAD_M;
        this.bpm = to.bpm || DEFAULT_BPM;
        const timeline = drive
            ? path.timeline(endS, { startSpeed: DRIVE_START_SPEED, accel: DRIVE_ACCEL, speedAt: drive.speeds(endS) })
            : path.timeline(endS, { seconds: RUN_S });
        const size = this.mm.map.getSize();
        const plan = planArrival({
            venue: local[local.length - 1],
            roadEnd: local[local.length - 2],
            travel: path.directionAt(path.length - 20),
            city: this.city,
            aspect: size.x / size.y,
        });
        this.buildFlightLayers(local, path);
        this.buildProps(local, plan, to, drive);
        this.target = { ...to, route };
        // The props bring new shaders; get them built and drawn once before the clock starts,
        // or the intro's first frame stalls on them and the map snaps away instead of
        // swinging. Drawn from the overview pose, where a car or a marquee is under a pixel.
        await this.renderer.compileAsync(this.scene, this.camera);
        if (id !== this.flightId) return;
        this.renderer.render(this.scene, this.camera);

        this.enterFlight();
        this.beaconFade = 1;
        this.flightStart = performance.now();
        // Every stage is scheduled from take-off, so a slow frame in one is made up in the
        // next rather than pushing the whole flight later.
        this.stageEnd = this.flightStart;
        this.onPhase('depart', { route });

        // 3. Swing the map away and take up the 2000ft hold behind the source — or, for the
        //    Bay Bridge, come down out of the sky onto its deck.
        const startPose = this.pose;
        const startMix = this.mix;
        const startOpacity = this.mapOpacity;
        const hold = path.poseAt(0);
        this.hazeFloor = drive ? drive.haze : 0;
        const ok = await this.animate(id, drive ? DRIVE_INTRO_MS : INTRO_MS, (t) => {
            const e = easeInOut(t);
            this.pose = drive ? this.descend(startPose, hold, t) : lerpPose(startPose, hold, e);
            this.mix = lerp(startMix, 1, e);
            this.setMapOpacity(startOpacity * (1 - Math.min(1, t * 2.2)));
            this.setMix(0);
            this.updateHud(path, 0);
        }, { scheduled: true });
        if (!ok) return;

        // 4. The dive and the street-level run, braking as the venue comes up. Off the Bay
        //    Bridge, the long view closes in to the street run's as the deck gives out.
        if (!this.skipped) {
            this.onPhase('run');
            const seconds = timeline.duration;
            let revealed = false;
            const flown = await this.animate(id, seconds * 1000, (t) => {
                const s = timeline.sAt(t * seconds);
                this.pose = path.poseAt(s);
                this.setMix(smoothstep(0.05, 0.8, t));
                if (drive) {
                    this.hazeFloor = drive.haze * (1 - smoothstep(drive.marks.end - 200, drive.marks.end + 600, s));
                    if (!revealed && s >= drive.marks.reveal) {
                        revealed = true;
                        this.onPhase('reveal');
                    }
                }
                this.updateHud(path, s);
            }, { scheduled: true });
            if (!flown) return;
        }
        this.hazeFloor = 0;

        // 5. Overshoot, settle facing the marquee, and hold on it. One spring throughout, so
        //    the hold is the spring's own tail and nothing pops when it ends.
        if (!this.skipped) {
            const from = this.pose;
            const [dx, dy] = path.directionAt(endS);
            const velocity = [dx * timeline.endSpeed, dy * timeline.endSpeed];
            const ahead = path.sample(endS + 140);
            const lookFrom = { x: ahead.x, y: ahead.y, z: ahead.ground };
            // The map is hidden; centre it now so its tiles are loaded by the time it returns.
            this.mm.centerOn([to.lat, to.lng]);
            this.onPhase('arrive');
            const total = COAST_MS + HOLD_MS;
            const parked = await this.animate(id, total, (t) => {
                const sec = (t * total) / 1000;
                this.pose = coastPose(plan, from, velocity, lookFrom, sec);
                this.setMix(1);
                this.beaconFade = 1 - 0.9 * smoothstep(0, 2, sec);
                this.updateHud(path, path.length);
            }, { scheduled: true });
            if (!parked) return;
        }

        // 6. Lift off, straight up, turning north and looking down as it climbs.
        if (!this.skipped) {
            const base = this.pose;
            this.onPhase('lift');
            const lifted = await this.animate(id, LIFT_MS, (t) => {
                this.pose = liftPose(plan, base, t);
                this.beaconFade = lerp(0.1, 1, smoothstep(0.3, 1, t));
                this.updateHud(path, path.length);
            }, { scheduled: true });
            if (!lifted) return;
        }

        // Redirected mid-flight: the route drawn was to somewhere the music no longer is.
        const redirected = !!this.landOn && this.landOn.venue !== to.venue;
        if (redirected) this.mm.clearRoute();
        this.onPhase('land', { skipped: this.skipped });
        await this.land(id, this.landOn || to, this.skipped ? SKIP_LAND_MS : LAND_MS, !this.skipped);
        if (id === this.flightId) this.onPhase('done', { redirected });
    }

    /**
     * A scenic flight — 'sutro' or 'sail' — that comes back down to the map over `to`, the
     * venue whose music is playing. Same rules as fly(): a newer flight supersedes it, a tap
     * or Escape cuts to the landing, and onPhase hears 'depart', 'land' and 'done'.
     */
    async scenic(kind, to, { onPhase = () => {} } = {}) {
        const id = ++this.flightId;
        this.onMix = () => {};
        this.onPhase = onPhase;
        this.mixed = 0;
        this.skipped = false;
        this.landOn = null;
        this.busy = true;
        try {
            const tour = kind === 'sail' ? sailUnderBridge() : sutroScan(this.city, this.light);
            this.clearProps();
            this.clearFlightLayers();
            this.target = { venue: tour.label };
            this.bpm = to.bpm || DEFAULT_BPM;
            this.hazeFloor = tour.haze;
            this.enterFlight();
            this.beaconFade = 1;
            this.flightStart = performance.now();
            this.stageEnd = this.flightStart;
            this.onPhase('depart');

            const startPose = this.pose;
            const startMix = this.mix;
            const startOpacity = this.mapOpacity;
            const first = tour.poseAt(0);
            const ok = await this.animate(id, SCENIC_INTRO_MS, (t) => {
                const e = easeInOut(t);
                this.pose = this.descend(startPose, first, t);
                this.mix = lerp(startMix, 1, e);
                this.setMapOpacity(startOpacity * (1 - Math.min(1, t * 2.2)));
                this.updateScenicHud(tour);
            }, { scheduled: true });
            if (!ok) return;

            if (!this.skipped) {
                const seconds = tour.duration;
                const flown = await this.animate(id, seconds * 1000, (t) => {
                    this.pose = tour.poseAt(t * seconds);
                    this.updateScenicHud(tour);
                }, { scheduled: true });
                if (!flown) return;
            }

            this.hazeFloor = 0;
            this.onPhase('land', { skipped: this.skipped });
            await this.land(id, this.landOn || to, this.skipped ? SKIP_LAND_MS : LAND_MS, !this.skipped);
            if (id === this.flightId) this.onPhase('done');
        } catch (err) {
            if (id === this.flightId && this.flying) this.exitFlight();
            throw err;
        } finally {
            if (id === this.flightId) {
                this.busy = false;
                this.hazeFloor = 0;
            }
        }
    }

    /**
     * Down from the map to a first pose, at t of the way. Height moves geometrically, so the
     * long drop reads as a steady descent rather than a plunge at the end.
     */
    descend(from, to, t) {
        const e = easeInOut(t);
        const pose = lerpPose(from, to, e);
        // Clear the hills on the way, until the last stretch onto the first pose.
        const ground = this.city.heightAt(pose.x, pose.y);
        const clear = (ground + 80) * (1 - smoothstep(0.8, 1, t));
        pose.z = Math.max(from.z * Math.pow(to.z / from.z, e), clear);
        pose.agl = pose.z - ground;
        return pose;
    }

    /** The marquee and its crowd at the destination, and traffic along the route. */
    buildProps(local, plan, to, drive = null) {
        this.clearProps();
        const heightAt = (x, y) => this.city.heightAt(x, y);
        const venue = this.mm.venues?.find((v) => v.venue === to.venue);
        const marquee = new Marquee(this.THREE, billing(venue), to.venue);
        marquee.place(plan.marquee);
        const traffic = new Traffic(this.THREE, local, this.surfaceAt, { oncomingAt: drive?.oncomingAt });
        // Most nights the line just waits; one arrival in five, some of it is dancing.
        const dance = Math.random() < DANCE_CHANCE ? { bpm: to.bpm || DEFAULT_BPM } : null;
        const crowd = new Crowd(this.THREE, plan.street, heightAt, Math.round(plan.venue.x * 7 + plan.venue.y), dance);
        this.scene.add(marquee.group, traffic.group, crowd.group);
        this.props = { marquee, traffic, crowd };
    }

    clearProps() {
        this.props.marquee?.group.removeFromParent();
        this.props.marquee?.dispose();
        this.props.traffic?.dispose();
        this.props.crowd?.dispose();
        this.props = { marquee: null, traffic: null, crowd: null };
    }

    /** Keep climbing until the 3D view is the 2D map, then hand back to Leaflet. */
    async land(id, to, duration, scheduled = false) {
        // Already on the way back to the map: nothing left to skip.
        this.skipBtn.classList.remove('is-on');
        this.mm.centerOn([to.lat, to.lng]);
        const finalPose = this.overviewPose();
        const startPose = this.pose;
        const startMix = this.mix;
        const startFade = this.beaconFade;
        const startMixed = this.mixed;
        const ok = await this.animate(id, duration, (t) => {
            this.setMix(lerp(startMixed, 1, Math.min(1, t * 2)));
            // The camera arrives a little early and holds, so the crossfade happens over
            // views that already match. Height moves geometrically: every doubling of
            // altitude takes the same time, which is what reads as a steady zoom out.
            const e = easeInOut(Math.min(1, t / 0.8));
            this.pose = lerpPose(startPose, finalPose, e);
            this.pose.z = startPose.z * Math.pow(finalPose.z / startPose.z, e);
            this.mix = startMix * (1 - smoothstep(0.1, 1, t));
            this.beaconFade = lerp(startFade, 1, e);
            this.setMapOpacity(smoothstep(0.42, 0.95, t));
        }, { skippable: false, scheduled });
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
        if (!this.flying && !this.busy) return;
        this.skipped = true;
        if (landOn) this.landOn = landOn;
    }

    /**
     * Run a frame callback over `duration`. Resolves true when it completes or is skipped
     * (the caller moves on), false when a newer flight has taken over (the caller stops).
     * `scheduled` stages start where the previous scheduled stage was due to end (this.stageEnd),
     * not whenever this one happens to get going.
     */
    animate(id, duration, frame, { skippable = true, render = true, scheduled = false } = {}) {
        return new Promise((resolve) => {
            const start = scheduled ? this.stageEnd : performance.now();
            if (scheduled) this.stageEnd += duration;
            const tick = () => {
                if (id !== this.flightId) return resolve(false);
                if (skippable && this.skipped) return resolve(true);
                const t = Math.min(1, (performance.now() - start) / duration);
                frame(t);
                if (render) {
                    this.applyLevels();
                    this.draw();
                }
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
        this.host.classList.add('is-flying');
        this.hud.classList.add('is-on');
        this.skipBtn.classList.add('is-on');
        this.resize(this.mm.map.getSize());
    }

    exitFlight() {
        this.flying = false;
        this.canvas.classList.remove('is-flying');
        this.host.classList.remove('is-flying');
        this.hud.classList.remove('is-on');
        this.skipBtn.classList.remove('is-on');
        this.pane.appendChild(this.canvas);
        this.setMapOpacity(1);
        this.clearProps();
        this.beaconFade = 1;
        this.mix = 0;
        this.applyLevels();
        this.renderOverview();
    }

    clearFlightLayers() {
        for (const child of [...this.flightLayers.children]) {
            child.geometry.dispose();
            this.flightLayers.remove(child);
        }
    }

    /** Route line draped 3m over the ground, plus a beacon at each venue. */
    buildFlightLayers(local, path) {
        const T = this.THREE;
        this.clearFlightLayers();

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
                base.push(this.surfaceAt(x, y));
            }
        }
        this.flightLayers.add(this.lines(Float32Array.from(pos), Float32Array.from(base), this.materials.route, T.Float32BufferAttribute, true));
        this.flightLayers.add(this.beacon(local[0], this.materials.origin));
        this.flightLayers.add(this.beacon(local[local.length - 1], this.materials.beacon));
    }

    /** A mast and two rings: findable from 2000ft and from a block away. */
    beacon([x, y], material) {
        const T = this.THREE;
        const g = this.surfaceAt(x, y);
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
            <div class="flyhud__stats"><b class="flyhud__alt"></b> · <b class="flyhud__dst"></b> · <b class="flyhud__bpm"></b></div>`;
        this.hudDest = el.querySelector('.flyhud__dest');
        this.hudAlt = el.querySelector('.flyhud__alt');
        this.hudDst = el.querySelector('.flyhud__dst');
        this.hudBpm = el.querySelector('.flyhud__bpm');
        return el;
    }

    updateHud(path, s) {
        this.hudDest.textContent = `▸ ${(this.target?.venue || '').toUpperCase()}`;
        const ft = Math.max(0, Math.round(this.pose.agl / 0.3048));
        this.hudAlt.textContent = `${String(Math.min(ft, 9999)).padStart(4, '0')} FT`;
        const miles = Math.max(0, path.length - Math.max(s, path.sourceS)) / 1609.34;
        this.hudDst.textContent = `${miles.toFixed(2)} MI`;
        this.hudBpm.textContent = `${this.bpm || DEFAULT_BPM} BPM`;
    }

    /** The scenic flights measure distance to their landmark instead of along a route. */
    updateScenicHud(tour) {
        this.hudDest.textContent = `▸ ${tour.label}`;
        const ft = Math.max(0, Math.round(this.pose.agl / 0.3048));
        this.hudAlt.textContent = `${String(Math.min(ft, 9999)).padStart(4, '0')} FT`;
        const miles = Math.hypot(this.pose.x - tour.focus[0], this.pose.y - tour.focus[1]) / 1609.34;
        this.hudDst.textContent = `${miles.toFixed(2)} MI`;
        this.hudBpm.textContent = `${this.bpm || DEFAULT_BPM} BPM`;
    }

    /** The way out of any flight, straight back to the map. Tapping the city does it too. */
    buildSkip() {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'flyskip';
        btn.innerHTML = `<span>Skip to map</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5v13l9-6.5zM16 5.5h2.5v13H16z" fill="currentColor"/></svg>`;
        btn.addEventListener('click', () => this.skip());
        return btn;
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
