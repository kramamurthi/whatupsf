/**
 * Marker language for the citywide view.
 *
 * Two kinds of mark. A venue with something on tonight is a dot in one colour per theme,
 * chosen to stand off that theme's basemap: it says "something is here tonight", and what and
 * when is the label's and the dock's job — live or not, it looks the same. A venue with
 * nothing tonight is a small, low-contrast dot: there if you look for it, never competing.
 * The only mark that looks different again is the selection.
 *
 * Radii are in pixels rather than metres, so a venue is the same size on screen at any zoom:
 * the views that can zoom (theme.js) keep markers as targets, not as scale objects.
 *
 * Far from the focus (foveation.js) a marker keeps its colour but drops to a small pip:
 * still findable, just quieter.
 */
import { toCityMinutes } from './city-time.js';

// How long a set is assumed to run when nothing follows it, so the last act of the night still
// reads as live for a sensible while.
const ASSUMED_SET_MINUTES = 90;

// The selection beacon, amber against the night marks' magenta.
export const SELECTED = '#ffb547';

// The night palette. Magenta sits opposite the wireframe city's green and well clear of the
// near-black basemap; a soft ring of its own colour gives it presence without an outline.
// Lighter themes bring their own palettes (theme.js).
const NIGHT = {
    dot: '#ff2bd6',
    ring: '#ff2bd6',
    ringWeight: 3.5,
    ringOpacity: 0.35,
    radius: 5.5,
    selected: SELECTED,
    selectedFill: '#ffffff',
    // Nothing on tonight: a slate pip, a step up from the basemap and no more.
    dark: { radius: 3, fill: '#4f5a69', ring: '#4f5a69', weight: 0, opacity: 0 },
};

// Out at the edge of the view, a dot is drawn this much smaller, and never smaller than EDGE_MIN.
const EDGE_SCALE = 0.55;
const EDGE_MIN = 2;

// The visible dot stays small so the city reads as a city, but a 5px dot is nowhere near a
// usable touch target. Taps are carried by a transparent disc of this radius underneath it.
export const HIT_RADIUS = 14;

/** Parse publish.json's "8:00 PM" into minutes since midnight, or null. */
export function parseClockToMinutes(text) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)\s*$/i.exec(text || '');
    if (!m) return null;
    const hour = (parseInt(m[1], 10) % 12) + (/pm/i.test(m[3]) ? 12 : 0);
    return hour * 60 + parseInt(m[2], 10);
}

/** Is anything on at this venue tonight? Venues with nothing are not drawn. */
export function hasListings(venue) {
    return timeline(venue).length > 0;
}

/** Tonight's events at a venue, on the evening scale, earliest first. */
function timeline(venue) {
    return (venue.events || [])
        .map((e) => ({ event: e, min: toCityMinutes(parseClockToMinutes(e.eventTime)) }))
        .filter((x) => x.min !== null && (x.event.eventName || '').trim() !== '')
        .sort((a, b) => a.min - b.min);
}

/**
 * What is going on at a venue at a given city time.
 * @returns {'live'|'upcoming'|'past'|'quiet'}
 */
export function venueState(venue, cityMinutes) {
    const list = timeline(venue);
    if (!list.length) return 'quiet';
    const endOf = (i) => (i + 1 < list.length ? list[i + 1].min : list[i].min + ASSUMED_SET_MINUTES);
    for (let i = 0; i < list.length; i++) {
        if (list[i].min <= cityMinutes && cityMinutes < endOf(i)) return 'live';
    }
    if (list.some((x) => x.min > cityMinutes)) return 'upcoming';
    return 'past';
}

/**
 * The one act worth naming at a venue for a given city time, with a human label.
 * @returns {{event: Object, status: string, label: string}|null}
 */
export function pickEvent(venue, cityMinutes) {
    const list = timeline(venue);
    if (!list.length) return null;

    const endOf = (i) => (i + 1 < list.length ? list[i + 1].min : list[i].min + ASSUMED_SET_MINUTES);

    let idx = list.findIndex((x, i) => x.min <= cityMinutes && cityMinutes < endOf(i));
    let status = 'live';
    if (idx === -1) {
        idx = list.findIndex((x) => x.min > cityMinutes);
        status = idx === -1 ? 'past' : 'upcoming';
        if (idx === -1) idx = list.length - 1;
    }

    const chosen = list[idx];
    let label;
    if (status === 'live') {
        label = 'LIVE NOW';
    } else if (status === 'upcoming') {
        const mins = Math.round(chosen.min - cityMinutes);
        // "Starts in 20 min" is useful; "starts in 260 min" is not — past an hour, name the time.
        label = mins <= 60 ? `STARTS IN ${mins} MIN` : `TONIGHT · ${chosen.event.eventTime}`;
    } else {
        label = 'EARLIER TONIGHT';
    }

    return { event: chosen.event, status, label };
}

export class MarkerFactory {
    /**
     * @param {Object} [palette]  { dot, ring, ringWeight, ringOpacity, radius, selected,
     *   selectedFill, dark }: the fill, the edge around it, the selection's ring and core, and
     *   `dark` = { radius, fill, ring, weight, opacity } for venues with nothing tonight
     */
    constructor(palette = null) {
        this.ink = palette || NIGHT;
    }

    /** A venue marker. Style is applied separately so city-time changes never rebuild layers. */
    create(venue, pane) {
        const marker = L.circleMarker([venue.lat, venue.lng], {
            pane,
            className: 'venue-mark',
            interactive: true,
            bubblingMouseEvents: false,
        });
        marker.venueData = venue;
        marker.isSelected = false;
        // Nothing on tonight is fixed for the night, not a function of the clock.
        marker.isDark = !hasListings(venue);
        return marker;
    }

    /**
     * The tap target for a venue: an invisible disc wide enough for a fingertip, so the
     * visible dot can stay small without becoming unhittable on a phone.
     *
     * It is transparent rather than absent because Leaflet hit-tests the painted shape; the
     * `.venue-hit` rule in the page CSS forces `pointer-events` back on for a zero-opacity
     * fill, which is the part browsers would otherwise skip.
     */
    createHitArea(venue, pane) {
        const hit = L.circleMarker([venue.lat, venue.lng], {
            pane,
            className: 'venue-hit',
            radius: HIT_RADIUS,
            stroke: false,
            fillOpacity: 0,
            interactive: true,
            bubblingMouseEvents: false,
        });
        hit.venueData = venue;
        return hit;
    }

    /**
     * Paint a marker. Its state is remembered but not drawn: live or not, a venue looks the
     * same. Kept as pure style updates on an existing layer, never a rebuild.
     */
    applyState(marker, state) {
        marker.markerState = state;
        marker.getElement()?.classList.toggle('is-selected', !!marker.isSelected);
        if (marker.isSelected) {
            // Deliberately the loudest thing on the map: a solid white core with a hard accent
            // edge, glowing via the `.is-selected` rule in the page CSS.
            marker.setStyle({
                radius: 7,
                color: this.ink.selected,
                weight: 2.8,
                opacity: 1,
                fillColor: this.ink.selectedFill,
                fillOpacity: 1,
            });
            return;
        }
        const ink = this.ink;
        if (marker.isDark) {
            const d = ink.dark;
            marker.setStyle({
                radius: marker.detail === 'edge' ? Math.max(EDGE_MIN, d.radius * EDGE_SCALE) : d.radius,
                color: d.ring,
                weight: d.weight,
                opacity: d.opacity,
                fillColor: d.fill,
                fillOpacity: 1,
            });
            return;
        }
        const style = {
            radius: ink.radius,
            color: ink.ring,
            weight: ink.ringWeight,
            opacity: ink.ringOpacity,
            fillColor: ink.dot,
            fillOpacity: 1,
        };
        if (marker.detail === 'edge') {
            style.radius = Math.max(EDGE_MIN, style.radius * EDGE_SCALE);
            // A glow ring is dropped out here; a hard outline thins but stays, because on a
            // light basemap it is what keeps the pip off the streets.
            style.weight = ink.ringOpacity < 1 ? 0 : 1;
        }
        marker.setStyle(style);
    }

    /** How much detail a marker gets: 'fovea' | 'middle' | 'edge' (see foveation.js). */
    setDetail(marker, detail) {
        marker.detail = detail;
        this.applyState(marker, marker.markerState || 'quiet');
    }

    setSelected(marker, selected) {
        marker.isSelected = !!selected;
        // Stacking is handled with bringToFront() within the events pane rather than moving the
        // path between panes — Leaflet owns that DOM and reparenting it fights redraws.
        this.applyState(marker, marker.markerState || 'quiet');
    }
}
