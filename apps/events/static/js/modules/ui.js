/**
 * UIManager - Handles mobile UI interactions and animations
 */
export class UIManager {
    constructor() {
        this.bottomSheetOpen = false;
    }

    /**
     * Initialize UI event listeners
     */
    initialize() {
        this.setupBottomSheet();
        this.setupLoadingIndicator();
    }

    /**
     * Setup bottom sheet for event details (mobile)
     */
    setupBottomSheet() {
        const bottomSheet = document.getElementById('event-bottom-sheet');
        if (!bottomSheet) return;

        let startY = 0;
        let currentY = 0;
        let dragging = false;

        // Swipe down to dismiss. Only from the top of the list, so scrolling a long schedule
        // back up does not drag the sheet away.
        bottomSheet.addEventListener('touchstart', (e) => {
            startY = currentY = e.touches[0].clientY;
            dragging = bottomSheet.scrollTop <= 0;
        });

        bottomSheet.addEventListener('touchmove', (e) => {
            if (!dragging) return;
            currentY = e.touches[0].clientY;
            const deltaY = currentY - startY;
            if (deltaY > 0) {
                // Wide screens centre the sheet with translateX(-50%), which has to survive the drag.
                const x = this.isMobile() ? '0' : '-50%';
                bottomSheet.style.transform = `translate(${x}, ${deltaY}px)`;
            }
        });

        bottomSheet.addEventListener('touchend', () => {
            if (dragging && currentY - startY > 100) this.closeBottomSheet();
            // Hand position back to the stylesheet rather than pinning an inline transform.
            else bottomSheet.style.transform = '';
            dragging = false;
        });

        // The sheet covers the dock, so it needs its own ways out: the close button, Escape,
        // and tapping anywhere outside it (including the map).
        bottomSheet.addEventListener('click', (e) => {
            if (e.target.closest('.sheet__close')) this.closeBottomSheet();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.bottomSheetOpen) this.closeBottomSheet();
        });
        document.addEventListener('click', (e) => {
            if (!this.bottomSheetOpen) return;
            // The dock's context button opens the sheet; let it toggle rather than reopen.
            if (e.target.closest('#event-bottom-sheet, .dock__context')) return;
            this.closeBottomSheet();
        });
    }

    /**
     * Open bottom sheet
     * @param {string} content - HTML content to display
     */
    openBottomSheet(content) {
        const bottomSheet = document.getElementById('event-bottom-sheet');
        if (!bottomSheet) return;

        bottomSheet.innerHTML = `
            <div class="drag-handle"></div>
            <button class="sheet__close" type="button" aria-label="Close">&times;</button>
            <div class="bottom-sheet-content">
                ${content}
            </div>
        `;

        bottomSheet.classList.add('open');
        this.bottomSheetOpen = true;
    }

    /**
     * Close bottom sheet
     */
    closeBottomSheet() {
        const bottomSheet = document.getElementById('event-bottom-sheet');
        if (!bottomSheet) return;

        bottomSheet.classList.remove('open');
        // The drag handler writes an inline transform; leaving it behind would beat the
        // stylesheet and pin the sheet open.
        bottomSheet.style.transform = '';
        this.bottomSheetOpen = false;
    }

    /**
     * Setup loading indicator
     */
    setupLoadingIndicator() {
        // Loading indicator is shown by default in HTML
        // This method provides functions to hide/show it
    }

    /**
     * Show loading indicator
     * @param {string} message - Optional loading message
     */
    showLoading(message = 'Loading events...') {
        const loadingIndicator = document.getElementById('loading-indicator');
        if (!loadingIndicator) return;

        loadingIndicator.style.display = 'block';
        const messageEl = loadingIndicator.querySelector('p');
        if (messageEl) {
            messageEl.textContent = message;
        }
    }

    /**
     * Hide loading indicator
     */
    hideLoading() {
        const loadingIndicator = document.getElementById('loading-indicator');
        if (!loadingIndicator) return;

        loadingIndicator.style.display = 'none';
    }

    /**
     * Show toast notification
     * @param {string} message - Notification message
     * @param {string} type - Toast type: 'success', 'error', 'info'
     */
    showToast(message, type = 'info') {
        // Create toast element
        const toast = document.createElement('div');
        toast.className = `fixed bottom-4 right-4 z-[2000] px-6 py-3 rounded-lg shadow-lg text-white animate-slide-up`;

        // Set background color based on type
        if (type === 'success') {
            toast.classList.add('bg-green-600');
        } else if (type === 'error') {
            toast.classList.add('bg-red-600');
        } else {
            toast.classList.add('bg-blue-600');
        }

        toast.textContent = message;

        // Add to DOM
        document.body.appendChild(toast);

        // Auto-remove after 3 seconds
        setTimeout(() => {
            toast.style.animation = 'fadeOut 0.3s ease-out';
            setTimeout(() => {
                toast.remove();
            }, 300);
        }, 3000);
    }

    /**
     * Add smooth scroll to element
     * @param {string} elementId - ID of element to scroll to
     */
    smoothScrollTo(elementId) {
        const element = document.getElementById(elementId);
        if (!element) return;

        element.scrollIntoView({
            behavior: 'smooth',
            block: 'start'
        });
    }

    /**
     * Check if mobile viewport
     * @returns {boolean}
     */
    isMobile() {
        return window.innerWidth < 768;
    }

    /**
     * Setup responsive event listeners
     */
    setupResponsive() {
    }
}

// Add fadeOut keyframe animation
const style = document.createElement('style');
style.textContent = `
    @keyframes fadeOut {
        from { opacity: 1; }
        to { opacity: 0; }
    }
`;
document.head.appendChild(style);
