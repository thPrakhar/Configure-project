/**
 * PulseFleet Central In-Memory Store, 60-Slot Ring Buffer, CAN Log & Session Sync
 */

import { normalizePayload, SENSOR_REGISTRY } from './adapter.js';

const STORAGE_KEY = 'pulsefleet_store_v2';
const BUFFER_CAPACITY = 60;
const LOG_CAPACITY = 40;

export const VEHICLE_METADATA = {
    id: 'VIN-8820',
    model: 'Freightliner Cascadia 126',
    engine: 'Detroit DD15 Gen 5',
    engineShort: 'Detroit DD15',
    ingestHz: 48,
    latencyMs: 34,
    baselineCoolant: SENSOR_REGISTRY.coolantTemp.baseline,
    criticalCoolantLimit: 120.0
};

function createDefaultNominalBuffer(nowMs = Date.now()) {
    const frames = [];
    for (let i = BUFFER_CAPACITY - 1; i >= 0; i -= 1) {
        const offsetPhase = (BUFFER_CAPACITY - i) * 0.25;
        const raw = {
            timestamp: nowMs - i * 1000,
            coolant_temp: Number((88.0 + Math.sin(offsetPhase) * 0.4).toFixed(1)),
            rad_delta_t: Number((14.5 + Math.cos(offsetPhase) * 0.3).toFixed(1)),
            oil_psi: Number((38.0 + Math.sin(offsetPhase * 0.7) * 0.4).toFixed(1)),
            oil_temp: Number((94.0 + Math.sin(offsetPhase * 0.5) * 0.3).toFixed(1)),
            batt_v: 13.8,
            rpm: 1480,
            load_pct: 72,
            speed_mph: 62.0,
            boost_psi: 18.5
        };
        const normalized = normalizePayload(raw);
        frames.push({
            timestamp: normalized.timestamp,
            ...normalized.values
        });
    }
    return frames;
}

function createInitialState() {
    const defaultFrames = createDefaultNominalBuffer();
    const lastFrame = defaultFrames[defaultFrames.length - 1];
    const normalized = normalizePayload(lastFrame);

    return {
        activeVehicle: { ...VEHICLE_METADATA },
        scenarioMode: 'RANDOM_CAN',
        scenarioStep: 0,
        packetSeq: 0,
        streamPaused: false,
        logCategoryFilter: 'ALL',
        streamSource: 'SIMULATOR',
        condenseStreamUrl: 'http://127.0.0.1:8080/api/stream',
        copilotEndpoint: '',
        inspectedHistoryId: null,
        latestMetrics: normalized.metrics,
        rollingHistory: defaultFrames,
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
        if (!parsed || !Array.isArray(parsed.rollingHistory) || parsed.rollingHistory.length === 0) {
            return null;
        }
        return {
            ...createInitialState(),
            ...parsed,
            activeVehicle: { ...VEHICLE_METADATA, ...(parsed.activeVehicle || {}) },
            canLog: Array.isArray(parsed.canLog) ? parsed.canLog : []
        };
    } catch {
        return null;
    }
}

export const store = loadFromSession() || createInitialState();

export function persistState() {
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
}

export function pushTelemetryFrame(normalizedPayload, mode = store.scenarioMode, rawPacket = {}) {
    const frame = {
        timestamp: normalizedPayload.timestamp,
        ...normalizedPayload.values
    };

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
    const fresh = createInitialState();
    store.scenarioMode = mode;
    store.scenarioStep = 0;
    store.latestMetrics = fresh.latestMetrics;
    store.rollingHistory = fresh.rollingHistory;
    store.activeIncident = null;
    store.replayCursorOffset = 0;
    persistState();
}
