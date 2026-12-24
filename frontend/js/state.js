/**
 * PulseFleet Central In-Memory Store, 60-Slot Ring Buffer, CAN Log & Session Sync
 * Starts empty (no fake readings) until a stream source produces packets.
 */

import { normalizePayload, SENSOR_REGISTRY } from './adapter.js';

const STORAGE_KEY = 'pulsefleet_store_v5';
const BUFFER_CAPACITY = 60;
const LOG_CAPACITY = 40;
const RENDER_BACKEND_URL = 'https://vehicle-health-configure.onrender.com';

export function getApiBaseUrl() {
    const h = window.location.hostname || '';
    const isSameOriginBackend = h === '127.0.0.1' || h === 'localhost' || h.endsWith('onrender.com');
    return isSameOriginBackend ? '' : RENDER_BACKEND_URL;
}

export const VEHICLE_METADATA = {
    id: 'AWAITING-VIN',
    model: 'No Vehicle Connected',
    engine: 'Awaiting Telemetry',
    engineShort: '--',
    ingestHz: 0,
    latencyMs: 0,
    baselineCoolant: SENSOR_REGISTRY.coolantTemp.baseline,
    criticalCoolantLimit: 120.0
};

function createInitialState() {
    return {
        activeVehicle: { ...VEHICLE_METADATA },
        scenarioMode: 'CONDENSE_LIVE',
        scenarioStep: 0,
        packetSeq: 0,
        streamPaused: true,
        logCategoryFilter: 'ALL',
        streamSource: 'CONDENSE_SSE',
        condenseStreamUrl: `${getApiBaseUrl()}/api/stream`,
        copilotEndpoint: `${getApiBaseUrl()}/api/diagnose`,
        inspectedHistoryId: null,
        latestMetrics: {},
        rollingHistory: [],
        canLog: [],
        activeIncident: null,
        replayCursorOffset: 0
    };
}

function loadFromSession() {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') {
            return null;
        }
        return {
            ...createInitialState(),
            ...parsed,
            activeVehicle: { ...VEHICLE_METADATA, ...(parsed.activeVehicle || {}) },
            rollingHistory: Array.isArray(parsed.rollingHistory) ? parsed.rollingHistory : [],
            canLog: Array.isArray(parsed.canLog) ? parsed.canLog : []
        };
    } catch {
        return null;
    }
}

export const store = loadFromSession() || createInitialState();

let _persistTimer = null;

export function persistState() {
    // Throttle writes to sessionStorage — max once per second to avoid per-tick JSON serialization lag
    if (_persistTimer) return;
    _persistTimer = setTimeout(() => {
        _persistTimer = null;
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
                activeVehicle: store.activeVehicle,
                scenarioMode: store.scenarioMode,
                scenarioStep: store.scenarioStep,
                packetSeq: store.packetSeq,
                streamPaused: store.streamPaused,
                logCategoryFilter: store.logCategoryFilter,
                streamSource: store.streamSource,
                condenseStreamUrl: store.condenseStreamUrl,
                copilotEndpoint: store.copilotEndpoint,
                inspectedHistoryId: store.inspectedHistoryId,
                latestMetrics: store.latestMetrics,
                rollingHistory: store.rollingHistory,
                canLog: store.canLog,
                activeIncident: store.activeIncident,
                replayCursorOffset: store.replayCursorOffset
            }));
        } catch {
            // Ignore storage quota errors
        }
    }, 1000);
}

export function clearTelemetryReadings() {
    store.activeVehicle = { ...VEHICLE_METADATA };
    store.latestMetrics = {};
    store.rollingHistory = [];
    store.canLog = [];
    store.activeIncident = null;
    store.packetSeq = 0;
    store.replayCursorOffset = 0;
    persistState();
}

export function pushTelemetryFrame(normalizedPayload, mode = store.scenarioMode, rawPacket = {}) {
    const frame = {
        timestamp: normalizedPayload.timestamp,
        ...normalizedPayload.values
    };

    if (store.activeVehicle.id === 'AWAITING-VIN') {
        store.activeVehicle.id = String(rawPacket.vin || rawPacket.vehicleId || 'CONNECTED-VEHICLE');
    }
    if (store.activeVehicle.model === 'No Vehicle Connected') {
        store.activeVehicle.model = String(rawPacket.model || 'Connected Passenger Car');
    }
    if (store.activeVehicle.engineShort === '--') {
        store.activeVehicle.engine = String(rawPacket.engine || 'CAN / J1939 Telemetry');
        store.activeVehicle.engineShort = String(rawPacket.engine || 'J1939');
    }
    store.activeVehicle.ingestHz = 1;
    store.activeVehicle.latencyMs = 34;

    store.packetSeq += 1;
    store.latestMetrics = normalizedPayload.metrics;
    store.rollingHistory.push(frame);

    if (store.rollingHistory.length > BUFFER_CAPACITY) {
        store.rollingHistory.splice(0, store.rollingHistory.length - BUFFER_CAPACITY);
    }

    store.canLog.unshift({
        seq: store.packetSeq,
        timestamp: normalizedPayload.timestamp,
        mode,
        rawPacket,
        metrics: normalizedPayload.metrics
    });

    if (store.canLog.length > LOG_CAPACITY) {
        store.canLog.length = LOG_CAPACITY;
    }

    persistState();
    return frame;
}

export function clearCanLog() {
    store.canLog = [];
    persistState();
}

export function replaceRollingHistory(frames) {
    store.rollingHistory = frames.slice(-BUFFER_CAPACITY);
    const lastFrame = store.rollingHistory[store.rollingHistory.length - 1];
    if (lastFrame) {
        store.latestMetrics = normalizePayload(lastFrame).metrics;
    }
    persistState();
}

export function setActiveIncident(incident) {
    store.activeIncident = incident;
    persistState();
}

export function setScenarioMode(mode, step = 0) {
    store.scenarioMode = mode;
    store.scenarioStep = step;
    persistState();
}

export function resetToModeStore(mode = 'NORMAL') {
    store.scenarioMode = mode;
    store.scenarioStep = 0;
    store.activeIncident = null;
    store.replayCursorOffset = 0;
    persistState();
}
