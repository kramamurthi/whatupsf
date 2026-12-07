/**
 * Dock — the control surface under the city window.
 *
 * It is deliberately not a popup or a floating card: it shares an edge with the map frame and
 * stays in exactly one place, so event context appears where you already know to look instead
 * of chasing a marker around the screen.
 *
 * The dock is dumb. It renders whatever context it is handed and reports taps upward; deciding
 * what the context should be is the app's job.
 */
export class Dock {
    /**
     * @param {HTMLElement} host
     * @param {Object} handlers {onPrev, onToggle, onNext, onInfo}
     */
    constructor({ host, handlers = {} }) {
        this.host = host;
        this.handlers = handlers;
        this._build();
    }

    _build() {
        this.host.innerHTML = `
            <div class="dock__progress" aria-hidden="true"><i></i></div>
            <div class="dock__brand">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>
                    <path class="dock__wave dock__wave--in" d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7"/>
                    <path class="dock__wave dock__wave--out" d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>
                </svg>
                <span>WUPSF</span>
            </div>
            <button class="dock__context" type="button">
                <span class="dock__eyebrow"></span>
                <span class="dock__title"></span>
                <span class="dock__sub"></span>
            </button>
            <div class="dock__transport">
                <div class="dock__viz" aria-hidden="true"></div>
                <div class="dock__keys">
                <button class="dock__btn dock__btn--side" type="button" data-act="prev" aria-label="Previous">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 5v14L8 12l9-7z"/><rect x="6" y="5" width="1.6" height="14" rx="0.8"/></svg>
                </button>
                <button class="dock__btn dock__btn--play" type="button" data-act="toggle" aria-label="Play">
                    <svg class="dock__icon-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5-11-6.5z"/></svg>
                    <svg class="dock__icon-pause" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5.5" width="3.4" height="13" rx="1"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1"/></svg>
                </button>
                <button class="dock__btn dock__btn--side" type="button" data-act="next" aria-label="Next">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l9-7-9-7z"/><rect x="16.4" y="5" width="1.6" height="14" rx="0.8"/></svg>
                </button>
                </div>
            </div>
            <div class="dock__credit">via YouTube</div>
            <div class="dock__player" aria-hidden="true"><div id="yt-host"></div></div>
        `;

        this.eyebrowEl = this.host.querySelector('.dock__eyebrow');
        this.titleEl = this.host.querySelector('.dock__title');
        this.subEl = this.host.querySelector('.dock__sub');
        this.playBtn = this.host.querySelector('.dock__btn--play');
        this.keysEl = this.host.querySelector('.dock__keys');
        this.progressEl = this.host.querySelector('.dock__progress i');
        this.vizHost = this.host.querySelector('.dock__viz');
        this.playerHost = this.host.querySelector('#yt-host');

        this.host.querySelector('[data-act="prev"]').addEventListener('click', () => this.handlers.onPrev?.());
        this.host.querySelector('[data-act="next"]').addEventListener('click', () => this.handlers.onNext?.());
        this.playBtn.addEventListener('click', () => this.handlers.onToggle?.());
        this.host.querySelector('.dock__context').addEventListener('click', () => this.handlers.onInfo?.());

        // Keep dock gestures off the map underneath.
        if (window.L?.DomEvent) {
            L.DomEvent.disableClickPropagation(this.host);
            L.DomEvent.disableScrollPropagation(this.host);
        }
    }

    /** @param {Object} ctx {eyebrow, title, sub} */
    setContext(ctx) {
        if (!ctx) return;
        // Fade the text rather than swapping it instantly, so walking the jukebox reads as
        // one continuous object changing rather than a flicker of unrelated labels.
        this.host.classList.add('is-swapping');
        window.setTimeout(() => {
            this.eyebrowEl.textContent = ctx.eyebrow || '';
            this.titleEl.textContent = ctx.title || '';
            this.subEl.textContent = ctx.sub || '';
            this.host.classList.remove('is-swapping');
        }, 90);
    }

    /** How far through the track (or its sample) we are, 0..1: a line along the top edge. */
    setProgress(p) {
        this.progressEl.style.transform = `scaleX(${p > 0 ? Math.min(1, p) : 0})`;
    }

    setPlaying(playing) {
        this.host.classList.toggle('is-playing', !!playing);
        this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }

    /** Draw the eye to play, until it has been pressed once. */
    setCue(on) {
        this.host.classList.toggle('is-cued', !!on);
    }

    setEnabled(enabled) {
        this.host.classList.toggle('is-empty', !enabled);
        this.host.querySelectorAll('.dock__btn').forEach((b) => { b.disabled = !enabled; });
    }
}
