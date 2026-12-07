/**
 * Jukebox — tonight's San Francisco, as a playlist.
 *
 * Every track here belongs to an artist playing in the city tonight, so the chain
 * SONG -> ARTIST -> EVENT -> VENUE -> POINT ON THE MAP always holds. Nothing is synthesised:
 * if an event has no media URL it simply is not in the jukebox.
 *
 * Playback runs through YouTube's IFrame Player API so the transport controls in the dock are
 * real. The player element itself is kept out of the visual design.
 *
 * There are two players, so one song can crossfade into the next (see crossfadeTo). Only the
 * active one speaks for the jukebox: its state drives play/pause and auto-advance, while the
 * other is either silent or fading out.
 *
 * Tracks do not start at 0:00. Music videos tend to open on silence, a title card or a
 * spoken intro, so a freshly loaded track jumps in to roughly where the song gets going
 * (startPoint) the first time it plays. The length is only known once the video is running,
 * so the jump happens then; what it skips is the quiet part, so the moment is not heard.
 *
 * Tracks the jukebox chose (the opening one, Next, auto-advance) are samples: SAMPLE_S of
 * playing time from where they started, then onSampleEnd asks for the next venue, to be
 * crossfaded in. A track the listener chose (a venue tapped on the map, or Previous) plays
 * to its end. The clock is the video's own position, so a pause stops it.
 *
 * `playing` is what the active player is doing this instant; `wanted` is whether the listener
 * wants music. They differ every time a track changes — a freshly loaded player reports
 * unstarted, buffering or ended before it plays — so every "carry on playing" decision reads
 * `wanted`, never `playing`.
 */

// How long a player asked to play may sit there not playing before the jukebox steps in.
const STALL_MS = 4000;
// Where a track starts (see startPoint).
const SHORT_S = 90;            // anything shorter plays from the top
const SONG_SHARE = 0.28;       // a song starts about here: past the intro, near a first chorus
const SONG_MAX_S = 75;
const LONG_S = 600;            // past this it is a set or a full show, not a song
const LONG_SHARE = 0.2;
// A sample: this long, and onSampleEnd fires early enough for a crossfade of FADE_S.
export const SAMPLE_S = 90;
export const SAMPLE_FADE_S = 3;
const TICK_MS = 250;

/**
 * Seconds into a video of `duration` seconds to start playing, or 0 for the top.
 */
export function startPoint(duration) {
    if (!(duration >= SHORT_S)) return 0;
    if (duration > LONG_S) return Math.round(duration * LONG_SHARE);
    return Math.round(Math.min(duration * SONG_SHARE, SONG_MAX_S));
}
const YT_ID = /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/;

/** Pull a YouTube video id out of a media URL, or null if it is not a YouTube link. */
export function youtubeId(url) {
    const m = YT_ID.exec(url || '');
    return m ? m[1] : null;
}

/** Metres between two {lat,lng}-ish points, good enough for ranking venues. */
function metres(a, b) {
    const R = 6371000;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const lat = ((a.lat + b.lat) / 2) * (Math.PI / 180);
    const x = dLng * Math.cos(lat);
    return Math.sqrt(dLat * dLat + x * x) * R;
}

export class Jukebox {
    /** @param {Array} venues  publish.json payload
     *  @param {Function} onChange called with the current track whenever it changes
     *  @param {Function} onPlayState called with true/false as playback starts/stops
     *  @param {Function} onProgress called with 0..1: through the sample, or the whole song
     *  @param {Function} onSampleEnd called once when a sample is due to give way */
    constructor({ venues, onChange, onPlayState, onProgress, onSampleEnd }) {
        this.onChange = onChange || (() => {});
        this.onPlayState = onPlayState || (() => {});
        this.onProgress = onProgress || (() => {});
        this.onSampleEnd = onSampleEnd || (() => {});

        this.tracks = [];
        // One entry per artist per venue. Some acts play two sets a night, and without this
        // "next" lands on the same name at the same place and reads as a broken button.
        // Two venues for one artist stays two entries — that is genuinely two things.
        const seen = new Set();
        for (const venue of venues || []) {
            for (const event of venue.events || []) {
                const videoId = youtubeId(event.eventUrl);
                if (!videoId) continue;
                const key = `${(event.eventName || '').trim().toLowerCase()}@${venue.venue}`;
                if (seen.has(key)) continue;
                seen.add(key);
                this.tracks.push({
                    videoId,
                    artist: event.eventName || 'Untitled',
                    time: event.eventTime || '',
                    venue: venue.venue,
                    lat: venue.lat,
                    lng: venue.lng,
                    venueUrl: venue.url,
                    bpm: event.eventBpm || null,
                    event,
                });
            }
        }

        this.index = -1;
        this.history = [];
        this.players = [null, null];
        this.ready = [false, false];
        this.played = [false, false];   // has this player ever actually started
        this.refused = [false, false];  // has the browser refused to start it
        this.fresh = [false, false];    // loaded a track that has not started yet (jump it in)
        this.from = [null, null];       // where the current track started, in video seconds
        this.full = false;              // the listener chose this track: play it to its end
        this.advancing = false;         // onSampleEnd has fired for this track
        this.seeking = [false, false];  // mid-jump: the buffering that follows is not a pause
        this.active = 0;
        this.fade = null;
        this.playing = false;
        this.wanted = false;
        this.pendingPlay = false;
        this.stallTimer = null;
    }

    get player() {
        return this.players[this.active];
    }

    get playerReady() {
        return this.ready[this.active];
    }

    get count() {
        return this.tracks.length;
    }

    get current() {
        return this.index >= 0 ? this.tracks[this.index] : null;
    }

    /**
     * Index of the playable track at the venue nearest a point, or -1.
     * @param {Function} [accept] optional filter, so callers can rank only the tracks that
     *   are actually relevant right now rather than the nearest thing that already finished.
     */
    nearestTo(point, accept) {
        if (!point || !this.tracks.length) return -1;
        let best = -1;
        let bestDist = Infinity;
        this.tracks.forEach((t, i) => {
            if (t.lat == null || t.lng == null) return;
            if (accept && !accept(t)) return;
            const d = metres(point, t);
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        });
        this.lastDistance = bestDist;
        return best;
    }

    /** Select a track without starting playback (respects autoplay policy). */
    /** @param {boolean} full  the listener chose it: no sample, it plays to its end */
    select(index, { play = false, full = false } = {}) {
        if (index < 0 || index >= this.tracks.length) return;
        this.fade?.finish();
        if (this.index !== -1 && this.index !== index) this.history.push(this.index);
        this.index = index;
        this.setFull(full);
        this.onChange(this.current);
        // cueVideoById loads without playing, so selecting a track never makes noise on its
        // own — the first play has to be a real user action.
        this._load(play);
    }

    /**
     * A random track from somewhere else in the city. Never the same venue as the current
     * track — hopping venues is the point — unless every remaining track is at that venue.
     * With `crossfade`, returns the fade controller from crossfadeTo (or null).
     */
    next({ crossfade = false } = {}) {
        if (!this.tracks.length) return;
        const here = this.current?.venue;
        const others = this.tracks.map((t, i) => i).filter((i) => i !== this.index);
        const elsewhere = others.filter((i) => this.tracks[i].venue !== here);
        const pool = elsewhere.length ? elsewhere : others;
        if (!pool.length) return null;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        if (crossfade) return this.crossfadeTo(pick);
        this.select(pick, { play: this.wanted });
        return null;
    }

    /** Walk back through what has actually been listened to, not just index - 1. */
    previous() {
        this.fade?.finish();
        // Going back to something is choosing it.
        this.setFull(true);
        if (!this.history.length) {
            if (this.tracks.length) {
                const back = (this.index - 1 + this.tracks.length) % this.tracks.length;
                this.index = back;
                this.onChange(this.current);
                this._load(this.wanted);
            }
            return;
        }
        this.index = this.history.pop();
        this.onChange(this.current);
        this._load(this.wanted);
    }

    /**
     * Select a track and, if music is playing, bring it in over the current one on the other
     * player instead of cutting. Returns a fade controller — `set(m)` with m from 0 (all old)
     * to 1 (all new), `finish()` to jump to the end — or null when it simply cut (nothing
     * was wanted, or the second player is not ready).
     */
    crossfadeTo(index, { full = false } = {}) {
        const other = 1 - this.active;
        if (!this.wanted || !this.ready[other] || this.refused[other] || index < 0 || index >= this.tracks.length) {
            this.select(index, { play: this.wanted, full });
            return null;
        }
        this.fade?.finish();
        if (this.index !== -1 && this.index !== index) this.history.push(this.index);
        this.index = index;
        this.setFull(full);
        const outgoing = this.players[this.active];
        const incoming = this.players[other];
        incoming.setVolume(0);
        incoming.loadVideoById(this.current.videoId);
        this.fresh[other] = true;
        this.from[other] = null;
        // The incoming player is the jukebox's voice from now on; the outgoing one just fades.
        this.active = other;
        this.watch();
        this.onChange(this.current);

        const fade = {
            done: false,
            set: (m) => {
                if (fade.done) return;
                m = Math.max(0, Math.min(1, m));
                // Equal-power, so the middle of the mix does not dip in loudness.
                outgoing.setVolume(Math.round(100 * Math.cos((m * Math.PI) / 2)));
                incoming.setVolume(Math.round(100 * Math.sin((m * Math.PI) / 2)));
                if (m >= 1) {
                    fade.done = true;
                    outgoing.stopVideo();
                    outgoing.setVolume(100);
                    if (this.fade === fade) this.fade = null;
                }
            },
            finish: () => fade.set(1),
        };
        fade.set(0);
        this.fade = fade;
        return fade;
    }

    toggle() {
        if (!this.playerReady || !this.current) {
            this.pendingPlay = this.wanted = true;
            return;
        }
        this.fade?.finish();
        this.wanted = !this.playing;
        if (this.playing) this.player.pauseVideo();
        else this.player.playVideo();
    }

    _load(play) {
        if (play) this.wanted = true;
        if (!this.playerReady) {
            this.pendingPlay = play;
            return;
        }
        if (play) {
            this.player.loadVideoById(this.current.videoId);
            this.watch();
        } else {
            this.player.cueVideoById(this.current.videoId);
        }
        this.fresh[this.active] = true;
        this.from[this.active] = null;
    }

    /**
     * After asking a player to play, check it actually did. Browsers can refuse to start a
     * player the listener never touched (the crossfade's spare, mostly on phones), and it
     * just sits there cued. Then the song moves to the other player, which has played before,
     * and later songs cut on that one rather than crossfading onto the refused one again.
     *
     * Reads the player's own state: `playing` can still be the outgoing player's.
     */
    watch() {
        clearTimeout(this.stallTimer);
        const index = this.index;
        const active = this.active;
        this.stallTimer = setTimeout(() => {
            if (!this.wanted || this.index !== index || this.active !== active) return;
            const state = this.player.getPlayerState?.();
            if (state === YT.PlayerState.PLAYING) return;
            if (state === YT.PlayerState.BUFFERING) return this.watch();
            // Finishing the fade silences the outgoing player and gives it back full volume.
            this.fade?.finish();
            if (!this.played[active] && this.played[1 - active]) {
                this.refused[active] = true;
                this.player.stopVideo();
                this.player.setVolume(100);
                this.active = 1 - active;
                this.player.loadVideoById(this.current.videoId);
                this.fresh[this.active] = true;
                this.from[this.active] = null;
            } else {
                this.player.playVideo();
            }
        }, STALL_MS);
    }

    /** First play of a freshly loaded track: skip to where the song gets going. */
    jumpIn(i) {
        this.fresh[i] = false;
        const player = this.players[i];
        const at = startPoint(player.getDuration?.() || 0);
        const now = player.getCurrentTime?.() || 0;
        // Already past it (resumed, or YouTube remembered a position): leave it alone.
        if (!at || now >= at - 1) {
            this.from[i] = now;
            return;
        }
        this.from[i] = at;
        this.seeking[i] = true;
        player.seekTo(at, true);
    }

    setFull(full) {
        this.full = !!full;
        this.advancing = false;
    }

    /**
     * Every TICK_MS: report progress, and when a sample has had its time, ask for the next
     * venue (once). Reads the active player's own clock, so a paused track is a paused sample.
     */
    tick() {
        const i = this.active;
        const player = this.players[i];
        const from = this.from[i];
        if (!player?.getCurrentTime || from == null) return this.onProgress(0);
        const t = player.getCurrentTime();
        if (this.full) {
            const d = player.getDuration?.() || 0;
            return this.onProgress(d ? t / d : 0);
        }
        const played = t - from;
        this.onProgress(Math.max(0, Math.min(1, played / SAMPLE_S)));
        if (!this.advancing && this.wanted && this.playing && this.tracks.length > 1 && played >= SAMPLE_S - SAMPLE_FADE_S) {
            this.advancing = true;
            this.onSampleEnd();
        }
    }

    /**
     * Boot the YouTube IFrame API and build both players, the first into `host` and the second
     * beside it. Resolves once the first reports ready; the second only matters for
     * crossfades and joins when it is ready.
     */
    attach(host) {
        return new Promise((resolve) => {
            const spare = document.createElement('div');
            host.parentNode.appendChild(spare);
            const build = () => {
                [host, spare].forEach((el, i) => {
                    this.players[i] = new YT.Player(el, {
                        height: '180',
                        width: '320',
                        playerVars: { controls: 0, disablekb: 1, modestbranding: 1, rel: 0, playsinline: 1 },
                        events: {
                            onReady: () => {
                                this.ready[i] = true;
                                if (i !== this.active) return;
                                if (this.current) this._load(this.pendingPlay);
                                this.pendingPlay = false;
                                if (!this.ticker) this.ticker = setInterval(() => this.tick(), TICK_MS);
                                resolve(this);
                            },
                            onStateChange: (e) => {
                                // A fading-out player has no say in what the jukebox is doing.
                                if (i !== this.active) return;
                                const playing = e.data === YT.PlayerState.PLAYING;
                                if (playing) {
                                    this.played[i] = true;
                                    this.seeking[i] = false;
                                    if (this.fresh[i]) this.jumpIn(i);
                                }
                                // The buffer right after the jump is still playing, as far as
                                // the listener is concerned: no flicker to "paused".
                                if (this.seeking[i] && e.data === YT.PlayerState.BUFFERING) return;
                                if (playing !== this.playing) {
                                    this.playing = playing;
                                    this.onPlayState(playing);
                                }
                                // Roll on when a track finishes, so the city keeps going.
                                if (e.data === YT.PlayerState.ENDED && this.wanted) this.next();
                            },
                            onError: () => {
                                // A pulled or region-blocked video should not dead-end the jukebox.
                                if (i === this.active && this.tracks.length > 1) this.next();
                            },
                        },
                    });
                });
            };

            if (window.YT?.Player) return build();
            const prev = window.onYouTubeIframeAPIReady;
            window.onYouTubeIframeAPIReady = () => {
                if (typeof prev === 'function') prev();
                build();
            };
            if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
                const s = document.createElement('script');
                s.src = 'https://www.youtube.com/iframe_api';
                document.head.appendChild(s);
            }
        });
    }
}
