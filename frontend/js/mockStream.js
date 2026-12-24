/**
 * PulseFleet Condense SSE Stream Controller & Kafka Scenario Injector Deck
 * Entry point imported by twin.html, diagnostics.html, and lifecycle.html.
 * 100% live-streamed from Condense Kafka via gateway.py (/api/stream & /api/scenario).
 */

import {
    SENSOR_REGISTRY,
    normalizePayload,
    checkPhysicalPlausibility,
    computeSubsystemHealth
} from './adapter.js';
import {
    store,
    getApiBaseUrl,
    pushTelemetryFrame,
    clearCanLog,
    clearTelemetryReadings,
    setActiveIncident,
    setScenarioMode,
    persistState
} from './state.js';
import {
    evaluateRcaRules,
    buildIncidentFromCondense,
    createManualSnapshotIncident,
    generateDiagnosticAdvice
} from './rca.js';
import { renderAllViews } from './ui.js';

let sseSource = null;
let sseStatus = 'DISCONNECTED';
let _rafPending = false;

function evaluateAndRender() {
    if (_rafPending) return;
    _rafPending = true;
    requestAnimationFrame(() => {
        _rafPending = false;
        _doEvaluateAndRender();
    });
}

function _doEvaluateAndRender() {
    const plausibility = checkPhysicalPlausibility(store.rollingHistory, store.latestMetrics);

    let rcaResult;
    if (store._condenseStage2) {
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
            if (btn) btn.textContent = 'Analyze with Groq AI';
            evaluateAndRender();
        }
    });

    updateTestDeckActiveStates();
}

function getGatewayBaseUrl() {
    const url = (store.condenseStreamUrl || `${getApiBaseUrl()}/api/stream`).trim();
    return url.replace(/\/api\/stream.*$/, '') || getApiBaseUrl();
}

let _wakeDismissed = false;
let _wakeInFlight = null;

function showWakeOverlay(elapsedSec) {
    let overlay = document.getElementById('pf-wake-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'pf-wake-overlay';
        overlay.className = 'fixed inset-0 z-[100] bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-4';
        overlay.innerHTML = `
            <div class="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl text-center space-y-4">
                <div class="mx-auto h-12 w-12 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center">
                    <span class="h-4 w-4 rounded-full bg-blue-600 animate-ping"></span>
                </div>
                <div class="space-y-1">
                    <div class="font-mono text-[11px] font-bold uppercase tracking-wider text-blue-600">PulseFleet Telemetry Engine</div>
                    <h2 class="text-lg font-bold text-slate-900">Waking up live backend...</h2>
                    <p class="text-xs text-slate-600">Render's free server sleeps when idle. Starting Kafka &amp; Groq AI bridge in the background (typically 15&ndash;40s).</p>
                </div>
                <div class="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div id="pf-wake-bar" class="h-full bg-blue-600 rounded-full transition-all duration-500" style="width: 15%"></div>
                </div>
                <div class="flex items-center justify-between text-[11px] font-mono text-slate-500">
                    <span id="pf-wake-timer">Elapsed: 0s</span>
                    <span>Auto-connecting...</span>
                </div>
                <button id="pf-wake-dismiss" type="button" class="w-full rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                    Browse UI While It Wakes
                </button>
            </div>
        `;
        document.body.appendChild(overlay);
        const dismissBtn = document.getElementById('pf-wake-dismiss');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', () => {
                _wakeDismissed = true;
                overlay.remove();
            });
        }
    }
    const timerEl = document.getElementById('pf-wake-timer');
    const barEl = document.getElementById('pf-wake-bar');
    if (timerEl) timerEl.textContent = `Elapsed: ${elapsedSec}s`;
    if (barEl) barEl.style.width = `${Math.min(95, 15 + elapsedSec * 2)}%`;
}

function hideWakeOverlay() {
    const overlay = document.getElementById('pf-wake-overlay');
    if (overlay) overlay.remove();
}

async function pingHealthOnce(baseUrl) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    try {
        const res = await fetch(`${baseUrl}/health`, { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(t);
        return res.ok;
    } catch {
        clearTimeout(t);
        return false;
    }
}

async function ensureBackendAwake() {
    const base = getGatewayBaseUrl();
    if (!base) return true; // same-origin already awake
    if (_wakeInFlight) return _wakeInFlight;

    _wakeInFlight = (async () => {
        const fastOk = await pingHealthOnce(base);
        if (fastOk) return true;

        const startedAt = Date.now();
        while (!_wakeDismissed && Date.now() - startedAt < 75000) {
            const elapsed = Math.round((Date.now() - startedAt) / 1000);
            showWakeOverlay(elapsed);
            const ok = await pingHealthOnce(base);
            if (ok) {
                hideWakeOverlay();
                return true;
            }
            await new Promise((r) => setTimeout(r, 2500));
        }
        hideWakeOverlay();
        return false;
    })();

    try {
        return await _wakeInFlight;
    } finally {
        _wakeInFlight = null;
    }
}

let _sseFailCount = 0;

function showConnectionErrorBar(title, detail) {
    let bar = document.getElementById('pf-net-error');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'pf-net-error';
        bar.className = 'fixed top-16 inset-x-3 sm:left-auto sm:right-6 sm:w-96 z-50 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 shadow-lg flex items-center justify-between gap-3 pf-reveal';
        document.body.appendChild(bar);
    }
    bar.innerHTML = `
        <div class="min-w-0">
            <div class="text-xs font-bold text-amber-800">${title}</div>
            <div class="text-[11px] text-amber-700 truncate">${detail}</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
            <button id="pf-net-retry" type="button" class="rounded-full bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white">Retry</button>
            <a href="error.html?code=offline" class="rounded-full border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800">Details</a>
        </div>
    `;
    const retry = document.getElementById('pf-net-retry');
    if (retry) {
        retry.onclick = () => {
            hideConnectionErrorBar();
            _sseFailCount = 0;
            if (!store.streamPaused) connectCondenseSse(store.condenseStreamUrl);
        };
    }
}

function hideConnectionErrorBar() {
    const bar = document.getElementById('pf-net-error');
    if (bar) bar.remove();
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
    const target = (url || '/api/stream').trim();
    if (!target) return;

    sseStatus = 'CONNECTING';
    updateTestDeckActiveStates();

    try {
        sseSource = new EventSource(target);
        sseSource.onopen = () => {
            sseStatus = 'CONNECTED';
            _sseFailCount = 0;
            hideConnectionErrorBar();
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
                        speedCap: payload.speedCap || '',
                        climateTip: payload.climateTip || '',
                        serviceWindow: payload.serviceWindow || '',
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
            _sseFailCount += 1;
            if (!navigator.onLine) {
                showConnectionErrorBar('You are offline', 'Waiting for internet connection to resume...');
            } else if (_sseFailCount >= 3) {
                showConnectionErrorBar('Stream connection lost', 'Backend may be waking up or unreachable.');
            }
            updateTestDeckActiveStates();
        };
    } catch {
        sseStatus = 'ERROR';
        updateTestDeckActiveStates();
    }
}

function triggerScenario(mode) {
    store.inspectedHistoryId = null;
    store._liveCopilotAdvice = null;
    store._condenseStage2 = null;
    setActiveIncident(null);
    setScenarioMode(mode, 0);

    // Ensure SSE is connected so user sees Condense pipeline output immediately
    if (store.streamPaused || !sseSource) {
        store.streamPaused = false;
        connectCondenseSse(store.condenseStreamUrl);
    }

    const base = getGatewayBaseUrl();
    fetch(`${base}/api/scenario`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
    }).catch(() => {});

    persistState();
    evaluateAndRender();
}

function updateTestDeckActiveStates() {
    const buttons = document.querySelectorAll('[data-sim-scenario]');
    buttons.forEach((btn) => {
        const isActive = btn.dataset.simScenario === store.scenarioMode;
        btn.className = isActive
            ? 'w-full min-h-[42px] text-left rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-accent flex items-center justify-between'
            : 'w-full min-h-[42px] text-left rounded-lg border border-borderSubtle bg-canvas px-3 py-2 text-xs font-medium text-textPrimary hover:bg-slate-100 flex items-center justify-between';
    });

    const pauseBtn = document.getElementById('sim-toggle-pause');
    const hdrStreamBtn = document.getElementById('hdr-toggle-stream');
    const dot = document.getElementById('sim-status-dot');
    [pauseBtn, hdrStreamBtn].forEach((btn) => {
        if (!btn) return;
        const isHdr = btn.id === 'hdr-toggle-stream';
        btn.textContent = store.streamPaused
            ? (isHdr ? 'Start Live Stream' : 'Start Stream')
            : 'Stop Stream';
        btn.className = store.streamPaused
            ? (isHdr
                ? 'rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition shrink-0'
                : 'rounded border border-emerald-200 bg-nominal-bg px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-nominal hover:opacity-90')
            : (isHdr
                ? 'rounded-lg border border-red-200 bg-critical-bg px-3 py-1.5 text-xs font-semibold text-critical hover:opacity-90 transition shrink-0'
                : 'rounded border border-red-200 bg-critical-bg px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-critical hover:opacity-90');
    });
    if (dot) {
        dot.className = store.streamPaused
            ? 'h-2 w-2 rounded-full bg-amber-500'
            : 'h-2 w-2 rounded-full bg-emerald-500 animate-pulse';
    }

    const seqBadge = document.getElementById('sim-packet-seq');
    if (seqBadge) {
        seqBadge.textContent = `PKT #${store.packetSeq}`;
    }

    const sseBadge = document.getElementById('sim-sse-status');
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
    dock.className = 'fixed bottom-20 right-3 lg:bottom-4 lg:right-4 z-50 w-auto rounded-xl border border-borderSubtle bg-surface px-3.5 py-2 font-sans';
    dock.innerHTML = `
        <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
                <span id="sim-status-dot" class="h-2 w-2 rounded-full bg-amber-500"></span>
                <span class="font-mono tabular-nums text-[10px] font-bold uppercase tracking-wider text-textPrimary">Condense Stream</span>
                <span id="sim-packet-seq" class="rounded bg-canvas border border-borderSubtle px-1 py-0.5 font-mono tabular-nums text-[9px] text-textSecondary">PKT #0</span>
            </div>
            <div class="flex items-center gap-1">
                <button id="sim-toggle-collapse" type="button" class="rounded border border-borderSubtle bg-canvas px-2 py-0.5 font-mono tabular-nums text-[10px] font-medium text-textPrimary hover:bg-slate-100">Test Faults</button>
            </div>
        </div>
        <div id="sim-deck-body" class="hidden mt-2.5 space-y-1.5">
            <div class="flex items-center justify-between px-1 pb-0.5">
                <span class="font-mono tabular-nums text-[9px] uppercase text-textSecondary">Condense Pipeline</span>
                <span id="sim-sse-status" class="font-mono tabular-nums text-[9px] font-bold text-warning">DISCONNECTED</span>
            </div>
            <button type="button" data-sim-scenario="CONDENSE_LIVE">
                <span>1. Normal Live Stream</span>
                <span class="font-mono tabular-nums text-[10px] text-accent">Live</span>
            </button>
            <button type="button" data-sim-scenario="NORMAL">
                <span>2. Smooth Highway Cruise</span>
                <span class="font-mono tabular-nums text-[10px] text-textSecondary">88°C</span>
            </button>
            <button type="button" data-sim-scenario="THERMOSTAT_FAILURE">
                <span>3. Engine Overheat (Thermostat)</span>
                <span class="font-mono tabular-nums text-[10px] text-critical">106.8°C</span>
            </button>
            <button type="button" data-sim-scenario="SENSOR_SHORT">
                <span>4. Faulty Sensor Wire (Glitch)</span>
                <span class="font-mono tabular-nums text-[10px] text-warning">128°C Spike</span>
            </button>
            <button type="button" data-sim-scenario="ALTERNATOR_FAILURE">
                <span>5. Weak Battery / Alternator</span>
                <span class="font-mono tabular-nums text-[10px] text-warning">12.1V Sag</span>
            </button>
            <button type="button" data-sim-scenario="RANDOM_FAULT">
                <span>6. Random Fault (Groq AI)</span>
                <span class="font-mono tabular-nums text-[10px] text-accent">AI Test</span>
            </button>
        </div>
    `;

    document.body.appendChild(dock);

    dock.querySelectorAll('[data-sim-scenario]').forEach((btn) => {
        btn.addEventListener('click', () => {
            triggerScenario(btn.dataset.simScenario);
        });
    });

    const toggleStream = () => {
        store.streamPaused = !store.streamPaused;
        if (store.streamPaused) {
            disconnectCondenseSse();
            clearTelemetryReadings();
            fetch(`${getGatewayBaseUrl()}/api/scenario`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode: 'CONDENSE_LIVE' })
            }).catch(() => {});
        } else {
            connectCondenseSse(store.condenseStreamUrl);
        }
        persistState();
        evaluateAndRender();
    };

    const pauseBtn = document.getElementById('sim-toggle-pause');
    if (pauseBtn) {
        pauseBtn.addEventListener('click', toggleStream);
    }

    const header = document.querySelector('header');
    if (header && !document.getElementById('hdr-toggle-stream')) {
        const hdrBtn = document.createElement('button');
        hdrBtn.id = 'hdr-toggle-stream';
        hdrBtn.type = 'button';
        hdrBtn.addEventListener('click', toggleStream);
        const rightGroup = header.lastElementChild;
        if (rightGroup) {
            rightGroup.appendChild(hdrBtn);
        }
    }

    const collapseBtn = document.getElementById('sim-toggle-collapse');
    const bodyEl = document.getElementById('sim-deck-body');
    if (collapseBtn && bodyEl) {
        collapseBtn.addEventListener('click', () => {
            const isHidden = bodyEl.classList.toggle('hidden');
            collapseBtn.textContent = isHidden ? 'Test Faults' : 'Hide';
            if (!isHidden) {
                bodyEl.classList.remove('pf-reveal');
                void bodyEl.offsetWidth;
                bodyEl.classList.add('pf-reveal');
            }
            dock.className = isHidden
                ? 'fixed bottom-20 right-3 lg:bottom-4 lg:right-4 z-50 w-auto rounded-xl border border-borderSubtle bg-surface px-3.5 py-2 font-sans'
                : 'fixed bottom-20 right-3 lg:bottom-4 lg:right-4 z-50 w-[calc(100vw-1.5rem)] sm:w-80 rounded-xl border border-borderSubtle bg-surface p-3.5 font-sans';
        });
    }

    const sseUrlInput = document.getElementById('sim-sse-url');
    const sseConnectBtn = document.getElementById('sim-sse-connect');
    if (sseUrlInput) {
        sseUrlInput.value = store.condenseStreamUrl || '/api/stream';
    }
    if (sseConnectBtn && sseUrlInput) {
        sseConnectBtn.addEventListener('click', () => {
            store.condenseStreamUrl = sseUrlInput.value.trim() || '/api/stream';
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
    window.addEventListener('offline', () => {
        showConnectionErrorBar('No internet connection', 'Reconnect to resume live telemetry.');
    });
    window.addEventListener('online', () => {
        hideConnectionErrorBar();
        if (!store.streamPaused) connectCondenseSse(store.condenseStreamUrl);
    });
    ensureBackendAwake().then((ok) => {
        if (ok && !store.streamPaused) {
            connectCondenseSse(store.condenseStreamUrl);
        }
    });
    if (!store.streamPaused) {
        connectCondenseSse(store.condenseStreamUrl);
    }
    evaluateAndRender();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
} else {
    bootstrap();
}
