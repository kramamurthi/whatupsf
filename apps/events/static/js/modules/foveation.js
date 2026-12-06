/**
 * Foveation — the map is not read evenly, so it is not drawn evenly.
 *
 * Labels are tap targets for their own venue (only while shown).
 *
 * Detail falls off with distance from a focus, the way vision does. Brightness stays put;
 * what changes is how much each part of the screen tells you:
 *
 *   fovea   around the focus: venues carry a short label (who, when, where), and the
 *           wireframe city is fully drawn
 *   middle  plain markers, no labels; the wireframe thins out
 *   edge    venues shrink to small pips, and the wireframe is gone
 *
 * The focus is the selected venue — which is where the music is — while it is on screen,
 * and the middle of the screen otherwise. It eases between the two rather than jumping.
 * Zone radii are fractions of the window's short side, so a phone and a laptop both get a
 * fovea about a third of the way across.
 *
 * Zones only ever restyle markers that change zone, so panning costs a distance check per
 * venue per frame. Labels are re-laid out when the map settles.
 */
import { pickEvent } from './markers.js';

const FOVEA = 0.3;            // radius, as a share of the window's short side
const MIDDLE = 0.62;
const WIRE_FADE = 1.15;       // the wireframe is gone this far past the middle ring
const MAX_LABELS = 6;
const LABEL_GAP_PX = 10;      // from the dot to the label
const SELECTED_GAP_PX = 18;   // clear of the selection beacon's ring
const DOT_CLEAR_PX = 7;       // a label may not cover another venue's dot
const EDGE_PAD_PX = 6;        // labels stay inside the window
const MAX_CHARS = 26;          // longest label line, on a wide screen
const MIN_CHARS = 12;
const LABEL_SHARE = 0.44;      // a label is never wider than this share of the window
const LABEL_H = 30;
const CHAR_W = 6.4;           // rough label width per character, for collisions
const FOCUS_EASE_MS = 380;
const ON_SCREEN_MARGIN = 24;

export class Foveation {
    /**
     * @param {MapManager} mm
     * @param {Function} [onFocus]  ({lat, lng, inner, outer}, redraw) with radii in metres:
     *   where the wireframe should be fully drawn (inner) and gone (outer)
     */
    constructor(mm, { onFocus = () => {} } = {}) {
        this.mm = mm;
        this.onFocus = onFocus;
        this.labels = new Map();     // venue name -> label marker
        this.shown = new Set();
        this.focus = null;           // current focus, lat/lng
        this.target = null;          // what it is easing towards: { key, latlng() }
        this.ease = null;
    }

    attach() {
        const map = this.mm.map;
        map.createPane('labelPane').style.zIndex = 420;   // over the dots, under the selection
        map.getPane('labelPane').style.pointerEvents = 'none';
        map.on('move', () => this.update({ settle: false }));
        map.on('moveend resize', () => this.update());
        this.update();
    }

    /**
     * Recompute the focus and zones. `settle` (the map has stopped) also lays the labels out
     * again and asks for a redraw; mid-pan, the map's own move redraws the wireframe.
     */
    update({ settle = true, redraw = settle } = {}) {
        const map = this.mm.map;
        if (!map || !this.mm.markers.length) return;
        this.retarget();
        const size = map.getSize();
        const short = Math.min(size.x, size.y);
        const inner = FOVEA * short;
        const outer = MIDDLE * short;
        const f = map.latLngToContainerPoint(this.focus);

        for (const marker of this.mm.markers) {
            const p = map.latLngToContainerPoint(marker.getLatLng());
            const d = Math.hypot(p.x - f.x, p.y - f.y);
            marker.focusDistance = d;
            const zone = d < inner ? 'fovea' : d < outer ? 'middle' : 'edge';
            if (zone !== marker.detail) this.mm.markerFactory.setDetail(marker, zone);
        }

        if (settle) this.layoutLabels();
        else this.dropStrayLabels(inner * 1.2);

        const metres = metresPerPixel(map);
        this.onFocus({ lat: this.focus.lat, lng: this.focus.lng, inner: inner * metres, outer: outer * WIRE_FADE * metres }, redraw);
    }

    /** Pick the focus: the selection while it is on screen, else the centre. */
    retarget() {
        const map = this.mm.map;
        const sel = this.mm.selected;
        let target;
        if (sel && this.onScreen(sel.getLatLng())) {
            target = { key: `venue:${sel.venueData.venue}`, latlng: () => sel.getLatLng() };
        } else {
            target = { key: 'centre', latlng: () => map.getCenter() };
        }
        if (!this.target || this.target.key !== target.key) {
            const from = this.focus;
            this.target = target;
            if (from) this.startEase(from);
        }
        if (this.ease) {
            const t = Math.min(1, (performance.now() - this.ease.start) / FOCUS_EASE_MS);
            const e = t * t * (3 - 2 * t);
            const to = this.target.latlng();
            this.focus = L.latLng(this.ease.from.lat + (to.lat - this.ease.from.lat) * e, this.ease.from.lng + (to.lng - this.ease.from.lng) * e);
            if (t >= 1) this.ease = null;
        } else {
            this.focus = this.target.latlng();
        }
    }

    startEase(from) {
        this.ease = { from, start: performance.now() };
        const step = () => {
            if (!this.ease) return;
            this.update({ settle: false, redraw: true });
            if (this.ease) requestAnimationFrame(step);
            else this.update();
        };
        requestAnimationFrame(step);
    }

    onScreen(latlng) {
        const p = this.mm.map.latLngToContainerPoint(latlng);
        const size = this.mm.map.getSize();
        return p.x >= ON_SCREEN_MARGIN && p.y >= ON_SCREEN_MARGIN && p.x <= size.x - ON_SCREEN_MARGIN && p.y <= size.y - ON_SCREEN_MARGIN;
    }

    /**
     * Label the fovea, nearest first, selection always first. A label goes right of its dot,
     * or left if that is blocked; it is skipped if both sides would leave the window, cover
     * another venue's dot, or overlap a label already placed.
     */
    layoutLabels() {
        const map = this.mm.map;
        const size = map.getSize();
        // Labels keep clear of lit venues' dots; a dark venue's pip may sit under one.
        const dots = this.mm.markers
            .filter((m) => (m.detail !== 'edge' && !m.isDark) || m.isSelected)
            .map((m) => {
                const p = map.latLngToContainerPoint(m.getLatLng());
                const r = m.isSelected ? SELECTED_GAP_PX - 2 : DOT_CLEAR_PX;
                return { m, rect: { x0: p.x - r, x1: p.x + r, y0: p.y - r, y1: p.y + r } };
            });
        const minutes = this.mm.cityMinutes;
        const candidates = this.mm.markers
            .filter((m) => m.detail === 'fovea' || m.isSelected)
            .map((m) => ({ m, pick: minutes == null ? null : pickEvent(m.venueData, minutes) }))
            .filter(({ m, pick }) => pick && (pick.event.eventName || '').trim() && (pick.status !== 'past' || m.isSelected))
            .sort((a, b) => (b.m.isSelected - a.m.isSelected) || (a.m.focusDistance - b.m.focusDistance));

        const chars = Math.max(MIN_CHARS, Math.min(MAX_CHARS, Math.floor((size.x * LABEL_SHARE - 16) / CHAR_W)));
        const placed = [];
        const keep = new Set();
        for (const { m, pick } of candidates) {
            if (keep.size >= MAX_LABELS) break;
            const p = map.latLngToContainerPoint(m.getLatLng());
            const text = labelText(m.venueData, pick, chars);
            const w = Math.max(text.top.length, text.sub.length) * CHAR_W + 16;
            const gap = m.isSelected ? SELECTED_GAP_PX : LABEL_GAP_PX;
            let side = null;
            for (const s of ['right', 'left']) {
                const x0 = s === 'right' ? p.x + gap : p.x - gap - w;
                const rect = { x0, x1: x0 + w, y0: p.y - LABEL_H / 2, y1: p.y + LABEL_H / 2 };
                const inside = rect.x0 >= EDGE_PAD_PX && rect.x1 <= size.x - EDGE_PAD_PX
                    && rect.y0 >= EDGE_PAD_PX && rect.y1 <= size.y - EDGE_PAD_PX;
                const clear = inside
                    && !placed.some((r) => overlaps(r, rect))
                    && !dots.some((d) => d.m !== m && overlaps(d.rect, rect));
                if (clear) {
                    side = s;
                    placed.push(rect);
                    break;
                }
            }
            if (!side) continue;
            keep.add(m.venueData.venue);
            this.showLabel(m, text, side, gap);
        }
        for (const name of [...this.shown]) if (!keep.has(name)) this.hideLabel(name);
    }

    /** While panning, take down labels whose venue has drifted out of the fovea. */
    dropStrayLabels(limit) {
        for (const name of [...this.shown]) {
            const m = this.mm.markerForVenue(name);
            if (!m || (m.focusDistance > limit && !m.isSelected)) this.hideLabel(name);
        }
    }

    showLabel(marker, text, side, gap) {
        const name = marker.venueData.venue;
        let label = this.labels.get(name);
        // A label to the right of its dot is offset by its left edge, and vice versa.
        const edge = side === 'right' ? 'left' : 'right';
        const html = `<div class="fov-label__box" style="${edge}: ${gap}px"><b>${escapeHtml(text.top)}</b><span>${escapeHtml(text.sub)}</span></div>`;
        const className = `fov-label fov-label--${side}`;
        if (!label) {
            label = L.marker(marker.getLatLng(), {
                pane: 'labelPane',
                keyboard: false,
                icon: L.divIcon({ className, html, iconSize: [0, 0] }),
            }).addTo(this.mm.map);
            // A tap on a label means its venue — never whatever happens to be nearest, and
            // never the map underneath.
            label.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.mm.selectVenue(name);
            });
            this.labels.set(name, label);
        } else if (label.html !== html || label.className !== className) {
            label.setIcon(L.divIcon({ className, html, iconSize: [0, 0] }));
        }
        label.html = html;
        label.className = className;
        // Next frame, so a new label fades in rather than appearing.
        requestAnimationFrame(() => label.getElement()?.classList.add('is-on'));
        this.shown.add(name);
    }

    hideLabel(name) {
        this.labels.get(name)?.getElement()?.classList.remove('is-on');
        this.shown.delete(name);
    }
}

function labelText(venue, pick, chars) {
    const artist = (pick.event.eventName || '').trim();
    const when = pick.status === 'live' ? 'LIVE' : pick.status === 'past' ? 'EARLIER' : (pick.event.eventTime || '').trim();
    return { top: clip(artist, chars), sub: clip([when, venue.venue].filter(Boolean).join(' · '), chars) };
}

function clip(text, chars) {
    return text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text;
}

function overlaps(a, b) {
    return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** Ground metres per CSS pixel at the map's centre. */
function metresPerPixel(map) {
    const size = map.getSize();
    const a = map.containerPointToLatLng([0, size.y / 2]);
    const b = map.containerPointToLatLng([100, size.y / 2]);
    return a.distanceTo(b) / 100;
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
