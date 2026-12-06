/**
 * Coachmark — a one-time spotlight on a control, for a first visit.
 *
 * Everything dims except a circle of light around the target, with a short headline and one
 * line of explanation above it. The target stays live inside the spotlight (it is lifted above
 * the dimming): tapping it does what it always does. A tap anywhere else, or Escape, just puts
 * the spotlight away.
 */
export class Coachmark {
    /**
     * @param {HTMLElement} target
     * @param {Object} opts  { title, body, onDismiss, textAbove }: `textAbove` is an element
     *   the words should clear (the panel the target sits in), so they are never read
     *   against the dimmed text of their own panel
     */
    constructor(target, { title, body, onDismiss = () => {}, textAbove = null }) {
        this.target = target;
        this.textAbove = textAbove;
        this.onDismiss = onDismiss;
        this.el = document.createElement('div');
        this.el.className = 'coach';
        this.el.setAttribute('role', 'dialog');
        this.el.setAttribute('aria-label', title);
        this.el.innerHTML = `
            <div class="coach__hole"></div>
            <div class="coach__text"><b></b><span></span></div>`;
        this.el.querySelector('b').textContent = title;
        this.el.querySelector('span').textContent = body;
        this.hole = this.el.querySelector('.coach__hole');
        this.text = this.el.querySelector('.coach__text');

        this.place = this.place.bind(this);
        this.onKey = (e) => { if (e.key === 'Escape') this.dismiss(); };
        this.el.addEventListener('click', () => this.dismiss());
        window.addEventListener('resize', this.place);
        document.addEventListener('keydown', this.onKey);
        // The panel can still be settling (fonts, its content) after this opens; follow it.
        if (window.ResizeObserver) {
            this.watch = new ResizeObserver(this.place);
            for (const el of [target, this.textAbove]) if (el) this.watch.observe(el);
        }

        target.classList.add('is-spotlit');
        document.body.appendChild(this.el);
        this.place();
        requestAnimationFrame(() => this.el.classList.add('is-on'));
    }

    /** Keep the light on the target and the words just above it. */
    place() {
        const r = this.target.getBoundingClientRect();
        const pad = 12;
        const size = Math.max(r.width, r.height) + pad * 2;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        Object.assign(this.hole.style, { width: `${size}px`, height: `${size}px`, left: `${cx - size / 2}px`, top: `${cy - size / 2}px` });
        const w = Math.min(320, window.innerWidth - 32);
        const left = Math.max(16, Math.min(window.innerWidth - w - 16, cx - w / 2));
        const above = Math.min(cy - size / 2, this.textAbove ? this.textAbove.getBoundingClientRect().top : Infinity);
        Object.assign(this.text.style, { width: `${w}px`, left: `${left}px`, bottom: `${window.innerHeight - above + 20}px` });
    }

    dismiss() {
        if (this.gone) return;
        this.gone = true;
        window.removeEventListener('resize', this.place);
        document.removeEventListener('keydown', this.onKey);
        this.watch?.disconnect();
        this.target.classList.remove('is-spotlit');
        this.el.classList.remove('is-on');
        setTimeout(() => this.el.remove(), 300);
        this.onDismiss();
    }
}
