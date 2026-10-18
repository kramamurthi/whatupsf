/**
 * MapManager — the city window.
 *
 * The defining constraint: the user pans freely but the scale never changes. Everything the
 * user sees is at one fixed viewing scale, so the city moves underneath a stable frame rather
 * than the frame jumping around the city. Nothing here is allowed to change zoom — not
 * selection, not recentring, not the jukebox.
 */
import { MarkerFactory, venueState, SELECTED } from './markers.js';
import { Foveation } from './foveation.js';

// ~9.5 m/px at San Francisco's latitude, so a portrait phone frames roughly a third of the
// city across. Fractional zoom needs zoomSnap: 0; it downscales z14 tiles, which stays crisp.
const FIXED_ZOOM = 13.7;

const SF_CENTER = [37.7735, -122.4300];

// Keep exploration in San Francisco without a hard wall at the edge.
const SF_BOUNDS = L.latLngBounds([37.700, -122.530], [37.835, -122.345]);

export class MapManager {
    constructor(mapElementId, stadiaApiKey) {
        this.mapElementId = mapElementId;
        this.stadiaApiKey = stadiaApiKey;
        this.map = null;
        this.markerFactory = new MarkerFactory();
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
        this.map = L.map(this.mapElementId, {
            center: SF_CENTER,
            zoom: FIXED_ZOOM,
            // Pinning min and max to the fixed zoom is the actual guarantee. Disabling the
            // gesture handlers alone would still leave setView, fitBounds, locate and the
            // keyboard +/- able to change scale.
            minZoom: FIXED_ZOOM,
            maxZoom: FIXED_ZOOM,
            zoomSnap: 0,
            zoomControl: false,
            scrollWheelZoom: false,
            doubleClickZoom: false,
            touchZoom: false,
            boxZoom: false,
            keyboard: true,
            maxBounds: SF_BOUNDS,
            maxBoundsViscosity: 0.6,
            attributionControl: true,
        });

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

        L.tileLayer(
            `https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png?api_key=${this.stadiaApiKey}`,
            {
                maxZoom: 20,
                detectRetina: true,
                attribution:
                    '© <a href="https://www.stadiamaps.com/" target="_blank" rel="noopener">Stadia Maps</a> ' +
                    '© <a href="https://openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> ' +
                    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
            }
        ).addTo(this.map);

        // Tapping empty map clears the selection rather than leaving a stale highlight.
        this.map.on('click', () => this.clearSelection());

        // Leaflet only re-measures on window resize, but the city window also changes size
        // when the dock lays out under it. A stale size puts Leaflet's centre off the visual
        // centre and makes anything sized from getSize() overflow the window.
        if (window.ResizeObserver) {
            new ResizeObserver(() => this.map.invalidateSize({ pan: false })).observe(this.map.getContainer());
        }

        return this.map;
    }

    // --- venues -----------------------------------------------------------------

    loadVenueData(venues) {
        this.venues = venues || [];
        const plotted = this.venues.filter((v) => v.lat != null && v.lng != null);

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

    /** Recentre on the user. Pan only — the scale is not ours to change. */
    recenterOnUser() {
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
