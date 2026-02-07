/* SCRIPT // FOOTER and NAVIGATION   */

// ============================================================================
// CONFIGURATION
// ============================================================================
import { invalidateMovingMapSize } from '../map-layer.js';

const NAVIGATION_CONFIG = Object.freeze({
    // Number of carousel screens (used to wrap arrow navigation)
    screenCount: 3
});

const CAMERA_MEDIA = Object.freeze({
    normal: '/static/images/DummyCameraFeed.jpg',
    night: '/static/images/DummyIRCameraFeed.jpeg'
});

/**
 * Initializes all screen navigation (arrows, dots) and the debug panel toggle.
 */
export function initializeNavigation() {

    // === Module-Scoped State ===
    let currentScreen = 1;
    let cameraVisible = false;

    // === DOM Elements ===
    const statusBar = document.getElementById('status-bar');
    const debugPanel = document.getElementById('debug-panel');
    const prevArrow = document.getElementById('prev-screen');
    const nextArrow = document.getElementById('next-screen');
    const prevArrowBottom = document.getElementById('prev-screen-bottom');
    const nextArrowBottom = document.getElementById('next-screen-bottom');
    const cameraOverlay = document.getElementById('camera-feed-overlay');
    const cameraFeedImg = cameraOverlay?.querySelector('.camera-feed-img');
    const cameraStage = document.getElementById('camera-feed-stage');
    const cameraToggleBtn = document.getElementById('camera-toggle-btn');
    const movingMapLayer = document.getElementById('moving-map-layer');
    const mapPipControls = document.getElementById('map-pip-controls');
    const modeButtons = Array.from(document.querySelectorAll('[data-camera-mode-btn]'));
    const zoomButtons = Array.from(document.querySelectorAll('[data-camera-zoom-btn]'));
    const recordButtons = Array.from(document.querySelectorAll('[data-camera-record-btn]'));
    const modeLabels = modeButtons.map(btn => btn.querySelector('.camera-btn-label') || btn);
    const zoomLabels = zoomButtons.map(btn => btn.querySelector('.camera-btn-label') || btn);
    const recordLabels = recordButtons.map(btn => btn.querySelector('.camera-btn-label') || btn);

    // Safety block reparenting for Zen Mode (Screen 2)
    const safetyBlock = document.querySelector('.safety-block');
    const originalSafetyParent = safetyBlock?.parentElement || null;
    const originalSafetyNextSibling = safetyBlock?.nextElementSibling || null;

    const cameraState = {
        primary: 'map',
        zoom: false,
        mode: 'eo',
        recording: false
    };

    function setSafetyParent(zenEnabled) {
        if (!safetyBlock || !originalSafetyParent) return;
        if (zenEnabled) {
            if (statusBar && safetyBlock.parentElement !== statusBar) {
                statusBar.appendChild(safetyBlock);
            }
            return;
        }
        if (safetyBlock.parentElement !== originalSafetyParent) {
            if (originalSafetyNextSibling && originalSafetyNextSibling.parentElement === originalSafetyParent) {
                originalSafetyParent.insertBefore(safetyBlock, originalSafetyNextSibling);
            } else {
                originalSafetyParent.appendChild(safetyBlock);
            }
        }
    }

    function toggleCameraOverlay() {
        cameraVisible = !cameraVisible;
        if (cameraToggleBtn) {
            cameraToggleBtn.classList.toggle('options-icon--active', cameraVisible);
        }
        if (cameraOverlay) {
            cameraOverlay.style.display = cameraVisible ? 'flex' : '';
            cameraOverlay.setAttribute('aria-hidden', cameraVisible ? 'false' : 'true');
        }
        applyCameraLayout();
    }

    function applyCameraLayout() {
        const body = document.body;
        if (!body) return;

        const cameraPrimary = cameraVisible && cameraState.primary === 'camera';

        body.classList.toggle('fpv-camera-primary', cameraPrimary);
        body.classList.toggle('fpv-map-primary', cameraVisible && cameraState.primary === 'map');
        body.classList.toggle('fpv-pip-zoomed', cameraVisible && cameraState.zoom);

        if (cameraOverlay) {
            cameraOverlay.classList.toggle('is-recording', cameraVisible && cameraState.recording);
        }

        if (cameraFeedImg) {
            cameraFeedImg.src = cameraState.mode === 'ir' ? CAMERA_MEDIA.night : CAMERA_MEDIA.normal;
        }

        modeButtons.forEach(btn => btn.setAttribute('aria-pressed', cameraState.mode === 'ir' ? 'true' : 'false'));
        modeLabels.forEach(label => { label.textContent = cameraState.mode === 'ir' ? 'EO' : 'IR'; });

        zoomButtons.forEach(btn => btn.setAttribute('aria-pressed', cameraState.zoom ? 'true' : 'false'));
        zoomLabels.forEach(label => { label.textContent = cameraState.zoom ? 'X1' : 'X2'; });

        recordButtons.forEach(btn => btn.setAttribute('aria-pressed', cameraState.recording ? 'true' : 'false'));
        recordLabels.forEach(label => { label.textContent = cameraState.recording ? 'Stop' : 'Rec'; });

        if (movingMapLayer) {
            movingMapLayer.classList.toggle('is-pip', cameraPrimary);
            movingMapLayer.classList.toggle('is-pip-zoomed', cameraPrimary && cameraState.zoom);
            if (!cameraPrimary) {
                movingMapLayer.removeAttribute('style');
            }
            invalidateMovingMapSize();
        }

        if (mapPipControls) {
            const isVisible = cameraPrimary && cameraVisible;
            mapPipControls.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
            mapPipControls.classList.toggle('is-zoomed', cameraPrimary && cameraState.zoom);
        }
    }

    function setCameraMode(mode) {
        cameraState.mode = mode === 'ir' ? 'ir' : 'eo';
        applyCameraLayout();
    }

    function toggleZoom() {
        cameraState.zoom = !cameraState.zoom;
        applyCameraLayout();
    }

    function toggleRecording() {
        cameraState.recording = !cameraState.recording;
        applyCameraLayout();
    }

    function swapFeeds() {
        cameraState.primary = cameraState.primary === 'camera' ? 'map' : 'camera';
        applyCameraLayout();
    }

    function applyOverlayState(screenNumber) {
        const body = document.body;
        if (!body) return;

        body.classList.remove('view-map', 'view-camera');

        // Screen 1 (Drawer): map + drawer panel
        // Screen 2 (Zen Mode): map + zen gauges (mode-zen hides drawer)
        // Screen 3 (Setup): no map overlay
        if (screenNumber === 1 || screenNumber === 2) {
            body.classList.add('view-map');
        }

        if (screenNumber === 2) {
            body.classList.add('mode-zen');
        } else {
            body.classList.remove('mode-zen');
        }

        setSafetyParent(screenNumber === 2);

        if (!cameraVisible) {
            body.classList.remove('fpv-camera-primary', 'fpv-map-primary', 'fpv-pip-zoomed');
        }

        applyCameraLayout();
    }

    // === Screen Navigation Logic ===
    function switchScreen(screenNumber) {
        // Deactivate all screens
        document.querySelectorAll('.screen').forEach(screen => {
            screen.classList.remove('active');
        });
        const targetScreen = document.getElementById(`screen-${screenNumber}`);
        if (targetScreen) targetScreen.classList.add('active');

        // Update indicator dots
        document.querySelectorAll('.indicator-dot').forEach(dot => {
            dot.classList.remove('active');
        });
        const activeDot = document.querySelector(`.indicator-dot[data-screen="${screenNumber}"]`);
        if (activeDot) activeDot.classList.add('active');

        // Update carousel title
        document.querySelectorAll('.carousel-title').forEach(title => {
            title.classList.remove('active');
        });
        const visibleTitle = document.querySelector(`.carousel-title[data-screen="${screenNumber}"]`);
        if (visibleTitle) visibleTitle.classList.add('active');

        currentScreen = screenNumber;
        applyOverlayState(screenNumber);
    }

    // === Event Listeners ===

    // Arrows
    if (prevArrow) {
        prevArrow.addEventListener('click', () => {
            const prev = currentScreen === 1 ? NAVIGATION_CONFIG.screenCount : currentScreen - 1;
            switchScreen(prev);
        });
    }
    if (prevArrowBottom) {
        prevArrowBottom.addEventListener('click', () => {
            const prev = currentScreen === 1 ? NAVIGATION_CONFIG.screenCount : currentScreen - 1;
            switchScreen(prev);
        });
    }

    if (nextArrow) {
        nextArrow.addEventListener('click', () => {
            const next = currentScreen === NAVIGATION_CONFIG.screenCount ? 1 : currentScreen + 1;
            switchScreen(next);
        });
    }
    if (nextArrowBottom) {
        nextArrowBottom.addEventListener('click', () => {
            const next = currentScreen === NAVIGATION_CONFIG.screenCount ? 1 : currentScreen + 1;
            switchScreen(next);
        });
    }

    // Dots
    document.querySelectorAll('.indicator-dot').forEach(dot => {
        dot.addEventListener('click', () => {
            const screenNumber = parseInt(dot.dataset.screen);
            switchScreen(screenNumber);
        });
    });

    // Carousel titles
    document.querySelectorAll('.carousel-title').forEach(title => {
        title.addEventListener('click', () => {
            const screenNumber = parseInt(title.dataset.screen);
            switchScreen(screenNumber);
        });
    });

    // Toggle debug panel
    if (statusBar) {
        statusBar.addEventListener('click', () => {
            if (debugPanel) {
                debugPanel.classList.toggle('open');
            }
        });
    }

    if (cameraStage) {
        cameraStage.addEventListener('click', () => {
            if (cameraVisible && cameraState.primary === 'map') {
                swapFeeds();
            }
        });
    }

    zoomButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            toggleZoom();
        });
    });

    modeButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const nextMode = cameraState.mode === 'eo' ? 'ir' : 'eo';
            setCameraMode(nextMode);
        });
    });

    recordButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            toggleRecording();
        });
    });

    if (movingMapLayer) {
        movingMapLayer.addEventListener('click', () => {
            if (cameraVisible && cameraState.primary === 'camera') {
                swapFeeds();
            }
        });
    }

    // Camera toggle button (footer)
    if (cameraToggleBtn) {
        cameraToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleCameraOverlay();
        });
    }

    applyOverlayState(currentScreen);
}
