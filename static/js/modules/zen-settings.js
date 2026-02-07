/**
 * Zen Mode Settings Module
 * Manages the configuration UI for Zen Mode widget slots
 */

// ============================================================================
// CONFIGURATION
// ============================================================================
const ZEN_CONFIG = Object.freeze({
    storageKey: 'kiloZenWidgetConfig',
    totalSlots: 12,
    slotsPerColumn: 6,
    buttonsJsonPath: '/static/data/buttons.json'
});
const LEGACY_SCALE_KEY = 'kiloBareGaugeScaleMode';
const LEGACY_SCALE_VALUE = 'legacy';
const DISTANCE_MODE_KEY = 'kiloZenDistanceMode';
const NEXT_MISSION_COORDS_KEY = 'kiloZenNextMissionCoords';
const DEFAULT_SLOT_CONFIG = Object.freeze({
    type: 'metric',
    metric: 'none',
    button: null,
    customLabel: '',
    enabled: false,
    showBar: true
});

// ============================================================================
// STATE
// ============================================================================
let buttonsData = null;
let metricsData = null;
let currentConfig = null;
let initialized = false;
let legacyControlsInitialized = false;

// ============================================================================
// PERSISTENCE
// ============================================================================

/**
 * Load Zen widget configuration from localStorage
 * @returns {object} Configuration object with slot settings
 */
function loadZenConfig() {
    try {
        const raw = localStorage.getItem(ZEN_CONFIG.storageKey);
        if (!raw) return getDefaultConfig();
        const parsed = JSON.parse(raw);
        return validateConfig(parsed) ? parsed : getDefaultConfig();
    } catch (e) {
        console.warn('[ZenSettings] Failed to load config:', e);
        return getDefaultConfig();
    }
}

/**
 * Save Zen widget configuration to localStorage
 * @param {object} config - Configuration to save
 */
function saveZenConfig(config) {
    try {
        localStorage.setItem(ZEN_CONFIG.storageKey, JSON.stringify(config));
        window.dispatchEvent(new CustomEvent('zen:configChanged', { detail: config }));
        return true;
    } catch (e) {
        console.warn('[ZenSettings] Failed to save config:', e);
        return false;
    }
}

/**
 * Generate default configuration with all slots set to "None" metric
 */
function getDefaultConfig() {
    const config = { version: '1.0', slots: {} };
    for (let i = 1; i <= ZEN_CONFIG.totalSlots; i++) {
        config.slots[i] = {
            type: 'metric',
            metric: 'none',
            button: null,
            customLabel: '',
            enabled: i === 1
        };
    }
    return config;
}

/**
 * Validate configuration structure
 */
function validateConfig(config) {
    if (!config || typeof config !== 'object') return false;
    if (!config.slots || typeof config.slots !== 'object') return false;
    return true;
}

function getDefaultMetricId() {
    if (!metricsData || metricsData.length === 0) return 'none';
    const first = metricsData.find((metric) => metric.id !== 'none') || metricsData[0];
    return first?.id || 'none';
}

function isLegacyScaleEnabled() {
    const block = document.getElementById('bare-gauges-block');
    if (block?.dataset?.bareScale === LEGACY_SCALE_VALUE) return true;
    const toggle = document.getElementById('zen-bare-scale-toggle');
    if (toggle) return toggle.checked;
    try {
        return localStorage.getItem(LEGACY_SCALE_KEY) === LEGACY_SCALE_VALUE;
    } catch (_) {
        return false;
    }
}

function isSlotConfigured(slotConfig) {
    if (!slotConfig) return false;
    if (slotConfig.type === 'button') return Boolean(slotConfig.button);
    return Boolean(slotConfig.metric && slotConfig.metric !== 'none');
}

function isSlotEnabled(slotConfig) {
    if (!slotConfig) return false;
    if (typeof slotConfig.enabled === 'boolean') return slotConfig.enabled;
    return isSlotConfigured(slotConfig);
}

function normalizeLegacySlots(config) {
    if (!isLegacyScaleEnabled()) return config;
    if (!config || !config.slots) return config;
    let changed = false;
    let activeCount = 0;
    const defaultMetricId = getDefaultMetricId();
    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        const slotConfig = config.slots[slot] || { ...DEFAULT_SLOT_CONFIG };
        if (typeof slotConfig.enabled !== 'boolean') {
            slotConfig.enabled = isSlotConfigured(slotConfig);
            changed = true;
        }
        if (slotConfig.enabled && slotConfig.type !== 'button') {
            if (!slotConfig.metric || slotConfig.metric === 'none') {
                if (defaultMetricId !== 'none') {
                    slotConfig.metric = defaultMetricId;
                    changed = true;
                }
            }
        }
        if (slotConfig.enabled) activeCount += 1;
        config.slots[slot] = slotConfig;
    }
    if (activeCount === 0) {
        config.slots[1] = { ...DEFAULT_SLOT_CONFIG, ...config.slots[1], enabled: true };
        changed = true;
    }
    if (changed) saveZenConfig(config);
    return config;
}

// ============================================================================
// DATA LOADING
// ============================================================================

/**
 * Fetch buttons.json and populate dropdown options
 */
export async function loadButtonsData() {
    try {
        const response = await fetch(ZEN_CONFIG.buttonsJsonPath);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        buttonsData = data.buttons || [];
        metricsData = data.metrics || [];
        return true;
    } catch (e) {
        console.error('[ZenSettings] Failed to load buttons.json:', e);
        return false;
    }
}

/**
 * Populate metric dropdown options for all slots
 */
function populateMetricDropdowns() {
    const legacyMode = isLegacyScaleEnabled();
    const selects = document.querySelectorAll('.zen-select[id$="-metric"]');
    selects.forEach(select => {
        select.innerHTML = '';
        metricsData.forEach(metric => {
            if (legacyMode && metric.id === 'none') return;
            const option = document.createElement('option');
            option.value = metric.id;
            option.textContent = metric.label;
            select.appendChild(option);
        });
    });
}

/**
 * Populate button dropdown options for all slots
 */
function populateButtonDropdowns() {
    const selects = document.querySelectorAll('.zen-select[id$="-button"]');
    selects.forEach(select => {
        select.innerHTML = '';
        buttonsData.forEach(button => {
            const option = document.createElement('option');
            option.value = button.id;
            option.textContent = button.label;
            select.appendChild(option);
        });
    });
}

// ============================================================================
// UI INTERACTION
// ============================================================================

/**
 * Initialize event listeners for all widget slots
 */
function initializeWidgetListeners() {
    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        initializeSlot(slot);
    }
}

/**
 * Initialize a single slot's event listeners
 * @param {number} slot - Slot number (1-12)
 */
function initializeSlot(slot) {
    const widgetConfig = document.querySelector(`.zen-widget-config[data-slot="${slot}"]`);
    if (!widgetConfig) return;

    const typeRadios = widgetConfig.querySelectorAll(`input[name="zen-slot-${slot}-type"]`);
    const metricConfig = widgetConfig.querySelector('.zen-metric-config');
    const buttonConfig = widgetConfig.querySelector('.zen-button-config');
    const metricSelect = document.getElementById(`zen-slot-${slot}-metric`);
    const buttonSelect = document.getElementById(`zen-slot-${slot}-button`);
    const labelInput = document.getElementById(`zen-slot-${slot}-label`);
    const barCheckbox = document.getElementById(`zen-slot-${slot}-bar`);

    // Type toggle (Metric/Button)
    typeRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            const isMetric = e.target.value === 'metric';
            if (metricConfig) metricConfig.hidden = !isMetric;
            if (buttonConfig) buttonConfig.hidden = isMetric;
            updateSlotConfig(slot, { type: e.target.value });
        });
    });

    // Metric selection change
    if (metricSelect) {
        metricSelect.addEventListener('change', (e) => {
            updateSlotConfig(slot, { metric: e.target.value });
        });
    }

    // Button selection change
    if (buttonSelect) {
        buttonSelect.addEventListener('change', (e) => {
            updateSlotConfig(slot, { button: e.target.value });
        });
    }

    // Custom label input
    if (labelInput) {
        labelInput.addEventListener('input', (e) => {
            updateSlotConfig(slot, { customLabel: e.target.value });
        });
    }

    // Bar gauge visibility toggle
    if (barCheckbox) {
        barCheckbox.addEventListener('change', (e) => {
            updateSlotConfig(slot, { showBar: e.target.checked });
        });
    }
}

function initializeLegacySlotControls() {
    if (legacyControlsInitialized) return;
    const pane = document.getElementById('settings-pane-zen');
    if (!pane) return;

    pane.addEventListener('click', (event) => {
        const button = event.target.closest('[data-zen-slot-action]');
        if (!button) return;
        event.preventDefault();
        const wrapper = button.closest('.zen-slot-wrapper');
        const widgetConfig = button.closest('.zen-widget-config');
        const rawSlot = wrapper?.dataset.slot || widgetConfig?.dataset.slot;
        const slot = Number.parseInt(rawSlot, 10);
        if (!Number.isFinite(slot)) return;
        if (button.getAttribute('data-zen-slot-action') === 'add') {
            handleAddSlot(slot);
        } else {
            handleRemoveSlot(slot);
        }
    });

    const toggle = document.getElementById('zen-bare-scale-toggle');
    if (toggle) {
        toggle.addEventListener('change', () => {
            applyConfigToUI();
        });
    }

    updateLegacySlotControlsUI();

    legacyControlsInitialized = true;
}

/**
 * Initialize the Distance-From-Home mode toggle and next-mission coordinate inputs.
 * Persists mode selection and coordinates to localStorage.
 */
function initializeDistanceModeToggle() {
    const radios = document.querySelectorAll('input[name="zen-distance-mode"]');
    const nextFields = document.getElementById('zen-distance-next-mission-fields');
    const latInput = document.getElementById('zen-next-mission-lat');
    const lonInput = document.getElementById('zen-next-mission-lon');

    // Load saved mode
    const savedMode = localStorage.getItem(DISTANCE_MODE_KEY) || 'direct';
    const radioId = savedMode === 'next_mission' ? 'zen-distance-mode-next' : `zen-distance-mode-${savedMode}`;
    const savedRadio = document.getElementById(radioId);
    if (savedRadio) savedRadio.checked = true;
    if (nextFields) nextFields.hidden = savedMode !== 'next_mission';
    window.__kiloSetDistanceMode?.(savedMode);

    // Load saved coordinates
    try {
        const coords = JSON.parse(localStorage.getItem(NEXT_MISSION_COORDS_KEY) || '{}');
        if (latInput && coords.lat != null) latInput.value = coords.lat;
        if (lonInput && coords.lon != null) lonInput.value = coords.lon;
    } catch { /* ignore corrupt data */ }

    // Mode change listener
    radios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            const mode = e.target.value;
            try { localStorage.setItem(DISTANCE_MODE_KEY, mode); } catch {}
            if (nextFields) nextFields.hidden = mode !== 'next_mission';
            window.__kiloSetDistanceMode?.(mode);
        });
    });

    // Coordinate change listeners
    const saveCoords = () => {
        const coords = {
            lat: latInput?.value ? parseFloat(latInput.value) : null,
            lon: lonInput?.value ? parseFloat(lonInput.value) : null
        };
        try { localStorage.setItem(NEXT_MISSION_COORDS_KEY, JSON.stringify(coords)); } catch {}
    };
    latInput?.addEventListener('change', saveCoords);
    lonInput?.addEventListener('change', saveCoords);
}

/**
 * Update a slot's configuration and persist
 * @param {number} slot - Slot number (1-12)
 * @param {object} updates - Partial updates to apply
 */
function updateSlotConfig(slot, updates) {
    if (!currentConfig) currentConfig = loadZenConfig();
    if (!currentConfig.slots[slot]) {
        currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG };
    }
    Object.assign(currentConfig.slots[slot], updates);
    saveZenConfig(currentConfig);
}

/**
 * Apply saved configuration to UI
 */
function applyConfigToUI() {
    currentConfig = loadZenConfig();
    currentConfig = normalizeLegacySlots(currentConfig);

    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        const slotConfig = currentConfig.slots[slot] || { ...DEFAULT_SLOT_CONFIG };
        const widgetConfig = document.querySelector(`.zen-widget-config[data-slot="${slot}"]`);
        if (!widgetConfig) continue;
        ensureSlotWrapper(widgetConfig);

        // Set type radio
        const typeRadio = widgetConfig.querySelector(`input[name="zen-slot-${slot}-type"][value="${slotConfig.type}"]`);
        if (typeRadio) typeRadio.checked = true;

        // Show/hide config sections
        const metricConfig = widgetConfig.querySelector('.zen-metric-config');
        const buttonConfig = widgetConfig.querySelector('.zen-button-config');
        if (metricConfig) metricConfig.hidden = slotConfig.type !== 'metric';
        if (buttonConfig) buttonConfig.hidden = slotConfig.type !== 'button';

        // Set metric dropdown
        const metricSelect = document.getElementById(`zen-slot-${slot}-metric`);
        if (metricSelect && slotConfig.metric) metricSelect.value = slotConfig.metric;

        // Set button dropdown
        const buttonSelect = document.getElementById(`zen-slot-${slot}-button`);
        if (buttonSelect && slotConfig.button) {
            buttonSelect.value = slotConfig.button;
        } else if (buttonSelect && buttonsData?.length > 0) {
            // Default to first button if none selected
            buttonSelect.value = buttonsData[0].id;
            if (!slotConfig.button) {
                updateSlotConfig(slot, { button: buttonsData[0].id });
            }
        }

        // Set custom label
        const labelInput = document.getElementById(`zen-slot-${slot}-label`);
        if (labelInput) labelInput.value = slotConfig.customLabel || '';

        // Set bar gauge visibility checkbox
        const barCheckbox = document.getElementById(`zen-slot-${slot}-bar`);
        if (barCheckbox) barCheckbox.checked = slotConfig.showBar !== false;
    }

    updateLegacySlotControlsUI();
}

function ensureSlotWrapper(widgetConfig) {
    const existingWrapper = widgetConfig.closest('.zen-slot-wrapper');
    if (existingWrapper) {
        if (widgetConfig.dataset.slot) {
            existingWrapper.dataset.slot = widgetConfig.dataset.slot;
        }
        return existingWrapper;
    }

    const parent = widgetConfig.parentElement;
    if (!parent) return null;

    const wrapper = document.createElement('div');
    wrapper.className = 'zen-slot-wrapper';
    wrapper.dataset.slot = widgetConfig.dataset.slot || '';

    const controls = document.createElement('div');
    controls.className = 'zen-slot-controls';

    parent.insertBefore(wrapper, widgetConfig);
    wrapper.appendChild(controls);
    wrapper.appendChild(widgetConfig);
    return wrapper;
}

function ensureSlotControls(widgetConfig) {
    const wrapper = ensureSlotWrapper(widgetConfig);
    const controls = wrapper?.querySelector('.zen-slot-controls');
    if (!controls) return;
    if (!controls.querySelector('.zen-slot-remove')) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'zen-slot-remove';
        removeBtn.setAttribute('data-zen-slot-action', 'remove');
        removeBtn.setAttribute('aria-label', 'Remove slot');
        removeBtn.textContent = '-';
        controls.appendChild(removeBtn);
    }
    if (!controls.querySelector('.zen-slot-add')) {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'zen-slot-add';
        addBtn.setAttribute('data-zen-slot-action', 'add');
        addBtn.setAttribute('aria-label', 'Add slot');
        addBtn.textContent = '+';
        controls.appendChild(addBtn);
    }
}

function updateLegacySlotControlsUI() {
    const pane = document.getElementById('settings-pane-zen');
    if (!pane) return;
    const legacyMode = isLegacyScaleEnabled();
    if (legacyMode) {
        pane.dataset.bareScale = LEGACY_SCALE_VALUE;
    } else {
        pane.removeAttribute('data-bare-scale');
    }

    const leftSlots = [1, 3, 5, 7, 9, 11];
    const rightSlots = [2, 4, 6, 8, 10, 12];
    const widgetConfigs = Array.from(pane.querySelectorAll('.zen-widget-config'));
    let activeCount = 0;
    let activeLeft = 0;
    let activeRight = 0;
    widgetConfigs.forEach((widgetConfig) => {
        ensureSlotControls(widgetConfig);
        const wrapper = widgetConfig.closest('.zen-slot-wrapper');
        const slot = Number(wrapper?.dataset.slot || widgetConfig.dataset.slot);
        const slotConfig = currentConfig?.slots?.[slot];
        const enabled = legacyMode ? isSlotEnabled(slotConfig) : true;
        if (wrapper) {
            wrapper.dataset.slotActive = enabled ? 'true' : 'false';
            wrapper.removeAttribute('data-slot-placeholder');
        } else {
            widgetConfig.dataset.slotActive = enabled ? 'true' : 'false';
        }
        if (enabled) activeCount += 1;
        if (enabled && slot % 2 === 1) activeLeft += 1;
        if (enabled && slot % 2 === 0) activeRight += 1;
    });

    if (!legacyMode) return;

    const slotEnabledMap = {};
    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        slotEnabledMap[slot] = isSlotEnabled(currentConfig?.slots?.[slot]);
    }
    const anyInactive = activeCount < ZEN_CONFIG.totalSlots;
    const hasInactiveLeft = leftSlots.some((slot) => !slotEnabledMap[slot]);
    const hasInactiveRight = rightSlots.some((slot) => !slotEnabledMap[slot]);
    const allowRemove = activeCount > 1;

    if (activeLeft === 0) {
        const placeholder = pane.querySelector('.zen-slot-wrapper[data-slot="1"]');
        if (placeholder) placeholder.dataset.slotPlaceholder = 'true';
    }
    if (activeRight === 0) {
        const placeholder = pane.querySelector('.zen-slot-wrapper[data-slot="2"]');
        if (placeholder) placeholder.dataset.slotPlaceholder = 'true';
    }

    widgetConfigs.forEach((widgetConfig) => {
        const wrapper = widgetConfig.closest('.zen-slot-wrapper');
        const activeFlag = wrapper?.dataset.slotActive ?? widgetConfig.dataset.slotActive;
        const isPlaceholder = wrapper?.dataset.slotPlaceholder === 'true';
        if (activeFlag !== 'true' && !isPlaceholder) return;
        const scope = wrapper || widgetConfig;
        const addBtn = scope.querySelector('.zen-slot-add');
        const removeBtn = scope.querySelector('.zen-slot-remove');
        if (addBtn) {
            const slot = Number(wrapper?.dataset.slot || widgetConfig.dataset.slot);
            const canAdd = slot % 2 === 1 ? hasInactiveLeft : hasInactiveRight;
            addBtn.disabled = !canAdd;
        }
        if (removeBtn) removeBtn.disabled = isPlaceholder ? true : !allowRemove;
    });
}

function findNextInactiveSlot(startSlot) {
    if (!currentConfig) currentConfig = loadZenConfig();
    if (!Number.isFinite(startSlot)) return null;
    const isLeft = startSlot % 2 === 1;
    const slots = [];
    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        if ((slot % 2 === 1) === isLeft) slots.push(slot);
    }
    const startIndex = slots.indexOf(startSlot);
    const len = slots.length;
    for (let offset = 1; offset <= len; offset++) {
        const slot = slots[(startIndex + offset) % len];
        const slotConfig = currentConfig.slots?.[slot];
        if (!isSlotEnabled(slotConfig)) return slot;
    }
    return null;
}

function getColumnSlots(slot) {
    const isLeft = slot % 2 === 1;
    const slots = [];
    for (let s = 1; s <= ZEN_CONFIG.totalSlots; s++) {
        if ((s % 2 === 1) === isLeft) slots.push(s);
    }
    return slots;
}

function compactColumnSlots(slotNumbers) {
    const activeConfigs = slotNumbers
        .map((slot) => currentConfig.slots?.[slot])
        .filter((slotConfig) => isSlotEnabled(slotConfig));

    slotNumbers.forEach((slot, index) => {
        if (index < activeConfigs.length) {
            const cfg = activeConfigs[index];
            currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG, ...cfg, enabled: true };
        } else {
            currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG, enabled: false };
        }
    });
}

function handleAddSlot(fromSlot) {
    if (!currentConfig) currentConfig = loadZenConfig();
    currentConfig = normalizeLegacySlots(currentConfig);
    const columnSlots = getColumnSlots(fromSlot);
    const anchorIndex = columnSlots.indexOf(fromSlot);
    if (anchorIndex < 0) return;

    const activeConfigs = columnSlots
        .map((slot) => currentConfig.slots?.[slot])
        .filter((slotConfig) => isSlotEnabled(slotConfig));

    const insertIndex = Math.min(anchorIndex + 1, activeConfigs.length);
    const newConfig = { ...DEFAULT_SLOT_CONFIG, enabled: true };
    if (isLegacyScaleEnabled() && newConfig.type !== 'button') {
        const defaultMetricId = getDefaultMetricId();
        if (defaultMetricId && defaultMetricId !== 'none') {
            newConfig.metric = defaultMetricId;
        }
    }
    activeConfigs.splice(insertIndex, 0, newConfig);

    columnSlots.forEach((slot, index) => {
        if (index < activeConfigs.length) {
            const cfg = activeConfigs[index];
            currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG, ...cfg, enabled: true };
        } else {
            currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG, enabled: false };
        }
    });
    saveZenConfig(currentConfig);
    applyConfigToUI();
}

function handleRemoveSlot(slot) {
    if (!currentConfig) currentConfig = loadZenConfig();
    currentConfig = normalizeLegacySlots(currentConfig);
    const activeSlots = Object.keys(currentConfig.slots || {}).filter((key) => {
        const slotConfig = currentConfig.slots[key];
        return isSlotEnabled(slotConfig);
    });
    if (activeSlots.length <= 1) return;
    currentConfig.slots[slot] = { ...DEFAULT_SLOT_CONFIG, enabled: false };
    const columnSlots = getColumnSlots(slot);
    compactColumnSlots(columnSlots);
    saveZenConfig(currentConfig);
    applyConfigToUI();
}

// ============================================================================
// INITIALIZATION
// ============================================================================

/**
 * Initialize Zen Settings tab
 * Called when the Settings modal opens or Zen tab is selected
 */
export async function initializeZenSettings() {
    // Load button definitions if not already loaded
    if (!buttonsData || !metricsData) {
        const loaded = await loadButtonsData();
        if (!loaded) {
            console.error('[ZenSettings] Could not initialize - buttons.json failed to load');
            return;
        }
    }

    // Populate dropdowns
    populateMetricDropdowns();
    populateButtonDropdowns();

    // Apply saved config to UI
    applyConfigToUI();

    // Initialize event listeners only once
    if (!initialized) {
        initializeWidgetListeners();
        initializeLegacySlotControls();
        initializeDistanceModeToggle();
        initialized = true;
    }
}

/**
 * Get current Zen configuration for use by Zen Mode view
 * @returns {object} Current configuration
 */
export function getZenConfig() {
    return currentConfig || loadZenConfig();
}

/**
 * Get button definition by ID
 * @param {string} buttonId - Button ID
 * @returns {object|null} Button definition or null
 */
export function getButtonById(buttonId) {
    return buttonsData?.find(b => b.id === buttonId) || null;
}

/**
 * Get metric definition by ID
 * @param {string} metricId - Metric ID
 * @returns {object|null} Metric definition or null
 */
export function getMetricById(metricId) {
    return metricsData?.find(m => m.id === metricId) || null;
}

/**
 * Get all button definitions
 * @returns {Array} All button definitions
 */
export function getAllButtons() {
    return buttonsData || [];
}

/**
 * Get all metric definitions
 * @returns {Array} All metric definitions
 */
export function getAllMetrics() {
    return metricsData || [];
}
