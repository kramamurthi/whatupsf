/**
 * Menu — the ☰ over the map.
 *
 *   Tune into WUPSF ((•))
 *   CHOOSE YOUR REALITY      the three views (theme.js); choosing one reloads into it
 *   ────────────────────
 *   Behind the Mic           about the station
 *   Write to the Station     a short note to the station, sent by /api/feedback
 *   Spread the Signal        the device's share sheet, or the link copied
 */
import { THEMES, THEME_KEY, currentThemeId } from './theme.js';
import { analytics } from './analytics.js';

// The order the realities are offered in.
const REALITIES = ['matrix', 'concrete', 'pan'];
const STATION_EMAIL = 'krishna@whatupsf.com';
const SHARE = {
    title: 'WhatUpSF',
    text: "What's SF vibing to tonight? Who's playing across the city, and what they sound like.",
};

const ICONS = {
    signal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.5 6.5 12 13l8.5-6.5"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1"/></svg>',
};

export class CityMenu {
    /**
     * @param {HTMLElement} button
     * @param {HTMLElement} panel
     */
    constructor(button, panel) {
        this.button = button;
        this.panel = panel;
        const current = currentThemeId();
        panel.innerHTML = `
            <div class="citymenu__title"><span>Tune into WUPSF</span>${ICONS.signal}</div>
            <div class="citymenu__label">Choose your reality</div>
            ${REALITIES.map((id) => `
                <button class="citymenu__opt${id === current ? ' is-current' : ''}" type="button" role="menuitemradio"
                        aria-checked="${id === current}" data-theme-id="${id}">${THEMES[id].name}</button>`).join('')}
            <hr class="citymenu__rule">
            <button class="citymenu__item" type="button" role="menuitem" data-act="about">${ICONS.mic}<span>Behind the Mic</span></button>
            <button class="citymenu__item" type="button" role="menuitem" data-act="write">${ICONS.mail}<span>Write to the Station</span></button>
            <button class="citymenu__item" type="button" role="menuitem" data-act="share">${ICONS.share}<span>Spread the Signal</span></button>`;

        button.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggle();
        });
        panel.addEventListener('click', (e) => {
            e.stopPropagation();
            const reality = e.target.closest('[data-theme-id]');
            if (reality) return this.choose(reality.dataset.themeId);
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            this.toggle(false);
            if (act === 'about') this.about();
            else if (act === 'write') this.write();
            else if (act === 'share') this.share();
        });
        document.addEventListener('click', () => this.toggle(false));
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.toggle(false); });
        // Taps and scrolls on the menu are not taps on the map underneath.
        if (window.L?.DomEvent) {
            for (const el of [button, panel]) {
                L.DomEvent.disableClickPropagation(el);
                L.DomEvent.disableScrollPropagation(el);
            }
        }
    }

    toggle(open = !this.panel.classList.contains('is-open')) {
        this.panel.classList.toggle('is-open', open);
        this.button.setAttribute('aria-expanded', String(open));
    }

    choose(id) {
        if (id === currentThemeId()) {
            this.toggle(false);
            return;
        }
        try {
            window.localStorage.setItem(THEME_KEY, id);
        } catch (e) {
            // Storage off: the choice cannot outlive this page, so there is nothing to reload into.
            return;
        }
        analytics.switchTo(id);
        window.location.reload();
    }

    // --- Behind the Mic ------------------------------------------------------------------

    about() {
        dialog('Behind the Mic', `
            <p>Welcome to WUPSF, an independent internet radio station with a simple idea: what if
               you could tune into the music being performed across San Francisco tonight?</p>
            <p>Our programming follows the city's live music calendar. From neighborhood bars to
               concert halls, we find who's playing, put them on the map, and bring their music to
               your speakers. A different lineup every day, curated by the city itself.</p>
            <p>Tune in, discover someone new, and maybe catch them live tonight.</p>
            <p class="station__small">Music streams from YouTube. Show listings come directly from
               venue calendars. Plans change, so check with the venue before heading out.</p>
            <p class="station__signoff">Your city. Your frequency.</p>`);
    }

    // --- Write to the Station ------------------------------------------------------------

    write() {
        const d = dialog('Write to the Station', `
            <form class="station__form" novalidate>
                <label class="station__field">
                    <span>Your message</span>
                    <textarea name="message" rows="5" maxlength="4000" required
                              placeholder="A venue we're missing, a wrong set time, a song you loved…"></textarea>
                </label>
                <label class="station__field">
                    <span>Your email <i>(only if you'd like a reply)</i></span>
                    <input name="email" type="email" maxlength="254" autocomplete="email">
                </label>
                <label class="station__trap" aria-hidden="true">Website <input name="website" tabindex="-1" autocomplete="off"></label>
                <div class="station__actions">
                    <span class="station__status" role="status"></span>
                    <button class="station__send" type="submit">Send</button>
                </div>
            </form>`);
        const form = d.querySelector('form');
        const status = d.querySelector('.station__status');
        const send = d.querySelector('.station__send');
        form.message.focus();
        // A prompt about what was wrong goes once they start fixing it.
        form.addEventListener('input', () => { if (!send.disabled) status.textContent = ''; });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const message = form.message.value.trim();
            if (!message) {
                status.textContent = 'Say a little something first.';
                form.message.focus();
                return;
            }
            if (form.email.value && !form.email.checkValidity()) {
                status.textContent = "That email doesn't look right.";
                form.email.focus();
                return;
            }
            send.disabled = true;
            status.textContent = 'Sending…';
            const ok = await postFeedback(new FormData(form));
            if (ok === true) {
                form.replaceWith(Object.assign(document.createElement('p'), { textContent: 'Received, loud and clear. Thanks for writing in.' }));
                setTimeout(() => d.close(), 1800);
                return;
            }
            send.disabled = false;
            status.innerHTML = ok === 'slow'
                ? 'That\'s a lot of mail at once. Try again in a few minutes.'
                : `Couldn't send just now. Write to <a href="mailto:${STATION_EMAIL}">${STATION_EMAIL}</a> instead.`;
        });
    }

    // --- Spread the Signal ---------------------------------------------------------------

    async share() {
        const url = `${location.origin}/`;
        if (navigator.share) {
            try {
                await navigator.share({ ...SHARE, url });
                return;
            } catch (err) {
                if (err?.name === 'AbortError') return;     // they changed their mind
            }
        }
        try {
            await navigator.clipboard.writeText(url);
            toast('Link copied. Pass it on.');
        } catch (err) {
            dialog('Spread the Signal', `<p>Share this link:</p><p class="station__link">${url}</p>`);
        }
    }
}

/** POST the form; true when sent, 'slow' when rate limited, false otherwise. */
async function postFeedback(data) {
    try {
        const res = await fetch('/api/feedback', {
            method: 'POST',
            body: data,
            headers: { 'X-CSRFToken': document.querySelector('[name=csrfmiddlewaretoken]')?.value || '' },
            credentials: 'same-origin',
        });
        if (res.status === 429) return 'slow';
        return res.ok && (await res.json()).ok === true;
    } catch (err) {
        return false;
    }
}

/** A modal card with a title and a close button. Returns the <dialog>; it removes itself. */
function dialog(title, html) {
    const d = document.createElement('dialog');
    d.className = 'station';
    d.innerHTML = `
        <div class="station__card">
            <div class="station__head"><h2>${title}</h2>
                <button class="station__close" type="button" aria-label="Close">&times;</button></div>
            <div class="station__body">${html}</div>
        </div>`;
    d.querySelector('.station__close').addEventListener('click', () => d.close());
    // The <dialog> box has no padding, so a hit on it rather than the card is the backdrop.
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => d.remove());
    document.body.appendChild(d);
    d.showModal();
    return d;
}

function toast(text) {
    const el = document.createElement('div');
    el.className = 'station-toast';
    el.setAttribute('role', 'status');
    el.textContent = text;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-on'));
    setTimeout(() => {
        el.classList.remove('is-on');
        setTimeout(() => el.remove(), 300);
    }, 2200);
}
