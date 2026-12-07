/**
 * MapManager — the city window.
 *
 * How the window moves depends on the theme's view (theme.js):
 *
 *   'fixed'   pan freely, but the scale never changes. The city moves underneath a stable
 *             frame rather than the frame jumping around the city.
 *   'free'    pan and zoom.
 *   'locked'  neither: every venue fitted to the window, refitted when the window resizes.
 *
 * In every view, nothing the app does on its own changes zoom — not selection, not
 * recentring, not the jukebox. Only the user's own gestures do, where the view allows them.
 */
import { MarkerFactory, venueState, hasListings } from './markers.js';
import { Foveation } from './foveation.js';

// ~9.5 m/px at San Francisco's latitude, so a portrait phone frames roughly a third of the
// city across. Fractional zoom needs zoomSnap: 0; it downscales z14 tiles, which stays crisp.
const FIXED_ZOOM = 13.7;
// The 'free' view: out to the whole city, in to the block.
const FREE_MIN_ZOOM = 12;
const FREE_MAX_ZOOM = 18;
// The 'locked' view keeps Ocean Beach and the Embarcadero this far in from the window's sides.
const LOCK_EDGE_PX = 6;
// In the 'locked' view a tap anywhere picks the nearest venue within this many pixels.
const NEAREST_PX = 72;

const SF_CENTER = [37.7735, -122.4300];

// Keep exploration in San Francisco without a hard wall at the edge.
const SF_BOUNDS = L.latLngBounds([37.700, -122.530], [37.835, -122.345]);
// The city itself, its "7x7" miles: Ocean Beach to the Embarcadero, the county line to the
// Golden Gate.
const SF_CITY = L.latLngBounds([37.7080, -122.5150], [37.8110, -122.3560]);
// What the locked view must always show: the city's full width, from the north shore down to
// about Cesar Chavez Street. The quiet south of the city is not worth the scale it costs.
const SF_FRAME = L.latLngBounds([37.7350, -122.5150], [37.8110, -122.3560]);

export class MapManager {
    /** @param {Object} theme  from theme.js: { tiles, view, palette } */
    constructor(mapElementId, stadiaApiKey, theme) {
        this.mapElementId = mapElementId;
        this.stadiaApiKey = stadiaApiKey;
        this.theme = theme;
        this.locked = theme.view === 'locked';
        this.map = null;
        this.markerFactory = new MarkerFactory(theme.palette);
        this.markers = [];
        this.hitAreas = [];
        this.selected = null;
        this.cityMinutes = null;
        this.userMarker = null;
        this.userCircle = null;
        this.userPosition = null;
        this.routeLine = null;
        this.routeDest = null;
        this.onSelect = () => {};
        this.foveation = new Foveation(this);
    }

    initialize() {
        this.map = L.map(this.mapElementId, { ...this.viewOptions(), zoomSnap: 0, zoomControl: false, attributionControl: true });
        // Leaflet's own credit is optional; the map data credits are not. Without it the line
        // is short enough to stay clear of the recenter button on a phone.
        this.map.attributionControl.setPrefix(false);

        // Layer order, declared up front so a future atmospheric layer can be inserted without
        // touching event rendering: basemap < fog < taps < events < selection < interface.
        this.map.createPane('fogPane').style.zIndex = 350;      // reserved, empty for now
        this.map.getPane('fogPane').style.pointerEvents = 'none';
        // Every tap target lives together beneath every dot. Interleaving them would let one
        // venue's target sit on top of a neighbour's dot and swallow taps meant for it.
        // The driving route between venues sits under every tap target and dot.
        this.map.createPane('routePane').style.zIndex = 380;
        this.map.getPane('routePane').style.pointerEvents = 'none';
        this.map.createPane('hitPane').style.zIndex = 390;
        this.map.createPane('eventsPane').style.zIndex = 400;
        this.map.createPane('selectPane').style.zIndex = 450;

        const style = this.theme.tiles;
        L.tileLayer(
            `https://tiles.stadiamaps.com/tiles/${style}/{z}/{x}/{y}{r}.png?api_key=${this.stadiaApiKey}`,
            {
                maxZoom: 20,
                detectRetina: true,
                attribution:
                    (style.startsWith('stamen') ? '© <a href="https://stamen.com/" target="_blank" rel="noopener">Stamen Design</a> ' : '') +
                    '© <a href="https://www.stadiamaps.com/" target="_blank" rel="noopener">Stadia Maps</a> ' +
                    '© <a href="https://openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> ' +
                    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
            }
        ).addTo(this.map);

        // Any touch, drag, click or wheel on the map counts as the user using it (see
        // touchedWithin): the music should not move the map out from under them.
        for (const type of ['pointerdown', 'wheel']) {
            this.map.getContainer().addEventListener(type, () => { this.touchedAt = performance.now(); }, { passive: true });
        }

        // Tapping empty map clears the selection rather than leaving a stale highlight. In
        // the locked view the whole city is small on screen, so a tap means "the venue
        // nearest here" instead: nobody has to hit a 5px dot.
        this.map.on('click', (e) => {
            const near = this.locked ? this.nearestMarker(e.containerPoint) : null;
            if (near) this.selectMarker(near);
            else this.clearSelection();
        });

        // Leaflet only re-measures on window resize, but the city window also changes size
        // when the dock lays out under it. A stale size puts Leaflet's centre off the visual
        // centre and makes anything sized from getSize() overflow the window.
        if (window.ResizeObserver) {
            new ResizeObserver(() => {
                this.map.invalidateSize({ pan: false });
                // Only a real change in the window's size refits the locked view; nothing
                // else may move it.
                if (this.locked) this.fitLocked();
            }).observe(this.map.getContainer());
        }

        return this.map;
    }

    /** Leaflet options for the theme's view. */
    viewOptions() {
        if (this.theme.view === 'free') {
            return {
                center: SF_CENTER,
                zoom: FIXED_ZOOM,
                minZoom: FREE_MIN_ZOOM,
                maxZoom: FREE_MAX_ZOOM,
                zoomDelta: 0.5,
                wheelPxPerZoomLevel: 90,
                keyboard: true,
                maxBounds: SF_BOUNDS,
                maxBoundsViscosity: 0.6,
            };
        }
        if (this.locked) {
            // Zoom is pinned in fitLocked() once the venues are known.
            return {
                center: SF_CENTER,
                zoom: FREE_MIN_ZOOM,
                dragging: false,
                scrollWheelZoom: false,
                doubleClickZoom: false,
                touchZoom: false,
                boxZoom: false,
                keyboard: false,
            };
        }
        return {
            center: SF_CENTER,
            zoom: FIXED_ZOOM,
            // Pinning min and max to the fixed zoom is the actual guarantee. Disabling the
            // gesture handlers alone would still leave setView, fitBounds, locate and the
            // keyboard +/- able to change scale.
            minZoom: FIXED_ZOOM,
            maxZoom: FIXED_ZOOM,
            scrollWheelZoom: false,
            doubleClickZoom: false,
            touchZoom: false,
            boxZoom: false,
            keyboard: true,
            maxBounds: SF_BOUNDS,
            maxBoundsViscosity: 0.6,
        };
    }

    /**
     * The locked view: SF_FRAME fitted to the window. If the window is taller than that, the
     * spare height goes north (the Golden Gate, Marin), never south of the county line. Then
     * pin that zoom and centre so nothing else can change them. Depends only on the window's
     * size, so it is the same frame every visit, whatever is on tonight.
     */
    fitLocked() {
        const map = this.map;
        const size = map.getSize();
        if (this.lockedSize && this.lockedSize.equals(size)) return;
        this.lockedSize = size;
        const o = map.options;
        o.minZoom = 0;
        o.maxZoom = 20;
        const zoom = map.getBoundsZoom(SF_FRAME, false, L.point(2 * LOCK_EDGE_PX, 0));
        const top = map.project(SF_FRAME.getNorthWest(), zoom);
        const countyLine = map.project(SF_CITY.getSouthWest(), zoom).y;
        const centre = map.project(SF_FRAME.getCenter(), zoom);
        // Bottom edge on the county line, unless that would cut off the north shore.
        centre.y = Math.min(countyLine - size.y / 2, top.y + size.y / 2);
        o.minZoom = o.maxZoom = zoom;
        map.setView(map.unproject(centre, zoom), zoom, { animate: false });
    }

    /** The venue nearest a point on screen, within reach. Venues with music tonight win. */
    nearestMarker(point) {
        let best = null;
        let bestScore = Infinity;
        for (const m of this.markers) {
            const d = point.distanceTo(this.map.latLngToContainerPoint(m.getLatLng()));
            if (d > NEAREST_PX) continue;
            // A dark venue only wins if it is clearly closer than any lit one.
            const score = m.isDark ? d * 2.5 : d;
            if (score < bestScore) {
                best = m;
                bestScore = score;
            }
        }
        return best;
    }

    // --- venues -----------------------------------------------------------------

    loadVenueData(venues) {
        this.venues = venues || [];
        // Venues with nothing tonight first, so every lit venue's dot and tap target sits
        // above them wherever two overlap.
        const plotted = this.venues
            .filter((v) => v.lat != null && v.lng != null)
            .sort((a, b) => hasListings(a) - hasListings(b));

        // Targets first, as a whole layer, then the dots on top of them.
        this.hitAreas = plotted.map((venue) => this.markerFactory.createHitArea(venue, 'hitPane').addTo(this.map));
        this.markers = plotted.map((venue) => this.markerFactory.create(venue, 'eventsPane').addTo(this.map));

        this.markers.forEach((marker, i) => {
            const hit = this.hitAreas[i];
            marker.hitArea = hit;
            // Both the dot and its target select: a precise click lands on the dot, a
            // fingertip lands on the disc, and either way the same venue is chosen.
            const select = (e) => {
                L.DomEvent.stopPropagation(e);
                this.selectMarker(marker);
            };
            marker.on('click', select);
            hit.on('click', select);
        });

        if (this.cityMinutes !== null) this.setCityTime(this.cityMinutes);
        this.foveation.attach();
    }

    /** Restyle every marker for a city time. Never touches the viewport. */
    setCityTime(cityMinutes) {
        this.cityMinutes = cityMinutes;
        for (const marker of this.markers) {
            this.markerFactory.applyState(marker, venueState(marker.venueData, cityMinutes));
        }
        // What is on changes what is worth labelling.
        if (this.foveation.target) this.foveation.update();
    }

    markerForVenue(venueName) {
        return this.markers.find((m) => m.venueData.venue === venueName) || null;
    }

    // --- selection --------------------------------------------------------------

    /**
     * @param {Object} opts.pan     nudge the marker into view if it is off-screen
     * @param {Object} opts.silent  skip the onSelect callback. Used when the jukebox drove the
     *   selection: it has already rendered richer context, and letting the callback run would
     *   overwrite it with a plainer version of the same thing.
     */
    selectMarker(marker, { pan = true, silent = false } = {}) {
        if (!marker) return;
        // A route only means something while its destination is the selection.
        if (marker.venueData.venue !== this.routeDest) this.clearRoute();
        if (this.selected && this.selected !== marker) {
            this.markerFactory.setSelected(this.selected, false);
        }
        this.selected = marker;
        this.markerFactory.setSelected(marker, true);
        if (marker.bringToFront) marker.bringToFront();
        this.drawSelectionHalo(marker.getLatLng());
        if (pan) this.panIntoView(marker.getLatLng());
        this.foveation.update();
        if (!silent) this.onSelect(marker.venueData);
    }

    /**
     * A beacon on the selected venue, in its own pane above every other marker: a steady
     * glowing ring plus a pulse that keeps radiating out of it (animated by `.sel-beacon` in
     * the page CSS). Restyling the dot alone was not enough to find at a glance on a busy map.
     * Unfilled, so the venue mark inside stays legible.
     */
    drawSelectionHalo(latlng) {
        const SELECTED = this.markerFactory.ink.selected;
        if (!this.selectionHalo) {
            this.selectionBeacon = L.circleMarker(latlng, {
                pane: 'selectPane',
                className: 'sel-beacon',
                radius: 14,
                color: SELECTED,
                weight: 2,
                fill: false,
                interactive: false,
            }).addTo(this.map);
            this.selectionHalo = L.circleMarker(latlng, {
                pane: 'selectPane',
                className: 'sel-halo',
                radius: 14,
                color: SELECTED,
                weight: 1.8,
                opacity: 0.95,
                fillColor: SELECTED,
                fillOpacity: 0.1,
                interactive: false,
            }).addTo(this.map);
        } else {
            for (const layer of [this.selectionBeacon, this.selectionHalo]) {
                layer.setLatLng(latlng);
                if (!this.map.hasLayer(layer)) layer.addTo(this.map);
            }
        }
        // Restart the entry animation on each new selection.
        const el = this.selectionHalo._path;
        if (el) {
            el.classList.remove('sel-halo--in');
            void el.getBoundingClientRect();
            el.classList.add('sel-halo--in');
        }
    }

    selectVenue(venueName, opts) {
        const marker = this.markerForVenue(venueName);
        if (marker) this.selectMarker(marker, opts);
        return marker;
    }

    clearSelection() {
        this.clearRoute();
        if (!this.selected) return;
        this.markerFactory.setSelected(this.selected, false);
        this.selected = null;
        for (const layer of [this.selectionBeacon, this.selectionHalo]) {
            if (layer && this.map.hasLayer(layer)) this.map.removeLayer(layer);
        }
        this.foveation.update();
    }

    // --- route ------------------------------------------------------------------

    /** Draw the route to `destVenue`; it stays until the selection moves elsewhere. */
    showRoute(latlngs, destVenue) {
        this.clearRoute();
        this.routeDest = destVenue;
        this.routeLine = L.polyline(latlngs, {
            pane: 'routePane',
            className: 'route-line',
            color: '#39ff6a',
            weight: 3,
            opacity: 0.9,
            lineJoin: 'round',
            interactive: false,
        }).addTo(this.map);
    }

    clearRoute() {
        if (this.routeLine) this.map.removeLayer(this.routeLine);
        this.routeLine = null;
        this.routeDest = null;
    }

    // --- viewport ---------------------------------------------------------------

    /**
     * Nudge a point into view only if it is outside the comfortable rect, and only by as much
     * as needed. Recentring on every selection would make the map feel like it was yanking
     * itself around; this leaves the composition alone when the venue is already visible.
     */
    panIntoView(latlng, padding = { top: 40, right: 32, bottom: 40, left: 28 }) {
        if (this.locked) return;
        const pt = this.map.latLngToContainerPoint(latlng);
        const size = this.map.getSize();
        const right = size.x - padding.right;
        const bottom = size.y - padding.bottom;

        let dx = 0;
        let dy = 0;
        if (pt.x < padding.left) dx = pt.x - padding.left;
        else if (pt.x > right) dx = pt.x - right;
        if (pt.y < padding.top) dy = pt.y - padding.top;
        else if (pt.y > bottom) dy = pt.y - bottom;

        if (dx || dy) this.map.panBy([dx, dy], { animate: true, duration: 0.55 });
    }

    /** Has the user touched the map in the last `ms` milliseconds? */
    touchedWithin(ms) {
        return this.touchedAt != null && performance.now() - this.touchedAt < ms;
    }

    /** Pan to a point, where the view allows it. Never changes the scale. */
    panTo(latlng, duration = 0.8) {
        if (this.locked) return;
        this.map.panTo(latlng, { animate: true, duration });
    }

    /** Recentre on the user. Pan only — the scale is not ours to change. */
    recenterOnUser() {
        if (this.locked) return !!this.userPosition;
        if (this.userPosition) {
            this.map.panTo(this.userPosition, { animate: true, duration: 0.6 });
            return true;
        }
        return false;
    }

    /**
     * Jump the centre to a point, instantly and at the same zoom. Only for when the map is
     * hidden (the flyover lands on it); a visible map should pan.
     */
    centerOn(latlng) {
        this.map.setView(latlng, this.map.getZoom(), { animate: false });
    }

    /** Fade the whole map, markers included, for the flyover to take the stage. */
    setMapOpacity(opacity) {
        const el = this.map.getContainer();
        el.style.opacity = opacity >= 1 ? '' : String(opacity);
        el.style.visibility = opacity <= 0 ? 'hidden' : '';
    }

    /** Is this point in the city the map covers (not Oakland, not a laptop's IP guess)? */
    inCity(latlng) {
        return SF_BOUNDS.contains(latlng);
    }

    /** Show where the user is, and remember it for recentring and distance ranking. */
    setUserPosition(lat, lng, accuracy) {
        const latlng = L.latLng(lat, lng);
        this.userPosition = latlng;

        if (!this.userMarker) {
            this.userMarker = L.marker(latlng, {
                icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
                interactive: false,
                keyboard: false,
            }).addTo(this.map);
        } else {
            this.userMarker.setLatLng(latlng);
        }

        if (this.userCircle) this.map.removeLayer(this.userCircle);
        this.userCircle = L.circle(latlng, {
            pane: 'eventsPane',
            radius: Math.min(accuracy || 60, 400),
            color: '#ff5a4d',
            weight: 1,
            opacity: 0.35,
            fillColor: '#ff5a4d',
            fillOpacity: 0.07,
            interactive: false,
        }).addTo(this.map);
    }
}
