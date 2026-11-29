/**
 * PulseFleet 1Hz CAN Telemetry Ticker, Random CAN Generator & Scenario Test Deck
 * Entry point imported by twin.html, diagnostics.html, and lifecycle.html.
 */

import {
    SENSOR_REGISTRY,
    normalizePayload,
    checkPhysicalPlausibility,
    computeSubsystemHealth
} from './adapter.js';
import {
    store,
    pushTelemetryFrame,
    clearCanLog,
    clearTelemetryReadings,
    replaceRollingHistory,
    setActiveIncident,
    setScenarioMode,
    resetToModeStore,
    persistState
} from './state.js';
import { evaluateRcaRules, buildIncidentFromCondense, createManualSnapshotIncident, generateDiagnosticAdvice } from './rca.js';
import { renderAllViews } from './ui.js';

let tickerId = null;
let sseSource = null;
let sseStatus = 'DISCONNECTED';

// Random-walk state for realistic continuous CAN generation
const randomWalk = {
    coolantTemp: 88.2,
    radiatorDelta: 14.4,
    oilPressure: 38.2,
    oilTemp: 94.5,
    batteryVoltage: 13.8,
    engineRpm: 1485,
    engineLoad: 72,
    speed: 62.0,
    boostPressure: 18.6
};

const ALIAS_VARIANTS = {
    coolantTemp: ['coolant_temp', 'spn110', 'enginetemp', 'temp_c'],
    radiatorDelta: ['rad_delta_t', 'radiator_delta', 'delta_temp', 'radiator_temp_diff'],
    oilPressure: ['oil_psi', 'spn100', 'lube_psi', 'oil_press'],
    oilTemp: ['oil_temp', 'spn175', 'engine_oil_temp', 'oiltemperature'],
    batteryVoltage: ['batt_v', 'spn168', 'sys_voltage', 'battery_volts'],
    engineRpm: ['rpm', 'spn190', 'engine_speed', 'tacho'],
    engineLoad: ['load_pct', 'spn92', 'engine_load', 'load'],
    speed: ['speed_mph', 'spn84', 'vehicle_speed', 'speed'],
    boostPressure: ['boost_psi', 'spn102', 'turbo_boost', 'map_psi']
};

function pickRandomAlias(canonical) {
    const list = ALIAS_VARIANTS[canonical] || [canonical];
    return list[Math.floor(Math.random() * list.length)];
}

function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

function jitter(current, stepSize, mean, pullStrength, min, max, decimals = 1) {
    const delta = (Math.random() - 0.5) * 2 * stepSize + (mean - current) * pullStrength;
    return Number(clamp(current + delta, min, max).toFixed(decimals));
}

function buildRandomCanPayload() {
    const timestamp = Date.now();

    // Realistic bounded random walk — tightly smoothed to match Condense Stage 1 jitter bands
    randomWalk.coolantTemp = jitter(randomWalk.coolantTemp, 0.25, 90.0, 0.08, 86.0, 98.0, 1);
    randomWalk.radiatorDelta = jitter(randomWalk.radiatorDelta, 0.3, 13.5, 0.12, 10.0, 17.5, 1);
    randomWalk.oilPressure = jitter(randomWalk.oilPressure, 0.3, 37.5, 0.12, 34.5, 42.0, 1);
    randomWalk.oilTemp = jitter(randomWalk.oilTemp, 0.3, 96.0, 0.08, 91.0, 102.0, 1);
    randomWalk.batteryVoltage = jitter(randomWalk.batteryVoltage, 0.05, 13.8, 0.25, 13.5, 14.2, 1);
    randomWalk.engineRpm = Math.round(jitter(randomWalk.engineRpm, 25, 1520, 0.14, 1420, 1600, 0));
    randomWalk.engineLoad = Math.round(jitter(randomWalk.engineLoad, 2, 70, 0.14, 62, 78, 0));
    randomWalk.speed = jitter(randomWalk.speed, 0.5, 62.0, 0.14, 59.0, 65.5, 1);
    randomWalk.boostPressure = jitter(randomWalk.boostPressure, 0.4, 19.0, 0.14, 16.5, 21.5, 1);

    const packet = { timestamp };
    for (const [canonical, val] of Object.entries(randomWalk)) {
        packet[pickRandomAlias(canonical)] = val;
    }
    return packet;
}

function buildCanPayloadForTick(mode, step, tickCount) {
    if (mode === 'RANDOM_CAN') {
        return buildRandomCanPayload();
    }

    const timestamp = Date.now();
    const phase = tickCount * 0.45;
    const useAltAliases = tickCount % 2 === 1;

    if (mode === 'ALTERNATOR_FAILURE') {
        setScenarioMode('ALTERNATOR_FAILURE', 1);
        setActiveIncident(null);
        const raw = buildCanPayloadForTick('ALTERNATOR_FAILURE', 1, 1);
        pushTelemetryFrame(normalizePayload(raw), 'ALTERNATOR_FAILURE', raw);
        evaluateAndRender();
        return;
    }

    if (mode === 'SENSOR_SHORT') {
        const spikedTemp = Number((128.4 + Math.sin(phase) * 0.6).toFixed(1));
        return useAltAliases
            ? {
                timestamp,
                spn110: spikedTemp,
                radiator_temp_diff: 14.2,
                oil_press: 38.0,
                spn175: 94.0,
                batt_v: 13.8,
                spn190: 1480,
                engine_load: 72,
                speed_mph: 62.0,
                boost_psi: 18.4
            }
            : {
                timestamp,
                coolant_temp: spikedTemp,
                rad_delta_t: 14.2,
                oil_psi: 38.0,
                oil_temp: 94.0,
                sys_voltage: 13.8,
                rpm: 1480,
                load_pct: 72,
                vehicle_speed: 62.0,
                spn102: 18.4
            };
    }

    if (mode === 'THERMOSTAT_FAILURE') {
        const progress = Math.min(1, step / 8);
        const coolantVal = Number((88.4 + progress * 18.4 + Math.sin(phase) * 0.15).toFixed(1));
        const radDeltaVal = Number((Math.max(2.1, 14.2 - progress * 12.1)).toFixed(1));
        const oilTempVal = Number((94.0 + progress * 10.2).toFixed(1));
        const oilPressVal = Number((38.0 - progress * 5.6).toFixed(1));

        return useAltAliases
            ? {
                timestamp,
                enginetemp: coolantVal,
                radiator_delta: radDeltaVal,
                spn100: oilPressVal,
                engine_oil_temp: oilTempVal,
                spn168: 13.8,
                engine_speed: 1480,
                spn92: 74,
                spn84: 58.4,
                boost_psi: 19.1
            }
            : {
                timestamp,
                coolant_temp: coolantVal,
                rad_delta_t: radDeltaVal,
                oil_psi: oilPressVal,
                oil_temp: oilTempVal,
                batt_v: 13.8,
                rpm: 1480,
                load_pct: 74,
                speed: 58.4,
                spn102: 19.1
            };
    }

    if (mode === 'ALTERNATOR_FAILURE') {
        const progress = Math.min(1, step / 8);
        const voltVal = Number(Math.max(11.8, 13.8 - progress * 1.7).toFixed(1));
        return {
            timestamp,
            coolant_temp: 88.2,
            rad_delta_t: 14.3,
            oil_psi: 38.0,
            oil_temp: 94.2,
            spn168: voltVal,
            rpm: 1480,
            load_pct: 72,
            speed_mph: 62.0,
            boost_psi: 18.5
        };
    }

    // NORMAL Highway Cruise
    const coolantVal = Number((88.0 + Math.sin(phase) * 0.7).toFixed(1));
    const radDeltaVal = Number((14.5 + Math.cos(phase) * 0.4).toFixed(1));
    const oilPressVal = Number((38.0 + Math.sin(phase * 0.7) * 0.3).toFixed(1));
    const oilTempVal = Number((94.0 + Math.cos(phase * 0.5) * 0.3).toFixed(1));

    return useAltAliases
        ? {
            timestamp,
            temp_c: coolantVal,
            delta_temp: radDeltaVal,
            lube_psi: oilPressVal,
            oiltemperature: oilTempVal,
            voltage: 13.8,
            tacho: 1480,
            load: 72,
            speed_mph: 62.0,
            spn102: 18.5
        }
        : {
            timestamp,
            coolant_temp: coolantVal,
            rad_delta_t: radDeltaVal,
            oil_psi: oilPressVal,
            oil_temp: oilTempVal,
            batt_v: 13.8,
            rpm: 1480,
            load_pct: 72,
            speed: 62.0,
            boost_psi: 18.5
        };
}

function seedThermostatFailureBuffer() {
    const now = Date.now();
    const frames = [];
    for (let i = 59; i >= 0; i -= 1) {
        const tElapsed = 59 - i;
        const rampProgress = Math.max(0, Math.min(1, (tElapsed - 14) / 45));
        const radDelta = Number((14.5 - Math.min(1, tElapsed / 18) * 12.4).toFixed(1));
        const coolant = Number((88.2 + rampProgress * 18.6).toFixed(1));
        const oilTemp = Number((94.0 + rampProgress * 10.2).toFixed(1));
        const oilPress = Number((38.0 - rampProgress * 5.6).toFixed(1));

        const normalized = normalizePayload({
            timestamp: now - i * 1000,
            coolant_temp: coolant,
            rad_delta_t: radDelta,
            oil_psi: oilPress,
            oil_temp: oilTemp,
            batt_v: 13.8,
            rpm: 1480,
            load_pct: 74,
            speed_mph: 58.4,
            boost_psi: 19.1
        });
        frames.push({ timestamp: normalized.timestamp, ...normalized.values });
    }
    replaceRollingHistory(frames);
}

let _rafPending = false;

function evaluateAndRender() {
    // Debounce via rAF — if a render is already scheduled this tick, skip the extra call
    if (_rafPending) return;
    _rafPending = true;
    requestAnimationFrame(() => {
        _rafPending = false;
        _doEvaluateAndRender();
    });
}

function _doEvaluateAndRender() {
    const isCondense = store.streamSource === 'CONDENSE_SSE';
    const plausibility = checkPhysicalPlausibility(store.rollingHistory, store.latestMetrics);

    let rcaResult;
    if (isCondense && store._condenseStage2) {
        // Condense Stage 2 & Stage 3 are the single source of truth in CONDENSE_SSE mode
        const sf = Boolean(store._condenseStage2.sensorFault);
        rcaResult = {
            sensorFault: sf,
            suppressShutdown: sf,
            features: store._condenseStage2.features || {},
            incident: store.activeIncident
        };
        if (sf) {
            plausibility.isSensorFault = true;
            plausibility.status = 'SENSOR_FAULT';
            plausibility.badgeText = 'SENSORS GLITCH • REPAIR HARNESS';
            plausibility.resultBadge = 'WIRING / HARNESS SHORT (CONDENSE STAGE 2)';
            plausibility.resultDesc = 'Condense Stage 2 plausibility gate suppressed false engine shutdown.';
        }
    } else {
        rcaResult = evaluateRcaRules(
            store.latestMetrics,
            store.rollingHistory,
            plausibility,
            store.activeIncident
        );
        if (rcaResult.incident && rcaResult.incident !== store.activeIncident) {
            setActiveIncident(rcaResult.incident);
        }
    }

    const health = computeSubsystemHealth(store.latestMetrics, rcaResult);

    renderAllViews(store, plausibility, health, rcaResult, {
        onCursorChange: (offset) => {
            store.replayCursorOffset = offset;
            persistState();
        },
        onFreezeSnapshot: () => {
            const snapIncident = createManualSnapshotIncident(store.latestMetrics, store.rollingHistory);
            setActiveIncident(snapIncident);
            evaluateAndRender();
        },
        onExportSnapshot: () => {
            const payload = {
                exportedAt: new Date().toISOString(),
                vehicle: store.activeVehicle,
                scenarioMode: store.scenarioMode,
                latestMetrics: store.latestMetrics,
                activeIncident: store.activeIncident,
                rollingHistory: store.rollingHistory,
                recentCanLog: store.canLog
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `pulsefleet-snapshot-${store.activeVehicle.id}.json`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
        },
        onChangeLogFilter: (cat) => {
            store.logCategoryFilter = cat;
            persistState();
            evaluateAndRender();
        },
        onClearCanLog: () => {
            clearCanLog();
            evaluateAndRender();
        },
        onSelectIncident: (historyId) => {
            store.inspectedHistoryId = historyId;
            store._liveCopilotAdvice = null;
            persistState();
            evaluateAndRender();
        },
        onSaveCopilotEndpoint: (url) => {
            store.copilotEndpoint = (url || '').trim();
            store._liveCopilotAdvice = null;
            persistState();
            evaluateAndRender();
        },
        onAnalyzeCopilot: async () => {
            const btn = document.getElementById('btn-ai-diagnose');
            if (btn) btn.textContent = 'Analyzing...';
            store._liveCopilotAdvice = await generateDiagnosticAdvice(store, rcaResult, store.copilotEndpoint);
            if (btn) btn.textContent = 'Refresh Fix Plan';
            evaluateAndRender();
        }
    });

    updateTestDeckActiveStates();
}

function runTick() {
    // In CONDENSE_SSE mode: only tick if a local scenario override is active
    if (store.streamSource === 'CONDENSE_SSE' && store.scenarioMode === 'RANDOM_CAN') return;
    if (store.streamPaused && store.streamSource !== 'CONDENSE_SSE') return;
    store.scenarioStep += 1;
    const raw = buildCanPayloadForTick(store.scenarioMode, store.scenarioStep, store.scenarioStep);
    if (!raw || typeof raw !== 'object') return;
    const normalized = normalizePayload(raw);
    pushTelemetryFrame(normalized, store.scenarioMode, raw);
    evaluateAndRender();
}

function disconnectCondenseSse() {
    if (sseSource) {
        sseSource.close();
        sseSource = null;
    }
    sseStatus = 'DISCONNECTED';
}

function connectCondenseSse(url) {
    disconnectCondenseSse();
    const target = (url || '').trim();
    if (!target) return;

    sseStatus = 'CONNECTING';
    updateTestDeckActiveStates();

    try {
        sseSource = new EventSource(target);
        sseSource.onopen = () => {
            sseStatus = 'CONNECTED';
            updateTestDeckActiveStates();
        };
        sseSource.onmessage = (evt) => {
            try {
                const msg = JSON.parse(evt.data);
                const eventType = msg.eventType || 'telemetry';
                const payload = msg.payload || msg;

                if (eventType === 'prescription') {
                    store._liveCopilotAdvice = {
                        sourceMode: payload.sourceMode || 'LIVE_AI',
                        sourceLabel: payload.sourceLabel || 'Condense Stage 4 AI Advisor',
                        headline: payload.headline || 'Prescriptive Plan Received',
                        confidenceLabel: payload.sourceMode === 'LIVE_AI' ? 'Condense Stage 4 LLM' : 'Condense Stage 4 FMEA',
                        etaText: `Incident ${payload.incidentId || ''} processed by Condense Stage 4`,
                        possibleReasons: payload.possibleReasons || [],
                        immediateDriverAction: payload.immediateDriverAction || '',
                        mechanicFixSteps: payload.mechanicFixSteps || [],
                        partsAndTools: payload.partsAndTools || [],
                        sanitizedPayload: payload
                    };
                    evaluateAndRender();
                    return;
                }

                if (eventType === 'incident') {
                    const inc = buildIncidentFromCondense(payload, store.rollingHistory);
                    setActiveIncident(inc);
                    evaluateAndRender();
                    return;
                }

                const raw = payload.rawPacket || payload.values || payload;
                const mode = payload.scenario || 'CONDENSE_LIVE';
                if (payload.vin || raw.vin || raw.vehicleId) {
                    store.activeVehicle.id = String(payload.vin || raw.vin || raw.vehicleId);
                }
                if (payload.model || raw.model) {
                    store.activeVehicle.model = String(payload.model || raw.model);
                }
                if (payload.engine || raw.engine) {
                    store.activeVehicle.engine = String(payload.engine || raw.engine);
                    store.activeVehicle.engineShort = String(payload.engine || raw.engine);
                }

                // Use Condense Stage 2 normalized metrics & plausibility directly when present
                store._condenseStage2 = {
                    sensorFault: Boolean(payload.sensorFault),
                    features: payload.features || {}
                };

                let normalized;
                if (payload.metrics && typeof payload.metrics === 'object' && Object.keys(payload.metrics).length > 0) {
                    const enrichedMetrics = {};
                    for (const [k, m] of Object.entries(payload.metrics)) {
                        const spec = SENSOR_REGISTRY[k] || {};
                        enrichedMetrics[k] = {
                            ...m,
                            label: m.label || spec.label || k,
                            nominal: m.nominal || spec.nominal,
                            baseline: spec.baseline
                        };
                    }
                    normalized = {
                        timestamp: payload.timestamp || Date.now(),
                        values: payload.values || {},
                        metrics: enrichedMetrics
                    };
                } else {
                    normalized = normalizePayload(raw);
                }

                pushTelemetryFrame(normalized, mode, raw);
                evaluateAndRender();
            } catch {
                // Ignore malformed SSE frames
            }
        };
        sseSource.onerror = () => {
            sseStatus = 'RECONNECTING';
            updateTestDeckActiveStates();
        };
    } catch {
        sseStatus = 'ERROR';
        updateTestDeckActiveStates();
    }
}

function triggerScenario(mode) {
    store.streamPaused = false;
    store.inspectedHistoryId = null;
    store._liveCopilotAdvice = null;

    // In Condense SSE mode: disconnect SSE and run scenario locally for immediate visual feedback
    // Do NOT clear telemetry — keep existing frames so chart doesn't flash empty
    if (store.streamSource === 'CONDENSE_SSE') {
        disconnectCondenseSse();
        store.streamSource = 'SIMULATOR';
        store._condenseStage2 = null;
        setActiveIncident(null);
        persistState();
        // Fall through to local scenario injection below
    }
    if (mode === 'RANDOM_CAN') {
        resetToModeStore('RANDOM_CAN');
        const raw = buildRandomCanPayload();
        pushTelemetryFrame(normalizePayload(raw), 'RANDOM_CAN', raw);
        evaluateAndRender();
        return;
    }

    if (mode === 'NORMAL') {
        resetToModeStore('NORMAL');
        const raw = buildCanPayloadForTick('NORMAL', 0, 0);
        pushTelemetryFrame(normalizePayload(raw), 'NORMAL', raw);
        evaluateAndRender();
        return;
    }

    if (mode === 'THERMOSTAT_FAILURE') {
        setScenarioMode('THERMOSTAT_FAILURE', 0);
        setActiveIncident(null);
        const isTwinPage = Boolean(document.getElementById('rollingTelemetryChart'));
        if (!isTwinPage) {
            seedThermostatFailureBuffer();
            store.scenarioStep = 10;
            const raw = buildCanPayloadForTick('THERMOSTAT_FAILURE', 10, 10);
            pushTelemetryFrame(normalizePayload(raw), 'THERMOSTAT_FAILURE', raw);
        } else {
            store.scenarioStep = 1;
            const raw = buildCanPayloadForTick('THERMOSTAT_FAILURE', 1, 1);
            pushTelemetryFrame(normalizePayload(raw), 'THERMOSTAT_FAILURE', raw);
        }
        evaluateAndRender();
        return;
    }

    if (mode === 'ALTERNATOR_FAILURE') {
        setScenarioMode('ALTERNATOR_FAILURE', 1);
        setActiveIncident(null);
        const raw = buildCanPayloadForTick('ALTERNATOR_FAILURE', 1, 1);
        pushTelemetryFrame(normalizePayload(raw), 'ALTERNATOR_FAILURE', raw);
        evaluateAndRender();
        return;
    }

    if (mode === 'SENSOR_SHORT') {
        if ((store.latestMetrics.coolantTemp?.value ?? 88) > 100) {
            resetToModeStore('SENSOR_SHORT');
        }
        setScenarioMode('SENSOR_SHORT', 1);
        const raw = buildCanPayloadForTick('SENSOR_SHORT', 1, 1);
        pushTelemetryFrame(normalizePayload(raw), 'SENSOR_SHORT', raw);
        evaluateAndRender();
    }
}

function updateTestDeckActiveStates() {
    const buttons = document.querySelectorAll('[data-sim-scenario]');
    buttons.forEach((btn) => {
        const isActive = btn.dataset.simScenario === store.scenarioMode;
        btn.className = isActive
            ? 'w-full text-left rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-accent transition flex items-center justify-between'
            : 'w-full text-left rounded-md border border-borderSubtle bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-textPrimary hover:bg-slate-100 transition flex items-center justify-between';
    });

    const pauseBtn = document.getElementById('sim-toggle-pause');
    const dot = document.getElementById('sim-status-dot');
    if (pauseBtn) {
        pauseBtn.textContent = store.streamPaused ? 'Start Generator' : 'Stop Generator';
        pauseBtn.className = store.streamPaused
            ? 'rounded border border-emerald-200 bg-nominal-bg px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-nominal hover:opacity-90'
            : 'rounded border border-red-200 bg-critical-bg px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-critical hover:opacity-90';
    }
    if (dot) {
        dot.className = store.streamPaused
            ? 'h-2 w-2 rounded-full bg-amber-500'
            : 'h-2 w-2 rounded-full bg-emerald-500 animate-pulse';
    }

    const seqBadge = document.getElementById('sim-packet-seq');
    if (seqBadge) {
        seqBadge.textContent = `PKT #${store.packetSeq}`;
    }

    const srcToggle = document.getElementById('sim-source-toggle');
    const sseBox = document.getElementById('sim-sse-box');
    const sseBadge = document.getElementById('sim-sse-status');
    const isCondense = store.streamSource === 'CONDENSE_SSE';
    if (srcToggle) {
        srcToggle.textContent = isCondense ? 'Source: Condense SSE' : 'Source: Local Sim';
        srcToggle.className = isCondense
            ? 'w-full rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 font-mono tabular-nums text-[10px] font-semibold text-accent text-left flex items-center justify-between'
            : 'w-full rounded-md border border-borderSubtle bg-canvas px-2.5 py-1.5 font-mono tabular-nums text-[10px] font-semibold text-textSecondary text-left flex items-center justify-between hover:text-textPrimary';
    }
    if (sseBox) {
        sseBox.classList.toggle('hidden', !isCondense);
    }
    if (sseBadge) {
        sseBadge.textContent = sseStatus;
        sseBadge.className = sseStatus === 'CONNECTED'
            ? 'font-mono tabular-nums text-[9px] font-bold text-nominal'
            : 'font-mono tabular-nums text-[9px] font-bold text-warning';
    }
}

function mountTestDeck() {
    if (document.getElementById('pf-sim-dock')) return;

    const dock = document.createElement('div');
    dock.id = 'pf-sim-dock';
    dock.className = 'fixed bottom-4 right-4 z-50 w-80 rounded-lg border border-borderSubtle bg-surface p-3 font-sans';
    dock.innerHTML = `
        <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
                <span id="sim-status-dot" class="h-2 w-2 rounded-full bg-emerald-500"></span>
                <span class="font-mono tabular-nums text-[10px] font-bold uppercase tracking-wider text-textPrimary">CAN Generator</span>
                <span id="sim-packet-seq" class="rounded bg-canvas border border-borderSubtle px-1 py-0.5 font-mono tabular-nums text-[9px] text-textSecondary">PKT #0</span>
            </div>
            <div class="flex items-center gap-1">
                <button id="sim-toggle-pause" type="button">Stop Generator</button>
                <button id="sim-toggle-collapse" type="button" class="rounded border border-borderSubtle bg-canvas px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-textSecondary hover:text-textPrimary">Hide</button>
            </div>
        </div>
        <div id="sim-deck-body" class="mt-2.5 space-y-1.5">
            <button id="sim-source-toggle" type="button">Source: Local Sim</button>
            <div id="sim-sse-box" class="hidden rounded-md border border-borderSubtle bg-canvas p-2 space-y-1.5">
                <div class="flex items-center justify-between">
                    <span class="font-mono tabular-nums text-[9px] uppercase text-textSecondary">Condense SSE URL</span>
                    <span id="sim-sse-status" class="font-mono tabular-nums text-[9px] font-bold text-warning">DISCONNECTED</span>
                </div>
                <div class="flex items-center gap-1">
                    <input id="sim-sse-url" type="text" class="flex-1 min-w-0 rounded border border-borderSubtle bg-surface px-1.5 py-1 font-mono tabular-nums text-[10px] text-textPrimary" />
                    <button id="sim-sse-connect" type="button" class="rounded bg-accent px-2 py-1 font-mono text-[10px] font-semibold text-white">Go</button>
                </div>
            </div>
            <button type="button" data-sim-scenario="RANDOM_CAN">
                <span>1. Random CAN Stream (All 9)</span>
                <span class="font-mono tabular-nums text-[10px] text-accent">1Hz Live</span>
            </button>
            <button type="button" data-sim-scenario="NORMAL">
                <span>2. Normal Highway Cruise</span>
                <span class="font-mono tabular-nums text-[10px] text-textSecondary">88°C</span>
            </button>
            <button type="button" data-sim-scenario="THERMOSTAT_FAILURE">
                <span>3. Thermostat Valve Failure</span>
                <span class="font-mono tabular-nums text-[10px] text-critical">106.8°C</span>
            </button>
            <button type="button" data-sim-scenario="SENSOR_SHORT">
                <span>4. Sensor Wiring Short</span>
                <span class="font-mono tabular-nums text-[10px] text-warning">128°C Spike</span>
            </button>
            <button type="button" data-sim-scenario="ALTERNATOR_FAILURE">
                <span>5. Alternator Charging Deficit</span>
                <span class="font-mono tabular-nums text-[10px] text-warning">12.1V Sag</span>
            </button>
        </div>
    `;

    document.body.appendChild(dock);

    dock.querySelectorAll('[data-sim-scenario]').forEach((btn) => {
        btn.addEventListener('click', () => {
            triggerScenario(btn.dataset.simScenario);
        });
    });

    const pauseBtn = document.getElementById('sim-toggle-pause');
    if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
            store.streamPaused = !store.streamPaused;
            if (store.streamPaused) {
                if (store.streamSource === 'CONDENSE_SSE') {
                    disconnectCondenseSse();
                }
                clearTelemetryReadings();
            } else if (store.streamSource === 'CONDENSE_SSE') {
                connectCondenseSse(store.condenseStreamUrl);
            } else {
                // SIMULATOR mode: kick off a tick immediately so UI responds at once
                runTick();
            }
            persistState();
            evaluateAndRender();
        });
    }

    const collapseBtn = document.getElementById('sim-toggle-collapse');
    const bodyEl = document.getElementById('sim-deck-body');
    if (collapseBtn && bodyEl) {
        collapseBtn.addEventListener('click', () => {
            const isHidden = bodyEl.classList.toggle('hidden');
            collapseBtn.textContent = isHidden ? 'Show' : 'Hide';
            dock.className = isHidden
                ? 'fixed bottom-4 right-4 z-50 w-auto rounded-lg border border-borderSubtle bg-surface px-3 py-2 font-sans'
                : 'fixed bottom-4 right-4 z-50 w-80 rounded-lg border border-borderSubtle bg-surface p-3 font-sans';
        });
    }

    const srcToggle = document.getElementById('sim-source-toggle');
    const sseUrlInput = document.getElementById('sim-sse-url');
    const sseConnectBtn = document.getElementById('sim-sse-connect');
    if (sseUrlInput) {
        sseUrlInput.value = store.condenseStreamUrl || 'http://127.0.0.1:8080/api/stream';
    }
    if (srcToggle) {
        srcToggle.addEventListener('click', () => {
            store.streamSource = store.streamSource === 'CONDENSE_SSE' ? 'SIMULATOR' : 'CONDENSE_SSE';
            clearTelemetryReadings();
            if (store.streamSource === 'CONDENSE_SSE') {
                store.streamPaused = true;
                connectCondenseSse(store.condenseStreamUrl);
            } else {
                disconnectCondenseSse();
                store.streamPaused = false;
            }
            persistState();
            evaluateAndRender();
        });
    }
    if (sseConnectBtn && sseUrlInput) {
        sseConnectBtn.addEventListener('click', () => {
            store.condenseStreamUrl = sseUrlInput.value.trim();
            store.streamSource = 'CONDENSE_SSE';
            store.streamPaused = false;
            clearTelemetryReadings();
            persistState();
            connectCondenseSse(store.condenseStreamUrl);
            evaluateAndRender();
        });
    }

    updateTestDeckActiveStates();
}

function bootstrap() {
    mountTestDeck();
    if (store.streamSource === 'CONDENSE_SSE') {
        if (!store.streamPaused) {
            connectCondenseSse(store.condenseStreamUrl);
        }
        evaluateAndRender();
    } else if (store.canLog.length === 0 && !store.streamPaused) {
        runTick();
    } else {
        evaluateAndRender();
    }

    if (!tickerId) {
        tickerId = setInterval(runTick, 1000);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
} else {
    bootstrap();
}
