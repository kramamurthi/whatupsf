/**
 * WhatUpSF — an instrument for seeing and hearing what San Francisco is doing right now.
 *
 * This file is wiring only. Each concern lives in its own module:
 *   map viewport + selection  -> modules/map-manager.js
 *   marker language           -> modules/markers.js
 *   city clock                -> modules/city-time.js
 *   tonight's playlist        -> modules/jukebox.js
 *   the dock's DOM            -> modules/dock.js
 *   bottom sheet / loading    -> modules/ui.js
 *   wireframe city + flights  -> modules/flyover.js
 *   first-flight terminal     -> modules/briefing.js
 *   the three views           -> modules/theme.js
 *   the ☰ menu and dialogs    -> modules/menu.js
 *   now-playing animation     -> modules/visualizer.js
 *   first-visit spotlight     -> modules/coachmark.js
 *   view usage analytics      -> modules/analytics.js
 *   karaoke nights            -> modules/karaoke-reel.js
 */
import { MapManager } from './modules/map-manager.js';
import { UIManager } from './modules/ui.js';
import { CityTime, nowCityMinutes, formatClock } from './modules/city-time.js';
import { Jukebox } from './modules/jukebox.js';
import { Dock } from './modules/dock.js';
import { pickEvent, venueState } from './modules/markers.js';
import { Flyover } from './modules/flyover.js';
import { Briefing } from './modules/briefing.js';
import { currentTheme, currentThemeId } from './modules/theme.js';
import { analytics } from './modules/analytics.js';
import { CityMenu } from './modules/menu.js';
import { Visualizer } from './modules/visualizer.js';
import { Coachmark } from './modules/coachmark.js';
import { KaraokeReel, karaokeSongs } from './modules/karaoke-reel.js';

const STADIA_KEY = '1ce6d341-6ad2-4e0e-a58f-9948f9f8d224';
// Beyond this, the user is not really in the city, and "nearest" is not worth announcing.
const TOUR_MAX_M = 12000;
// How long the first play will wait for the wireframe city to finish loading.
const TOUR_WAIT_MS = 8000;
// Scenic flights, unlocked by how many tracks this tab has listened to.
const UNLOCKS = [
    { at: 5, kind: 'sutro' },
    { at: 10, kind: 'sail' },
];
const LISTENS_KEY = 'whatupsf.listens';
const UNLOCKED_KEY = 'whatupsf.unlocked';
// While the user has touched the map this recently, a track change does not move it.
const HANDS_ON_MS = 10000;
// Set once the first-visit spotlight has been seen and put away; kept across visits.
const WELCOMED_KEY = 'whatupsf.welcomed';

class WhatUpSFApp {
    constructor() {
        this.ui = new UIManager();
        this.theme = currentTheme();
        this.map = null;
        this.cityTime = null;
        this.jukebox = null;
        this.dock = null;
        this.venues = [];
        this.flyover = null;
        this.flyoverLoading = null;
        this.started = false;   // has play been pressed yet this visit
        this.listens = Number(session(LISTENS_KEY)) || 0;
        this.unlocked = new Set((session(UNLOCKED_KEY) || '').split(',').filter(Boolean));
    }

    async init() {
        this.ui.initialize();
        this.ui.showLoading('Tuning in…');
        analytics.start(currentThemeId());
        // First, so the views can be switched even if the city fails to load.
        new CityMenu(document.getElementById('citymenu-btn'), document.getElementById('citymenu'));

        this.map = new MapManager('map', STADIA_KEY, this.theme);
        this.map.initialize();
        this.map.onSelect = (venue) => this.onVenueSelected(venue);

        this.venues = await this.fetchVenues();

        // City time first: markers need a time before they can be styled.
        this.cityTime = new CityTime({ onChange: () => this.onCityTimeChanged() });

        this.map.loadVenueData(this.venues);
        this.map.setCityTime(this.cityTime.getMinutes());

        this.jukebox = new Jukebox({
            venues: this.venues,
            onChange: (track) => this.onTrackChanged(track),
            onPlayState: (playing) => {
                analytics.setPlaying(playing);
                this.dock.setPlaying(playing);
                this.viz?.setPlaying(playing);
            },
            onProgress: (p) => this.dock?.setProgress(p),
            // A sample has had its time: on to another venue, mixed rather than cut.
            onSampleEnd: () => this.nextTrack(),
        });

        this.dock = new Dock({
            host: document.getElementById('dock'),
            handlers: {
                onPrev: () => this.jukebox.previous(),
                onNext: () => this.nextTrack(),
                onToggle: () => this.togglePlay(),
                onInfo: () => this.openDetail(),
            },
        });
        this.dock.setEnabled(this.jukebox.count > 0);
        // Karaoke nights open full screen from the dock. The map's music steps aside while
        // someone sings, and comes back if it was playing.
        this.reel = new KaraokeReel({
            onOpen: () => {
                this.coach?.dismiss();
                this.resumeAfterReel = this.jukebox.playing;
                if (this.jukebox.playing) this.jukebox.toggle();
            },
            onClose: () => {
                if (this.resumeAfterReel && !this.jukebox.playing) this.jukebox.toggle();
                this.resumeAfterReel = false;
            },
        });
        this.viz = new Visualizer(this.dock.vizHost, this.dock.keysEl, this.theme.viz);
        if (this.jukebox.current) this.viz.setBpm(this.jukebox.current.bpm);

        // Until the first play the play button pulses, and in the Matrix the terminal stands by.
        if (this.jukebox.count) {
            if (this.theme.flyover) {
                this.briefing = new Briefing(document.querySelector('.city'));
                this.briefing.standby({ acts: this.jukebox.count });
            }
            this.dock.setCue(true);
        }

        // Player is attached but nothing is played: the first audible sound must come from a
        // real tap. No autoplay workarounds.
        this.jukebox.attach(this.dock.playerHost).catch(() => {});

        document.getElementById('recenter')?.addEventListener('click', () => this.recenter());

        // Open on whatever is nearest, then upgrade to the user's actual position if it arrives.
        this.pickOpeningTrack(this.map.map.getCenter());
        this.requestLocation();

        this.ui.hideLoading();
        if (this.jukebox.count) this.welcome();

        // The wireframe city is decoration on top of a working map, so it loads last and is
        // allowed to fail. Only the Matrix has one.
        if (this.theme.flyover && Flyover.supported()) {
            this.flyover = new Flyover({ mapManager: this.map, host: document.querySelector('.city'), stadiaKey: STADIA_KEY });
            this.flyoverLoading = this.flyover.init().then(() => {
                // The wireframe is drawn densest where the map's focus is.
                this.map.foveation.onFocus = (focus, redraw) => this.flyover?.setFocus(focus, redraw);
                this.map.foveation.update();
            }).catch((err) => {
                console.warn('Flyover unavailable:', err);
                this.flyover = null;
            });
        }
    }

    /** First visit: put a light on the play button and say what it is for. Once per browser. */
    welcome() {
        if (local(WELCOMED_KEY)) return;
        this.coach = new Coachmark(this.dock.playBtn, {
            title: "What's SF Vibing to Tonight",
            body: "Discover who's playing across the city. Hear their music before you head out.",
            textAbove: this.dock.host,
            onDismiss: () => {
                local(WELCOMED_KEY, '1');
                this.coach = null;
            },
        });
    }

    async fetchVenues() {
        const res = await fetch('/api/map-data.json?v=20260810');
        if (!res.ok) throw new Error(`map data ${res.status}`);
        return res.json();
    }

    // --- geolocation ------------------------------------------------------------

    /**
     * Ask for location without blocking startup. An unanswered permission prompt fires no
     * callback at all, so the app must already be usable before this resolves.
     */
    requestLocation() {
        const btn = document.getElementById('recenter');
        if (!navigator.geolocation) {
            btn?.classList.add('is-idle');
            return;
        }
        btn?.classList.remove('is-idle');
        btn?.classList.add('is-locating');

        navigator.geolocation.getCurrentPosition(
            (pos) => {
                const { latitude, longitude, accuracy } = pos.coords;
                btn?.classList.remove('is-locating', 'is-idle');
                this.map.setUserPosition(latitude, longitude, accuracy);
                // Somewhere outside the city, the map stays on San Francisco: panning towards
                // them would only pin it against its eastern edge, on Treasure Island.
                if (!this.map.inCity([latitude, longitude])) return;
                // Permission granted means the city should open where the user is standing.
                this.map.panTo([latitude, longitude]);
                // …and the nearest act should not immediately pan away from them again. Unless
                // music has already started: a late fix must not swap out what is playing.
                if (!this.started) {
                    this.pickOpeningTrack(L.latLng(latitude, longitude), { force: true, pan: false });
                    const track = this.jukebox?.current;
                    const metres = track?.lat != null ? this.map.userPosition.distanceTo([track.lat, track.lng]) : Infinity;
                    if (metres <= TOUR_MAX_M) this.briefing?.located({ venue: track.venue, metres });
                }
            },
            (err) => {
                // Denied, unavailable, or never answered. Say so quietly instead of pretending.
                console.warn('Geolocation failed:', err.code, err.message);
                btn?.classList.remove('is-locating');
                btn?.classList.add('is-idle');
            },
            { timeout: 8000, maximumAge: 300000 }
        );
    }

    recenter() {
        if (!this.map.recenterOnUser()) this.requestLocation();
    }

    // --- jukebox ----------------------------------------------------------------

    /** Nearest playable venue to a point becomes the opening selection. */
    pickOpeningTrack(point, { force = false, pan = true } = {}) {
        if (!this.jukebox || !this.jukebox.count) return;
        if (this.jukebox.current && !force) return;

        const at = { lat: point.lat, lng: point.lng };
        const minutes = this.cityTime.getMinutes();
        // Nearest, but only among acts that still mean something at this hour — opening on the
        // closest set that finished two hours ago is technically "nearest" and useless. Falls
        // back to plain nearest if the whole city is already done for the night.
        const relevant = (t) => {
            const venue = this.venues.find((v) => v.venue === t.venue);
            const state = venue ? venueState(venue, minutes) : 'quiet';
            return state === 'live' || state === 'upcoming';
        };
        const idx = this.jukebox.nearestTo(at, relevant);
        const chosen = idx >= 0 ? idx : this.jukebox.nearestTo(at);
        if (chosen < 0) return;
        this.suppressPan = !pan;
        this.jukebox.select(chosen);
        this.suppressPan = false;
    }

    /**
     * Next, pressed by hand: the selection jumps to another venue and the songs mix rather
     * than cut. No flight — the first play's tour already showed what "next" means.
     */
    nextTrack() {
        const fade = this.jukebox.next({ crossfade: true });
        if (fade) rampFade(fade, 3000);
    }

    /**
     * Play/pause. The first play of a visit is also the tour: in over the Bay Bridge to the
     * show the map opened on — the nearest one, if location was shared.
     */
    togglePlay() {
        const first = !this.started && !this.jukebox.playing;
        this.started = true;
        this.coach?.dismiss();
        this.jukebox.toggle();
        if (!first) return;
        this.dock.setCue(false);
        this.countListen();
        // The standby lines have done their job; the tour, if there is one, brings its own.
        this.briefing?.end();
        this.tour().catch((err) => console.warn('Tour failed:', err));
    }

    async tour() {
        const track = this.jukebox.current;
        if (!track || track.lat == null || !this.flyoverLoading) return;

        // The city may still be loading if play came quickly; worth a short wait, not a long one.
        await Promise.race([this.flyoverLoading, new Promise((r) => setTimeout(r, TOUR_WAIT_MS))]);
        if (!this.flyover?.canFly || this.flyover.flying || this.jukebox.current !== track) return;

        // Distance is only worth telling someone who is actually in the city.
        const me = this.map.userPosition;
        const metres = me ? me.distanceTo([track.lat, track.lng]) : null;
        const near = metres != null && metres <= TOUR_MAX_M ? metres : null;
        const playable = new Set(this.jukebox.tracks.map((t) => t.venue));
        this.briefing?.start({ track, metres: near, acts: this.jukebox.count, venues: playable.size, approach: 'bay-bridge' });
        try {
            await this.flyover.fly(null, track, {
                onPhase: (phase, info) => this.briefing?.cue(phase, info),
                approach: 'bay-bridge',
            });
        } catch (err) {
            this.briefing?.end();
            throw err;
        }
    }

    onTrackChanged(track) {
        if (!track) return;
        this.viz?.setBpm(track.bpm);
        this.dock.setContext(this.contextFor(track));
        // Anything moving the music mid-flight (Next, a track ending, a dead video) ends the
        // flight where the music now is, rather than landing somewhere that is not playing.
        if ((this.flyover?.flying || this.flyover?.busy) && track.lat != null) this.flyover.skip(track);
        // Following the music through the city: highlight the venue, nudge it into view if it
        // is off-screen, never change the scale — and never while the user has just been using
        // the map. Silent, because the context is already set.
        const handsOn = this.map.touchedWithin(HANDS_ON_MS);
        this.map.selectVenue(track.venue, { silent: true, pan: !this.suppressPan && !handsOn });
        // Once the music has started, every new track is another listen.
        if (this.started) this.unlockFor(track, this.countListen());
    }

    // --- unlocks ----------------------------------------------------------------

    countListen() {
        this.listens += 1;
        session(LISTENS_KEY, this.listens);
        return this.listens;
    }

    /**
     * Enough listens for a scenic flight not yet flown: fly it now, over this track's music,
     * and land on its venue. If it cannot fly right now it stays locked-open, and the next
     * track tries again.
     */
    unlockFor(track, listens) {
        const due = UNLOCKS.find((u) => listens >= u.at && !this.unlocked.has(u.kind));
        if (!due || !this.flyover?.canFly || track.lat == null) return;
        this.unlocked.add(due.kind);
        session(UNLOCKED_KEY, [...this.unlocked].join(','));
        this.briefing?.startScenic(due.kind, { track, listens });
        this.flyover.scenic(due.kind, track, {
            onPhase: (phase, info) => this.briefing?.cue(phase, info),
        }).catch((err) => {
            console.warn('Scenic flight failed:', err);
            this.briefing?.end();
        });
    }

    /** Dock copy for a track: what it is, where it is, and how far away. */
    contextFor(track) {
        const venue = this.venues.find((v) => v.venue === track.venue);
        const pick = venue ? pickEvent(venue, this.cityTime.getMinutes()) : null;
        const bits = [track.venue];
        if (this.map.userPosition && track.lat != null) {
            const miles = this.map.userPosition.distanceTo([track.lat, track.lng]) / 1609.34;
            bits.push(`${miles < 0.1 ? '<0.1' : miles.toFixed(1)} mi`);
        } else if (track.time) {
            bits.push(track.time);
        }
        // A karaoke night says how to get to the reel; the dock is the way in (openDetail).
        if (karaokeSongs(track.event)) {
            return { eyebrow: 'KARAOKE · TAP TO SING', title: track.artist, sub: bits.join(' · ') };
        }
        return {
            eyebrow: pick ? pick.label : (this.map.userPosition ? 'NEAR YOU TONIGHT' : 'TONIGHT'),
            title: track.artist,
            sub: bits.join(' · '),
        };
    }

    // --- reactions --------------------------------------------------------------

    onCityTimeChanged() {
        const minutes = this.cityTime.getMinutes();
        this.map.setCityTime(minutes);
        // The clock changes what the city looks like, never what is playing.
        const track = this.jukebox?.current;
        if (track) this.dock.setContext(this.contextFor(track));
    }

    onVenueSelected(venue) {
        // Selecting a venue that has a playable act moves the jukebox with it, so the map and
        // the music never disagree about where you are. One context path for both, so the
        // richer track version is never replaced by a plainer venue-only one.
        const idx = this.jukebox?.tracks.findIndex((t) => t.venue === venue.venue) ?? -1;
        if (idx >= 0) {
            // Chosen by hand, so it plays in full rather than as a sample.
            if (this.jukebox.index !== idx) {
                this.jukebox.select(idx, { play: this.jukebox.wanted, full: true });
            } else {
                // Tapping the venue already playing is choosing it too: let it play out.
                this.jukebox.setFull(true);
                this.dock.setContext(this.contextFor(this.jukebox.current));
            }
            return;
        }
        // A venue with nothing playable tonight still deserves an honest answer.
        const pick = pickEvent(venue, this.cityTime.getMinutes());
        this.dock.setContext({
            eyebrow: pick ? pick.label : 'DARK TONIGHT',
            title: pick ? pick.event.eventName : venue.venue,
            sub: pick ? venue.venue : 'No listings tonight',
        });
    }

    /** The intentional path to fuller detail, using the existing bottom sheet. */
    openDetail() {
        // Tapping the same control again puts the sheet away.
        if (this.ui.bottomSheetOpen) {
            this.ui.closeBottomSheet();
            return;
        }
        const track = this.jukebox?.current;
        const name = this.map.selected?.venueData?.venue || track?.venue;
        const venue = this.venues.find((v) => v.venue === name);
        if (!venue) return;

        // A karaoke night opens its reel instead of the listing.
        const night = (venue.events || []).find((e) => karaokeSongs(e));
        if (night) {
            this.reel.open({
                name: night.eventName,
                where: [venue.venue, night.eventTime].filter(Boolean).join(' · '),
                songs: karaokeSongs(night),
            });
            return;
        }

        const rows = (venue.events || [])
            .filter((e) => (e.eventName || '').trim())
            .map((e) => `<li><span>${e.eventTime || ''}</span><b>${e.eventName}</b></li>`)
            .join('');

        this.ui.openBottomSheet(`
            <h2 class="sheet__venue">${venue.venue}</h2>
            <p class="sheet__meta">${formatClock(nowCityMinutes())} · San Francisco</p>
            <ul class="sheet__list">${rows || '<li><b>No listings tonight</b></li>'}</ul>
            ${venue.url ? `<a class="sheet__link" href="http://${venue.url}" target="_blank" rel="noopener">${venue.url}</a>` : ''}
        `);
    }
}

/** Read (one argument) or write (two) a value that lasts as long as the tab. */
function session(key, value) {
    try {
        if (value === undefined) return window.sessionStorage.getItem(key);
        window.sessionStorage.setItem(key, String(value));
    } catch (e) {
        // Storage can be off (private browsing, embedded views); unlocks then last a page load.
    }
    return null;
}

/** Read (one argument) or write (two) a value that outlasts the tab. */
function local(key, value) {
    try {
        if (value === undefined) return window.localStorage.getItem(key);
        window.localStorage.setItem(key, String(value));
    } catch (e) {
        // Storage off: the welcome shows again next visit, which is harmless.
    }
    return null;
}

/** Run a crossfade on its own clock. */
function rampFade(fade, ms) {
    const start = performance.now();
    const tick = (now) => {
        const t = Math.min(1, (now - start) / ms);
        fade.set(t);
        if (t < 1 && !fade.done) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

const boot = () => {
    window.whatUpSFApp = new WhatUpSFApp();
    window.whatUpSFApp.init().catch((err) => {
        console.error('WhatUpSF failed to start:', err);
        window.whatUpSFApp.ui.hideLoading();
    });
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
