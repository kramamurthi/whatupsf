/**
 * Cityscape — San Francisco as green vector lines: a terrain grid and every building.
 *
 * Reads static/data/sf_cityscape.bin, baked by `manage.py bake_cityscape` (the layout is
 * documented there). Everything is in a local metric frame: Web Mercator metres from ORIGIN,
 * scaled by cos(ORIGIN latitude). Because it is a linear rescale of Web Mercator, it lines up
 * exactly with Leaflet's map at any pan, and one unit is a metre to within 0.2% across the city.
 *
 * World axes: +x east, +y north, +z up, metres.
 */

export const ORIGIN = { lat: 37.7735, lng: -122.43 };   // must match bake_cityscape.ORIGIN
const R = 6378137;                                       // EPSG:3857 sphere, as Leaflet
const K = Math.cos((ORIGIN.lat * Math.PI) / 180);
const mercX = (lng) => (R * lng * Math.PI) / 180;
const mercY = (lat) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const X0 = mercX(ORIGIN.lng);
const Y0 = mercY(ORIGIN.lat);

export function toLocal(lat, lng) {
    return [(mercX(lng) - X0) * K, (mercY(lat) - Y0) * K];
}

/** Local metres per CSS pixel on a Leaflet map at this zoom. */
export function metresPerPixel(zoom) {
    return (2 * Math.PI * R * K) / (256 * Math.pow(2, zoom));
}

// Short buildings get a few corner posts rather than one at every vertex; the roofline does
// the describing, and it keeps the vertex count phone-sized.
const FULL_POSTS_DM = 150;
const SHORT_POSTS = 4;
const CHUNK_M = 1000;
// Terrain lines every second grid node (80m), segments at full 40m resolution.
const GRID_STRIDE = 2;
const WATER_DM = 3;

export class Cityscape {
    static async load(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`cityscape ${res.status}`);
        return new Cityscape(await res.arrayBuffer());
    }

    constructor(buffer) {
        const dv = new DataView(buffer);
        const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
        if (magic !== 'SFWG' || dv.getUint32(4, true) !== 1) throw new Error('cityscape: bad file');

        this.coordUnit = dv.getFloat32(24, true);
        this.heightUnit = dv.getFloat32(28, true);
        this.gx0 = dv.getInt32(32, true);
        this.gy0 = dv.getInt32(36, true);
        this.step = dv.getFloat32(40, true);
        this.nx = dv.getUint32(44, true);
        this.ny = dv.getUint32(48, true);
        this.count = dv.getUint32(52, true);
        this.vertices = dv.getUint32(56, true);

        let o = 64;
        this.grid = new Int16Array(buffer, o, this.nx * this.ny); o += this.nx * this.ny * 2;
        this.base = new Int16Array(buffer, o, this.count); o += this.count * 2;
        this.top = new Int16Array(buffer, o, this.count); o += this.count * 2;
        this.xy = new Int16Array(buffer, o, this.vertices * 2); o += this.vertices * 4;
        this.counts = new Uint8Array(buffer, o, this.count);
        // Grid cells at or below this (in height units) are open water.
        this.waterLevel = WATER_DM;
    }

    /** Bare-earth height in metres, bilinear, 0 over water and outside the grid. */
    heightAt(x, y) {
        const fx = (x - this.gx0) / this.step;
        const fy = (y - this.gy0) / this.step;
        const i = Math.max(0, Math.min(this.nx - 2, Math.floor(fx)));
        const j = Math.max(0, Math.min(this.ny - 2, Math.floor(fy)));
        const tx = Math.max(0, Math.min(1, fx - i));
        const ty = Math.max(0, Math.min(1, fy - j));
        const g = this.grid;
        const n = this.nx;
        const a = g[j * n + i] * (1 - tx) + g[j * n + i + 1] * tx;
        const b = g[(j + 1) * n + i] * (1 - tx) + g[(j + 1) * n + i + 1] * tx;
        return (a * (1 - ty) + b * ty) * this.heightUnit;
    }

    /**
     * Every building as line segments, split into ~1km chunks so the GPU can skip what the
     * camera cannot see. Each vertex is int16 (x, y in coord units; z above its own base in
     * height units) plus an int16 base height, so the shader can lay buildings flat on a
     * plane for the 2D overlay or stand them on real terrain for the flight.
     */
    buildingChunks() {
        const cu = this.coordUnit;
        const cols = Math.ceil((this.nx * this.step) / CHUNK_M);
        const chunkOf = new Int32Array(this.count);
        const sizes = new Map();

        let v = 0;
        for (let b = 0; b < this.count; b++) {
            const n = this.counts[b];
            let sx = 0, sy = 0;
            for (let k = 0; k < n; k++) { sx += this.xy[(v + k) * 2]; sy += this.xy[(v + k) * 2 + 1]; }
            v += n;
            const cx = Math.floor(((sx / n) * cu - this.gx0) / CHUNK_M);
            const cy = Math.floor(((sy / n) * cu - this.gy0) / CHUNK_M);
            const c = cy * cols + cx;
            chunkOf[b] = c;
            sizes.set(c, (sizes.get(c) || 0) + this.segmentsFor(b) * 2);
        }

        const chunks = new Map();
        for (const [c, size] of sizes) {
            chunks.set(c, {
                position: new Int16Array(size * 3), base: new Int16Array(size), used: 0,
                cx: this.gx0 + ((c % cols) + 0.5) * CHUNK_M,
                cy: this.gy0 + (Math.floor(c / cols) + 0.5) * CHUNK_M,
                maxTop: 0,
            });
        }

        v = 0;
        for (let b = 0; b < this.count; b++) {
            const n = this.counts[b];
            const h = this.top[b] - this.base[b];
            const chunk = chunks.get(chunkOf[b]);
            const push = (k, z) => {
                const i = chunk.used++;
                chunk.position[i * 3] = this.xy[(v + k) * 2];
                chunk.position[i * 3 + 1] = this.xy[(v + k) * 2 + 1];
                chunk.position[i * 3 + 2] = z;
                chunk.base[i] = this.base[b];
            };
            for (let k = 0; k < n; k++) { push(k, h); push((k + 1) % n, h); }
            for (const k of this.postsFor(b)) { push(k, 0); push(k, h); }
            chunk.maxTop = Math.max(chunk.maxTop, this.top[b] * this.heightUnit);
            v += n;
        }
        return [...chunks.values()];
    }

    /**
     * Footprint of the building containing a point, as [[x, y], ...] in metres, or of the
     * nearest one within `radius` if none contains it. Null if there is nothing close.
     */
    buildingAt(x, y, radius = 30) {
        if (!this.offsets) {
            this.offsets = new Uint32Array(this.count + 1);
            for (let b = 0; b < this.count; b++) this.offsets[b + 1] = this.offsets[b] + this.counts[b];
        }
        const cu = this.coordUnit;
        const qx = x / cu, qy = y / cu, qr = radius / cu;
        let best = null, bestD = Infinity;
        for (let b = 0; b < this.count; b++) {
            const o = this.offsets[b], n = this.counts[b];
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let k = 0; k < n; k++) {
                const px = this.xy[(o + k) * 2], py = this.xy[(o + k) * 2 + 1];
                if (px < minX) minX = px; if (px > maxX) maxX = px;
                if (py < minY) minY = py; if (py > maxY) maxY = py;
            }
            if (qx < minX - qr || qx > maxX + qr || qy < minY - qr || qy > maxY + qr) continue;
            const ring = [];
            for (let k = 0; k < n; k++) ring.push([this.xy[(o + k) * 2] * cu, this.xy[(o + k) * 2 + 1] * cu]);
            const d = pointInRing(x, y, ring) ? 0 : distanceToRing(x, y, ring);
            if (d < bestD && d <= radius) { best = ring; bestD = d; }
            if (d === 0) break;
        }
        return best;
    }

    postsFor(b) {
        const n = this.counts[b];
        if (this.top[b] - this.base[b] >= FULL_POSTS_DM || n <= SHORT_POSTS) return [...Array(n).keys()];
        return Array.from({ length: SHORT_POSTS }, (_, i) => Math.floor((i * n) / SHORT_POSTS));
    }

    segmentsFor(b) {
        return this.counts[b] + this.postsFor(b).length;
    }

    /**
     * The ground as a grid of lines draped over the terrain, in the same vertex format as the
     * buildings (z above base = 0, base = ground height). Open water is left out, so the city
     * reads as a lit island in a black bay.
     */
    terrainLines() {
        const { nx, ny, grid } = this;
        const cu = this.coordUnit;
        const pos = [];
        const base = [];
        const node = (i, j) => {
            pos.push(Math.round((this.gx0 + i * this.step) / cu), Math.round((this.gy0 + j * this.step) / cu), 0);
            base.push(grid[j * nx + i]);
        };
        const seg = (i0, j0, i1, j1) => {
            if (grid[j0 * nx + i0] <= WATER_DM && grid[j1 * nx + i1] <= WATER_DM) return;
            node(i0, j0);
            node(i1, j1);
        };
        for (let j = 0; j < ny; j += GRID_STRIDE) for (let i = 0; i + 1 < nx; i++) seg(i, j, i + 1, j);
        for (let i = 0; i < nx; i += GRID_STRIDE) for (let j = 0; j + 1 < ny; j++) seg(i, j, i, j + 1);
        return { position: Int16Array.from(pos), base: Int16Array.from(base) };
    }
}

export function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function distanceToRing(x, y, ring) {
    let best = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const [bx, by] = ring[i];
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return best;
}
