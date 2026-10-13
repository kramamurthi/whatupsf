/**
 * Marquee — tonight's bill on a theatre letterboard, hung on the venue for the flyover.
 *
 * Black board, warm white block letters, a border of amber bulbs chasing round. The
 * headliner is the last set of the night (the data has no billing order, but the closing
 * slot is the headliner's by convention); everyone else runs below, latest first. No times:
 * a marquee says who, not when.
 */
import { parseClockToMinutes } from './markers.js';
import { BOARD_W, BOARD_H } from './arrival.js';

const PX_PER_M = 96;
const FONT = '"Arial Narrow", "Helvetica Neue Condensed", Impact, "Haettenschweiler", sans-serif';
const BULB_GAP = 34;
const LETTER = '#fff4dc';
const AMBER = '#ffb547';

/** Names on tonight's bill, headliner first. */
export function billing(venue) {
    const seen = new Set();
    const acts = [];
    for (const e of venue?.events || []) {
        const name = (e.eventName || '').trim();
        const key = name.toLowerCase();
        if (!name || seen.has(key)) continue;
        seen.add(key);
        let at = parseClockToMinutes(e.eventTime);
        // Sets after midnight still belong to tonight, and close it.
        if (at != null && at < 5 * 60) at += 24 * 60;
        acts.push({ name, at: at ?? -1 });
    }
    acts.sort((a, b) => b.at - a.at);
    return acts.map((a) => a.name);
}

export class Marquee {
    /**
     * @param THREE  the Three.js module
     * @param {string[]} acts  headliner first
     * @param {string} venueName  shown when there is no bill
     */
    constructor(THREE, acts, venueName) {
        this.acts = acts.length ? acts : [venueName];
        this.canvas = document.createElement('canvas');
        this.canvas.width = Math.round(BOARD_W * PX_PER_M);
        this.canvas.height = Math.round(BOARD_H * PX_PER_M);
        this.ctx = this.canvas.getContext('2d');
        this.letters = this.paintLetters();

        this.texture = new THREE.CanvasTexture(this.canvas);
        this.texture.colorSpace = THREE.SRGBColorSpace;
        this.texture.anisotropy = 4;

        this.group = new THREE.Group();
        const face = new THREE.Mesh(
            new THREE.PlaneGeometry(BOARD_W, BOARD_H),
            new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false, fog: false }));
        // A box behind the face gives it depth from the side, and a canopy reads as a marquee
        // rather than a billboard.
        const body = new THREE.Mesh(
            new THREE.BoxGeometry(BOARD_W + 0.4, BOARD_H + 0.4, 1.2),
            new THREE.MeshBasicMaterial({ color: 0x0b0b0d, fog: false }));
        body.position.z = -0.62;
        const canopy = new THREE.Mesh(
            new THREE.BoxGeometry(BOARD_W + 1.6, 0.35, 3.2),
            new THREE.MeshBasicMaterial({ color: 0x15161a, fog: false }));
        canopy.position.set(0, -BOARD_H / 2 - 0.25, -0.2);
        const glow = new THREE.Mesh(
            new THREE.PlaneGeometry(BOARD_W + 1.4, 3),
            new THREE.MeshBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.18, fog: false, depthWrite: false }));
        glow.rotation.x = -Math.PI / 2;
        glow.position.set(0, -BOARD_H / 2 - 0.44, 1.2);
        for (const m of [body, canopy, face, glow]) this.group.add(m);
        this.lastFrame = -1;
        this.draw(0);
    }

    /** Stand the board upright at a marquee pose from arrival.planArrival. */
    place({ x, y, z, normal }) {
        this.group.position.set(x, y, z);
        // The face is +z in its own frame; aim that at the street, with world z as up.
        this.group.up.set(0, 0, 1);
        this.group.lookAt(x + normal[0], y + normal[1], z);
    }

    /** Lettering is static; paint it once and blit it under the bulbs each frame. */
    paintLetters() {
        const W = this.canvas.width;
        const H = this.canvas.height;
        const c = document.createElement('canvas');
        c.width = W;
        c.height = H;
        const g = c.getContext('2d');
        const inset = BULB_GAP * 1.6;
        g.fillStyle = '#060607';
        g.fillRect(0, 0, W, H);
        // Faint letterboard rails.
        g.strokeStyle = 'rgba(255,255,255,0.05)';
        g.lineWidth = 2;
        for (let y = inset + 30; y < H - inset; y += 46) {
            g.beginPath(); g.moveTo(inset, y); g.lineTo(W - inset, y); g.stroke();
        }

        const maxW = W - inset * 2.4;
        const [head, ...rest] = this.acts.map((a) => a.toUpperCase());
        const support = rest.slice(0, 4);
        const headSize = fit(g, head, maxW, support.length ? 150 : 190);
        const subSize = support.length ? Math.min(...support.map((s) => fit(g, s, maxW, 74))) : 0;
        const gap = 18;
        const block = headSize + (support.length ? gap * 2 + support.length * subSize + (support.length - 1) * gap : 0);
        let y = (H - block) / 2;

        g.fillStyle = LETTER;
        g.textAlign = 'center';
        g.textBaseline = 'top';
        g.shadowColor = 'rgba(255,220,170,0.55)';
        g.shadowBlur = 14;
        g.font = `bold ${headSize}px ${FONT}`;
        g.fillText(head, W / 2, y);
        y += headSize + gap * 2;
        g.font = `bold ${subSize}px ${FONT}`;
        for (const line of support) {
            g.fillText(line, W / 2, y);
            y += subSize + gap;
        }
        return c;
    }

    /** Redraw for time t (seconds). Bulbs chase in threes at ~10 steps a second. */
    draw(t) {
        const frame = Math.floor(t * 10);
        if (frame === this.lastFrame) return;
        this.lastFrame = frame;
        const g = this.ctx;
        const W = this.canvas.width;
        const H = this.canvas.height;
        g.drawImage(this.letters, 0, 0);
        const bulbs = perimeter(W, H, BULB_GAP * 0.8, BULB_GAP);
        bulbs.forEach(([x, y], i) => {
            const lit = (i + frame) % 3 === 0;
            g.beginPath();
            g.arc(x, y, lit ? 9 : 7, 0, Math.PI * 2);
            if (lit) {
                g.shadowColor = AMBER;
                g.shadowBlur = 22;
                g.fillStyle = '#ffe2a8';
            } else {
                g.shadowBlur = 0;
                g.fillStyle = '#6a4a1c';
            }
            g.fill();
        });
        g.shadowBlur = 0;
        this.texture.needsUpdate = true;
    }

    dispose() {
        this.group.traverse((o) => {
            o.geometry?.dispose();
            o.material?.dispose();
        });
        this.texture.dispose();
    }
}

/** Largest font size, up to `max`, at which `text` fits `width`. */
function fit(g, text, width, max) {
    g.font = `bold ${max}px ${FONT}`;
    const w = g.measureText(text).width;
    return w <= width ? max : Math.max(28, Math.floor((max * width) / w));
}

/** Evenly spaced points round a rectangle inset by `inset`. */
function perimeter(W, H, inset, gap) {
    const pts = [];
    const x0 = inset, y0 = inset, x1 = W - inset, y1 = H - inset;
    const nx = Math.max(1, Math.round((x1 - x0) / gap));
    const ny = Math.max(1, Math.round((y1 - y0) / gap));
    for (let i = 0; i < nx; i++) pts.push([x0 + ((x1 - x0) * i) / nx, y0]);
    for (let i = 0; i < ny; i++) pts.push([x1, y0 + ((y1 - y0) * i) / ny]);
    for (let i = 0; i < nx; i++) pts.push([x1 - ((x1 - x0) * i) / nx, y1]);
    for (let i = 0; i < ny; i++) pts.push([x0, y1 - ((y1 - y0) * i) / ny]);
    return pts;
}
