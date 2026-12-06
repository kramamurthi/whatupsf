/**
 * Visualizer — something to watch while the music plays, in the dock either side of the keys.
 *
 * The audio comes from a YouTube iframe, and the browser does not let a page read another
 * origin's audio, so there is no real signal to meter. What is drawn is a stand-in: a beat at
 * the act's BPM (from the listings), with seeded noise on top, a little different in each
 * channel. It moves only while music is actually playing and settles when it stops — so it is
 * honest about *whether* there is sound, if not about its exact shape.
 *
 * One look per theme (theme.js `viz`):
 *   'wave'  an oscilloscope trace
 *   'vu'    two Soviet-era analog VU meters, Л and П
 *   'led'   80s stereo LED bars, L and R, filling left to right
 */

const DEFAULT_BPM = 120;
const KEY_GAP_PX = 12;          // clear space either side of the transport keys

export class Visualizer {
    /**
     * @param {HTMLElement} host  fills the transport row, behind the keys
     * @param {HTMLElement} keys  the keys to leave room for
     * @param {Object} opts  { kind: 'wave'|'vu'|'led', ink: CSS colour for 'wave' }
     */
    constructor(host, keys, { kind, ink }) {
        this.host = host;
        this.keys = keys;
        this.kind = kind;
        this.ink = ink;
        this.canvas = document.createElement('canvas');
        host.appendChild(this.canvas);
        this.ctx = this.canvas.getContext('2d');
        this.bpm = DEFAULT_BPM;
        this.playing = false;
        this.raf = 0;
        this.last = 0;
        this.t = 0;
        // Displayed values, each with its own ballistics: [left, right].
        this.level = [0, 0];
        this.velocity = [0, 0];
        this.peak = [0, 0];
        this.peakAge = [0, 0];
        this.noise = [new SmoothNoise(7), new SmoothNoise(31)];
        this.still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

        this.resize();
        if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(host);
        else window.addEventListener('resize', () => this.resize());
    }

    setBpm(bpm) {
        this.bpm = bpm > 40 && bpm < 240 ? bpm : DEFAULT_BPM;
    }

    setPlaying(playing) {
        this.playing = !!playing;
        if (this.still) {
            // Reduced motion: one still frame, at a plausible level or at rest.
            const v = this.playing ? 0.6 : 0;
            this.level = [v, v * 0.92];
            this.peak = [...this.level];
            this.draw();
            return;
        }
        this.start();
    }

    start() {
        if (this.raf) return;
        this.last = performance.now();
        const tick = (now) => {
            const dt = Math.min(0.05, (now - this.last) / 1000);
            this.last = now;
            this.step(dt);
            this.draw();
            // Keep going while playing, or until the display has settled after a stop.
            const moving = this.playing || this.level.some((v) => v > 0.002) || this.peak.some((v) => v > 0.002);
            this.raf = moving ? requestAnimationFrame(tick) : 0;
        };
        this.raf = requestAnimationFrame(tick);
    }

    /** Advance the stand-in signal and each display's ballistics by dt seconds. */
    step(dt) {
        this.t += dt;
        for (let ch = 0; ch < 2; ch++) {
            const target = this.playing ? this.signal(ch) : 0;
            if (this.kind === 'vu') {
                // A VU needle is a damped mass on a spring: ~300ms to come up, a little
                // overshoot, and a slow fall.
                const k = 120;
                const c = 2 * Math.sqrt(k) * 0.82;
                this.velocity[ch] += (k * (target - this.level[ch]) - c * this.velocity[ch]) * dt;
                this.level[ch] = clamp(this.level[ch] + this.velocity[ch] * dt, 0, 1.08);
            } else if (this.kind === 'led') {
                // LED bars: instant attack, steady release, and a peak that holds then drops.
                this.level[ch] = target > this.level[ch] ? target : Math.max(target, this.level[ch] - dt * 1.6);
                if (this.level[ch] >= this.peak[ch]) {
                    this.peak[ch] = this.level[ch];
                    this.peakAge[ch] = 0;
                } else {
                    this.peakAge[ch] += dt;
                    if (this.peakAge[ch] > 0.7) this.peak[ch] = Math.max(this.level[ch], this.peak[ch] - dt * 0.9);
                }
            } else {
                // The trace's amplitude: quick up, a touch slower down.
                const rate = target > this.level[ch] ? 18 : 6;
                this.level[ch] += (target - this.level[ch]) * Math.min(1, rate * dt);
            }
        }
    }

    /** The stand-in signal for a channel, 0..1: a kick on the beat, an off-beat hat, noise. */
    signal(ch) {
        const beat = (this.t * this.bpm) / 60 + ch * 0.03;
        const kick = Math.exp(-(beat % 1) * 5.5);
        const hat = Math.exp(-((beat + 0.5) % 1) * 10) * 0.35;
        const swell = 0.5 + 0.5 * Math.sin(this.t * 0.23 + ch * 1.7);    // phrases come and go
        const n = this.noise[ch].at(this.t * 6);
        return clamp(0.28 + 0.38 * kick + 0.12 * hat + 0.22 * n + 0.12 * swell, 0, 1);
    }

    resize() {
        const rect = this.host.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const dpr = window.devicePixelRatio || 1;
        this.w = rect.width;
        this.h = rect.height;
        this.canvas.width = Math.round(rect.width * dpr);
        this.canvas.height = Math.round(rect.height * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // The two side areas, either side of the keys.
        const k = this.keys.getBoundingClientRect();
        const x0 = Math.max(0, k.left - rect.left - KEY_GAP_PX);
        const x1 = Math.min(rect.width, k.right - rect.left + KEY_GAP_PX);
        this.sides = [{ x: 0, w: x0 }, { x: x1, w: rect.width - x1 }];
        this.draw();
    }

    draw() {
        if (!this.w) return;
        this.ctx.clearRect(0, 0, this.w, this.h);
        if (this.kind === 'vu') this.drawVu();
        else if (this.kind === 'led') this.drawLed();
        else this.drawWave();
    }

    // --- 'wave': Catch me if you Pan -----------------------------------------------------

    drawWave() {
        const { ctx, h } = this;
        const mid = h / 2;
        const t = this.t;
        this.sides.forEach((side, ch) => {
            if (side.w < 24) return;
            const amp = this.level[ch] * (h / 2 - 4);
            const trace = (alpha, lag, width) => {
                ctx.beginPath();
                for (let i = 0; i <= side.w; i += 2) {
                    const u = i / side.w;
                    // Tapered at both ends, so each half fades out towards the keys and the edge.
                    const env = Math.sin(Math.PI * u) ** 1.2;
                    const x = side.x + i;
                    const tt = t - lag;
                    const y = mid + amp * env * (
                        0.6 * Math.sin(x * 0.11 + tt * 9.0) +
                        0.3 * Math.sin(x * 0.29 - tt * 13.0 + ch) +
                        0.18 * Math.sin(x * 0.53 + tt * 21.0)
                    );
                    if (i === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.globalAlpha = alpha;
                ctx.lineWidth = width;
                ctx.strokeStyle = this.ink;
                ctx.stroke();
            };
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            trace(0.22, 0.06, 1.5);                         // an afterglow just behind
            trace(this.playing || amp > 0.5 ? 0.95 : 0.35, 0, 2);
            ctx.globalAlpha = 1;
        });
    }

    // --- 'vu': There will be Concrete ----------------------------------------------------

    drawVu() {
        this.sides.forEach((side, ch) => {
            const mw = Math.min(side.w - 6, 104);
            const mh = Math.min(this.h - 8, 50);
            if (mw < 56) return;
            // Each meter hugs the keys, so the pair reads as one instrument.
            const x = ch === 0 ? side.x + side.w - mw - 3 : side.x + 3;
            const y = (this.h - mh) / 2 - 1;
            this.meter(x, y, mw, mh, this.level[ch], ch === 0 ? 'Л' : 'П');
        });
    }

    meter(x, y, w, h, value, label) {
        const { ctx } = this;
        // Black slab shadow, then the cream face with a hard black edge.
        ctx.fillStyle = '#111';
        ctx.fillRect(x + 3, y + 3, w, h);
        ctx.fillStyle = '#efe7cf';
        ctx.fillRect(x, y, w, h);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#111';
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 2, y + 2, w - 4, h - 4);
        ctx.clip();

        // The scale is an arc around a pivot set below the face, so it reads flat and wide.
        const cx = x + w / 2;
        const cy = y + h * 1.3;
        const r = h * 0.98;
        const SPAN = 0.64;                                  // radians either side of vertical
        const angle = (p) => -Math.PI / 2 - SPAN + 2 * SPAN * p;
        // dB marks at their places on a VU scale (0 VU at 0.78 of the way).
        const marks = [[-20, 0], [-10, 0.24], [-7, 0.36], [-5, 0.47], [-3, 0.6], [-2, 0.67], [-1, 0.73], [0, 0.78], [1, 0.85], [2, 0.92], [3, 1]];

        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#111';
        ctx.beginPath();
        ctx.arc(cx, cy, r, angle(0), angle(0.78));
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#d92b1c';
        ctx.beginPath();
        ctx.arc(cx, cy, r + 1, angle(0.78), angle(1));
        ctx.stroke();

        ctx.font = '700 6.5px "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const [db, p] of marks) {
            const a = angle(p);
            const major = db === -20 || db === -10 || db === -5 || db === 0 || db === 3;
            const len = major ? 5 : 3;
            ctx.strokeStyle = db > 0 ? '#d92b1c' : '#111';
            ctx.lineWidth = major ? 1.4 : 1;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
            ctx.lineTo(cx + Math.cos(a) * (r + len), cy + Math.sin(a) * (r + len));
            ctx.stroke();
            if (major) {
                ctx.fillStyle = db > 0 ? '#d92b1c' : '#111';
                // Numbers sit inside the arc, where the face has room for them.
                ctx.fillText(db > 0 ? `+${db}` : String(Math.abs(db)), cx + Math.cos(a) * (r - 7), cy + Math.sin(a) * (r - 7));
            }
        }

        ctx.font = '900 8px "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.fillStyle = '#111';
        ctx.fillText('VU', cx, y + h - 12);
        ctx.textAlign = 'left';
        ctx.font = '900 9px "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.fillText(label, x + 6, y + h - 9);

        // The needle, from below the face up through the scale.
        const a = angle(clamp(value, -0.02, 1.06));
        ctx.strokeStyle = '#111';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a) * (r + 6), cy + Math.sin(a) * (r + 6));
        ctx.stroke();
        ctx.restore();

        // The pivot housing along the bottom edge.
        ctx.fillStyle = '#111';
        ctx.fillRect(cx - 9, y + h - 5, 18, 4);
    }

    // --- 'led': Escape from the Matrix ---------------------------------------------------

    drawLed() {
        const { ctx } = this;
        const SEG_W = 4;
        const SEG_GAP = 2;
        const SEG_H = 10;
        this.sides.forEach((side, ch) => {
            const labelW = 12;
            const count = Math.min(18, Math.floor((side.w - labelW - 8) / (SEG_W + SEG_GAP)));
            if (count < 6) return;
            const barW = labelW + count * (SEG_W + SEG_GAP);
            const x = ch === 0 ? side.x + side.w - barW - 4 : side.x + 4;
            const y = this.h / 2 - SEG_H / 2 - 3;

            ctx.font = '700 9px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';
            ctx.fillStyle = 'rgba(57,255,106,.75)';
            ctx.fillText(ch === 0 ? 'L' : 'R', x, y + SEG_H / 2 + 0.5);

            const lit = Math.round(this.level[ch] * count);
            const peak = Math.min(count - 1, Math.round(this.peak[ch] * count) - 1);
            for (let i = 0; i < count; i++) {
                const p = i / count;
                const colour = p >= 0.86 ? '#ff3b30' : p >= 0.68 ? '#ffb000' : '#39ff6a';
                const on = i < lit || (i === peak && this.peak[ch] > 0.02);
                ctx.fillStyle = colour;
                ctx.globalAlpha = on ? 1 : 0.13;
                ctx.shadowColor = colour;
                ctx.shadowBlur = on ? 6 : 0;
                ctx.fillRect(x + labelW + i * (SEG_W + SEG_GAP), y, SEG_W, SEG_H);
            }
            ctx.globalAlpha = 1;
            ctx.shadowBlur = 0;

            // A printed dB legend under the bar, the way the decks had it.
            ctx.font = '600 6px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
            ctx.fillStyle = 'rgba(57,255,106,.45)';
            ctx.textAlign = 'center';
            const at = (p) => x + labelW + p * count * (SEG_W + SEG_GAP);
            for (const [txt, p] of [['-20', 0.05], ['-10', 0.35], ['-5', 0.55], ['0', 0.78], ['+3', 0.95]]) {
                ctx.fillText(txt, at(p), y + SEG_H + 7);
            }
        });
    }
}

/** Smooth value noise, 0..1, from a fixed seed: the same wander on every visit. */
class SmoothNoise {
    constructor(seed) {
        this.values = Array.from({ length: 64 }, (_, i) => fract(Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453));
    }

    at(x) {
        const i = Math.floor(x);
        const f = x - i;
        const a = this.values[i & 63];
        const b = this.values[(i + 1) & 63];
        const s = f * f * (3 - 2 * f);
        return a + (b - a) * s;
    }
}

function fract(x) {
    return x - Math.floor(x);
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}
