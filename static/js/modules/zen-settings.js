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

// ============================================================================
// STATE
// ============================================================================
let buttonsData = null;
let metricsData = null;
let currentConfig = null;
let initialized = false;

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
            customLabel: ''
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
    const selects = document.querySelectorAll('.zen-select[id$="-metric"]');
    selects.forEach(select => {
        select.innerHTML = '';
        metricsData.forEach(metric => {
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
}

/**
 * Update a slot's configuration and persist
 * @param {number} slot - Slot number (1-12)
 * @param {object} updates - Partial updates to apply
 */
function updateSlotConfig(slot, updates) {
    if (!currentConfig) currentConfig = loadZenConfig();
    if (!currentConfig.slots[slot]) {
        currentConfig.slots[slot] = { type: 'metric', metric: 'none', button: null, customLabel: '' };
    }
    Object.assign(currentConfig.slots[slot], updates);
    saveZenConfig(currentConfig);
}

/**
 * Apply saved configuration to UI
 */
function applyConfigToUI() {
    currentConfig = loadZenConfig();

    for (let slot = 1; slot <= ZEN_CONFIG.totalSlots; slot++) {
        const slotConfig = currentConfig.slots[slot] || { type: 'metric', metric: 'none' };
        const widgetConfig = document.querySelector(`.zen-widget-config[data-slot="${slot}"]`);
        if (!widgetConfig) continue;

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
    }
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
