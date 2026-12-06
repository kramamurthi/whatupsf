/**
 * Marker language for the citywide view.
 *
 * Every venue on the map is somewhere you could actually go, so every venue is legible:
 * magenta means "happening now", the cool blues carry the rest of tonight, and a venue with
 * no music at all is a small red cross rather than a dot. States are separated by hue, weight,
 * size and shape rather than by fading the quiet ones out — a marker too dim to see is a venue
 * the map is hiding from you.
 *
 * Radii are in pixels rather than metres, so a venue is the same size on screen at any zoom:
 * the views that can zoom (theme.js) keep markers as targets, not as scale objects.
 *
 * Far from the focus (foveation.js) a marker keeps its hue but drops to a small pip without
 * its halo, and a dark venue's cross is not drawn at all: still findable, just quieter.
 */
import { toCityMinutes } from './city-time.js';

// How long a set is assumed to run when nothing follows it, so the last act of the night still
// reads as live for a sensible while.
const ASSUMED_SET_MINUTES = 90;

const INK = {
    // Deliberately tinted rather than grey. The basemap is desaturated near-black, so a grey
    // dot on it has almost no chroma to separate it from a street or a building footprint.
    quiet: '#7d93b3',
    past: '#8fa8cc',
    upcoming: '#6cb6ff',
    live: '#ff2bd6',
};

// The selection beacon. Kept off the live magenta so "selected" never reads as "live".
export const SELECTED = '#ffb547';

// The night ink above, as a palette. Lighter themes bring their own (theme.js).
const NIGHT = { ...INK, selected: SELECTED, selectedFill: '#ffffff' };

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
    /** @param {Object} [palette]  { live, upcoming, past, quiet, selected, selectedFill } */
    constructor(palette = null) {
        this.ink = palette || NIGHT;
    }

    /** A venue marker. Style is applied separately so city-time changes never rebuild layers. */
    create(venue, pane) {
        // No music tonight is fixed for the night, not a function of the clock, so the shape
        // can be decided once here: a red cross instead of a dot.
        if (!timeline(venue).length) return this.createCross(venue, pane);
        const marker = L.circleMarker([venue.lat, venue.lng], {
            pane,
            className: 'venue-mark',
            interactive: true,
            bubblingMouseEvents: false,
        });
        marker.venueData = venue;
        marker.isSelected = false;
        return marker;
    }

    /** A small red X for a venue with nothing on tonight. Not a path, so it has no setStyle. */
    createCross(venue, pane) {
        const marker = L.marker([venue.lat, venue.lng], {
            pane,
            icon: L.divIcon({
                className: 'venue-x',
                html: '<svg viewBox="0 0 10 10"><path d="M2 2L8 8M8 2L2 8"/></svg>',
                iconSize: [10, 10],
                iconAnchor: [5, 5],
            }),
            keyboard: false,
            bubblingMouseEvents: false,
        });
        marker.venueData = venue;
        marker.isSelected = false;
        marker.isCross = true;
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
     * Paint a marker for its state. Kept as pure style updates on an existing layer so that
     * scrubbing time animates rather than tearing markers down and rebuilding them.
     */
    applyState(marker, state) {
        marker.markerState = state;
        const el = marker.getElement();
        if (el) {
            el.classList.toggle('is-selected', !!marker.isSelected);
            el.classList.toggle('is-far', marker.detail === 'edge' && !marker.isSelected);
        }
        if (marker.isCross) return;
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
        // Each state is a solid, filled dot. Size and hue carry the difference; opacity is
        // only used to soften what is already over, never to make a venue hard to find.
        const INK = this.ink;
        const style = {
            live: { radius: 5.5, color: INK.live, weight: 3.5, opacity: 0.32, fillColor: INK.live, fillOpacity: 1 },
            upcoming: { radius: 5, color: INK.upcoming, weight: 1.6, opacity: 1, fillColor: INK.upcoming, fillOpacity: 0.92 },
            past: { radius: 4, color: INK.past, weight: 1.4, opacity: 0.95, fillColor: INK.past, fillOpacity: 0.75 },
            quiet: { radius: 3.5, color: INK.quiet, weight: 1.3, opacity: 0.95, fillColor: INK.quiet, fillOpacity: 0.8 },
        }[state] || {};
        if (marker.detail === 'edge') {
            style.radius = Math.max(EDGE_MIN, style.radius * EDGE_SCALE);
            style.weight = 0;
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
        if (marker.isCross) marker.setZIndexOffset(selected ? 1000 : 0);
        // Stacking is handled with bringToFront() within the events pane rather than moving the
        // path between panes — Leaflet owns that DOM and reparenting it fights redraws.
        this.applyState(marker, marker.markerState || 'quiet');
    }
}
