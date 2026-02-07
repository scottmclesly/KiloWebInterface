import { gamepadControlState, GAMEPAD_CONFIG, updateSteeringUI, updateThrottleUI } from './gamepad-handler.js';
import { updateAllButtonStates } from './ui-buttons.js';
import { TELEMETRY_CONFIG, setSpeedUnit } from './ui-telemetry.js';
import { PANELS_CONFIG, updateRudderFromInput } from './ui-panels.js';
import { initializeZenSettings } from './zen-settings.js';

const AP_MODE_VALUES = Object.freeze(['Manual', 'Crewed', 'Hold', 'Auto', 'Loiter', 'Acro', 'RTH']);
const AP_MODE_ALIASES = Object.freeze({ rtl: 'RTH' });

function normalizeApMode(mode) {
    if (typeof mode !== 'string') return null;
    const trimmed = mode.trim();
    if (!trimmed) return null;
    const alias = AP_MODE_ALIASES[trimmed.toLowerCase()];
    if (alias) return alias;
    const matched = AP_MODE_VALUES.find(
        (value) => value.toLowerCase() === trimmed.toLowerCase()
    );
    return matched || trimmed;
}

// Attach a transient outside-click handler that closes a modal until the modal deactivates
function queueOutsideDismiss(modalEl, triggerEl, getCurrentDetach, setDetach, onDismiss) {
    if (!modalEl || typeof onDismiss !== 'function') return;
    if (typeof getCurrentDetach === 'function') {
        const existing = getCurrentDetach();
        if (typeof existing === 'function') existing();
    }

    const handler = (event) => {
        const target = event.target;
        // Ignore if click is inside modal or on its trigger
        if (modalEl.contains(target) || target === triggerEl) return;
        onDismiss();
    };

    // Capture early so we catch clicks that might stop propagation later
    document.addEventListener('mousedown', handler, true);
    document.addEventListener('touchstart', handler, true);

    setDetach(() => {
        document.removeEventListener('mousedown', handler, true);
        document.removeEventListener('touchstart', handler, true);
    });
}

// ============================================================================
// CONFIGURATION
// ============================================================================
const MODAL_CONFIG = Object.freeze({
    infoStartDelayMs: 500, // ms between opening the info modal and replaying the GIF
    infoGifDurationFallbackMs: 4800, // fallback GIF length when metadata is missing (ms)
    infoCrossfadeOverlapMs: 600, // lead time before GIF end to start SVG fade (ms)
    infoFadeMs: 600, // duration of the crossfade transition (ms)
    infoExtraTailMs: 120, // buffer to ensure fade starts before GIF completes (ms)
    infoPlaceholderDataUri: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", // transparent placeholder image
    coachTooltipGapPx: 32, // px gap between spotlight and tooltip card
    coachTooltipMarginPx: 12, // px margin around tooltip container
    coachSpotlightPaddingPx: 16 // px padding inside spotlight mask
});

// ============================================================================
// AP (AUTOPILOT) TOGGLE MODAL
// ============================================================================
export function initializeAPToggle() {
    const apToggleBtn = document.getElementById('ap-toggle');
    const apModal = document.getElementById('auto-pilot-modal');
    const apModeButtons = apModal?.querySelectorAll('.ap-mode-btn');
    let detachOutsideListener = null;
    
    if (!apToggleBtn || !apModal) {
        console.warn('AP toggle elements not found');
        return;
    }

    const openModal = () => {
        apModal.removeAttribute('hidden');
        apModal.style.display = 'block';
        apModal.classList.add('is-open');
        queueOutsideDismiss(apModal, apToggleBtn, () => detachOutsideListener, (cleanup) => { detachOutsideListener = cleanup; }, closeModal);
    };

    const closeModal = () => {
        apModal.setAttribute('hidden', '');
        apModal.style.display = 'none';
        apModal.classList.remove('is-open');
        if (typeof detachOutsideListener === 'function') {
            detachOutsideListener();
            detachOutsideListener = null;
        }
    };
    
    const updateApModeDisplay = (mode) => {
        const normalizedMode = normalizeApMode(mode) || normalizeApMode(apToggleBtn?.dataset.currentMode) || 'Manual';

        if (apToggleBtn && normalizedMode) {
            apToggleBtn.textContent = normalizedMode;
            apToggleBtn.dataset.currentMode = normalizedMode;
        }

        apModeButtons?.forEach(btn => {
            const btnMode = normalizeApMode(btn.dataset.mode);
            const isActive = normalizedMode && btnMode && btnMode === normalizedMode;
            btn.classList.toggle('active', Boolean(isActive));
        });
    };

    window.__kiloSetApModeDisplay = updateApModeDisplay;

    const initialMode = normalizeApMode(window.__kiloLatestApMode) 
        || normalizeApMode(apToggleBtn.dataset.currentMode) 
        || normalizeApMode(apToggleBtn.textContent);
    updateApModeDisplay(initialMode);

    apToggleBtn.addEventListener('click', openModal);
    
    apModeButtons?.forEach(btn => {
        btn.addEventListener('click', () => {
            const selectedMode = btn.dataset.mode;
            updateApModeDisplay(selectedMode);
            
            if (window.ws && window.ws.readyState === WebSocket.OPEN) {
                const message = {
                    type: "apstatus.set",
                    mode: selectedMode
                };
                window.ws.send(JSON.stringify(message));
                console.log('Sent AP mode:', selectedMode);
            }
            closeModal();
        });
    });
    
    apModal.addEventListener('click', (e) => {
        if (e.target === apModal) {
            closeModal();
        }
    });
}

// ============================================================================
// HELM TOGGLE MODAL
// ============================================================================
export function initializeHelmToggle() {
    const helmToggleBtn = document.getElementById('helm-toggle');
    const helmModal = document.getElementById('helm-modal');
    const helmDisplays = helmModal?.querySelectorAll('.helm-display');
    let detachOutsideListener = null;
    
    if (!helmToggleBtn || !helmModal) {
        console.warn('Helm toggle elements not found');
        return;
    }

    const openModal = () => {
        helmModal.removeAttribute('hidden');
        helmModal.style.display = 'block';
        helmModal.classList.add('is-open');
        queueOutsideDismiss(helmModal, helmToggleBtn, () => detachOutsideListener, (cleanup) => { detachOutsideListener = cleanup; }, closeModal);
    };

    const closeModal = () => {
        helmModal.setAttribute('hidden', '');
        helmModal.style.display = 'none';
        helmModal.classList.remove('is-open');
        if (typeof detachOutsideListener === 'function') {
            detachOutsideListener();
            detachOutsideListener = null;
        }
    };
    
    helmToggleBtn.addEventListener('click', openModal);
    
    helmDisplays?.forEach(display => {
        display.addEventListener('click', () => {
            const label = display.querySelector('.helm-display-value');
            if (!label) return;
            const selectedHelm = label.textContent.trim();
            
            helmToggleBtn.textContent = selectedHelm;
            helmToggleBtn.dataset.selectedHelm = selectedHelm;
            
            if (window.ws && window.ws.readyState === WebSocket.OPEN) {
                const message = {
                    type: "helm.set",
                    helm: selectedHelm
                };
                window.ws.send(JSON.stringify(message));
                console.log('Sent Helm selection:', selectedHelm);
            }
            
            closeModal();
        });
    });
    
    helmModal.addEventListener('click', (e) => {
        if (e.target === helmModal) {
            closeModal();
        }
    });
}

// ============================================================================
// TRIM MODAL (Manual open/close - gamepad controls content)
// ============================================================================
export function openTrimModal() {
    const backdrop = document.getElementById("trim-modal-backdrop");
    const container = document.getElementById("trim-modal-container");
    
    if (backdrop && container) {
        backdrop.style.display = "block";
        container.style.display = "block";
    }
};
// Still attaching to window for legacy onclick="" in index.html
window.openTrimModal = openTrimModal;

export function applyTrimSettings() {
    const backdrop = document.getElementById("trim-modal-backdrop");
    const container = document.getElementById("trim-modal-container");
    
    if (backdrop && container) {
        backdrop.style.display = "none";
        container.style.display = "none";
    }
};
// Still attaching to window for legacy onclick="" in index.html
window.applyTrimSettings = applyTrimSettings;


// ============================================================================
// INFO MODAL
// ============================================================================


function ensureFadeTransitions(gifEl, logoEl){
  const t = `opacity ${MODAL_CONFIG.infoFadeMs}ms ease`;
  // Set inline transitions only if none defined in CSS
  if (gifEl && !gifEl.style.transition)  gifEl.style.transition  = t;
  if (logoEl && !logoEl.style.transition) logoEl.style.transition = t;
}

function playGifWithCrossfade(){
  const gifEl  = document.getElementById('info-gif');
  const logoEl = document.getElementById('info-logo');
  if (!gifEl || !logoEl) return;

  // Read duration from data-attribute, fallback if absent
  const dataDur = gifEl.dataset.gifDuration ? parseInt(gifEl.dataset.gifDuration, 10) : null;
  const GIF_MS  = Number.isFinite(dataDur) ? dataDur : MODAL_CONFIG.infoGifDurationFallbackMs;

  // Cleanup any previous timers/listeners
  clearTimeout(gifEl._xfadeTimer);
  clearTimeout(gifEl._startTimer);
  gifEl.onload = null;

  // Initial visual states
  gifEl.style.opacity  = '0'; // hidden (space reserved by CSS aspect-ratio)
  logoEl.style.opacity = '0'; // svg hidden, will fade in later

  // Make sure both layers have the same fade timing
  ensureFadeTransitions(gifEl, logoEl);

  // Bust cache to truly restart GIF
  const busted = `${gifEl.dataset.gif}?t=${Date.now()}`;
  gifEl.onload = () => {
    // Wait for decode to avoid flash of first frame
    gifEl.decode?.().catch(()=>{}).finally(() => {
      // Fade GIF in
      requestAnimationFrame(() => { gifEl.style.opacity = '1'; });

      // Schedule crossfade: start SVG before GIF "ends"
      const startAt = Math.max(0, GIF_MS - MODAL_CONFIG.infoCrossfadeOverlapMs - MODAL_CONFIG.infoExtraTailMs);
      gifEl._xfadeTimer = setTimeout(() => {
        // Overlap: SVG fades in while GIF fades out
        requestAnimationFrame(() => {
          logoEl.style.opacity = '1'; // fade in svg (top layer)
          gifEl.style.opacity  = '0'; // fade out gif (bottom layer)
        });
      }, startAt);
    });
  };

  // Kick off GIF loading
  gifEl.src = busted;
}


// = INFO MODAL (hooks) =
(function(){
  const trigger  = document.getElementById('info-trigger') || document.getElementById('main-logo');
  const modal    = document.getElementById('info-modal');
  const backdrop = document.getElementById('info-backdrop');
  const closeBtn = modal ? modal.querySelector('.modal-close') : null;

  if (!trigger || !modal || !backdrop || !closeBtn) {
    console.warn('[InfoModal] Missing required elements.');
    return;
  }

  let startDelayTimer = null;

  function openModal(){
    modal.hidden = false;
    backdrop.hidden = false;
    closeBtn.focus({ preventScroll:true });

    const gifEl  = document.getElementById('info-gif');
    const logoEl = document.getElementById('info-logo');

    // Reset to a clean state each open
    if (gifEl){
      clearTimeout(gifEl._xfadeTimer);
      clearTimeout(gifEl._startTimer);
      gifEl.src = MODAL_CONFIG.infoPlaceholderDataUri; // placeholder keeps layout
      gifEl.style.opacity = '0';
    }
    if (logoEl){
      logoEl.style.opacity = '0';
    }

    clearTimeout(startDelayTimer);
    startDelayTimer = setTimeout(() => {
      playGifWithCrossfade();
    }, MODAL_CONFIG.infoStartDelayMs);
  }

  function closeModal(){
    modal.hidden = true;
    backdrop.hidden = true;

    clearTimeout(startDelayTimer);

    const gifEl  = document.getElementById('info-gif');
    const logoEl = document.getElementById('info-logo');
    if (gifEl){
      clearTimeout(gifEl._xfadeTimer);
      clearTimeout(gifEl._startTimer);
      gifEl.src = MODAL_CONFIG.infoPlaceholderDataUri;
      gifEl.style.opacity = '0';
    }
    if (logoEl){
      logoEl.style.opacity = '0';
    }

    trigger?.focus({ preventScroll:true });
  }

  trigger.addEventListener('click', openModal);
  closeBtn.addEventListener('click', closeModal);
  backdrop.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (!modal.hidden && e.key === 'Escape') closeModal();
  });
})();







// ============================================================================
// JOYSTICK MODAL 
// ============================================================================

(function initJoystickModal() {
  // Guard double init
  if (window.__joystickModalInit) return;
  window.__joystickModalInit = true;

  // Grab elements
  const trigger   = document.getElementById('joystick-trigger');
  const modal     = document.getElementById('joystick-modal');
  const backdrop  = document.getElementById('joystick-backdrop');
  const closeBtn  = modal?.querySelector('.info-modal-close');
  const speedUnitSelect = modal?.querySelector('#js-speed-units');
  if (!trigger || !modal || !backdrop || !closeBtn) return;

  let lastFocused = null;

  const mainConfig = () => window.__kiloMainConfig || null;
  const telemetryConfig = () => window.__kiloTelemetryConfig || TELEMETRY_CONFIG;
  const gamepadConfig = () => window.__kiloGamepadConfig || GAMEPAD_CONFIG;

  // Utility: get focusable nodes inside dialog
  function getFocusable(container) {
    // Keep the list tight to avoid surprises
    const sel = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])'
    ].join(',');
    return Array.from(container.querySelectorAll(sel))
      .filter(el => el.offsetParent !== null || el === container);
  }

  function setFieldValue(id, value) {
    const field = modal.querySelector(`#${id}`);
    if (!field) return;
    if (value === undefined || value === null || Number.isNaN(value)) {
      field.value = '';
      return;
    }
    field.value = `${value}`;
  }

  function readText(id) {
    const field = modal.querySelector(`#${id}`);
    if (!field) return null;
    const value = (field.value || '').trim();
    return value.length ? value : null;
  }

  function readNumber(id, { min = -Infinity, max = Infinity, allowFloat = false } = {}) {
    const field = modal.querySelector(`#${id}`);
    if (!field) return null;
    const raw = allowFloat ? parseFloat(field.value) : parseInt(field.value, 10);
    if (!Number.isFinite(raw)) return null;
    const clampedMin = Number.isFinite(min) ? min : raw;
    const clampedMax = Number.isFinite(max) ? max : raw;
    return Math.min(clampedMax, Math.max(clampedMin, raw));
  }

  function applyJoystickSettingsToForm() {
    const gamepad = gamepadConfig();
    const telem = telemetryConfig();
    const main = mainConfig();

    setFieldValue('js-steering-deflection', gamepad?.rudderMaxDegrees);
    setFieldValue('js-throttle-forward-limit', gamepad?.throttleForwardLimitPercent ?? gamepad?.throttleLimitPercent ?? 100);
    setFieldValue('js-throttle-reverse-limit', gamepad?.throttleReverseLimitPercent ?? gamepad?.throttleLimitPercent ?? 100);
    setFieldValue('js-throttle-offset', gamepad?.throttleOffsetPercent ?? 1);
    setFieldValue('js-gear-popup-duration', gamepad?.gearPopupDurationMs ?? GAMEPAD_CONFIG.gearPopupDurationMs);
    setFieldValue('js-steering-limit', gamepad?.steeringLimitPercent ?? 100);

    setFieldValue('js-speed-units', telem?.speedGauge?.unit || 'knots');
    setFieldValue('js-craft-name', main?.vehicleName);
    setFieldValue('js-pilot-callsign', main?.pilotCallsign);

    setFieldValue('js-battery-slot', telem?.relayGaugePrimary?.bank);
    setFieldValue('js-tank-capacity', telem?.fuelGauge?.capacityGallons);
    setFieldValue('js-max-rpm', telem?.rpmGauge?.maxRpm);

    const idleMinutes = main?.idleTimeoutMs ? Math.round(main.idleTimeoutMs / 60000) : '';
    setFieldValue('js-inactivity-minutes', idleMinutes);
  }

  function persistJoystickSettings() {
    const gamepad = gamepadConfig();
    const telem = telemetryConfig();
    const main = mainConfig();

    const deflection = readNumber('js-steering-deflection', { min: 0, max: 180 });
    if (gamepad && deflection !== null) {
      gamepad.rudderMaxDegrees = deflection;
      PANELS_CONFIG.rudderClampDeg = deflection;
      if (typeof updateRudderFromInput === 'function') {
        updateRudderFromInput();
      }
    }

    const throttleForwardLimit = readNumber('js-throttle-forward-limit', { min: 0, max: 100 });
    const throttleReverseLimit = readNumber('js-throttle-reverse-limit', { min: 0, max: 100 });
    const throttleOffset = readNumber('js-throttle-offset', { min: 0, max: 100 });
    if (gamepad) {
      if (throttleForwardLimit !== null) {
        gamepad.throttleForwardLimitPercent = throttleForwardLimit;
      }
      if (throttleReverseLimit !== null) {
        gamepad.throttleReverseLimitPercent = throttleReverseLimit;
      }
      if (throttleOffset !== null) {
        gamepad.throttleOffsetPercent = throttleOffset;
      }
      const forward = Math.max(0, Math.min(100, Math.round(gamepad.throttleForwardLimitPercent ?? 100)));
      const reverse = Math.max(0, Math.min(100, Math.round(gamepad.throttleReverseLimitPercent ?? 100)));
      const clampedThrottle = Math.max(-reverse, Math.min(forward, Math.round(gamepadControlState.throttle ?? 0)));
      if (gamepadControlState.throttle !== clampedThrottle) {
        gamepadControlState.throttle = clampedThrottle;
      }
      updateThrottleUI(gamepadControlState.throttle);
    }

    const gearPopupDuration = readNumber('js-gear-popup-duration', { min: 0, max: 10000 });
    if (gamepad && gearPopupDuration !== null) {
      gamepad.gearPopupDurationMs = gearPopupDuration;
    }

    const steeringLimit = readNumber('js-steering-limit', { min: 0, max: 100 });
    if (gamepad && steeringLimit !== null) {
      gamepad.steeringLimitPercent = steeringLimit;
      const clampedSteering = Math.max(-steeringLimit, Math.min(steeringLimit, Math.round(gamepadControlState.steering ?? 0)));
      if (gamepadControlState.steering !== clampedSteering) {
        gamepadControlState.steering = clampedSteering;
      }
      updateSteeringUI(gamepadControlState.steering);
    }

    const batteryBank = readNumber('js-battery-slot', { min: 0, max: 99 });
    if (telem && telem.relayGaugePrimary && batteryBank !== null) {
      telem.relayGaugePrimary.bank = batteryBank;
    }

    const tankCapacity = readNumber('js-tank-capacity', { min: 0, max: 999 });
    if (telem && telem.fuelGauge && tankCapacity !== null) {
      telem.fuelGauge.capacityGallons = tankCapacity;
    }

    const maxRpm = readNumber('js-max-rpm', { min: 0, max: 99999 });
    if (telem && telem.rpmGauge && maxRpm !== null) {
      telem.rpmGauge.maxRpm = maxRpm;
    }

    const speedUnitField = modal.querySelector('#js-speed-units');
    if (telem && telem.speedGauge && speedUnitField) {
      const unitValue = (speedUnitField.value || '').toLowerCase();
      telem.speedGauge.unit = unitValue;
      if (typeof setSpeedUnit === 'function') {
        setSpeedUnit(unitValue);
      }
    }

    if (main) {
      const craftName = readText('js-craft-name');
      if (craftName !== null) {
        main.vehicleName = craftName;
        if (typeof window.__kiloUpdateVehicleNameDisplays === 'function') {
          window.__kiloUpdateVehicleNameDisplays(craftName);
        }
      }

      const pilotCallsign = readText('js-pilot-callsign');
      if (pilotCallsign !== null) {
        main.pilotCallsign = pilotCallsign;
      }

      const idleMinutes = readNumber('js-inactivity-minutes', { min: 0, max: 999 });
      if (idleMinutes !== null) {
        main.idleTimeoutMs = idleMinutes * 60 * 1000;
        if (typeof window.__kiloResetIdleTimer === 'function') {
          window.__kiloResetIdleTimer();
        }
      }
    }
  }

  if (speedUnitSelect && typeof setSpeedUnit === 'function') {
    speedUnitSelect.addEventListener('change', () => {
      setSpeedUnit(speedUnitSelect.value);
    });
  }

  // ============================================================================
  // SETTINGS TABS (Tab-based navigation for the Settings modal)
  // ============================================================================
  let settingsTabsInitialized = false;

  function initializeSettingsTabs() {
    if (settingsTabsInitialized) return;

    const tabsContainer = modal.querySelector('.settings-tabs');
    const tabs = modal.querySelectorAll('.settings-tab');
    const panes = modal.querySelectorAll('.settings-pane');

    if (!tabsContainer || tabs.length === 0 || panes.length === 0) return;

    function switchTab(tabId) {
      // Update tab states
      tabs.forEach(tab => {
        const isActive = tab.dataset.tab === tabId;
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });

      // Update pane visibility
      panes.forEach(pane => {
        const paneId = pane.id.replace('settings-pane-', '');
        pane.classList.toggle('active', paneId === tabId);
      });

      // Initialize Zen settings when that tab is selected
      if (tabId === 'zen') {
        initializeZenSettings();
      }
    }

    // Click handler for tabs
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const tabId = tab.dataset.tab;
        if (tabId) switchTab(tabId);
      });
    });

    // Keyboard navigation (arrows, Home, End)
    tabsContainer.addEventListener('keydown', (e) => {
      const tabArray = Array.from(tabs);
      const currentIndex = tabArray.findIndex(t => t.classList.contains('active'));
      let newIndex = currentIndex;

      switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
          e.preventDefault();
          newIndex = (currentIndex + 1) % tabArray.length;
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
          e.preventDefault();
          newIndex = (currentIndex - 1 + tabArray.length) % tabArray.length;
          break;
        case 'Home':
          e.preventDefault();
          newIndex = 0;
          break;
        case 'End':
          e.preventDefault();
          newIndex = tabArray.length - 1;
          break;
        default:
          return;
      }

      if (newIndex !== currentIndex) {
        const newTab = tabArray[newIndex];
        newTab.focus();
        switchTab(newTab.dataset.tab);
      }
    });

    settingsTabsInitialized = true;

    // Initialize tab-specific controls after tabs are set up
    initializeChartsTabSettings();
    initializeCraftTabSettings();
    initializeApiTabSettings();
  }

  // ============================================================================
  // CHARTS TAB SETTINGS
  // ============================================================================
  let chartsTabInitialized = false;

  function initializeChartsTabSettings() {
    if (chartsTabInitialized) return;

    const chartsPane = document.getElementById('settings-pane-charts');
    if (!chartsPane) return;

    // ----- Base Map Radios -----
    const baseMapRadios = chartsPane.querySelectorAll('input[name="js-base-map"]');
    const vcLayerTogglesSection = chartsPane.querySelector('#js-vc-layer-toggles');

    function isVCBase(value) {
      return value === 'vectorChartsDay' || value === 'vectorChartsNight';
    }

    baseMapRadios.forEach(radio => {
      radio.addEventListener('change', (e) => {
        const value = e.target.value;

        // Check for required tokens
        if (isVCBase(value)) {
          const hasToken = typeof window.__kiloHasVectorChartsToken === 'function'
            && window.__kiloHasVectorChartsToken();
          if (!hasToken) {
            e.target.checked = false;
            const fallback = chartsPane.querySelector('input[name="js-base-map"][value="darkTerrain"]');
            if (fallback) fallback.checked = true;
            const tokenInput = document.getElementById('vector-charts-token');
            if (tokenInput) {
              tokenInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
              tokenInput.focus();
            }
            return;
          }
        }

        if (!isVCBase(value)) {
          const hasMapboxToken = typeof window.__kiloHasMapboxToken === 'function'
            && window.__kiloHasMapboxToken();
          if (!hasMapboxToken) {
            e.target.checked = false;
            const fallback = chartsPane.querySelector('input[name="js-base-map"][value="vectorChartsNight"]');
            if (fallback) fallback.checked = true;
            const tokenInput = document.getElementById('mapbox-token');
            if (tokenInput) {
              tokenInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
              tokenInput.focus();
            }
            return;
          }
        }

        if (typeof window.__kiloSetBaseLayer === 'function') {
          window.__kiloSetBaseLayer(value);
        }

        // Show/hide VC layer toggles section
        if (vcLayerTogglesSection) {
          vcLayerTogglesSection.style.display = isVCBase(value) ? 'block' : 'none';
        }
      });
    });

    // ----- Vector Charts Layer Group Toggles -----
    chartsPane.querySelectorAll('[data-vc-layer]').forEach(checkbox => {
      checkbox.addEventListener('change', (e) => {
        if (typeof window.__kiloSetVCLayerGroupVisible === 'function') {
          window.__kiloSetVCLayerGroupVisible(e.target.dataset.vcLayer, e.target.checked);
        }
      });
    });

    // Restore persisted VC layer visibility states
    if (typeof window.__kiloGetVCLayerVisibility === 'function') {
      const savedVis = window.__kiloGetVCLayerVisibility();
      chartsPane.querySelectorAll('[data-vc-layer]').forEach(checkbox => {
        const key = checkbox.dataset.vcLayer;
        if (savedVis[key] === false) checkbox.checked = false;
      });
    }

    // ----- ENC Overlay Checkbox -----
    const encCheckbox = chartsPane.querySelector('#js-enc-overlay');
    if (encCheckbox) {
      encCheckbox.addEventListener('change', (e) => {
        if (typeof window.__kiloSetOverlayVisible === 'function') {
          window.__kiloSetOverlayVisible('enc', e.target.checked);
        }
      });
    }

    // ----- Bathymetry Radios -----
    const bathymetryRadios = chartsPane.querySelectorAll('input[name="js-bathymetry"]');
    bathymetryRadios.forEach(radio => {
      radio.addEventListener('change', (e) => {
        if (typeof window.__kiloSetOverlayVisible !== 'function') return;

        const value = e.target.value;
        window.__kiloSetOverlayVisible('gebcoContours', false);
        window.__kiloSetOverlayVisible('depthContours', false);

        if (value === 'gebco') {
          window.__kiloSetOverlayVisible('gebcoContours', true);
        } else if (value === 'noaa') {
          window.__kiloSetOverlayVisible('depthContours', true);
        }
      });
    });

    // ----- Boat Draft Input -----
    const draftInput = chartsPane.querySelector('#js-boat-draft');
    if (draftInput) {
      // Load persisted value
      if (typeof window.__kiloGetBoatDraft === 'function') {
        draftInput.value = window.__kiloGetBoatDraft();
      }
      draftInput.addEventListener('change', (e) => {
        const val = parseFloat(e.target.value);
        if (Number.isFinite(val) && val >= 0 && typeof window.__kiloSetBoatDraft === 'function') {
          window.__kiloSetBoatDraft(val);
        }
      });
    }

    // ----- Draft Danger Color -----
    const draftColorInput = chartsPane.querySelector('#js-draft-danger-color');
    if (draftColorInput) {
      if (typeof window.__kiloGetDraftDangerColor === 'function') {
        draftColorInput.value = window.__kiloGetDraftDangerColor();
      }
      draftColorInput.addEventListener('change', (e) => {
        if (typeof window.__kiloSetDraftDangerColor === 'function') {
          window.__kiloSetDraftDangerColor(e.target.value);
        }
      });
    }

    // ----- View Mode Toggle -----
    const viewModeToggle = chartsPane.querySelector('#js-view-mode-toggle');
    if (viewModeToggle) {
      viewModeToggle.querySelectorAll('.solo-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          viewModeToggle.querySelectorAll('.solo-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          if (typeof window.__kiloSetViewMode === 'function') {
            window.__kiloSetViewMode(btn.dataset.mode);
          }

          // Sync the north-up toggle icon in the status bar
          const northUpIcon = document.getElementById('north-up-trigger');
          if (northUpIcon) {
            northUpIcon.classList.toggle('options-icon--active', btn.dataset.mode === 'head-up');
          }
        });
      });
    }

    // ----- 3D Mode Toggle -----
    const toggle3D = chartsPane.querySelector('#js-3d-mode-toggle');
    const pitchField = chartsPane.querySelector('#js-3d-pitch-field');
    const pitchSlider = chartsPane.querySelector('#js-3d-pitch');
    const pitchValueEl = chartsPane.querySelector('#js-3d-pitch-value');

    if (toggle3D) {
      toggle3D.querySelectorAll('button[data-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
          toggle3D.querySelectorAll('button').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const enabled = btn.dataset.mode === 'on';
          if (pitchField) pitchField.style.display = enabled ? 'flex' : 'none';
          const pitch = parseInt(pitchSlider?.value || '60');
          if (typeof window.__kiloSet3DMode === 'function') {
            window.__kiloSet3DMode(enabled, pitch);
          }
        });
      });
    }

    if (pitchSlider && pitchValueEl) {
      pitchSlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value);
        pitchValueEl.textContent = val + '\u00B0';
        if (typeof window.__kiloSet3DMode === 'function') {
          window.__kiloSet3DMode(true, val);
        }
      });
    }

    // ----- Clear Trail Button -----
    const clearTrailBtn = chartsPane.querySelector('#js-trail-clear');
    if (clearTrailBtn) {
      clearTrailBtn.addEventListener('click', () => {
        if (typeof window.__kiloClearBreadcrumb === 'function') {
          window.__kiloClearBreadcrumb();
        }
      });
    }

    // ----- Trail Color -----
    const trailColorInput = chartsPane.querySelector('#js-trail-color');
    if (trailColorInput) {
      trailColorInput.addEventListener('change', (e) => {
        if (typeof window.__kiloSetTrailColor === 'function') {
          window.__kiloSetTrailColor(e.target.value);
        }
      });
    }

    // ----- Trail Dotted -----
    const trailDottedCheckbox = chartsPane.querySelector('#js-trail-dotted');
    if (trailDottedCheckbox) {
      trailDottedCheckbox.addEventListener('change', (e) => {
        if (typeof window.__kiloSetTrailDotted === 'function') {
          window.__kiloSetTrailDotted(e.target.checked);
        }
      });
    }

    // ----- Speed Vector Toggle (checkbox) -----
    const svToggle = chartsPane.querySelector('#js-speed-vector-toggle');
    if (svToggle) {
      if (typeof window.__kiloGetSpeedVectorVisible === 'function') {
        svToggle.checked = window.__kiloGetSpeedVectorVisible();
      }
      svToggle.addEventListener('change', (e) => {
        if (typeof window.__kiloSetSpeedVectorVisible === 'function') {
          window.__kiloSetSpeedVectorVisible(e.target.checked);
        }
      });
    }

    // ----- Speed Vector Time -----
    const svTimeInput = chartsPane.querySelector('#js-speed-vector-time');
    if (svTimeInput) {
      if (typeof window.__kiloGetSpeedVectorTime === 'function') {
        svTimeInput.value = window.__kiloGetSpeedVectorTime();
      }
      svTimeInput.addEventListener('change', (e) => {
        const val = parseFloat(e.target.value);
        if (Number.isFinite(val) && val > 0 && typeof window.__kiloSetSpeedVectorTime === 'function') {
          window.__kiloSetSpeedVectorTime(val);
        }
      });
    }

    // ----- Speed Vector Color -----
    const svColorInput = chartsPane.querySelector('#js-speed-vector-color');
    if (svColorInput) {
      if (typeof window.__kiloGetSpeedVectorColor === 'function') {
        svColorInput.value = window.__kiloGetSpeedVectorColor();
      }
      svColorInput.addEventListener('change', (e) => {
        if (typeof window.__kiloSetSpeedVectorColor === 'function') {
          window.__kiloSetSpeedVectorColor(e.target.value);
        }
      });
    }

    // ----- AIS Targets Toggle (Charts tab) -----
    const aisChartToggle = chartsPane.querySelector('#js-ais-chart-toggle');
    if (aisChartToggle) {
      if (typeof window.__kiloGetAISLayerVisible === 'function') {
        aisChartToggle.checked = window.__kiloGetAISLayerVisible();
      }
      aisChartToggle.addEventListener('change', (e) => {
        if (typeof window.__kiloSetAISLayerVisible === 'function') {
          window.__kiloSetAISLayerVisible(e.target.checked);
        }
        // Sync the map layer panel checkbox if it exists
        const mapPanelAIS = document.getElementById('layer-ais');
        if (mapPanelAIS) mapPanelAIS.checked = e.target.checked;
      });
    }

    chartsTabInitialized = true;
  }

  // ============================================================================
  // CRAFT TAB SETTINGS
  // ============================================================================
  let craftTabInitialized = false;

  function initializeCraftTabSettings() {
    if (craftTabInitialized) return;

    const craftPane = document.getElementById('settings-pane-craft');
    if (!craftPane) return;

    // ----- Boat Icon Radios -----
    const boatIconRadios = craftPane.querySelectorAll('input[name="js-boat-icon"]');
    boatIconRadios.forEach(radio => {
      radio.addEventListener('change', (e) => {
        if (typeof window.__kiloSetBoatIcon === 'function') {
          window.__kiloSetBoatIcon(e.target.value);
        }
      });
    });

    // Sync UI with saved preference on load
    const savedIcon = typeof window.__kiloGetBoatIcon === 'function' ? window.__kiloGetBoatIcon() : null;
    if (savedIcon) {
      const savedRadio = craftPane.querySelector(`input[name="js-boat-icon"][value="${savedIcon}"]`);
      if (savedRadio) {
        boatIconRadios.forEach(r => r.checked = false);
        savedRadio.checked = true;
      }
    }

    craftTabInitialized = true;
  }

  // ============================================================================
  // API TAB SETTINGS
  // ============================================================================
  let apiTabInitialized = false;

  function initializeApiTabSettings() {
    if (apiTabInitialized) return;

    const apiPane = document.getElementById('settings-pane-api');
    if (!apiPane) return;

    // ----- AIS Toggle -----
    const aisToggle = apiPane.querySelector('#js-ais-enable-toggle');
    if (aisToggle) {
      aisToggle.querySelectorAll('.solo-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          aisToggle.querySelectorAll('.solo-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          const isOn = btn.dataset.state === 'on';
          if (typeof window.__kiloSetAISLayerVisible === 'function') {
            window.__kiloSetAISLayerVisible(isOn);
          }
        });
      });
    }

    apiTabInitialized = true;
  }

  // Open modal
  function openModal() {
    // Save last focused element to restore later
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Show elements
    backdrop.hidden = false;
    modal.hidden = false;

    applyJoystickSettingsToForm();
    initializeSettingsTabs();

    // ARIA flags
    modal.setAttribute('aria-hidden', 'false');

    // Prevent page scroll while modal is open
    document.documentElement.style.overflow = 'hidden';

    // Focus first focusable, else dialog itself
    const focusables = getFocusable(modal);
    const first = focusables[0] || modal;
    // Ensure dialog can receive focus
    if (modal.getAttribute('tabindex') == null) modal.setAttribute('tabindex', '-1');
    first.focus({ preventScroll: true });

    // Attach listeners
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('focus', trapFocus, true);
  }

  // Close modal
  function closeModal() {
    persistJoystickSettings();

    // Hide elements
    modal.hidden = true;
    backdrop.hidden = true;

    // ARIA flags
    modal.setAttribute('aria-hidden', 'true');

    // Restore page scroll
    document.documentElement.style.overflow = '';

    // Detach listeners
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('focus', trapFocus, true);

    // Restore focus to trigger
    if (lastFocused && document.contains(lastFocused)) {
      try { lastFocused.focus({ preventScroll: true }); } catch (_) {}
    } else {
      try { trigger.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  // Keyboard handlers
  function onKeydown(e) {
    // ESC to close
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    // Basic Tab focus trap
    if (e.key === 'Tab') {
      const focusables = getFocusable(modal);
      if (focusables.length === 0) {
        e.preventDefault();
        modal.focus();
        return;
      }
      const first = focusables[0];
      const last  = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  // Focus trap for clicks that move focus out
  function trapFocus(e) {
    if (modal.hidden) return;
    if (!modal.contains(e.target)) {
      e.stopPropagation();
      const focusables = getFocusable(modal);
      (focusables[0] || modal).focus({ preventScroll: true });
    }
  }

  // Wire up triggers
  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    openModal();
  });

  // Close by backdrop click
  backdrop.addEventListener('click', (e) => {
    e.preventDefault();
    closeModal();
  });

  // Close button
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    closeModal();
  });

  // Optional: open with Enter/Space when trigger is focused (img may not be focusable by default)
  if (trigger.getAttribute('tabindex') == null) trigger.setAttribute('tabindex', '0');
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openModal();
    }
  });

  // Expose API in case other modules want to control it
  window.openJoystickModal = openModal;   // eslint-disable-line no-attach
  window.closeJoystickModal = closeModal; // eslint-disable-line no-attach
})();



// ============================================================================
// JOYSTICK BUTTON SETTINGS (solo3-style)
// - Mirrors your solo3 buttons UI
// - Persists to localStorage
// - Restores on modal open
// - Emits 'joystick:configChanged' on change
// ============================================================================

(function initJoystickButtonSettings() {
  // Prevent double init
  if (window.__joystickButtonSettingsInit) return;
  window.__joystickButtonSettingsInit = true;

  const STORAGE_KEY = 'joystickPrefs';
  const ALLOWED = new Set(['springy', 'sticky', 'pilot-hold']);
  const DEFAULTS = { throttle: 'springy', steering: 'springy' };
  const PREF_ENDPOINT = '/api/joystick-prefs';

  // --- storage helpers ---
  function normalizeMode(value) {
    if (typeof value !== 'string') return null;
    const normalized = value.toLowerCase().replace(/_/g, '-');
    return ALLOWED.has(normalized) ? normalized : null;
  }

  function readLocalPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      const throttle = normalizeMode(obj?.throttle);
      const steering = normalizeMode(obj?.steering);
      if (!throttle && !steering) return null;
      return {
        throttle: throttle || DEFAULTS.throttle,
        steering: steering || DEFAULTS.steering
      };
    } catch {
      return null;
    }
  }

  function sanitizeSessionPrefs(raw) {
    if (!raw) return null;
    const throttle = normalizeMode(raw.throttle);
    const steering = normalizeMode(raw.steering);
    if (!throttle && !steering) return null;
    return {
      throttle: throttle || DEFAULTS.throttle,
      steering: steering || DEFAULTS.steering
    };
  }

  function loadPrefs() {
    const local = readLocalPrefs();
    if (local) return { ...local };
    const sessionPrefs = sanitizeSessionPrefs(window.__joystickSessionPrefs);
    if (sessionPrefs) return { ...sessionPrefs };
    return { ...DEFAULTS };
  }

  function savePrefs(p) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); } catch {}
  }
  function emitChanged(p) {
    window.dispatchEvent(new CustomEvent('joystick:configChanged', { detail: { ...p } }));
  }
  function syncPrefsToServer(p) {
    if (typeof fetch !== 'function') return;
    try {
      fetch(PREF_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(p)
      }).catch(() => {});
    } catch {
      // Ignore network errors
    }
  }
  function persistPrefs(p, { syncServer = true } = {}) {
    const payload = {
      throttle: normalizeMode(p.throttle) || DEFAULTS.throttle,
      steering: normalizeMode(p.steering) || DEFAULTS.steering
    };
    savePrefs(payload);
    emitChanged(payload);
    if (syncServer) syncPrefsToServer(payload);
  }

  // --- UI helpers ---
  function setActive(groupEl, mode) {
    if (!groupEl) return;
    const btns = groupEl.querySelectorAll('.solo3-btn');
    btns.forEach(b => b.classList.remove('active'));
    const target = Array.from(btns).find(b => b.dataset.mode === mode) || btns[0];
    if (target) target.classList.add('active');
  }
  function getActive(groupEl) {
    const active = groupEl?.querySelector('.solo3-btn.active');
    const mode = active?.dataset.mode;
    return ALLOWED.has(mode) ? mode : null;
  }

  // --- apply prefs to UI ---
  function applyToUI(prefs) {
    setActive(document.getElementById('js-throttle-toggle'), prefs.throttle);
    setActive(document.getElementById('js-steering-toggle'), prefs.steering);
  }

  // --- bind click logic (scoped to our groups) ---
  function bindGroup(groupId, key) {
    const group = document.getElementById(groupId);
    if (!group) return;
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('.solo3-btn');
      if (!btn || !group.contains(btn)) return;
      // Update active styles
      group.querySelectorAll('.solo3-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      // Persist & broadcast
      const prefs = loadPrefs();
      const value = normalizeMode(btn.dataset.mode);
      if (!value) return;
      prefs[key] = value;
      persistPrefs(prefs);
    });
  }

  // --- ensure UI refresh on modal open ---
  function hookModalOpen() {
    const applyOnOpen = () => applyToUI(loadPrefs());
    if (typeof window.openJoystickModal === 'function') {
      const orig = window.openJoystickModal;
      window.openJoystickModal = function patchedOpen() {
        applyOnOpen();
        return orig.apply(this, arguments);
      };
    } else {
      // Fallback: watch hidden attribute
      const modal = document.getElementById('joystick-modal');
      if (modal) {
        const obs = new MutationObserver(() => {
          if (modal.hidden === false) applyOnOpen();
        });
        obs.observe(modal, { attributes: true, attributeFilter: ['hidden'] });
      }
    }
  }

  // --- init once ---
  bindGroup('js-throttle-toggle', 'throttle');
  bindGroup('js-steering-toggle', 'steering');
  applyToUI(loadPrefs());
  hookModalOpen();

  window.addEventListener('session:status', (event) => {
    const sessionPrefs = sanitizeSessionPrefs(event?.detail?.joystick_prefs);
    if (!sessionPrefs) return;
    if (readLocalPrefs()) return;
    persistPrefs(sessionPrefs, { syncServer: false });
    applyToUI(sessionPrefs);
  });

  // Optional: expose a getter for other modules
  window.getJoystickPrefs = function getJoystickPrefs() { return loadPrefs(); };
})();





// ============================================================================
// TRIM TAB & ANCHOR MODALS
// ============================================================================
function ensureModalDetachedFromDrawer(backdrop, container) {
    if (!backdrop && !container) return;
    const fragment = document.createDocumentFragment();
    if (backdrop && backdrop.parentElement !== document.body) {
        fragment.appendChild(backdrop);
    }
    if (container && container.parentElement !== document.body) {
        fragment.appendChild(container);
    }
    if (fragment.childNodes.length) {
        document.body.appendChild(fragment);
    }
}

export function initializeTrimTabModal() {
    const trigger = document.getElementById('trimtab-modal');
    const backdrop = document.getElementById('trimtab-modal-backdrop');
    const container = document.getElementById('trimtab-modal-container');
    const modalWindow = container?.querySelector('.editor-modal-window');

    if (!trigger || !backdrop || !container || !modalWindow) {
        console.warn('Trim Tab modal elements not found');
        return;
    }

    ensureModalDetachedFromDrawer(backdrop, container);

    const open = () => {
        backdrop.style.display = 'block';
        container.style.display = 'block';
    };
    const close = () => {
        backdrop.style.display = 'none';
        container.style.display = 'none';
    };

    trigger.addEventListener('click', open);
    window.trimTabApplySettings = function trimTabApplySettings() {
        close();
    };

    initializeTrimtabSliders();
    initializeTrimtabGyro();
}

export function initializeAnchorModal() {
    const trigger = document.getElementById('anchor-modal');
    const backdrop = document.getElementById('anchor-modal-backdrop');
    const container = document.getElementById('anchor-modal-container');
    const modalWindow = container?.querySelector('.editor-modal-window');

    if (!trigger || !backdrop || !container || !modalWindow) {
        console.warn('Anchor modal elements not found');
        return;
    }

    ensureModalDetachedFromDrawer(backdrop, container);

    const open = () => {
        backdrop.style.display = 'block';
        container.style.display = 'block';
    };
    const close = () => {
        backdrop.style.display = 'none';
        container.style.display = 'none';
    };

    trigger.addEventListener('click', open);
    window.anchorApplySettings = function anchorApplySettings() {
        close();
    };

    initializeAnchorSlider();
    initializeBottomDepthControl();
}

let trimtabSlidersInitialized = false;
function initializeTrimtabSliders() {
    if (trimtabSlidersInitialized) return;
    const overlays = document.querySelectorAll('.trimtab-slider-overlay');
    if (!overlays.length) return;
    trimtabSlidersInitialized = true;

    const STEP = 5; // 5% per step => 20 discrete steps across 0-100%
    const clampValue = (value) => Math.max(-100, Math.min(100, Math.round(value ?? 0)));
        const clampPct = (pct) => Math.max(0, Math.min(100, pct));
        const pctFromValue = (value) => clampPct(50 - clampValue(value) / 2);
        const valueFromPct = (pct) => clampValue((50 - pct) * 2);
    const registerSetter = (side, setter) => {
        window.__kiloTrimtabSetters = window.__kiloTrimtabSetters || {};
        window.__kiloTrimtabSetters[side] = setter;
    };

    overlays.forEach((root) => {
        const track = root.querySelector('.trimtab-track-bg');
        const fill = root.querySelector('.trimtab-track-fill');
        const thumb = root.querySelector('.trimtab-thumb');
        const upButton = root.querySelector('.throttle-up');
        const downButton = root.querySelector('.throttle-down');
        const trimSide = root.dataset.trimtab === 'starboard' ? 'starboard' : 'port';
        const stateKey = trimSide === 'starboard' ? 'starboard_trim' : 'port_trim';
        if (!track || !fill || !thumb) return;

        fill.style.top = '50%';
        fill.style.bottom = 'auto';
        fill.style.height = '0';

        const applyFromTopPct = (pct, opts = {}) => {
            const clamped = clampPct(pct);
            thumb.style.top = clamped + '%';
            const distance = Math.abs(50 - clamped);
            const start = Math.min(clamped, 50);
            fill.style.top = `${start}%`;
            fill.style.height = `${distance}%`;
            fill.classList.toggle('fill-up', clamped < 50);
            fill.classList.toggle('fill-down', clamped > 50);
            if (!opts.silent) {
                const value = valueFromPct(clamped);
                if (gamepadControlState[stateKey] !== value) {
                    gamepadControlState[stateKey] = value;
                }
            }
        };

        const getTopPct = () => {
            const value = parseFloat(thumb.style.top);
            return Number.isFinite(value) ? value : pctFromValue(gamepadControlState[stateKey] ?? 0);
        };

        const setFromValue = (value, opts = {}) => {
            const pct = pctFromValue(value);
            applyFromTopPct(pct, opts);
        };

        registerSetter(trimSide, (value) => setFromValue(value, { silent: true }));

        const moveUp = () => applyFromTopPct(getTopPct() - STEP);
        const moveDown = () => applyFromTopPct(getTopPct() + STEP);

        upButton?.addEventListener('click', (event) => {
            event.preventDefault();
            moveUp();
        });
        downButton?.addEventListener('click', (event) => {
            event.preventDefault();
            moveDown();
        });

        const pointToTopPct = (clientY) => {
            const rect = track.getBoundingClientRect();
            let rel = (clientY - rect.top) / rect.height;
            rel = Math.max(0, Math.min(1, rel));
            return rel * 100;
        };

        const onMoveMouse = (event) => applyFromTopPct(pointToTopPct(event.clientY));
        const onMoveTouch = (event) => {
            event.preventDefault();
            applyFromTopPct(pointToTopPct(event.touches[0].clientY));
        };

        const endDrag = () => {
            document.removeEventListener('mousemove', onMoveMouse);
            document.removeEventListener('mouseup', endDrag);
            document.removeEventListener('touchmove', onMoveTouch);
            document.removeEventListener('touchend', endDrag);
        };

        const startDrag = (event) => {
            event.preventDefault();
            if (event.touches) {
                onMoveTouch(event);
            } else {
                onMoveMouse(event);
            }
            document.addEventListener('mousemove', onMoveMouse);
            document.addEventListener('mouseup', endDrag, { once: true });
            document.addEventListener('touchmove', onMoveTouch, { passive: false });
            document.addEventListener('touchend', endDrag, { once: true });
        };

        thumb.addEventListener('mousedown', startDrag);
        thumb.addEventListener('touchstart', startDrag, { passive: false });
        track.addEventListener('mousedown', startDrag);
        track.addEventListener('touchstart', startDrag, { passive: false });

        setFromValue(gamepadControlState[stateKey] ?? 0, { silent: true });
    });
}

let trimtabGyroInitialized = false;
function initializeTrimtabGyro() {
    if (trimtabGyroInitialized) return;
    const boat = document.getElementById('gyro-boat');
    const leftButton = document.getElementById('gyro-left');
    const rightButton = document.getElementById('gyro-right');
    const angleLabel = document.getElementById('gyro-angle');
    if (!boat || !leftButton || !rightButton || !angleLabel) return;
    trimtabGyroInitialized = true;

    const clamp = (value) => Math.max(-35, Math.min(35, value));
    let angle = 0;
    const STEP = 1;

    const formatAngleLabel = (value) => {
        const rounded = Math.round(value);
        const sign = rounded >= 0 ? '+' : '-';
        const padded = String(Math.abs(rounded)).padStart(2, '0');
        return `${sign}${padded}°`;
    };

    const applyAngle = () => {
        boat.style.transform = `rotate(${angle}deg)`;
        angleLabel.textContent = formatAngleLabel(angle);
    };

    const setAngle = (value) => {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return;
        angle = clamp(numeric);
        applyAngle();
    };

    const adjustAngle = (delta) => {
        angle = clamp(angle + delta);
        applyAngle();
    };

    const startHold = (direction) => {
        if (startHold.timer) return;
        startHold.timer = setInterval(() => {
            adjustAngle(direction * STEP);
        }, 60);
    };

    const stopHold = () => {
        clearInterval(startHold.timer);
        startHold.timer = null;
    };

    leftButton.addEventListener('click', (event) => {
        event.preventDefault();
        adjustAngle(-STEP);
    });
    rightButton.addEventListener('click', (event) => {
        event.preventDefault();
        adjustAngle(STEP);
    });

    leftButton.addEventListener('mousedown', () => startHold(-1));
    rightButton.addEventListener('mousedown', () => startHold(1));
    document.addEventListener('mouseup', stopHold);

    leftButton.addEventListener('touchstart', (event) => {
        event.preventDefault();
        startHold(-1);
    }, { passive: false });
    rightButton.addEventListener('touchstart', (event) => {
        event.preventDefault();
        startHold(1);
    }, { passive: false });
    document.addEventListener('touchend', stopHold);

    document.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowLeft') {
            adjustAngle(-STEP);
        }
        if (event.key === 'ArrowRight') {
            adjustAngle(STEP);
        }
    });

    window.__kiloSetGyroRoll = (value) => {
        if (value === undefined || value === null) return;
        setAngle(value);
    };

    if (window.__kiloLatestRoll !== undefined) {
        window.__kiloSetGyroRoll(window.__kiloLatestRoll);
    } else {
        applyAngle();
    }
}

let anchorSliderInitialized = false;
function initializeAnchorSlider() {
    if (anchorSliderInitialized) return;
    const thumb = document.getElementById('anchor-thumb');
    const fill = document.getElementById('anchor-fill');
    const readout = document.getElementById('anchor-readout');
    const gaugeFill = document.getElementById('anchor-rode-gauge-fill');
    const track = document.querySelector('.anchor-track-bg');
    const upButton = document.getElementById('anchor-throttle-up');
    const downButton = document.getElementById('anchor-throttle-down');
    if (!thumb || !fill || !track) return;
    anchorSliderInitialized = true;

    fill.style.bottom = 'auto';
    fill.style.top = '0';

    const applyFromTopPct = (value) => {
        const pct = Math.max(0, Math.min(100, value));
        thumb.style.top = `${pct}%`;
        fill.style.height = `${pct}%`;

        const percentDown = pct / 100; // 0 at top, 1 at bottom
        if (readout) {
            const raw = Math.round(percentDown * 60);
            readout.textContent = Math.max(0, Math.min(60, raw));
        }
        if (gaugeFill) {
            const clampedVal = Math.max(0, Math.min(60, Math.round(percentDown * 60)));
            const pctFill = (clampedVal / 60) * 100;
            gaugeFill.style.width = `${pctFill}%`;
        }
    };

    const getTopPct = () => {
        const value = parseFloat(thumb.style.top);
        return Number.isFinite(value) ? value : 50;
    };

    const STEP = 100 / 60; // ~1.67% per step gives 60 notches
    const moveUp = () => applyFromTopPct(getTopPct() - STEP);
    const moveDown = () => applyFromTopPct(getTopPct() + STEP);

    upButton?.addEventListener('click', (event) => {
        event.preventDefault();
        moveUp();
    });
    downButton?.addEventListener('click', (event) => {
        event.preventDefault();
        moveDown();
    });

    const pointToTopPct = (clientY) => {
        const rect = track.getBoundingClientRect();
        let rel = (clientY - rect.top) / rect.height;
        rel = Math.max(0, Math.min(1, rel));
        return rel * 100;
    };

    const onMoveMouse = (event) => applyFromTopPct(pointToTopPct(event.clientY));
    const onMoveTouch = (event) => {
        event.preventDefault();
        applyFromTopPct(pointToTopPct(event.touches[0].clientY));
    };

    const stopDrag = () => {
        document.removeEventListener('mousemove', onMoveMouse);
        document.removeEventListener('mouseup', stopDrag);
        document.removeEventListener('touchmove', onMoveTouch);
        document.removeEventListener('touchend', stopDrag);
    };

    const startDrag = (event) => {
        event.preventDefault();
        if (event.touches) {
            onMoveTouch(event);
        } else {
            onMoveMouse(event);
        }
        document.addEventListener('mousemove', onMoveMouse);
        document.addEventListener('mouseup', stopDrag, { once: true });
        document.addEventListener('touchmove', onMoveTouch, { passive: false });
        document.addEventListener('touchend', stopDrag, { once: true });
    };

    thumb.addEventListener('mousedown', startDrag);
    thumb.addEventListener('touchstart', startDrag, { passive: false });
    track.addEventListener('mousedown', startDrag);
    track.addEventListener('touchstart', startDrag, { passive: false });

    applyFromTopPct(getTopPct());
}

function initializeBottomDepthControl() {
    const valueEl = document.getElementById('bottom-distance');
    const upBtn = document.getElementById('bottom-depth-up');
    const downBtn = document.getElementById('bottom-depth-down');
    if (!valueEl || !upBtn || !downBtn) return;

    const clamp = (v) => Math.max(-10, Math.min(0, Math.round(v)));
    const parseValue = () => {
        const n = parseFloat(valueEl.textContent);
        return Number.isFinite(n) ? n : 0;
    };
    const setValue = (next) => {
        const clamped = clamp(next);
        valueEl.textContent = clamped;
        return clamped;
    };

    // Up moves toward surface (toward 0), down moves deeper (toward -10)
    upBtn.addEventListener('click', () => setValue(parseValue() + 1));
    downBtn.addEventListener('click', () => setValue(parseValue() - 1));
}






// ============================================================================
// BUTTON EDITOR MODAL (Payload Control)
// ============================================================================
(function initializePayloadButtonEditor() {
    const SELECTORS = Object.freeze({
        settingsIcon: '.options-icon[alt="Settings"]',
        payloadButtons: '.tab-pane[data-tab="2"] .control-button'
    });

    let modalContainer = null;
    let modalBackdrop = null;
    let editorTemplate = null;
    let editMode = false;
    let currentEditingDevice = null;

    const defaultIcon = '/static/images/disabled.svg';

    function setEditMode(enabled) {
        editMode = enabled;
        window.editMode = enabled;
        document.body.classList.toggle('editing-mode', enabled);
        if (modalBackdrop) {
            modalBackdrop.style.display = enabled ? 'block' : 'none';
        }
    }

    function collapseSafetyCaps() {
        document.querySelectorAll(`${SELECTORS.payloadButtons} .safety-cap`).forEach((cap) => {
            cap.classList.remove('open');
        });
        updateAllButtonStates();
    }

    function teardownEditorModal() {
        if (modalContainer) {
            modalContainer.innerHTML = '';
            modalContainer.style.display = 'none';
        }
        if (modalBackdrop) {
            modalBackdrop.style.display = 'none';
        }
        currentEditingDevice = null;
        setEditMode(false);
    }

    function applySettingsToButton(deviceName, settings) {
        const control = document.querySelector(
            `${SELECTORS.payloadButtons}[data-device="${deviceName}"]`
        );
        if (!control) {
            teardownEditorModal();
            return;
        }

        const button = control.querySelector('button');
        const buttonIcon = control.querySelector('.button-icon');
        const safetyCap = control.querySelector('.safety-cap');
        const capIcon = safetyCap?.querySelector('img');
        const label = control.querySelector('.button-label');

        if (settings.icon && buttonIcon) {
            buttonIcon.src = settings.icon;
            buttonIcon.style.display = 'block';
        }
        if (settings.icon && capIcon) {
            capIcon.src = settings.icon;
            capIcon.style.display = 'block';
        }
        if (label && settings.label) {
            label.textContent = settings.label;
        }

        if (safetyCap) {
            safetyCap.style.display = settings.safetyCap ? 'flex' : 'none';
            safetyCap.classList.remove('open');
        }

        if (button) {
            if (settings.mode) control.dataset.mode = settings.mode;
            if (settings.timer) control.dataset.timer = settings.timer;
        }

        updateAllButtonStates();
        teardownEditorModal();
    }

    function extractButtonSettings(control) {
        const buttonIcon = control.querySelector('.button-icon');
        const safetyCap = control.querySelector('.safety-cap');
        const label = control.querySelector('.button-label');

        return {
            label: (label?.textContent || 'Label').trim(),
            icon: buttonIcon?.getAttribute('src') || defaultIcon,
            safetyCap: safetyCap ? safetyCap.style.display !== 'none' : false,
            mode: control.dataset.mode || 'disabled',
            timer: control.dataset.timer || '300'
        };
    }

    function renderEditorModal(settings) {
        if (!editorTemplate) return null;
        modalContainer.innerHTML = editorTemplate.innerHTML;
        const modalWindow = modalContainer.querySelector('.editor-modal-window');
        if (!modalWindow) return null;

        const iconEl = modalWindow.querySelector('.editor-button-icon');
        const capIcon = modalWindow.querySelector('.editor-cap-icon');
        const labelEl = modalWindow.querySelector('.editor-button-label');
        const capContainer = modalWindow.querySelector('.editor-cap-container');
        const timerInput = modalWindow.querySelector('.editor-value-input');

        const icon = settings.icon || defaultIcon;
        if (iconEl) iconEl.src = icon;
        if (capIcon) capIcon.src = icon;
        if (labelEl) labelEl.textContent = settings.label;
        if (capContainer) {
            capContainer.classList.toggle('state-safety', settings.safetyCap);
            capContainer.classList.toggle('state-no-cap', !settings.safetyCap);
        }
        if (timerInput) timerInput.value = settings.timer || '300';

        const modeWrappers = modalWindow.querySelectorAll('.editor-option-wrapper');
        modeWrappers.forEach((wrapper) => {
            wrapper.classList.toggle('active', wrapper.dataset.mode === (settings.mode || 'disabled'));
        });
        const isTimer = (settings.mode || 'disabled') === 'timer';
        modalWindow.classList.toggle('timer-active', isTimer);
        if (timerInput) timerInput.disabled = !isTimer;

        return modalWindow;
    }

    function bindEditorEvents(deviceName) {
        const modalWindow = modalContainer?.querySelector('.editor-modal-window');
        if (!modalWindow) return;

        const closeEl = modalWindow.querySelector('[data-editor-close]');
        const cancelBtn = modalWindow.querySelector('.editor-cancel-button');
        const applyBtn = modalWindow.querySelector('.editor-apply-button');
        const iconPicker = modalWindow.querySelector('#iconPicker');
        const previewButton = modalWindow.querySelector('.editor-preview-button');
        const iconEl = modalWindow.querySelector('.editor-button-icon');
        const capIcon = modalWindow.querySelector('.editor-cap-icon');
        const capContainer = modalWindow.querySelector('.editor-cap-container');
        const labelEl = modalWindow.querySelector('.editor-button-label');
        const timerInput = modalWindow.querySelector('.editor-value-input');
        const modeWrappers = modalWindow.querySelectorAll('.editor-option-wrapper');

        const toggleTimerState = (modeValue) => {
            const isTimer = modeValue === 'timer';
            modalWindow.classList.toggle('timer-active', isTimer);
            if (timerInput) timerInput.disabled = !isTimer;
        };

        previewButton?.addEventListener('click', () => {
            if (iconPicker) iconPicker.style.display = 'block';
        });

        modalWindow.querySelectorAll('[data-icon-choice]').forEach((img) => {
            img.addEventListener('click', () => {
                const src = img.getAttribute('src');
                if (iconEl && src) {
                    iconEl.src = src;
                    iconEl.style.display = 'block';
                }
                if (capIcon && src) {
                    capIcon.src = src;
                    capIcon.style.display = 'block';
                }
                if (iconPicker) iconPicker.style.display = 'none';
            });
        });

        capContainer?.addEventListener('click', () => {
            capContainer.classList.toggle('state-safety');
            capContainer.classList.toggle('state-no-cap');
        });

        modeWrappers.forEach((wrapper) => {
            wrapper.addEventListener('click', () => {
                modeWrappers.forEach((w) => w.classList.remove('active'));
                wrapper.classList.add('active');
                toggleTimerState(wrapper.dataset.mode);
            });
        });

        const bumpTimer = (delta) => {
            if (!timerInput || timerInput.disabled) return;
            let value = parseInt(timerInput.value || '0', 10) || 0;
            value = Math.max(100, Math.min(9900, value + delta));
            timerInput.value = value;
        };

        modalWindow.querySelector('.arrow-up')?.addEventListener('click', () => bumpTimer(50));
        modalWindow.querySelector('.arrow-down')?.addEventListener('click', () => bumpTimer(-50));

        closeEl?.addEventListener('click', teardownEditorModal);
        cancelBtn?.addEventListener('click', teardownEditorModal);

        applyBtn?.addEventListener('click', () => {
            const activeMode = modalWindow.querySelector('.editor-option-wrapper.active')?.dataset.mode || 'disabled';
            const hasSafety = !(capContainer?.classList.contains('state-no-cap'));
            const selectedIcon = iconEl?.getAttribute('src') || defaultIcon;
            const labelText = (labelEl?.textContent || 'Label').trim();
            const timerValue = timerInput?.value || '300';

            applySettingsToButton(deviceName, {
                mode: activeMode,
                icon: selectedIcon,
                safetyCap: hasSafety,
                label: labelText || 'Label',
                timer: timerValue
            });
        });

        // Backdrop is handled by #modal-backdrop (no inner editor backdrop).
    }

    function openEditorForDevice(deviceName) {
        if (!editMode || !modalContainer) return;
        const control = document.querySelector(
            `${SELECTORS.payloadButtons}[data-device="${deviceName}"]`
        );
        if (!control) return;

        currentEditingDevice = deviceName;
        const settings = extractButtonSettings(control);
        const modalWindow = renderEditorModal(settings);
        if (modalWindow) {
            modalContainer.style.display = 'flex';
            bindEditorEvents(deviceName);
        }
    }

    function setupEditor() {
        modalContainer = document.getElementById('edit-modal-container');
        modalBackdrop = document.getElementById('modal-backdrop');
        editorTemplate = document.getElementById('editor-modal-template');
        if (!modalContainer) {
            console.warn('Button editor modal container not found');
            return;
        }
        if (modalBackdrop) {
            modalBackdrop.addEventListener('click', () => {
                const modalOpen = modalContainer
                    && modalContainer.style.display !== 'none'
                    && modalContainer.querySelector('.editor-modal-window');
                if (editMode && !modalOpen) {
                    teardownEditorModal();
                    updateAllButtonStates();
                }
            });
        }

        if (typeof window.editMode === 'undefined') {
            window.editMode = false;
        }
        editMode = window.editMode;

        const settingsIcons = document.querySelectorAll(SELECTORS.settingsIcon);
        settingsIcons.forEach((icon) => {
            icon.addEventListener('click', () => {
                if (editMode) {
                    teardownEditorModal();
                    updateAllButtonStates();
                    return;
                }
                const tab2 = document.querySelector('.drawer-tab[data-tab="2"]');
                if (tab2) tab2.click();
                setEditMode(true);
                collapseSafetyCaps();
            });
        });

        window.buttonEditor = {
            openEditorForDevice,
            endEditMode: teardownEditorModal
        };
    }

    document.addEventListener('DOMContentLoaded', setupEditor);
})();








// ============================================================================
// HELP MODAL 
// ============================================================================

/* Config: external tooltip document */
const COACH_DATA_URL = '/static/tooltips.html';

/* State */
let TOUR_STEPS = [];          // populated from tooltips.html
let coachDataReady = null;    // single-flight guard

// Load + parse tooltips.html into TOUR_STEPS
async function loadCoachSteps() {
  if (coachDataReady) return coachDataReady;
  coachDataReady = (async () => {
    const res = await fetch(COACH_DATA_URL, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Failed to load ${COACH_DATA_URL}: ${res.status}`);
    const html = await res.text();

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const entries = Array.from(doc.querySelectorAll('#coach-data [data-coach-for]'));

    const steps = entries.map(el => {
      // title (prefer .coach-title, fallback h1–h6)
      const titleEl = el.querySelector('.coach-title') || el.querySelector('h1,h2,h3,h4,h5,h6');
      const title   = (titleEl?.textContent || '').trim();

      // BODY (HTML): take all .coach-text blocks as is
      const bodyHtmlParts = Array.from(el.querySelectorAll('.coach-text'))
        .map(n => n.outerHTML.trim())
        .filter(Boolean);
      const bodyHtml = bodyHtmlParts.join('\n');

      // TEXT fallback (for screen readers, etc.)
      const bodyTextParts = Array.from(el.querySelectorAll('.coach-text'))
        .map(n => n.textContent.trim())
        .filter(Boolean);
      const bodyText = bodyTextParts.join('\n\n');

      const text = title && bodyText ? `${title}\n\n${bodyText}` : (title || bodyText);

      // FINAL HTML that will be injected into tooltip
      const htmlContent = [
        titleEl ? `<div class="coach-title">${titleEl.textContent.trim()}</div>` : '',
        bodyHtml
      ].filter(Boolean).join('\n');

      return {
        selector: el.getAttribute('data-coach-for') || '',
        text,                 // plain text (fallback)
        html: htmlContent,    // rich HTML (preferred)
        placement: el.getAttribute('data-coach-placement') || 'bottom',
        allowInteract: (el.getAttribute('data-coach-interact') || 'false') === 'true',
        order: Number(el.getAttribute('data-coach-order') || '0'),
      };
    });

        steps.sort((a, b) => (a.order - b.order) || a.selector.localeCompare(b.selector));
    TOUR_STEPS = steps;

    // --- DEBUG: expose to window for console inspection ---
    if (typeof window !== 'undefined') {
      window.TOUR_STEPS = TOUR_STEPS; // debug only
    }

  })();
  return coachDataReady;
}



/* Allow-list (click-through) */
const COACH_GLOBAL_ALLOW_SELECTORS = [
  '.status-bar',
  '.drawer-tab',
  /*'.boat-image', */
  '.time-utc',
  '.satellite-numbers'
];

/* Check if element (or ancestor) is allowed to receive clicks */
function isCoachAllowedTarget(el) {
  if (!el || !el.closest) return false;

  const viaAttr = el.closest('[data-coach-allow]');
  if (viaAttr) {
    const mode = (viaAttr.getAttribute('data-coach-allow') || 'click').toLowerCase();
    return mode === 'click' || mode === 'all';
  }
  for (const sel of COACH_GLOBAL_ALLOW_SELECTORS) {
    if (el.closest(sel)) return true;
  }
  return false;
}

/* Synthesize a full click sequence */
function synthesizeClickSequence(target, originEvent) {
  const base = { bubbles: true, cancelable: true, view: window };
  const opts = originEvent
    ? { ...base, clientX: originEvent.clientX, clientY: originEvent.clientY }
    : base;
  target.dispatchEvent(new MouseEvent('mousedown', opts));
  target.dispatchEvent(new MouseEvent('mouseup',   opts));
  target.dispatchEvent(new MouseEvent('click',     opts));
}

/* === Runtime === */
(() => {
  const trigger = document.getElementById('help-trigger');
  const overlay = document.getElementById('coach-overlay');
  const mask    = overlay?.querySelector('.coach-mask');
  const tip     = overlay?.querySelector('.coach-tooltip');
  const tipText = overlay?.querySelector('.coach-text');
  const btnPrev = overlay?.querySelector('.coach-prev');
  const btnNext = overlay?.querySelector('.coach-next');
  const btnClose= overlay?.querySelector('.coach-close');

  if (!trigger || !overlay || !mask || !tip || !tipText || !btnPrev || !btnNext || !btnClose) return;

  let idx = 0;
  let activeEl = null;      // active step target
  let hoverEl  = null;      // hovered step target
  let rafHoverId = 0;       // rAF throttle
  let combinedSelectors = '';
  let drawerTabListenerAttached = false;

  /* Spotlight helpers (CSS variables drive the mask hole) */
  function setSpotlightByRect(r){
    const cx = r.left + r.width / 2;
    const cy = r.top  + r.height / 2;
    const rad = Math.sqrt(r.width*r.width + r.height*r.height) / 2 + 16;
    mask.style.setProperty('--x', `${cx}px`);
    mask.style.setProperty('--y', `${cy}px`);
    mask.style.setProperty('--r', `${rad}px`);
  }
  function setSpotlightForElement(el){
    if (!el) return;
    setSpotlightByRect(el.getBoundingClientRect());
  }

  /* Hit-test under overlay; ignore tooltip box if present */
  function elementUnderPoint(x, y){
    const prevOverlay = overlay.style.pointerEvents;
    const prevMask    = mask?.style.pointerEvents;
    const prevTip     = tip ? tip.style.pointerEvents : null;
    try{
      overlay.style.pointerEvents = 'none';
      if (mask) mask.style.pointerEvents = 'none';
      if (tip)  tip.style.pointerEvents  = 'none';
      return document.elementFromPoint(x, y);
    } finally {
      overlay.style.pointerEvents = prevOverlay;
      if (mask) mask.style.pointerEvents = prevMask || '';
      if (tip && prevTip !== null) tip.style.pointerEvents = prevTip;
    }
  }

  function matchStepIndexByElement(el){
    if (!el || !el.closest) return -1;
    for (let i = 0; i < TOUR_STEPS.length; i++){
      if (el.closest(TOUR_STEPS[i].selector)) return i;
    }
    return -1;
  }

  function isElementVisible(el) {
    if (!el || !document.body.contains(el)) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function clearCoachHighlight() {
    if (hoverEl && hoverEl !== activeEl) hoverEl.classList.remove('coach-glow');
    if (activeEl) activeEl.classList.remove('coach-glow');
    hoverEl = null;
    activeEl = null;
    if (mask) {
      mask.style.setProperty('--r', '0px');
      mask.style.setProperty('--x', '0px');
      mask.style.setProperty('--y', '0px');
    }
    if (tip) {
      tip.style.transform = 'translate(-9999px, -9999px)';
      tipText.innerHTML = '';
    }
  }

  function findNextVisibleStep(startIdx = 0) {
    if (!TOUR_STEPS.length) return -1;
    for (let offset = 0; offset < TOUR_STEPS.length; offset++) {
      const i = (startIdx + offset) % TOUR_STEPS.length;
      const candidate = document.querySelector(TOUR_STEPS[i].selector);
      if (isElementVisible(candidate)) return i;
    }
    return -1;
  }

  function getTabNumberForElement(el) {
    const pane = el?.closest?.('.tab-pane[data-tab]');
    const tabNum = pane ? Number(pane.dataset.tab) : NaN;
    return Number.isFinite(tabNum) ? tabNum : null;
  }

  function findFirstStepForTab(tabNum) {
    if (!Number.isFinite(tabNum)) return -1;
    for (let i = 0; i < TOUR_STEPS.length; i++) {
      const target = document.querySelector(TOUR_STEPS[i].selector);
      if (!target) continue;
      const paneNum = getTabNumberForElement(target);
      if (paneNum === tabNum) return i;
    }
    return -1;
  }

  function hitTestCoachTarget(x, y){
    const under = elementUnderPoint(x, y);
    let candidate = combinedSelectors ? under?.closest?.(combinedSelectors) : null;
    let hitIdx = matchStepIndexByElement(candidate || under);

    // Fallback: geometry-based hit-test in case elementFromPoint stops at a wrapper
    if (hitIdx < 0 && TOUR_STEPS.length){
      for (let i = 0; i < TOUR_STEPS.length; i++){
        const el = document.querySelector(TOUR_STEPS[i].selector);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom){
          candidate = el;
          hitIdx = i;
          break;
        }
      }
    }

    if (hitIdx >= 0 && !candidate) {
      const stepSel = TOUR_STEPS[hitIdx]?.selector;
      candidate = stepSel ? under?.closest?.(stepSel) || document.querySelector(stepSel) : null;
    }

    return { under, candidate, hitIdx };
  }




  // --- Add near your runtime vars (reuse existing 'overlay' and 'tip') ---
let coachPeWasDisabled = false;

// --- NEW: pointerdown-capture handler that opens a "gate" through the tooltip ---
function onOverlayPointerDownCapture(e) {
  // 1) Allow tooltip controls to work normally
  if (e.target.closest('.coach-controls, .coach-close')) return;

  // 2) If pointer is inside the tooltip box (not on controls) — open pass-through gate
  if (tip) {
    const r = tip.getBoundingClientRect();
    const insideTip = (e.clientX >= r.left && e.clientX <= r.right &&
                       e.clientY >= r.top  && e.clientY <= r.bottom);
    if (insideTip) {
      // Temporarily disable overlay pointer-events until pointerup/click
      if (!coachPeWasDisabled) {
        coachPeWasDisabled = true;
        overlay.style.pointerEvents = 'none'; // let native events go through
        // Restore on the first pointerup or click (whichever happens)
        const restore = () => {
          overlay.style.pointerEvents = '';
          coachPeWasDisabled = false;
          window.removeEventListener('pointerup', restore, true);
          window.removeEventListener('click', restore, true);
        };
        window.addEventListener('pointerup', restore, true);
        window.addEventListener('click', restore, true);
      }
      return;
    }
  }
}




  /* Place tooltip near the given element */
  function placeTooltip(anchorEl, placement, text){
    if (!anchorEl) return;
    tipText.innerHTML  = text;

    const r = anchorEl.getBoundingClientRect();
    const gap = 32;
    const tw = tip.offsetWidth || 300;
    const th = tip.offsetHeight || 80;
    const cx = r.left + r.width / 2;
    const cy = r.top  + r.height / 2;

    let tx, ty;
    switch(placement){
      case 'top':    tx = cx - tw/2; ty = r.top - th - gap;  break;
      case 'right':  tx = r.right + gap; ty = cy - th/2;     break;
      case 'bottom': tx = cx - tw/2; ty = r.bottom + gap;    break;
      case 'left':   tx = r.left - tw - gap; ty = cy - th/2; break;
      default:       tx = cx - tw/2; ty = r.bottom + gap;
    }
    const vw = innerWidth, vh = innerHeight;
    tx = Math.max(12, Math.min(vw - tw - 12, tx));
    ty = Math.max(12, Math.min(vh - th - 12, ty));
    tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
  }



async function renderStep(){
  if (!TOUR_STEPS.length) return;
  const step = TOUR_STEPS[idx];
  const target = document.querySelector(step.selector);
  if (!target){
    idx = (idx + 1) % TOUR_STEPS.length;
    return renderStep();
  }

  // --- NEW: make sure any parent modal for this target is visible
  await ensureParentModalVisible(target);

  // Give the browser a frame to compute correct rects after modal opens
  await new Promise(r => requestAnimationFrame(r));

  if (activeEl && activeEl !== hoverEl) activeEl.classList.remove('coach-glow');
  activeEl = target;
  activeEl.classList.add('coach-glow');

  setSpotlightForElement(activeEl);
  mask.classList.remove('hole-clickthrough'); // keep Help non-interactive by default

  placeTooltip(activeEl, step.placement, step.html);

  btnPrev.disabled = (TOUR_STEPS.length <= 1);
  btnNext.textContent = 'Next';
}




  /* Render active step (tooltip + spotlight on active only) */
  function renderStep(){
    if (!TOUR_STEPS.length) return;
    const step = TOUR_STEPS[idx];
    let target = document.querySelector(step.selector);
    if (!isElementVisible(target)) {
      const nextIdx = findNextVisibleStep(idx);
      if (nextIdx < 0) {
        clearCoachHighlight();
        return;
      }
      if (nextIdx !== idx) {
        idx = nextIdx;
        return renderStep();
      }
      target = document.querySelector(step.selector);
      if (!isElementVisible(target)) {
        clearCoachHighlight();
        return;
      }
    }

    if (activeEl && activeEl !== hoverEl) activeEl.classList.remove('coach-glow');
    activeEl = target;
    activeEl.classList.add('coach-glow');

    setSpotlightForElement(activeEl);
    mask.classList.remove('hole-clickthrough'); // no click-through in Help

    placeTooltip(activeEl, step.placement, step.html);

    btnPrev.disabled = (TOUR_STEPS.length <= 1);
    btnNext.textContent = 'Next';
  }

  function next(){ idx = (idx + 1) % TOUR_STEPS.length; renderStep(); }
  function prev(){ idx = (idx - 1 + TOUR_STEPS.length) % TOUR_STEPS.length; renderStep(); }

  /* Hover: pointer on allow-list OR tour targets; tooltip stays on active */
  function onOverlayMouseMove(e){
    if (rafHoverId) return;
    rafHoverId = requestAnimationFrame(() => {
      rafHoverId = 0;
      if (overlay.hidden) return;

      const { under, candidate, hitIdx } = hitTestCoachTarget(e.clientX, e.clientY);

      const allowed = isCoachAllowedTarget(under) || hitIdx >= 0;
      if (mask) mask.style.cursor = allowed ? 'pointer' : '';

      if (!TOUR_STEPS.length || !combinedSelectors) return;

      const activeStep = TOUR_STEPS[idx];
      const currentActive = document.querySelector(activeStep.selector);
      if (!currentActive) return;

      if (candidate){
        if (hoverEl && hoverEl !== candidate) hoverEl.classList.remove('coach-glow');
        if (candidate !== currentActive) {
          candidate.classList.add('coach-glow');
          hoverEl = candidate;
        } else {
          if (hoverEl && hoverEl !== currentActive) hoverEl.classList.remove('coach-glow');
          hoverEl = null;
        }
        placeTooltip(currentActive, activeStep.placement, activeStep.html);
        return;
      }

      if (hoverEl && hoverEl !== currentActive) hoverEl.classList.remove('coach-glow');
      hoverEl = null;
      placeTooltip(currentActive, activeStep.placement, activeStep.html);
    });
  }


  
  /* Click: pass-through for allow-list; otherwise step selection */
  function onOverlayClick(e){
    if (e.target.closest('.coach-tooltip')) return;

    const { under, hitIdx } = hitTestCoachTarget(e.clientX, e.clientY);

    if (hitIdx >= 0){
      if (hoverEl && hoverEl !== activeEl) hoverEl.classList.remove('coach-glow');
      hoverEl = null;
      idx = hitIdx;
      renderStep();
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (isCoachAllowedTarget(under)) {
      synthesizeClickSequence(under, e);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    e.preventDefault();
    e.stopPropagation();
  }

  function onDrawerTabChanged(e) {
    if (overlay.hidden) return;
    const nextTab = Number(e?.detail?.tab);
    clearCoachHighlight();
    requestAnimationFrame(() => {
      const tabIdx = findFirstStepForTab(nextTab);
      if (tabIdx >= 0) {
        idx = tabIdx;
        renderStep();
      }
    });
  }

  /* Keyboard */
  function onKey(e){
    if (e.key === 'Escape') return closeTour();
    if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'n') return next();
    if (e.key === 'ArrowLeft'  || e.key.toLowerCase() === 'p') return prev();
  }

  /* Open/Close */
  async function openTour(startIndex=0){
    await loadCoachSteps();
    combinedSelectors = TOUR_STEPS.map(s => s.selector).join(',');

    idx = (startIndex >= 0 && startIndex < TOUR_STEPS.length) ? startIndex : 0;
    overlay.hidden = false;
    renderStep();

    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', renderStep);
    overlay.addEventListener('mousemove', onOverlayMouseMove);
    overlay.addEventListener('click', onOverlayClick);
    overlay.addEventListener('pointerdown', onOverlayPointerDownCapture, true); // capture phase
    if (!drawerTabListenerAttached) {
      window.addEventListener('drawer:tab-changed', onDrawerTabChanged, { passive: true });
      drawerTabListenerAttached = true;
    }

  }

function closeTour(){
  overlay.hidden = true;
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', renderStep);
  overlay.removeEventListener('mousemove', onOverlayMouseMove);
  overlay.removeEventListener('click', onOverlayClick);
  if (drawerTabListenerAttached) {
    window.removeEventListener('drawer:tab-changed', onDrawerTabChanged);
    drawerTabListenerAttached = false;
  }

  if (rafHoverId) { cancelAnimationFrame(rafHoverId); rafHoverId = 0; }

  if (hoverEl && hoverEl !== activeEl) hoverEl.classList.remove('coach-glow');
  if (activeEl) activeEl.classList.remove('coach-glow');
  hoverEl = null; activeEl = null;

  // --- NEW: restore any modals we force-opened
  if (coachForcedOpenModals.has('#trim-modal-container')) {
    const container = document.getElementById('trim-modal-container');
    const backdrop  = document.getElementById('trim-modal-backdrop');
    if (container) container.style.display = 'none';
    if (backdrop)  backdrop.style.display  = 'none';
    coachForcedOpenModals.delete('#trim-modal-container');
  }
}


  /* Warm cache after DOM ready (optional) */
  document.addEventListener('DOMContentLoaded', () => {
    loadCoachSteps().catch(() => {});
  });

  trigger.addEventListener('click', () => openTour(0));
  btnNext.addEventListener('click', next);
  btnPrev.addEventListener('click', prev);
  btnClose.addEventListener('click', closeTour);


})();


// ============================================================================
// MAP LAYERS MODAL (Quick-access layer controls on the map screen)
// ============================================================================

export function initializeMapLayersModal() {
    const trigger = document.getElementById('map-layers-trigger');
    const modal = document.getElementById('map-layers-modal');
    const backdrop = document.getElementById('map-layers-backdrop');

    if (!trigger || !modal || !backdrop) {
        console.warn('Map layers modal elements not found');
        return;
    }

    const open = () => {
        backdrop.style.display = 'block';
        modal.style.display = 'block';
    };

    const close = () => {
        backdrop.style.display = 'none';
        modal.style.display = 'none';
    };

    // Expose close function for other modals to use
    window.__kiloCloseMapLayersModal = close;

    // Open/close handlers
    trigger.addEventListener('click', open);
    modal.querySelector('[data-map-layers-close]')?.addEventListener('click', close);
    backdrop.addEventListener('click', close);

    // Base layer radio buttons
    modal.querySelectorAll('input[name="baseLayer"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            if (typeof window.__kiloSetBaseLayer === 'function') {
                window.__kiloSetBaseLayer(e.target.value);
            }
        });
    });

    // Overlay checkboxes
    const overlayCheckbox = modal.querySelector('#layer-enc');
    if (overlayCheckbox) {
        overlayCheckbox.addEventListener('change', (e) => {
            if (typeof window.__kiloSetOverlayVisible === 'function') {
                window.__kiloSetOverlayVisible('enc', e.target.checked);
            }
        });
    }

    // AIS layer toggle
    const aisCheckbox = modal.querySelector('#layer-ais');
    if (aisCheckbox) {
        aisCheckbox.addEventListener('change', (e) => {
            if (typeof window.__kiloSetAISLayerVisible === 'function') {
                window.__kiloSetAISLayerVisible(e.target.checked);
            }
        });
    }

    // Update AIS target count periodically
    setInterval(() => {
        const countEl = document.getElementById('ais-target-count');
        if (countEl && typeof window.__kiloGetAISTargetCount === 'function') {
            countEl.textContent = window.__kiloGetAISTargetCount();
        }
    }, 2000);

    // Bathymetry radio buttons (mutually exclusive layers)
    const bathymetryRadios = modal.querySelectorAll('input[name="bathymetry"]');
    bathymetryRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            if (typeof window.__kiloSetOverlayVisible !== 'function') return;

            const value = e.target.value;
            window.__kiloSetOverlayVisible('gebcoContours', false);
            window.__kiloSetOverlayVisible('depthContours', false);

            if (value === 'gebco') {
                window.__kiloSetOverlayVisible('gebcoContours', true);
            } else if (value === 'noaa') {
                window.__kiloSetOverlayVisible('depthContours', true);
            }
        });
    });

    // View mode toggle buttons (north-up / head-up)
    const viewModeToggle = modal.querySelector('.map-layer-section:has([data-mode])');
    if (viewModeToggle) {
        viewModeToggle.querySelectorAll('.view-mode-btn[data-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                viewModeToggle.querySelectorAll('.view-mode-btn[data-mode]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                if (typeof window.__kiloSetViewMode === 'function') {
                    window.__kiloSetViewMode(btn.dataset.mode);
                }
            });
        });
    }

    // Clear breadcrumb button
    const clearBreadcrumbBtn = modal.querySelector('#clear-breadcrumb-btn');
    if (clearBreadcrumbBtn) {
        clearBreadcrumbBtn.addEventListener('click', () => {
            if (typeof window.__kiloClearBreadcrumb === 'function') {
                window.__kiloClearBreadcrumb();
            }
        });
    }

    // Handle base layer token validation
    const baseLayerRadios = modal.querySelectorAll('input[name="baseLayer"]');
    baseLayerRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            const val = e.target.value;
            const isVC = val === 'vectorChartsDay' || val === 'vectorChartsNight';
            if (isVC) {
                const hasToken = typeof window.__kiloHasVectorChartsToken === 'function'
                    && window.__kiloHasVectorChartsToken();
                if (!hasToken) {
                    e.target.checked = false;
                    const fallback = modal.querySelector('input[name="baseLayer"][value="darkTerrain"]');
                    if (fallback) fallback.checked = true;
                    window.__kiloOpenSettingsForVectorCharts?.();
                }
            } else {
                const hasMapbox = typeof window.__kiloHasMapboxToken === 'function'
                    && window.__kiloHasMapboxToken();
                if (!hasMapbox) {
                    e.target.checked = false;
                    const fallback = modal.querySelector('input[name="baseLayer"][value="vectorChartsNight"]');
                    if (fallback) fallback.checked = true;
                }
            }
        });
    });
}

// ============================================================================
// MAP TOGGLE ICONS (Follow/Free-Pan & North-Up/Head-Up in status bar)
// ============================================================================

export function initializeMapToggleIcons() {
    const followTrigger = document.getElementById('follow-mode-trigger');
    if (followTrigger) {
        followTrigger.addEventListener('click', () => {
            const current = typeof window.__kiloGetFollowMode === 'function'
                ? window.__kiloGetFollowMode() : true;
            const next = !current;
            if (typeof window.__kiloSetFollowMode === 'function') {
                window.__kiloSetFollowMode(next);
            }
        });
    }

    const northUpTrigger = document.getElementById('north-up-trigger');
    if (northUpTrigger) {
        northUpTrigger.addEventListener('click', () => {
            const current = typeof window.__kiloGetViewMode === 'function'
                ? window.__kiloGetViewMode() : 'north-up';
            const next = current === 'north-up' ? 'head-up' : 'north-up';
            if (typeof window.__kiloSetViewMode === 'function') {
                window.__kiloSetViewMode(next);
            }
            northUpTrigger.classList.toggle('options-icon--active', next === 'head-up');

            // Sync the Settings Charts tab toggle
            const settingsToggle = document.querySelector('#js-view-mode-toggle');
            if (settingsToggle) {
                settingsToggle.querySelectorAll('.solo-btn').forEach(b => {
                    b.classList.toggle('active', b.dataset.mode === next);
                });
            }
        });
    }
}

// ============================================================================
// VECTOR CHARTS CONFIGURATION
// ============================================================================

function updateVectorChartsOptionVisibility() {
    const vectorChartsOption = document.getElementById('vector-charts-option');
    if (!vectorChartsOption) return;

    const hasToken = typeof window.__kiloHasVectorChartsToken === 'function'
        && window.__kiloHasVectorChartsToken();

    vectorChartsOption.style.display = hasToken ? 'flex' : 'none';
}

window.__kiloUpdateVectorChartsOptionVisibility = updateVectorChartsOptionVisibility;

function initializeVectorChartsConfig() {
    const tokenInput = document.getElementById('vector-charts-token');
    const saveBtn = document.getElementById('vector-charts-save-btn');
    const statusEl = document.getElementById('vector-charts-status');

    if (!tokenInput || !saveBtn || !statusEl) return;

    function updateVectorChartsUI() {
        const hasToken = typeof window.__kiloHasVectorChartsToken === 'function'
            && window.__kiloHasVectorChartsToken();

        if (hasToken) {
            statusEl.textContent = 'Token configured';
            statusEl.className = 'vector-charts-status has-token';
            tokenInput.placeholder = 'Saved (enter new to replace)';
            tokenInput.value = '';
        } else {
            statusEl.textContent = 'No token';
            statusEl.className = 'vector-charts-status';
            tokenInput.placeholder = 'API token';
        }

        updateVectorChartsOptionVisibility();
    }

    setTimeout(updateVectorChartsUI, 500);

    saveBtn.addEventListener('click', () => {
        const token = tokenInput.value.trim();
        if (!token) {
            statusEl.textContent = 'Enter a token';
            statusEl.className = 'vector-charts-status error';
            return;
        }

        if (typeof window.__kiloSetVectorChartsToken === 'function') {
            const success = window.__kiloSetVectorChartsToken(token);
            if (success) {
                updateVectorChartsUI();
            } else {
                statusEl.textContent = 'Failed to save';
                statusEl.className = 'vector-charts-status error';
            }
        }
    });

    tokenInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveBtn.click();
        }
    });
}

document.addEventListener('DOMContentLoaded', initializeVectorChartsConfig);


// ============================================================================
// MAPBOX TOKEN CONFIGURATION
// ============================================================================

function initializeMapboxConfig() {
    const tokenInput = document.getElementById('mapbox-token');
    const saveBtn = document.getElementById('mapbox-save-btn');
    const statusEl = document.getElementById('mapbox-status');

    if (!tokenInput || !saveBtn) return;

    // Show current token status
    if (statusEl) {
        const hasToken = typeof window.__kiloHasMapboxToken === 'function'
            && window.__kiloHasMapboxToken();
        statusEl.textContent = hasToken ? 'Token configured' : 'No token set';
        statusEl.style.color = hasToken ? 'var(--color-success, #4caf50)' : 'var(--color-warning, #ff9800)';
    }

    saveBtn.addEventListener('click', () => {
        const token = tokenInput.value.trim();
        if (!token) {
            if (statusEl) statusEl.textContent = 'Enter a valid token';
            return;
        }

        if (typeof window.__kiloSetMapboxToken === 'function') {
            window.__kiloSetMapboxToken(token);
        }

        tokenInput.value = '';
        if (statusEl) {
            statusEl.textContent = 'Token saved. Reload page to apply.';
            statusEl.style.color = 'var(--color-success, #4caf50)';
        }
    });
}

document.addEventListener('DOMContentLoaded', initializeMapboxConfig);


// ============================================================================
// AIS CONFIGURATION
// ============================================================================

const AIS_CONFIG_STORAGE_KEY = 'kiloAISConfig';

function loadAISConfig() {
    try {
        const raw = localStorage.getItem(AIS_CONFIG_STORAGE_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

function saveAISConfig(config) {
    try {
        localStorage.setItem(AIS_CONFIG_STORAGE_KEY, JSON.stringify(config));
        return true;
    } catch {
        return false;
    }
}

function sendAISConfigToBackend(config) {
    if (!window.ws || window.ws.readyState !== WebSocket.OPEN) {
        console.warn('[AIS] WebSocket not connected, cannot send config');
        return false;
    }

    const message = {
        type: 'ais.configure',
        enabled: config.enabled ?? false,
        source: config.source ?? 'local',
        local_host: config.localHost ?? '192.168.0.127',
        local_port: parseInt(config.localPort, 10) || 10110,
        api_key: config.apiKey ?? '',
        stale_timeout: (parseInt(config.staleTimeout, 10) || 10) * 60
    };

    window.ws.send(JSON.stringify(message));
    return true;
}

function initializeAISConfig() {
    const enableToggle = document.getElementById('js-ais-enable-toggle');
    const sourceSelect = document.getElementById('js-ais-source');
    const localHostInput = document.getElementById('js-ais-local-host');
    const localPortInput = document.getElementById('js-ais-local-port');
    const apiKeyInput = document.getElementById('js-ais-api-key');
    const saveBtn = document.getElementById('js-ais-save-btn');
    const statusEl = document.getElementById('ais-config-status');
    const staleTimeoutInput = document.getElementById('js-ais-stale-timeout');
    const localHostField = document.getElementById('ais-local-host-field');
    const localPortField = document.getElementById('ais-local-port-field');
    const onlineField = document.getElementById('ais-online-field');

    if (!enableToggle) return;

    function updateSourceFieldVisibility() {
        const source = sourceSelect?.value ?? 'local';
        const showLocal = source === 'local' || source === 'merged';
        const showOnline = source === 'online' || source === 'merged';

        if (localHostField) localHostField.style.display = showLocal ? 'flex' : 'none';
        if (localPortField) localPortField.style.display = showLocal ? 'flex' : 'none';
        if (onlineField) onlineField.style.display = showOnline ? 'flex' : 'none';
    }

    function loadConfigToForm() {
        const config = loadAISConfig();

        if (enableToggle) {
            enableToggle.querySelectorAll('.solo-btn').forEach(btn => btn.classList.remove('active'));
            const state = config.enabled ? 'on' : 'off';
            const activeBtn = enableToggle.querySelector(`[data-state="${state}"]`);
            if (activeBtn) activeBtn.classList.add('active');
        }

        if (sourceSelect && config.source) {
            sourceSelect.value = config.source;
        }

        if (localHostInput && config.localHost) {
            localHostInput.value = config.localHost;
        }

        if (localPortInput && config.localPort) {
            localPortInput.value = config.localPort;
        }

        if (staleTimeoutInput && config.staleTimeout) {
            staleTimeoutInput.value = config.staleTimeout;
        }

        if (statusEl && config.apiKey) {
            statusEl.textContent = 'API key configured';
            statusEl.className = 'ais-config-status has-token';
            if (apiKeyInput) {
                apiKeyInput.placeholder = 'Saved (enter new to replace)';
            }
        }

        updateSourceFieldVisibility();
    }

    function getConfigFromForm() {
        const config = loadAISConfig();

        const activeBtn = enableToggle.querySelector('.solo-btn.active');
        config.enabled = activeBtn?.dataset.state === 'on';

        if (sourceSelect) {
            config.source = sourceSelect.value;
        }

        if (localHostInput) {
            config.localHost = localHostInput.value.trim() || '192.168.0.127';
        }

        if (localPortInput) {
            config.localPort = parseInt(localPortInput.value, 10) || 10110;
        }

        if (staleTimeoutInput) {
            config.staleTimeout = parseInt(staleTimeoutInput.value, 10) || 10;
        }

        return config;
    }

    function persistConfig() {
        const config = getConfigFromForm();
        saveAISConfig(config);
        sendAISConfigToBackend(config);

        if (typeof window.__kiloSetAISStaleTimeout === 'function') {
            window.__kiloSetAISStaleTimeout(config.staleTimeout || 10);
        }
    }

    enableToggle.querySelectorAll('.solo-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            enableToggle.querySelectorAll('.solo-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            persistConfig();
        });
    });

    if (sourceSelect) {
        sourceSelect.addEventListener('change', () => {
            updateSourceFieldVisibility();
            persistConfig();
        });
    }

    if (localHostInput) {
        localHostInput.addEventListener('change', persistConfig);
    }

    if (localPortInput) {
        localPortInput.addEventListener('change', persistConfig);
    }

    if (staleTimeoutInput) {
        staleTimeoutInput.addEventListener('change', persistConfig);
    }

    if (saveBtn && apiKeyInput) {
        saveBtn.addEventListener('click', () => {
            const key = apiKeyInput.value.trim();
            if (!key) {
                if (statusEl) {
                    statusEl.textContent = 'Enter an API key';
                    statusEl.className = 'ais-config-status error';
                }
                return;
            }

            const config = getConfigFromForm();
            config.apiKey = key;
            saveAISConfig(config);
            sendAISConfigToBackend(config);

            if (statusEl) {
                statusEl.textContent = 'API key saved';
                statusEl.className = 'ais-config-status has-token';
            }
            apiKeyInput.value = '';
            apiKeyInput.placeholder = 'Saved (enter new to replace)';
        });

        apiKeyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                saveBtn.click();
            }
        });
    }

    loadConfigToForm();

    window.__kiloUpdateAISConfigUI = function(msg) {
        if (statusEl && msg.local_connected !== undefined) {
            const status = [];
            if (msg.enabled) {
                if (msg.local_connected) status.push('Local: connected');
                if (msg.online_connected) status.push('Online: connected');
                if (status.length === 0) status.push('Connecting...');
            } else {
                status.push('Disabled');
            }
            statusEl.textContent = status.join(', ');
            statusEl.className = 'ais-config-status' + (msg.enabled ? ' has-token' : '');
        }
    };
}

document.addEventListener('DOMContentLoaded', initializeAISConfig);
