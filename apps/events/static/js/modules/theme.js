/**
 * Theme — three ways to look at the same city, chosen from the menu.
 *
 *   pan       Catch me if you Pan (default): a light map you can drag and pinch-zoom.
 *   concrete  There will be Concrete: brutalist grey, the whole city fitted to the window
 *             with no pan and no zoom; a tap anywhere picks the nearest venue.
 *   matrix    Escape from the Matrix: the dark map at one fixed scale, the green wireframe
 *             city, and the first play's flight in over the Bay Bridge.
 *
 * The choice is applied before first paint by an inline script in index.html, which writes
 * it to <body data-theme>; that attribute is the single source of truth read here. Switching
 * reloads the page: the wireframe city and the map's interaction model are set up once.
 */

export const THEME_KEY = 'whatupsf.theme';

export const THEMES = {
    pan: {
        name: 'Catch me if you Pan',
        blurb: 'Light map. Drag and pinch to zoom.',
        tiles: 'alidade_smooth',
        view: 'free',          // pan and zoom
        flyover: false,
        viz: { kind: 'wave', ink: '#1a56db' },   // visualizer.js
        // Strong blue on a near-white map, with a white edge to lift it off the streets.
        palette: {
            dot: '#1a56db',
            ring: '#ffffff',
            ringWeight: 2,
            ringOpacity: 1,
            radius: 6,
            selected: '#ff6a00',
            selectedFill: '#ffffff',
            // Nothing on tonight: pale grey-blue, barely off the basemap.
            dark: { radius: 3.5, fill: '#bcc4cf', ring: '#ffffff', weight: 1, opacity: 1 },
        },
    },
    concrete: {
        name: 'There will be Concrete',
        blurb: 'The whole city, fixed. Tap anywhere for the nearest venue.',
        tiles: 'stamen_toner_lite',
        view: 'locked',        // no pan, no zoom
        flyover: false,
        viz: { kind: 'vu' },
        // Safety orange with a black edge: the one colour on grey concrete and black streets.
        palette: {
            dot: '#ff3d00',
            ring: '#111111',
            ringWeight: 2,
            ringOpacity: 1,
            radius: 6,
            selected: '#f5c400',
            selectedFill: '#111111',
            // Nothing on tonight: a grey pip, a shade off the concrete.
            dark: { radius: 3.5, fill: '#858581', ring: '#6c6c68', weight: 1, opacity: 1 },
        },
    },
    matrix: {
        name: 'Escape from the Matrix',
        blurb: 'Night map, green wireframe city, the flight in.',
        tiles: 'alidade_smooth_dark',
        view: 'fixed',         // pan only, at one scale
        flyover: true,
        viz: { kind: 'led' },
        palette: null,         // markers.js's own night ink
    },
};

export const THEME_ORDER = ['pan', 'concrete', 'matrix'];

export function currentThemeId() {
    const id = document.body.dataset.theme;
    return THEMES[id] ? id : 'pan';
}

export function currentTheme() {
    return THEMES[currentThemeId()];
}

/** The ☰ button over the map and the list of views it opens. */
export class ThemeMenu {
    /**
     * @param {HTMLElement} button
     * @param {HTMLElement} panel
     */
    constructor(button, panel) {
        this.button = button;
        this.panel = panel;
        const current = currentThemeId();
        panel.innerHTML = `
            <div class="citymenu__head">WhatUpSF · View</div>
            ${THEME_ORDER.map((id) => `
                <button class="citymenu__opt${id === current ? ' is-current' : ''}" type="button" role="menuitemradio"
                        aria-checked="${id === current}" data-theme-id="${id}">
                    <b>${THEMES[id].name}</b>
                    <span>${THEMES[id].blurb}</span>
                </button>`).join('')}`;

        button.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggle();
        });
        panel.addEventListener('click', (e) => {
            e.stopPropagation();
            const opt = e.target.closest('[data-theme-id]');
            if (opt) this.choose(opt.dataset.themeId);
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
        window.location.reload();
    }
}
