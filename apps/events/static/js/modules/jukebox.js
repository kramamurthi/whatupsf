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
 */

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
     *  @param {Function} onPlayState called with true/false as playback starts/stops */
    constructor({ venues, onChange, onPlayState }) {
        this.onChange = onChange || (() => {});
        this.onPlayState = onPlayState || (() => {});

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
        this.active = 0;
        this.fade = null;
        this.playing = false;
        this.pendingPlay = false;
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
    select(index, { play = false } = {}) {
        if (index < 0 || index >= this.tracks.length) return;
        this.fade?.finish();
        if (this.index !== -1 && this.index !== index) this.history.push(this.index);
        this.index = index;
        this.onChange(this.current);
        if (this.playerReady) {
            // cueVideoById loads without playing, so selecting a track never makes noise on
            // its own — the first play has to be a real user action.
            if (play) this.player.loadVideoById(this.current.videoId);
            else this.player.cueVideoById(this.current.videoId);
        } else {
            this.pendingPlay = play;
        }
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
        this.select(pick, { play: this.playing });
        return null;
    }

    /** Walk back through what has actually been listened to, not just index - 1. */
    previous() {
        this.fade?.finish();
        if (!this.history.length) {
            if (this.tracks.length) {
                const back = (this.index - 1 + this.tracks.length) % this.tracks.length;
                this.index = back;
                this.onChange(this.current);
                this._load(this.playing);
            }
            return;
        }
        this.index = this.history.pop();
        this.onChange(this.current);
        this._load(this.playing);
    }

    /**
     * Select a track and, if music is playing, bring it in over the current one on the other
     * player instead of cutting. Returns a fade controller — `set(m)` with m from 0 (all old)
     * to 1 (all new), `finish()` to jump to the end — or null when it simply cut (nothing
     * was playing, or the second player is not ready).
     */
    crossfadeTo(index) {
        const other = 1 - this.active;
        if (!this.playing || !this.ready[other] || index < 0 || index >= this.tracks.length) {
            this.select(index, { play: this.playing });
            return null;
        }
        this.fade?.finish();
        if (this.index !== -1 && this.index !== index) this.history.push(this.index);
        this.index = index;
        const outgoing = this.players[this.active];
        const incoming = this.players[other];
        incoming.setVolume(0);
        incoming.loadVideoById(this.current.videoId);
        // The incoming player is the jukebox's voice from now on; the outgoing one just fades.
        this.active = other;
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
            this.pendingPlay = true;
            return;
        }
        this.fade?.finish();
        if (this.playing) this.player.pauseVideo();
        else this.player.playVideo();
    }

    _load(play) {
        if (!this.playerReady) {
            this.pendingPlay = play;
            return;
        }
        if (play) this.player.loadVideoById(this.current.videoId);
        else this.player.cueVideoById(this.current.videoId);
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
                                if (this.pendingPlay) this.pendingPlay = false;
                                resolve(this);
                            },
                            onStateChange: (e) => {
                                // A fading-out player has no say in what the jukebox is doing.
                                if (i !== this.active) return;
                                const playing = e.data === YT.PlayerState.PLAYING;
                                if (playing !== this.playing) {
                                    this.playing = playing;
                                    this.onPlayState(playing);
                                }
                                // Roll on when a track finishes, so the city keeps going.
                                if (e.data === YT.PlayerState.ENDED) this.next();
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
