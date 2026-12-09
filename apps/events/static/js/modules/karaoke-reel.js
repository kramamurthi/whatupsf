/**
 * Karaoke reel — a full-screen, swipeable stage for karaoke nights.
 *
 * A karaoke night has no artist of its own; publish.json gives it a songbook from the karaoke
 * table (event.eventKaraoke, dealt song first). The reel shows one song at a time, reel-style:
 * swipe up for the next, down for the previous. Arrow keys, the wheel and the ▲▼ buttons do
 * the same on a desktop.
 *
 * The videos are landscape karaoke tracks with the lyrics burned in across the full width, so
 * the video is never cropped to fill a portrait screen: it sits full width at 16:9, and the
 * rest of the screen is the video's own thumbnail, blurred.
 *
 * It has its own YouTube player, with YouTube's controls showing. Moving the jukebox's hidden
 * player into view would reload it, and the visible controls are the fallback when a phone
 * refuses to start sound on its own. The app pauses the jukebox while the reel is open and
 * resumes it afterwards (onOpen/onClose).
 *
 * Swipes only register outside the video: the video is a cross-origin iframe and keeps its
 * own touches, which is what lets its controls work.
 */
import { youtubeId } from './jukebox.js';

const SWIPE_PX = 50;        // a vertical drag this long is a swipe
const WHEEL_GAP_MS = 700;   // one song per wheel flick, not one per wheel event
const YT_WAIT_MS = 10000;

/** The songbook for an event, or null if it is not a karaoke night. */
export function karaokeSongs(event) {
    if (!event) return null;
    const book = Array.isArray(event.eventKaraoke) ? event.eventKaraoke : [];
    const songs = book
        .map((s) => ({ videoId: youtubeId(s.url), artist: s.artist || '', title: s.title || '' }))
        .filter((s) => s.videoId);
    return songs.length ? songs : null;
}

export class KaraokeReel {
    /** @param {Object} opts {onOpen, onClose} */
    constructor({ onOpen, onClose } = {}) {
        this.onOpen = onOpen || (() => {});
        this.onClose = onClose || (() => {});
        this.songs = [];
        this.index = 0;
        this.player = null;
        this.playerReady = null;
        this.isOpen = false;
        this.lastWheel = 0;
        this.failures = 0;   // songs in a row that would not play
        this._build();
    }

    _build() {
        const el = document.createElement('div');
        el.className = 'reel';
        el.hidden = true;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-label', 'Karaoke');
        el.innerHTML = `
            <div class="reel__bg" aria-hidden="true"></div>
            <div class="reel__column">
                <div class="reel__top">
                    <span class="reel__brand">KARAOKE</span>
                    <button class="reel__close" type="button" aria-label="Close">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                    </button>
                </div>
                <div class="reel__event">
                    <span class="reel__name"></span>
                    <span class="reel__where"></span>
                </div>
                <div class="reel__slide">
                    <div class="reel__video"><div class="reel__player"></div></div>
                    <div class="reel__song">
                        <span class="reel__title"></span>
                        <span class="reel__artist"></span>
                    </div>
                </div>
                <div class="reel__nav">
                    <button class="reel__step" type="button" data-step="-1" aria-label="Previous song">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>
                    </button>
                    <span class="reel__count"></span>
                    <button class="reel__step" type="button" data-step="1" aria-label="Next song">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
                    </button>
                </div>
                <div class="reel__note" hidden>None of these songs will play here right now.</div>
                <div class="reel__hint">Swipe up for another song</div>
            </div>
        `;
        document.body.appendChild(el);
        this.el = el;
        this.bgEl = el.querySelector('.reel__bg');
        this.slideEl = el.querySelector('.reel__slide');
        this.nameEl = el.querySelector('.reel__name');
        this.whereEl = el.querySelector('.reel__where');
        this.titleEl = el.querySelector('.reel__title');
        this.artistEl = el.querySelector('.reel__artist');
        this.countEl = el.querySelector('.reel__count');
        this.hostEl = el.querySelector('.reel__player');
        this.noteEl = el.querySelector('.reel__note');

        el.querySelector('.reel__close').addEventListener('click', () => this.close());
        el.querySelectorAll('.reel__step').forEach((b) =>
            b.addEventListener('click', () => this.step(Number(b.dataset.step))));

        // Swipes. Pointer events cover touch, pen and mouse drags alike.
        let start = null;
        el.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button')) return;
            start = { x: e.clientX, y: e.clientY };
        });
        el.addEventListener('pointerup', (e) => {
            if (!start) return;
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            start = null;
            if (Math.abs(dy) < SWIPE_PX || Math.abs(dy) < Math.abs(dx)) return;
            this.step(dy < 0 ? 1 : -1);
        });
        el.addEventListener('pointercancel', () => { start = null; });
        // Stop the page itself from scrolling or bouncing under a swipe.
        el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

        el.addEventListener('wheel', (e) => {
            e.preventDefault();
            const now = performance.now();
            if (Math.abs(e.deltaY) < 8 || now - this.lastWheel < WHEEL_GAP_MS) return;
            this.lastWheel = now;
            this.step(e.deltaY > 0 ? 1 : -1);
        }, { passive: false });

        this.onKey = (e) => {
            if (e.key === 'Escape') this.close();
            else if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); this.step(1); }
            else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); this.step(-1); }
        };

        // Keep gestures on the reel off the map underneath.
        if (window.L?.DomEvent) {
            L.DomEvent.disableClickPropagation(el);
            L.DomEvent.disableScrollPropagation(el);
        }
    }

    /**
     * Open on a karaoke night. Call from a tap, so the browser lets the song start with sound.
     * @param {Object} night {name, where, songs}
     */
    open({ name, where, songs }) {
        if (!songs?.length) return;
        this.songs = songs;
        this.index = 0;
        this.failures = 0;
        this.noteEl.hidden = true;
        this.nameEl.textContent = name || 'Karaoke';
        this.whereEl.textContent = where || '';
        this.el.hidden = false;
        // Next frame, so the entrance transition runs from the hidden state.
        requestAnimationFrame(() => this.el.classList.add('is-open'));
        document.addEventListener('keydown', this.onKey);
        if (!this.isOpen) {
            this.isOpen = true;
            this.onOpen();
        }
        this._show(0);
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        document.removeEventListener('keydown', this.onKey);
        this.el.classList.remove('is-open');
        try { this.player?.stopVideo?.(); } catch (e) { /* player not built yet */ }
        window.setTimeout(() => { if (!this.isOpen) this.el.hidden = true; }, 250);
        this.onClose();
    }

    /**
     * +1 for the next song, -1 for the previous; wraps around the songbook.
     * Skips past songs that will not play are not animated: the slide would keep moving,
     * and the video with it, under the finger of someone about to swipe.
     */
    step(dir, { animate = true } = {}) {
        if (!this.isOpen || this.songs.length < 2) return;
        const n = this.songs.length;
        this.index = (this.index + dir + n) % n;
        // Slide the old song out the way the finger went, and the new one in behind it.
        this.slideEl.classList.remove('is-from-below', 'is-from-above');
        if (animate) {
            void this.slideEl.offsetWidth;
            this.slideEl.classList.add(dir > 0 ? 'is-from-below' : 'is-from-above');
        }
        this._show(this.index);
    }

    _show(i) {
        const song = this.songs[i];
        this.titleEl.textContent = song.title;
        this.artistEl.textContent = song.artist;
        this.countEl.textContent = this.songs.length > 1 ? `${i + 1} / ${this.songs.length}` : '';
        this.el.classList.toggle('is-single', this.songs.length < 2);
        this.bgEl.style.backgroundImage = `url("https://i.ytimg.com/vi/${song.videoId}/hqdefault.jpg")`;
        if (this.player) {
            this.player.loadVideoById(song.videoId);
            return;
        }
        this._buildPlayer(song.videoId);
    }

    /** The reel's player is built on first open, with that song already in it. */
    _buildPlayer(videoId) {
        if (this.playerReady) return;
        this.playerReady = whenYouTube().then(() => new Promise((resolve) => {
            const player = new YT.Player(this.hostEl, {
                width: '100%',
                height: '100%',
                videoId,
                playerVars: { autoplay: 1, controls: 1, modestbranding: 1, rel: 0, playsinline: 1 },
                events: {
                    onReady: () => {
                        this.player = player;
                        // Swiped while it was still loading: catch up with the current song.
                        const want = this.songs[this.index]?.videoId;
                        if (!this.isOpen) player.stopVideo();
                        else if (want && want !== videoId) player.loadVideoById(want);
                        else player.playVideo();
                        resolve(player);
                    },
                    onStateChange: (e) => {
                        if (e.data === YT.PlayerState.PLAYING) {
                            this.failures = 0;
                            this.noteEl.hidden = true;
                        }
                        // A song sung to the end rolls on to the next, like a reel.
                        if (e.data === YT.PlayerState.ENDED && this.isOpen) this.step(1);
                    },
                    onError: () => {
                        // A pulled or blocked video should not strand the singer, but a
                        // songbook where nothing plays must not spin through itself forever.
                        if (!this.isOpen) return;
                        this.failures += 1;
                        if (this.failures < this.songs.length) this.step(1, { animate: false });
                        else this.noteEl.hidden = false;
                    },
                },
            });
        })).catch((err) => {
            console.warn('Karaoke player unavailable:', err);
            this.playerReady = null;
        });
    }
}

/** Resolves once the YouTube IFrame API (loaded by the jukebox) is ready. */
function whenYouTube() {
    return new Promise((resolve, reject) => {
        const started = performance.now();
        const check = () => {
            if (window.YT?.Player) return resolve();
            if (performance.now() - started > YT_WAIT_MS) return reject(new Error('YouTube API did not load'));
            window.setTimeout(check, 100);
        };
        check();
    });
}
