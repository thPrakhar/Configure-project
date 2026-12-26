/**
 * PulseFleet Reactive UI Renderer
 * Dynamically adapts telemetry cards, subsystem ribbons, incoming CAN log,
 * and updates all Tailwind-styled DOM hooks across twin, diagnostics, and lifecycle screens.
 */

import { updateRollingTelemetryChart, renderBlackboxReplay, updateRulTrajectoryChart } from './charts.js';
import { buildNominalLifecycle, buildHistoricalInc00, buildDeterministicAdvice } from './rca.js';

const SUBSYSTEM_IDS = ['THERMAL', 'LUBRICATION', 'ELECTRICAL', 'POWERTRAIN'];
const STATUS_RANK = { NOMINAL: 1, WARNING: 2, CRITICAL: 3 };

function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

function unwrapMetrics(input) {
    if (!input || typeof input !== 'object') return {};
    if (input.metrics && typeof input.metrics === 'object') return input.metrics;
    return input;
}

function getStatusPillClasses(tone) {
    if (tone === 'CRITICAL') {
        return 'bg-critical-bg text-critical border border-red-200';
    }
    if (tone === 'WARNING') {
        return 'bg-warning-bg text-warning border border-amber-200';
    }
    return 'bg-nominal-bg text-nominal border border-emerald-200';
}

function getStatusDotColor(tone) {
    if (tone === 'CRITICAL') return 'bg-red-600';
    if (tone === 'WARNING') return 'bg-amber-500';
    return 'bg-emerald-500';
}

function formatMetricValue(key, value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
    if (key === 'engineRpm') return Math.round(value).toLocaleString();
    if (key === 'engineLoad') return Math.round(value).toString();
    return value.toFixed(1);
}

function getCardBorderClass(status) {
    if (status === 'CRITICAL') return 'border-red-200 ring-1 ring-red-100';
    if (status === 'WARNING') return 'border-amber-200 ring-1 ring-amber-100';
    return 'border-slate-200/70';
}

function getValueColorClass(status) {
    if (status === 'CRITICAL') return 'text-critical';
    if (status === 'WARNING') return 'text-warning';
    return 'text-textPrimary';
}

function formatTimeHMS(ms) {
    const d = new Date(ms || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

/**
 * Dynamically mounts or updates metric cards inside #telemetry-grid
 * by inspecting the normalized metrics payload at runtime.
 */
export function renderDynamicTelemetryGrid(inputMetrics, rcaResult = null) {
    const grid = document.getElementById('telemetry-grid');
    if (!grid) return;

    const metrics = unwrapMetrics(inputMetrics);
    const activeKeys = new Set(Object.keys(metrics));

    if (activeKeys.size === 0) {
        grid.innerHTML = `
            <div class="col-span-full flex items-center gap-3 rounded-lg border border-dashed border-borderSubtle bg-canvas px-4 py-3 text-left">
                <svg class="h-4 w-4 shrink-0 text-textSecondary" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <span class="font-mono tabular-nums text-[11px] font-semibold uppercase tracking-wide text-textSecondary">NO TELEMETRY READING</span>
                    <span class="text-xs text-textSecondary">Waiting for live data feed or local simulation.</span>
                </div>
            </div>
        `;
        return;
    }

    // Clear empty-state placeholder if transitioning from 0 sensors to live sensors
    if (grid.children.length === 1 && !grid.children[0].dataset.metricKey) {
        grid.innerHTML = '';
    }

    Array.from(grid.children).forEach((child) => {
        const key = child.dataset.metricKey;
        if (key && !activeKeys.has(key)) {
            child.remove();
        }
    });

    for (const [key, metric] of Object.entries(metrics)) {
        if (!metric || typeof metric.value !== 'number') continue;

        const effectiveStatus = (rcaResult?.sensorFault && key === 'coolantTemp')
            ? 'WARNING'
            : (metric.status || 'NOMINAL');

        const cardId = `metric-card-${key}`;
        let card = document.getElementById(cardId);

        if (!card) {
            card = document.createElement('div');
            card.id = cardId;
            card.dataset.metricKey = key;
            card.className = `bg-surface rounded-lg border ${getCardBorderClass(effectiveStatus)} p-4 flex flex-col justify-between`;
            card.innerHTML = `
                <div class="flex items-center justify-between gap-2">
                    <span data-role="label" class="text-xs font-medium text-textSecondary truncate"></span>
                    <span data-role="subsystem" class="rounded bg-blue-50 px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-accent shrink-0"></span>
                </div>
                <div class="mt-3 flex items-baseline gap-1.5">
                    <span data-role="value" class="text-3xl font-bold font-mono tabular-nums tracking-tight"></span>
                    <span data-role="unit" class="text-sm font-mono tabular-nums text-textSecondary"></span>
                </div>
                <div class="mt-3 flex items-center justify-between gap-2 text-xs">
                    <span data-role="status-line" class="font-mono tabular-nums font-medium"></span>
                    <span data-role="raw-key" class="font-mono tabular-nums text-[10px] text-textSecondary"></span>
                </div>
            `;
            grid.appendChild(card);
        }

        card.className = `bg-surface rounded-lg border ${getCardBorderClass(effectiveStatus)} p-4 flex flex-col justify-between`;

        const labelEl = card.querySelector('[data-role="label"]');
        const subEl = card.querySelector('[data-role="subsystem"]');
        const valEl = card.querySelector('[data-role="value"]');
        const unitEl = card.querySelector('[data-role="unit"]');
        const statusEl = card.querySelector('[data-role="status-line"]');
        const rawKeyEl = card.querySelector('[data-role="raw-key"]');

        if (labelEl) labelEl.textContent = metric.label || key;
        if (subEl) subEl.textContent = metric.subsystem || 'GENERAL';
        if (valEl) {
            valEl.textContent = formatMetricValue(key, metric.value);
            valEl.className = `text-3xl font-bold font-mono tabular-nums tracking-tight ${getValueColorClass(effectiveStatus)}`;
        }
        if (unitEl) unitEl.textContent = metric.unit || '';

        if (statusEl) {
            const nom = Array.isArray(metric.nominal) ? `${metric.nominal[0]}–${metric.nominal[1]}${metric.unit || ''}` : 'Nominal';
            if (rcaResult?.sensorFault && key === 'coolantTemp') {
                statusEl.textContent = '⚠ Harness spike isolated';
                statusEl.className = 'font-mono tabular-nums font-medium text-warning';
            } else if (effectiveStatus === 'CRITICAL') {
                statusEl.textContent = `▲ Critical · Band ${nom}`;
                statusEl.className = 'font-mono tabular-nums font-medium text-critical';
            } else if (effectiveStatus === 'WARNING') {
                statusEl.textContent = `▲ Warning · Band ${nom}`;
                statusEl.className = 'font-mono tabular-nums font-medium text-warning';
            } else {
                statusEl.textContent = `✓ Nominal (${nom})`;
                statusEl.className = 'font-mono tabular-nums font-medium text-nominal';
            }
        }

        if (rawKeyEl) {
            rawKeyEl.textContent = metric.rawKey ? `src:${metric.rawKey}` : '';
        }
    }
}

/**
 * Updates the 4 subsystem status pills and subtexts dynamically based on which
 * sensors are present in the incoming normalized payload.
 */
export function updateSubsystemRibbon(inputMetrics, rcaResult = null) {
    const metrics = unwrapMetrics(inputMetrics);

    const grouped = {
        THERMAL: [],
        LUBRICATION: [],
        ELECTRICAL: [],
        POWERTRAIN: []
    };

    for (const [key, metric] of Object.entries(metrics)) {
        if (!metric || typeof metric.value !== 'number') continue;
        const sub = metric.subsystem;
        if (sub && grouped[sub]) {
            const effectiveStatus = (rcaResult?.sensorFault && key === 'coolantTemp')
                ? 'WARNING'
                : (metric.status || 'NOMINAL');
            grouped[sub].push({ key, ...metric, effectiveStatus });
        }
    }

    for (const sub of SUBSYSTEM_IDS) {
        const lower = sub.toLowerCase();
        const pillEl = document.getElementById(`subsystem-pill-${lower}`);
        const subtextEl = document.getElementById(`subsystem-subtext-${lower}`);
        const list = grouped[sub];

        const carNodeMap = { THERMAL: 'car-node-thermal', LUBRICATION: 'car-node-lube', ELECTRICAL: 'car-node-elec', POWERTRAIN: 'car-node-pwr' };
        const carNode = document.getElementById(carNodeMap[sub]);

        if (!list || list.length === 0) {
            if (carNode) carNode.setAttribute('fill', '#94A3B8');
            if (pillEl) {
                pillEl.className = 'inline-flex items-center gap-1 rounded-full bg-slate-100 text-slate-600 border border-slate-200 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide';
                pillEl.textContent = 'NOT ACTIVE';
            }
            if (subtextEl) {
                subtextEl.textContent = 'No reading';
            }
            continue;
        }

        let worst = 'NOMINAL';
        for (const item of list) {
            if ((STATUS_RANK[item.effectiveStatus] || 1) > (STATUS_RANK[worst] || 1)) {
                worst = item.effectiveStatus;
            }
        }

        if (carNode) {
            const nodeFill = worst === 'CRITICAL' ? '#DC2626' : (worst === 'WARNING' ? '#D97706' : '#059669');
            carNode.setAttribute('fill', nodeFill);
        }

        if (pillEl) {
            pillEl.className = `inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${getStatusPillClasses(worst)}`;
            if (sub === 'THERMAL' && rcaResult?.sensorFault) {
                pillEl.textContent = 'SENSOR FAULT';
            } else {
                pillEl.textContent = worst === 'NOMINAL' ? '● NOMINAL' : worst;
            }
        }

        if (subtextEl) {
            if (sub === 'THERMAL') {
                const coolant = metrics.coolantTemp?.value;
                const radDt = metrics.radiatorDelta?.value;
                if (rcaResult?.sensorFault) {
                    subtextEl.textContent = 'Signal spike isolated — mechanical temp nominal';
                } else if (worst === 'CRITICAL') {
                    subtextEl.textContent = typeof radDt === 'number'
                        ? `Coolant overheating (${radDt.toFixed(1)}°C radiator ΔT)`
                        : 'Coolant temperature above critical threshold';
                } else if (worst === 'WARNING') {
                    subtextEl.textContent = 'Coolant running hotter than normal';
                } else {
                    subtextEl.textContent = typeof coolant === 'number'
                        ? `Operating within nominal band (${coolant.toFixed(1)}°C)`
                        : 'Thermal telemetry nominal';
                }
            } else if (sub === 'LUBRICATION') {
                const psi = metrics.oilPressure?.value;
                subtextEl.textContent = worst === 'NOMINAL'
                    ? `Pressure envelope verified (${typeof psi === 'number' ? psi.toFixed(1) + ' PSI' : 'Nominal'})`
                    : `Oil loop attention required (${typeof psi === 'number' ? psi.toFixed(1) + ' PSI' : 'Out of band'})`;
            } else if (sub === 'ELECTRICAL') {
                const v = metrics.batteryVoltage?.value;
                subtextEl.textContent = worst === 'NOMINAL'
                    ? `${typeof v === 'number' ? v.toFixed(1) + 'V' : '13.8V'} Alternator regulated`
                    : `Charging bus deviation (${typeof v === 'number' ? v.toFixed(1) + 'V' : 'Alert'})`;
            } else if (sub === 'POWERTRAIN') {
                const rpm = metrics.engineRpm?.value;
                const spd = metrics.speed?.value;
                subtextEl.textContent = worst === 'NOMINAL'
                    ? `${typeof rpm === 'number' ? Math.round(rpm).toLocaleString() + ' RPM' : 'RPM'} & Load covariance normal`
                    : `Powertrain limit alert (${typeof spd === 'number' ? spd.toFixed(1) + ' mph' : 'Check load'})`;
            }
        }
    }

    const thermalRcaLink = document.getElementById('thermal-rca-link');
    if (thermalRcaLink) {
        thermalRcaLink.classList.toggle('hidden', grouped.THERMAL.length === 0);
    }

    const coolant = metrics.coolantTemp?.value;
    const deltaEl = document.getElementById('thermal-card-delta');
    if (deltaEl) {
        if (typeof coolant === 'number') {
            const delta = coolant - 88.0;
            deltaEl.textContent = `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}°C`;
            deltaEl.className = `font-mono tabular-nums font-semibold ${
                rcaResult?.sensorFault ? 'text-warning' : (Math.abs(delta) > 8 ? 'text-critical' : 'text-nominal')
            }`;
        } else {
            deltaEl.textContent = '--';
            deltaEl.className = 'font-mono tabular-nums font-semibold text-textSecondary';
        }
    }

    setText('lube-card-psi', typeof metrics.oilPressure?.value === 'number' ? `${metrics.oilPressure.value.toFixed(1)} PSI` : '--');
    if (typeof metrics.batteryVoltage?.value === 'number') {
        setText('elec-card-sub', `Output: Stable ${metrics.batteryVoltage.value.toFixed(1)}V`);
        setText('elec-card-volts', `${metrics.batteryVoltage.value.toFixed(1)} V`);
    } else {
        setText('elec-card-sub', 'Bus Voltage');
        setText('elec-card-volts', '--');
    }

    if (typeof metrics.engineLoad?.value === 'number') {
        setText('pwr-card-torque', `Torque: ${Math.round(metrics.engineLoad.value * 16.8).toLocaleString()} Nm`);
    } else {
        setText('pwr-card-torque', 'Torque: --');
    }
    setText('pwr-card-rpm', typeof metrics.engineRpm?.value === 'number' ? `${Math.round(metrics.engineRpm.value).toLocaleString()} RPM` : '--');
}

// Track last rendered log seq to avoid full rebuilds on every tick
let _lastLogSeq = -1;
let _lastLogFilter = null;

function buildCanLogEntryHtml(entry, categoriesToShow, filter) {
    const grouped = { THERMAL: [], LUBRICATION: [], ELECTRICAL: [], POWERTRAIN: [] };
    for (const [key, metric] of Object.entries(entry.metrics || {})) {
        if (metric && grouped[metric.subsystem]) {
            grouped[metric.subsystem].push({ key, ...metric });
        }
    }

    const catBlocks = categoriesToShow.map((cat) => {
        const list = grouped[cat] || [];
        if (list.length === 0) {
            return `<div class="rounded border border-borderSubtle bg-surface px-2.5 py-1.5">
                <div class="font-mono tabular-nums text-[10px] font-semibold text-textSecondary">${cat}</div>
                <div class="font-mono tabular-nums text-[10px] text-slate-600">No sensors in frame</div>
            </div>`;
        }
        const lines = list.map((item) => {
            const statusColor = item.status === 'CRITICAL' ? 'text-critical'
                : (item.status === 'WARNING' ? 'text-warning' : 'text-nominal');
            return `<div class="flex items-center justify-between gap-2 font-mono tabular-nums text-[11px]">
                <span class="text-textSecondary truncate" title="Canonical: ${item.key}">${item.rawKey || item.key}</span>
                <span class="font-semibold ${statusColor} shrink-0">${formatMetricValue(item.key, item.value)} ${item.unit}</span>
            </div>`;
        }).join('');
        return `<div class="rounded border border-borderSubtle bg-surface px-2.5 py-1.5 space-y-0.5">
            <div class="font-mono tabular-nums text-[10px] font-semibold uppercase tracking-wide text-accent">${cat}</div>
            ${lines}
        </div>`;
    }).join('');

    const gridCols = filter === 'ALL' ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4' : 'grid-cols-1';
    return `<div class="rounded-lg border border-borderSubtle bg-canvas p-3 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-[11px]">
            <div class="flex items-center gap-2">
                <span class="rounded bg-surface border border-borderSubtle px-1.5 py-0.5 font-semibold text-textPrimary">#${String(entry.seq).padStart(4, '0')}</span>
                <span class="text-textSecondary">${formatTimeHMS(entry.timestamp)}</span>
                <span class="rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[10px] font-semibold text-accent">${entry.mode}</span>
            </div>
            <span class="text-[10px] text-textSecondary">${Object.keys(entry.metrics || {}).length} sensors parsed</span>
        </div>
        <div class="grid ${gridCols} gap-2">${catBlocks}</div>
    </div>`;
}

function renderCanLog(store, handlers = {}) {
    const logBody = document.getElementById('can-log-body');
    if (!logBody) return;

    const filter = store.logCategoryFilter || 'ALL';
    const entries = store.canLog || [];
    setText('can-log-count', `${entries.length} Frames`);

    document.querySelectorAll('[data-log-filter]').forEach((btn) => {
        const isActive = btn.dataset.logFilter === filter;
        btn.className = isActive
            ? 'rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 font-mono tabular-nums text-[11px] font-semibold text-accent'
            : 'rounded-md border border-borderSubtle bg-canvas px-2.5 py-1 font-mono tabular-nums text-[11px] text-textSecondary hover:text-textPrimary';
        if (!btn.dataset.bound && typeof handlers.onChangeLogFilter === 'function') {
            btn.dataset.bound = 'true';
            btn.addEventListener('click', () => handlers.onChangeLogFilter(btn.dataset.logFilter));
        }
    });

    const clearBtn = document.getElementById('btn-clear-can-log');
    if (clearBtn && !clearBtn.dataset.bound && typeof handlers.onClearCanLog === 'function') {
        clearBtn.dataset.bound = 'true';
        clearBtn.addEventListener('click', handlers.onClearCanLog);
    }

    if (entries.length === 0) {
        _lastLogSeq = -1;
        _lastLogFilter = null;
        logBody.innerHTML = `<div class="rounded-lg border border-borderSubtle bg-canvas p-4 text-center font-mono tabular-nums text-xs text-textSecondary">Waiting for incoming CAN packets...</div>`;
        return;
    }

    const categoriesToShow = filter === 'ALL' ? SUBSYSTEM_IDS : [filter];
    const latestSeq = entries[0]?.seq ?? -1;
    const filterChanged = filter !== _lastLogFilter;

    // Full rebuild only when filter changed or log was cleared
    if (filterChanged) {
        _lastLogFilter = filter;
        _lastLogSeq = -1;
        const prevScrollTop = logBody.scrollTop;
        logBody.innerHTML = entries.map((e) => buildCanLogEntryHtml(e, categoriesToShow, filter)).join('');
        if (prevScrollTop > 10) logBody.scrollTop = prevScrollTop;
        _lastLogSeq = latestSeq;
        return;
    }

    // Incremental prepend: only add new entries at the top (canLog is unshift-ordered)
    if (latestSeq !== _lastLogSeq) {
        const newEntries = entries.filter((e) => e.seq > _lastLogSeq);
        if (newEntries.length > 0) {
            const fragment = document.createDocumentFragment();
            newEntries.forEach((e) => {
                const wrapper = document.createElement('div');
                wrapper.innerHTML = buildCanLogEntryHtml(e, categoriesToShow, filter);
                fragment.appendChild(wrapper.firstElementChild);
            });
            logBody.insertBefore(fragment, logBody.firstChild);
            // Trim excess DOM nodes to match LOG_CAPACITY (40)
            while (logBody.children.length > 40) {
                logBody.removeChild(logBody.lastChild);
            }
        }
        _lastLogSeq = latestSeq;
    }
}

function initCollapsibleSidebar() {
    const aside = document.querySelector('aside');
    const header = document.querySelector('header');
    if (!aside || !header || document.getElementById('btn-toggle-sidebar')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-toggle-sidebar';
    btn.type = 'button';
    btn.title = 'Toggle Navigation Menu';
    btn.className = 'hidden lg:inline-flex items-center justify-center rounded-lg border border-borderSubtle bg-canvas p-2 text-textSecondary hover:text-textPrimary hover:bg-slate-100 transition mr-2 shrink-0';
    btn.innerHTML = `<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16"/></svg>`;

    const leftGroup = header.firstElementChild;
    if (leftGroup) {
        leftGroup.insertBefore(btn, leftGroup.firstChild);
    }

    const applyState = (collapsed) => {
        if (collapsed) {
            aside.classList.remove('lg:flex');
            aside.classList.add('lg:hidden');
        } else {
            aside.classList.remove('lg:hidden');
            aside.classList.add('lg:flex');
        }
    };

    try {
        applyState(localStorage.getItem('pf_sidebar_collapsed') === '1');
    } catch {
        // ignore storage errors
    }

    btn.addEventListener('click', () => {
        const nextCollapsed = !aside.classList.contains('lg:hidden');
        applyState(nextCollapsed);
        try {
            localStorage.setItem('pf_sidebar_collapsed', nextCollapsed ? '1' : '0');
        } catch {
            // ignore
        }
    });
}

function initPageTabs() {
    const tabBtns = document.querySelectorAll('[data-pf-tab]');
    if (!tabBtns.length) return;
    tabBtns.forEach((btn) => {
        if (btn.dataset.bound) return;
        btn.dataset.bound = 'true';
        btn.addEventListener('click', () => {
            const group = btn.dataset.pfGroup || 'default';
            const targetId = btn.dataset.pfTab;
            document.querySelectorAll(`[data-pf-tab][data-pf-group="${group}"]`).forEach((b) => {
                const active = b.dataset.pfTab === targetId;
                b.className = active
                    ? 'rounded-full bg-accent px-4 py-2 text-xs font-semibold text-white shadow-sm transition cursor-pointer'
                    : 'rounded-full border border-slate-200/80 bg-white px-4 py-2 text-xs font-medium text-textSecondary hover:text-textPrimary transition cursor-pointer';
            });
            document.querySelectorAll(`[data-pf-panel][data-pf-group="${group}"]`).forEach((p) => {
                const isTarget = p.dataset.pfPanel === targetId;
                p.classList.toggle('hidden', !isTarget);
                if (isTarget) {
                    p.classList.remove('pf-reveal');
                    void p.offsetWidth;
                    p.classList.add('pf-reveal');
                }
            });
            window.dispatchEvent(new Event('resize'));
        });
    });
}

function syncChartsTheme(isDark) {
    if (!window.Chart || !window.Chart.instances) return;
    const gridColor = isDark ? 'rgba(148, 163, 184, 0.16)' : '#E2E8F0';
    const xGridColor = isDark ? 'rgba(148, 163, 184, 0.10)' : '#F1F5F9';
    const tickColor = isDark ? '#94A3B8' : '#64748B';
    Object.values(window.Chart.instances).forEach((chart) => {
        if (!chart || !chart.options || !chart.options.scales) return;
        const { scales } = chart.options;
        if (scales.x) {
            if (scales.x.grid) scales.x.grid.color = xGridColor;
            if (scales.x.ticks) scales.x.ticks.color = tickColor;
        }
        if (scales.y) {
            if (scales.y.grid) scales.y.grid.color = gridColor;
            if (scales.y.ticks) scales.y.ticks.color = tickColor;
        }
        if (scales.y1 && scales.y1.ticks) {
            scales.y1.ticks.color = isDark ? '#67E8F9' : '#0891B2';
        }
        chart.update('none');
    });
}

function initThemeToggle() {
    const header = document.querySelector('header');
    if (!header || document.getElementById('btn-toggle-theme')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-toggle-theme';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Toggle dark mode');
    btn.title = 'Toggle dark mode';
    btn.className = 'inline-flex items-center justify-center h-8 w-8 rounded-lg border border-borderSubtle bg-canvas text-textSecondary hover:text-textPrimary hover:bg-slate-100 transition shrink-0';

    const updateIcon = (isDark) => {
        btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
        btn.title = isDark ? 'Switch to light mode' : 'Switch to dark mode';
        btn.innerHTML = isDark
            ? `<svg class="h-4 w-4 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1m0 16v1m8.66-9h-1M4.34 12h-1m15.07-6.07l-.7.7M6.34 17.66l-.7.7m12.73 0l-.7-.7M6.34 6.34l-.7-.7M12 7a5 5 0 100 10 5 5 0 000-10z"/></svg>`
            : `<svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9"><path stroke-linecap="round" stroke-linejoin="round" d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z"/></svg>`;
    };

    let initialDark = document.documentElement.classList.contains('dark');
    try {
        if (localStorage.getItem('pf_theme') === 'dark') {
            initialDark = true;
            document.documentElement.classList.add('dark');
        }
    } catch {
        // ignore storage errors
    }
    updateIcon(initialDark);

    btn.addEventListener('click', () => {
        const nextDark = !document.documentElement.classList.contains('dark');
        document.documentElement.classList.toggle('dark', nextDark);
        try {
            localStorage.setItem('pf_theme', nextDark ? 'dark' : 'light');
        } catch {
            // ignore storage errors
        }
        updateIcon(nextDark);
        syncChartsTheme(nextDark);
    });

    const rightGroup = header.children[1] || header.lastElementChild;
    if (rightGroup) {
        rightGroup.appendChild(btn);
    }
}

function renderHeaderAndSidebar(store, health) {
    initCollapsibleSidebar();
    initThemeToggle();
    initPageTabs();
    const v = store.activeVehicle;
    const hasReadings = Object.keys(store.latestMetrics || {}).length > 0;
    setText('sidebar-latency', hasReadings ? `${v.latencyMs}ms` : '--');
    setText('hdr-vehicle-id', v.id);
    setText('hdr-vehicle-model', v.model);
    setText('hdr-vehicle-engine', v.engineShort);
    setText('hdr-ingest-hz', hasReadings ? `${v.ingestHz} Hz` : '0 Hz');
    setText('rca-vehicle-id', v.id);
    setText('rca-vehicle-engine', v.engine);

    const streamDot = document.getElementById('sidebar-stream-dot');
    const streamLabel = document.getElementById('sidebar-stream-label');
    if (streamDot && streamLabel) {
        const isIdle = !hasReadings || (store.streamSource === 'SIMULATOR' && store.streamPaused);
        streamDot.className = isIdle
            ? 'h-1.5 w-1.5 rounded-full bg-slate-400'
            : 'h-1.5 w-1.5 rounded-full bg-emerald-500';
        streamLabel.textContent = isIdle ? 'STREAM: IDLE' : 'STREAM: ACTIVE';
    }

    const healthPill = document.getElementById('hdr-health-pill');
    if (healthPill) {
        if (!hasReadings) {
            healthPill.className = 'inline-flex items-center gap-1.5 rounded-md border border-borderSubtle bg-canvas px-3 py-1 text-xs font-medium font-mono tabular-nums text-textSecondary';
            healthPill.innerHTML = '<span class="h-2 w-2 rounded-full bg-slate-400"></span>No Reading · Idle';
        } else {
            const pillClasses = getStatusPillClasses(health.healthTone);
            const dotClass = getStatusDotColor(health.healthTone);
            healthPill.className = `inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium font-mono tabular-nums ${pillClasses}`;
            healthPill.innerHTML = `<span class="h-2 w-2 rounded-full ${dotClass}"></span>Health: ${health.healthScore}/100 · ${health.healthLabel}`;
        }
    }
}

function renderTwinScreen(store, plausibility, health, rcaResult, handlers = {}) {
    if (!document.getElementById('telemetry-grid')) return;

    const m = store.latestMetrics || {};
    const hasReadings = Object.keys(m).length > 0;
    updateSubsystemRibbon(m, rcaResult);
    renderDynamicTelemetryGrid(m, rcaResult);

    if (!hasReadings) {
        const plausBadge = document.getElementById('plausibility-badge');
        if (plausBadge) {
            plausBadge.className = 'inline-flex items-center gap-1.5 rounded-md border border-borderSubtle bg-canvas px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-textSecondary';
            plausBadge.textContent = 'NO READING';
        }
        setText('plaus-rise-rate', '--');
        setText('plausibility-desc-1', 'No active coolant telemetry.');
        setText('plaus-oil-lag', '--');
        setText('plausibility-desc-2', 'No active lubrication telemetry.');
        const plausResultBox = document.getElementById('plaus-result-box');
        const plausResultBadge = document.getElementById('plaus-result-badge');
        const plausResultDesc = document.getElementById('plausibility-result');
        if (plausResultBox && plausResultBadge && plausResultDesc) {
            plausResultBox.className = 'rounded-lg border border-borderSubtle bg-canvas p-3';
            plausResultBadge.className = 'text-[11px] font-bold tracking-wide text-textSecondary';
            plausResultDesc.className = 'mt-1 text-xs text-textSecondary';
            plausResultBadge.textContent = 'Awaiting stream';
            plausResultDesc.textContent = 'Start Live Stream or run a local simulation to verify sensors.';
        }
        const marker = document.getElementById('range-live-marker');
        const markerPill = document.getElementById('envelope-current-val');
        if (marker) {
            marker.style.left = '46.7%';
            marker.className = 'absolute top-0 bottom-0 w-0.5 bg-slate-300';
        }
        if (markerPill) {
            markerPill.style.left = '46.7%';
            markerPill.textContent = 'Live: --';
            markerPill.className = 'absolute -bottom-7 -translate-x-1/2 rounded bg-slate-400 px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-white whitespace-nowrap';
        }
        const rangeHeadline = document.getElementById('envelope-delta-text');
        const rangeFooter = document.getElementById('range-status-footer');
        if (rangeHeadline) {
            rangeHeadline.textContent = 'No Reading';
            rangeHeadline.className = 'text-right text-sm font-bold text-textSecondary font-mono tabular-nums';
        }
        if (rangeFooter) {
            rangeFooter.textContent = 'Status: Waiting for telemetry';
            rangeFooter.className = 'font-semibold text-textSecondary';
        }
        updateRollingTelemetryChart([], store.activeVehicle.baselineCoolant);
        const emptyOverlay = document.getElementById('rolling-chart-empty-state');
        if (emptyOverlay) emptyOverlay.classList.remove('hidden');
        setText('chart-legend-coolant', 'Live Coolant Temperature (--)');
        setText('chart-legend-oil', 'Engine Oil Pressure (--)');
        setText('chart-buffer-count', 'Buffer: 0 data points');
        return;
    }

    const coolant = m.coolantTemp?.value ?? 88.0;
    const oilPress = m.oilPressure?.value ?? 38.0;
    const baseline = store.activeVehicle.baselineCoolant;
    const delta = coolant - baseline;

    const plausBadge = document.getElementById('plausibility-badge');
    if (plausBadge) {
        const badgeTone = plausibility.isSensorFault ? 'CRITICAL' : 'NOMINAL';
        plausBadge.className = `inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${getStatusPillClasses(badgeTone)}`;
        plausBadge.textContent = plausibility.badgeText;
    }
    setText('plaus-rise-rate', `${plausibility.riseRate10s >= 0 ? '+' : ''}${plausibility.riseRate10s.toFixed(1)}°C / ${plausibility.isSensorFault ? '1s' : '10s'}`);
    setText('plausibility-desc-1', plausibility.riseDesc);
    setText('plaus-oil-lag', `Δt = +${plausibility.oilLagSeconds}s`);
    setText('plausibility-desc-2', plausibility.oilDesc);

    const plausResultBox = document.getElementById('plaus-result-box');
    const plausResultBadge = document.getElementById('plaus-result-badge');
    const plausResultDesc = document.getElementById('plausibility-result');
    if (plausResultBox && plausResultBadge && plausResultDesc) {
        if (plausibility.status === 'VERIFIED_FAULT') {
            plausResultBox.className = 'rounded-lg border border-red-200 bg-critical-bg p-3';
            plausResultBadge.className = 'text-[11px] font-bold uppercase tracking-wide text-critical';
            plausResultDesc.className = 'mt-1 text-xs text-critical';
        } else if (plausibility.status === 'SENSOR_FAULT') {
            plausResultBox.className = 'rounded-lg border border-amber-200 bg-warning-bg p-3';
            plausResultBadge.className = 'text-[11px] font-bold uppercase tracking-wide text-warning';
            plausResultDesc.className = 'mt-1 text-xs text-warning';
        } else {
            plausResultBox.className = 'rounded-lg border border-emerald-200 bg-nominal-bg p-3';
            plausResultBadge.className = 'text-[11px] font-bold uppercase tracking-wide text-nominal';
            plausResultDesc.className = 'mt-1 text-xs text-nominal';
        }
        plausResultBadge.textContent = plausibility.resultBadge;
        plausResultDesc.textContent = plausibility.resultDesc;
    }

    const clampedTemp = Math.max(60, Math.min(120, coolant));
    const pct = ((clampedTemp - 60) / 60) * 100;
    const marker = document.getElementById('range-live-marker');
    const markerPill = document.getElementById('envelope-current-val');
    const markerColor = rcaResult.sensorFault ? 'bg-amber-600' : (coolant > 98 ? 'bg-red-600' : 'bg-emerald-600');
    if (marker) {
        marker.style.left = `${pct.toFixed(1)}%`;
        marker.className = `absolute top-0 bottom-0 w-0.5 ${markerColor} transition-all duration-300`;
    }
    if (markerPill) {
        markerPill.style.left = `${pct.toFixed(1)}%`;
        markerPill.textContent = `Live: ${coolant.toFixed(1)}°C`;
        markerPill.className = `absolute -bottom-7 -translate-x-1/2 rounded ${markerColor} px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-white whitespace-nowrap transition-all duration-300`;
    }

    const rangeHeadline = document.getElementById('envelope-delta-text');
    const rangeFooter = document.getElementById('range-status-footer');
    if (rangeHeadline && rangeFooter) {
        if (rcaResult.sensorFault) {
            rangeHeadline.textContent = `${coolant.toFixed(1)}°C Signal Glitch (Suppressed)`;
            rangeHeadline.className = 'text-right text-sm font-bold text-warning font-mono tabular-nums';
            rangeFooter.textContent = 'Status: Sensor Harness Anomaly Isolated';
            rangeFooter.className = 'font-semibold text-warning';
        } else if (coolant > 98) {
            rangeHeadline.textContent = `+${delta.toFixed(1)}°C Above Normal (Overheating)`;
            rangeHeadline.className = 'text-right text-sm font-bold text-critical font-mono tabular-nums';
            rangeFooter.textContent = 'Status: High Engine Temperature Detected';
            rangeFooter.className = 'font-semibold text-critical';
        } else {
            const eta = rcaResult?.features?.coolantTemp?.timeToCriticalSec;
            rangeHeadline.textContent = `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}°C Within Normal Band`;
            rangeHeadline.className = 'text-right text-sm font-bold text-nominal font-mono tabular-nums';
            rangeFooter.textContent = eta
                ? `Predictive ETA: ~${eta}s to 105°C threshold`
                : 'Status: Thermal Envelope Nominal';
            rangeFooter.className = eta ? 'font-semibold text-warning font-mono tabular-nums' : 'font-semibold text-nominal';
        }
    }

    updateRollingTelemetryChart(store.rollingHistory, baseline);
    const emptyOverlay = document.getElementById('rolling-chart-empty-state');
    if (emptyOverlay) emptyOverlay.classList.toggle('hidden', store.rollingHistory.length > 0);
    setText('chart-legend-coolant', `Live Coolant Temperature (${coolant.toFixed(1)}°C)`);
    setText('chart-legend-oil', `Engine Oil Pressure (${oilPress.toFixed(1)} PSI)`);
    setText('chart-buffer-count', `Buffer: ${store.rollingHistory.length} data points`);
}

function renderCopilotPanel(store, rcaResult, displayedIncident, handlers = {}) {
    if (!document.getElementById('ai-copilot-card')) return;

    const hasTelemetry = store.rollingHistory.length > 0;
    const advice = (!hasTelemetry && !displayedIncident)
        ? {
            sourceMode: 'IDLE',
            sourceLabel: 'Awaiting Telemetry',
            headline: 'Awaiting Live Telemetry Stream',
            etaText: 'Start Live Stream or run a local simulation to begin diagnostics.',
            confidenceLabel: 'Idle',
            immediateDriverAction: 'No vehicle telemetry received yet.',
            possibleReasons: ['No vehicle telemetry data has arrived in this session.'],
            mechanicFixSteps: ['Start backend/gateway.py and click Go in the CAN Generator dock, or click Start Generator.'],
            partsAndTools: ['—'],
            sanitizedPayload: { status: 'awaiting_telemetry' }
        }
        : (store._liveCopilotAdvice || buildDeterministicAdvice(
            { ...store, activeIncident: displayedIncident },
            rcaResult
        ));

    const modeBadge = document.getElementById('copilot-mode-badge');
    if (modeBadge) {
        const isLive = advice.sourceMode === 'LIVE_AI';
        modeBadge.className = isLive
            ? 'rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-accent'
            : 'rounded border border-emerald-200 bg-nominal-bg px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-nominal';
        modeBadge.textContent = advice.sourceLabel;
    }

    setText('copilot-headline', advice.headline);
    setText('copilot-eta', advice.etaText);
    setText('copilot-confidence', advice.confidenceLabel);
    setText('copilot-driver-action', advice.immediateDriverAction);

    const reasonsEl = document.getElementById('copilot-reasons');
    if (reasonsEl) {
        reasonsEl.innerHTML = advice.possibleReasons.map((r) => `<li>${r}</li>`).join('');
    }

    const fixEl = document.getElementById('copilot-fix-steps');
    if (fixEl) {
        fixEl.innerHTML = advice.mechanicFixSteps.map((s) => `<li>${s}</li>`).join('');
    }

    const partsEl = document.getElementById('copilot-parts');
    if (partsEl) {
        partsEl.innerHTML = advice.partsAndTools
            .map((p) => `<span class="rounded border border-borderSubtle bg-surface px-2 py-0.5 font-mono tabular-nums text-[10px] text-textPrimary">${p}</span>`)
            .join('');
    }

    setText('copilot-payload-preview', JSON.stringify(advice.sanitizedPayload, null, 2));

    const endpointInput = document.getElementById('copilot-endpoint-input');
    if (endpointInput && document.activeElement !== endpointInput) {
        endpointInput.value = store.copilotEndpoint || '';
    }

    const toggleBtn = document.getElementById('btn-toggle-ai-config');
    const configPanel = document.getElementById('copilot-config-panel');
    if (toggleBtn && configPanel && !toggleBtn.dataset.bound) {
        toggleBtn.dataset.bound = 'true';
        toggleBtn.addEventListener('click', () => {
            configPanel.classList.toggle('hidden');
        });
    }

    const saveEndpointBtn = document.getElementById('btn-save-ai-endpoint');
    if (saveEndpointBtn && !saveEndpointBtn.dataset.bound && typeof handlers.onSaveCopilotEndpoint === 'function') {
        saveEndpointBtn.dataset.bound = 'true';
        saveEndpointBtn.addEventListener('click', () => {
            const url = endpointInput ? endpointInput.value : '';
            handlers.onSaveCopilotEndpoint(url);
        });
    }

    const analyzeBtn = document.getElementById('btn-ai-diagnose');
    if (analyzeBtn && !analyzeBtn.dataset.bound && typeof handlers.onAnalyzeCopilot === 'function') {
        analyzeBtn.dataset.bound = 'true';
        analyzeBtn.addEventListener('click', () => {
            handlers.onAnalyzeCopilot();
        });
    }
}

function renderDiagnosticsScreen(store, rcaResult, handlers = {}) {
    if (!document.getElementById('blackboxReplayChart')) return;

    const hasTelemetry = store.rollingHistory.length > 0;
    const inspectingHistory = hasTelemetry && store.inspectedHistoryId === 'INC-00';
    const incident = inspectingHistory ? buildHistoricalInc00() : store.activeIncident;
    const m = store.latestMetrics;
    const coolant = m.coolantTemp?.value ?? 88.0;
    const oilPress = m.oilPressure?.value ?? 38.0;
    const rpm = m.engineRpm?.value ?? 1480;
    const radDelta = m.radiatorDelta?.value ?? 14.5;

    const faultPill = document.getElementById('diag-active-fault-pill');
    if (faultPill) {
        if (!hasTelemetry && !store.activeIncident) {
            faultPill.className = 'inline-flex items-center gap-1.5 rounded-full border border-borderSubtle bg-canvas px-2.5 py-0.5 text-[11px] font-semibold text-textSecondary';
            faultPill.textContent = '● AWAITING TELEMETRY';
        } else if (!store.activeIncident || store.activeIncident.severity === 'RESOLVED') {
            faultPill.className = `inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${getStatusPillClasses('NOMINAL')}`;
            faultPill.textContent = '● 0 ACTIVE CRITICAL FAULTS';
        } else if (store.activeIncident.severity === 'WARNING') {
            faultPill.className = `inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${getStatusPillClasses('WARNING')}`;
            faultPill.textContent = `● 1 ACTIVE ALERT (${store.activeIncident.id})`;
        } else {
            faultPill.className = `inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${getStatusPillClasses('CRITICAL')}`;
            faultPill.textContent = '● 1 ACTIVE CRITICAL FAULT';
        }
    }

    setText('diag-event-count', !hasTelemetry && !store.activeIncident ? '0 Events' : (store.activeIncident ? '2 Events' : '1 Event'));

    const activeCard = document.getElementById('diag-active-incident-card');
    if (activeCard) {
        const activeInc = store.activeIncident;
        if (activeInc) {
            const pillTone = activeInc.severity === 'CRITICAL' ? 'CRITICAL' : (activeInc.severity === 'WARNING' ? 'WARNING' : 'NOMINAL');
            activeCard.className = `rounded-lg border ${!inspectingHistory ? 'border-blue-300 ring-1 ring-blue-100' : 'border-borderSubtle'} bg-surface p-3 space-y-2 cursor-pointer`;
            activeCard.innerHTML = `
                <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-textPrimary">${activeInc.shortLabel}</span>
                    <span class="rounded px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold ${getStatusPillClasses(pillTone)}">${activeInc.severity}</span>
                </div>
                <p class="font-mono tabular-nums text-[10px] text-textSecondary">Timestamp: ${activeInc.timestamp}</p>
                <div class="rounded border border-red-200 bg-critical-bg px-2.5 py-1.5 flex items-center justify-between text-[11px] ${activeInc.severity === 'CRITICAL' ? '' : 'hidden'}">
                    <span class="text-critical font-medium">Safe Window:</span>
                    <span class="font-mono tabular-nums font-bold text-critical">${activeInc.safeWindowLabel}</span>
                </div>
                <div class="flex items-center justify-between text-[11px]">
                    <span class="text-textSecondary">2.0L Turbo Cooling Loop</span>
                    <span class="font-semibold text-accent">${!inspectingHistory ? 'Inspecting ●' : 'Active Inspect →'}</span>
                </div>
            `;
        } else if (!hasTelemetry) {
            activeCard.className = 'rounded-lg border border-borderSubtle bg-canvas p-3 space-y-1.5';
            activeCard.innerHTML = `
                <div class="flex items-center justify-between">
                    <span class="text-xs font-semibold text-textSecondary">No Telemetry Stream</span>
                    <span class="rounded border border-borderSubtle bg-surface px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-textSecondary">● IDLE</span>
                </div>
                <p class="text-[11px] text-textSecondary">Start backend/gateway.py or click Start Generator to begin streaming.</p>
            `;
        } else {
            activeCard.className = `rounded-lg border ${!inspectingHistory ? 'border-blue-300' : 'border-borderSubtle'} bg-canvas p-3 space-y-1.5 cursor-pointer`;
            activeCard.innerHTML = `
                <div class="flex items-center justify-between">
                    <span class="text-xs font-semibold text-textPrimary">Live Telemetry Stream</span>
                    <span class="rounded px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold ${getStatusPillClasses('NOMINAL')}">● NOMINAL</span>
                </div>
                <p class="text-[11px] text-textSecondary">Trigger a scenario from the CAN Generator or freeze a manual snapshot below.</p>
            `;
        }
        if (!activeCard.dataset.bound && typeof handlers.onSelectIncident === 'function') {
            activeCard.dataset.bound = 'true';
            activeCard.addEventListener('click', () => handlers.onSelectIncident(null));
        }
    }

    const histCard = document.getElementById('diag-history-inc00');
    if (histCard) {
        histCard.className = `${hasTelemetry || store.activeIncident ? '' : 'hidden '}w-full text-left rounded-lg border ${inspectingHistory ? 'border-blue-300 ring-1 ring-blue-100 bg-surface' : 'border-borderSubtle bg-canvas'} p-3 hover:border-blue-200 transition`;
        if (!histCard.dataset.bound && typeof handlers.onSelectIncident === 'function') {
            histCard.dataset.bound = 'true';
            histCard.addEventListener('click', () => handlers.onSelectIncident('INC-00'));
        }
    }

    const subCoolant = document.getElementById('diag-sub-coolant');
    if (subCoolant) {
        if (!hasTelemetry) {
            subCoolant.textContent = '● — (Awaiting data)';
            subCoolant.className = 'font-mono tabular-nums font-semibold text-textSecondary';
        } else if (rcaResult.sensorFault) {
            subCoolant.textContent = '● Sensor Glitch (SPN 110)';
            subCoolant.className = 'font-mono tabular-nums font-semibold text-warning';
        } else if (coolant > 102) {
            subCoolant.textContent = '● Thermal Spike';
            subCoolant.className = 'font-mono tabular-nums font-semibold text-critical';
        } else {
            subCoolant.textContent = `● ${coolant.toFixed(1)}°C (Nominal)`;
            subCoolant.className = 'font-mono tabular-nums font-semibold text-nominal';
        }
    }

    const subOil = document.getElementById('diag-sub-oil');
    if (subOil) {
        if (!hasTelemetry) {
            subOil.textContent = '● — (Awaiting data)';
            subOil.className = 'font-mono tabular-nums font-semibold text-textSecondary';
        } else if (oilPress < 34) {
            subOil.textContent = `● Boundary Low (${oilPress.toFixed(1)} PSI)`;
            subOil.className = 'font-mono tabular-nums font-semibold text-warning';
        } else {
            subOil.textContent = `● ${oilPress.toFixed(1)} PSI (Nominal)`;
            subOil.className = 'font-mono tabular-nums font-semibold text-nominal';
        }
    }

    const boostPsi = m.boostPressure?.value;
    const subTurbo = document.getElementById('diag-sub-turbo');
    if (subTurbo) {
        if (!hasTelemetry || typeof boostPsi !== 'number') {
            subTurbo.textContent = '● — (Awaiting data)';
            subTurbo.className = 'font-mono tabular-nums font-semibold text-textSecondary';
        } else {
            const boostBar = (boostPsi * 0.0689476).toFixed(2);
            const boostStatus = m.boostPressure.status || 'NOMINAL';
            subTurbo.textContent = `● ${boostBar} Bar (${boostPsi.toFixed(1)} PSI)`;
            subTurbo.className = `font-mono tabular-nums font-semibold ${
                boostStatus === 'CRITICAL' ? 'text-critical' : (boostStatus === 'WARNING' ? 'text-warning' : 'text-nominal')
            }`;
        }
    }

    if (incident) {
        setText('diag-dtc-code', incident.dtc.code);
        setText('diag-dtc-badge', incident.dtc.badge);
        setText('diag-dtc-desc', incident.dtc.description);
        setText('rca-incident-title', incident.title);
        const sevBadge = document.getElementById('rca-severity-badge');
        if (sevBadge) {
            const sevTone = incident.severity === 'CRITICAL' ? 'CRITICAL' : (incident.severity === 'WARNING' ? 'WARNING' : 'NOMINAL');
            sevBadge.className = `inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${getStatusPillClasses(sevTone)}`;
            sevBadge.textContent = incident.severityBadge;
        }
        setText('rca-safe-window', incident.safeWindowLabel);
        const trig = incident.triggerTelemetry;
        setText('rca-trigger-telemetry', `${trig.coolantTemp.toFixed(1)}°C at ${Math.round(trig.engineRpm).toLocaleString()} RPM`);
        setText('rca-triangulation-conf', incident.triangulationConfidence);
        setText('rca-confidence', incident.diagnosisConfidence);
    } else if (!hasTelemetry) {
        setText('diag-dtc-code', 'Awaiting stream');
        setText('diag-dtc-badge', 'IDLE');
        setText('diag-dtc-desc', 'No telemetry received yet. Start Live Stream or run a local simulation.');
        setText('rca-incident-title', 'Awaiting Vehicle Telemetry');
        const sevBadge = document.getElementById('rca-severity-badge');
        if (sevBadge) {
            sevBadge.className = 'inline-flex items-center rounded-full border border-borderSubtle bg-canvas px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-textSecondary';
            sevBadge.textContent = 'IDLE: NO STREAM CONNECTED';
        }
        setText('rca-safe-window', '—');
        setText('rca-trigger-telemetry', 'No telemetry yet');
        setText('rca-triangulation-conf', '—');
        setText('rca-confidence', 'Awaiting Data');
    } else {
        setText('diag-dtc-code', 'NO ACTIVE DTC');
        setText('diag-dtc-badge', 'ALL CLEAR');
        setText('diag-dtc-desc', 'J1939 broadcast clean · Zero active fault codes.');
        setText('rca-incident-title', 'Nominal Operating Baseline');
        const sevBadge = document.getElementById('rca-severity-badge');
        if (sevBadge) {
            sevBadge.className = `inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${getStatusPillClasses('NOMINAL')}`;
            sevBadge.textContent = 'NOMINAL: ALL SUBSYSTEMS HEALTHY';
        }
        setText('rca-safe-window', 'Full Cruise Authority');
        setText('rca-trigger-telemetry', `${coolant.toFixed(1)}°C at ${Math.round(rpm).toLocaleString()} RPM`);
        setText('rca-triangulation-conf', '99.4%');
        setText('rca-confidence', 'Nominal Baseline');
    }

    const defaultSteps = !hasTelemetry ? [
        {
            step: 'STEP 01',
            time: '—',
            title: 'Step 1: Awaiting stream',
            detail: 'Start backend/gateway.py and click Go in the CAN Generator dock.',
            meta: 'Status: Disconnected',
            tone: 'neutral'
        },
        {
            step: 'STEP 02',
            time: '—',
            title: 'Step 2: No Sensor Baseline Yet',
            detail: 'Coolant, oil pressure, boost, and RPM readings will populate on first frame.',
            meta: 'Buffer: 0 frames',
            tone: 'neutral'
        },
        {
            step: 'STEP 03',
            time: '—',
            title: 'Step 3: FMEA Standby',
            detail: 'Root-cause ranking activates automatically when live telemetry arrives.',
            meta: 'Status: Idle',
            tone: 'neutral'
        }
    ] : [
        {
            step: 'STEP 01',
            time: 'T-60s',
            title: 'Step 1: Radiator Flow Nominal',
            detail: `Radiator Core ΔT steady at ${radDelta.toFixed(1)}°C under normal highway cruise.`,
            meta: 'Circulation: Unrestricted',
            tone: 'neutral'
        },
        {
            step: 'STEP 02',
            time: 'T-30s',
            title: 'Step 2: Thermal Equilibrium',
            detail: `Coolant jacket holding ${coolant.toFixed(1)}°C at ${Math.round(rpm).toLocaleString()} RPM.`,
            meta: 'Slope: ±0.1°C/10s (Steady)',
            tone: 'neutral'
        },
        {
            step: 'STEP 03',
            time: 'T-0s',
            title: 'Step 3: Lubrication Verified',
            detail: `Oil pressure steady at ${oilPress.toFixed(1)} PSI with zero thermal soak.`,
            meta: 'Status: Continuous Monitoring',
            tone: 'nominal'
        }
    ];

    const steps = incident?.causalTimeline || defaultSteps;
    [1, 2, 3].forEach((idx) => {
        const el = document.getElementById(`timeline-step-${idx}`);
        const data = steps[idx - 1];
        if (!el || !data) return;

        let boxStyle = 'rounded-lg border border-borderSubtle bg-canvas p-3.5';
        let titleStyle = 'text-xs font-bold text-textPrimary';
        let metaStyle = 'mt-2 font-mono tabular-nums text-[10px] text-textSecondary';
        if (data.tone === 'critical') {
            boxStyle = 'rounded-lg border border-red-200 bg-critical-bg p-3.5';
            titleStyle = 'text-xs font-bold text-critical';
            metaStyle = 'mt-2 font-mono tabular-nums text-[10px] font-semibold text-critical';
        } else if (data.tone === 'warning') {
            boxStyle = 'rounded-lg border border-amber-200 bg-warning-bg p-3.5';
            titleStyle = 'text-xs font-bold text-warning';
            metaStyle = 'mt-2 font-mono tabular-nums text-[10px] font-semibold text-warning';
        } else if (data.tone === 'nominal') {
            boxStyle = 'rounded-lg border border-emerald-200 bg-nominal-bg p-3.5';
            titleStyle = 'text-xs font-bold text-nominal';
            metaStyle = 'mt-2 font-mono tabular-nums text-[10px] font-semibold text-nominal';
        }

        el.className = boxStyle;
        el.innerHTML = `
            <div class="flex items-center justify-between gap-2 mb-1.5">
                <span class="rounded bg-surface border border-borderSubtle px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-accent">${data.step}</span>
                <span class="font-mono tabular-nums text-[10px] text-textSecondary">${data.time}</span>
            </div>
            <h3 class="${titleStyle}">${data.title}</h3>
            <p class="mt-1 text-xs text-textSecondary">${data.detail}</p>
            <div class="${metaStyle}">${data.meta}</div>
        `;
    });

    const causesContainer = document.getElementById('rca-causes-list');
    if (causesContainer) {
        const causes = incident?.rankedCauses || [
            !hasTelemetry
                ? {
                    name: 'Awaiting Live Telemetry',
                    probability: 0,
                    badge: 'IDLE',
                    description: 'Start Live Stream or run a local simulation to evaluate fault hypotheses.',
                    ruledOut: false
                }
                : {
                    name: 'No Fault Hypothesis Active',
                    probability: 100,
                    badge: 'NOMINAL',
                    description: 'Trigger "Thermostat Valve Failure" or "Sensor Wiring Short" in the Test Deck to inspect automated FMEA ranking.',
                    ruledOut: false
                }
        ];

        causesContainer.innerHTML = causes.map((cause, index) => {
            const isPrimary = index === 0 && !cause.ruledOut;
            const cardClasses = isPrimary
                ? 'rounded-lg border border-blue-200 bg-blue-50/40 p-3.5'
                : 'rounded-lg border border-borderSubtle bg-canvas p-3.5';
            const barColor = cause.ruledOut ? 'bg-slate-300' : (isPrimary ? 'bg-accent' : 'bg-slate-500');
            const badgeClasses = cause.ruledOut
                ? 'rounded border border-borderSubtle bg-surface px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-textSecondary'
                : (isPrimary
                    ? 'rounded border border-blue-200 bg-blue-100/70 px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-accent'
                    : 'rounded border border-borderSubtle bg-surface px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-textSecondary');

            return `
                <div class="${cardClasses}">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-3 min-w-0 flex-1">
                            <span class="font-mono tabular-nums text-sm font-bold ${isPrimary ? 'text-accent' : 'text-textSecondary'}">${cause.probability}%</span>
                            <span class="text-xs font-bold ${cause.ruledOut ? 'text-textSecondary' : 'text-textPrimary'}">${cause.name}</span>
                            <span class="${badgeClasses}">${cause.badge}</span>
                        </div>
                        <div class="w-28 h-2 rounded-full bg-slate-200 overflow-hidden shrink-0">
                            <div class="h-full rounded-full ${barColor}" style="width: ${cause.probability}%;"></div>
                        </div>
                    </div>
                    <p class="mt-1.5 text-xs text-textSecondary">${cause.description}</p>
                </div>
            `;
        }).join('');
    }

    const replayFrames = incident?.frozenBuffer?.length ? incident.frozenBuffer : store.rollingHistory;
    renderBlackboxReplay(replayFrames, store.replayCursorOffset, handlers.onCursorChange);
    renderCopilotPanel(store, rcaResult, incident, handlers);

    const freezeBtn = document.getElementById('btn-freeze-snapshot');
    if (freezeBtn && !freezeBtn.dataset.bound && typeof handlers.onFreezeSnapshot === 'function') {
        freezeBtn.dataset.bound = 'true';
        freezeBtn.addEventListener('click', handlers.onFreezeSnapshot);
    }

    const exportBtn = document.getElementById('btn-export-snapshot');
    if (exportBtn && !exportBtn.dataset.bound && typeof handlers.onExportSnapshot === 'function') {
        exportBtn.dataset.bound = 'true';
        exportBtn.addEventListener('click', handlers.onExportSnapshot);
    }
}

function buildLiveNominalLifecycle(store) {
    const m = store.latestMetrics || {};
    const coolant = m.coolantTemp?.value ?? 88.0;
    const oilPress = m.oilPressure?.value ?? 38.0;
    const rpm = m.engineRpm?.value ?? 1480;
    const voltage = m.batteryVoltage?.value ?? 13.8;
    const thermalMargin = Math.max(0, 120 - coolant);
    const oilMargin = Math.max(0, oilPress - 22);
    const thermHrs = Math.max(240, Math.round(2400 - Math.max(0, coolant - 88) * 35));
    const pumpHrs = Math.max(400, Math.round(3100 - Math.max(0, coolant - 90) * 28));
    const oilHrs = Math.max(80, Math.round(420 - Math.max(0, 38 - oilPress) * 18));

    return {
        contextLabel: `Live Stream Active · Thermal Margin: +${thermalMargin.toFixed(1)}°C · Oil Margin: +${oilMargin.toFixed(1)} PSI`,
        safeBanner: `Nominal Operating Envelope — Full Cruise Authority (${Math.round(rpm).toLocaleString()} RPM · ${coolant.toFixed(1)}°C · ${voltage.toFixed(1)}V)`,
        rulCards: {
            thermostat: { hours: `${thermHrs.toLocaleString()} hrs`, pct: Math.min(96, Math.round((thermHrs / 2700) * 100)), tone: 'NOMINAL' },
            waterpump: { hours: `${pumpHrs.toLocaleString()} hrs`, pct: Math.min(96, Math.round((pumpHrs / 3350) * 100)), tone: 'NOMINAL' },
            oil: { hours: `${oilHrs.toLocaleString()} hrs`, pct: Math.min(96, Math.round((oilHrs / 540) * 100)), tone: 'NOMINAL' }
        },
        preventiveCost: '$285',
        preventiveDesc: 'Scheduled Preventive Maintenance Budget (Coolant + 5W-30 Oil & Filter Kit at next PM interval)',
        breakdownItems: [
            { label: 'Thermal Exotherm Exposure (Avoided)', cost: 4800, note: `Coolant held at ${coolant.toFixed(1)}°C (+${thermalMargin.toFixed(1)}°C headroom below 120°C head gasket limit)` },
            { label: 'Lubrication Shear Risk (Avoided)', cost: 2650, note: `Oil pressure steady at ${oilPress.toFixed(1)} PSI (+${oilMargin.toFixed(1)} PSI above boundary)` },
            { label: 'Unplanned Roadside Tow & Downtime (Avoided)', cost: 2000, note: `Charging bus healthy at ${voltage.toFixed(1)}V · Zero active J1939 DTCs` }
        ],
        totalBreakdownCost: 9450,
        netSavings: 9165,
        savingsLabel: '$9,165 Protected'
    };
}

function renderPrognosticsSimulator(store, hasTelemetry, incident) {
    const speedSlider = document.getElementById('sim-speed-slider');
    const ambientSlider = document.getElementById('sim-ambient-slider');
    if (!speedSlider || !ambientSlider) return;

    if (!speedSlider.dataset.bound) {
        speedSlider.dataset.bound = 'true';
        speedSlider.addEventListener('input', () => {
            store._simSpeed = Number(speedSlider.value) || 62;
            renderPrognosticsSimulator(store, store.rollingHistory.length > 0, store.activeIncident);
        });
    }
    if (!ambientSlider.dataset.bound) {
        ambientSlider.dataset.bound = 'true';
        ambientSlider.addEventListener('input', () => {
            store._simAmbient = Number(ambientSlider.value) || 28;
            renderPrognosticsSimulator(store, store.rollingHistory.length > 0, store.activeIncident);
        });
    }

    const simSpeed = Number(store._simSpeed ?? speedSlider.value ?? 62);
    const simAmbient = Number(store._simAmbient ?? ambientSlider.value ?? 28);
    setText('sim-speed-label', `${simSpeed} mph`);
    setText('sim-ambient-label', `${simAmbient} °C`);

    const labels = ['Now', '+5m', '+10m', '+15m', '+20m', '+25m', '+30m'];
    const limitSeries = labels.map(() => 120);

    if (!hasTelemetry && !incident) {
        setText('drift-rate-value', '— °C/min');
        setText('oil-drift-value', '— PSI/min');
        setText('drift-countdown', 'Awaiting live telemetry to compute 120°C threshold countdown.');
        setText('sim-impact-summary', 'Adjust sliders to compare Full Cruise vs. Limp-Home Derate (45 mph) once streaming starts.');
        updateRulTrajectoryChart(labels, [], [], limitSeries);
        return;
    }

    const frames = (store.rollingHistory || []).slice(-20);
    let tempSlopePerMin = 0;
    let oilSlopePerMin = 0;
    if (frames.length >= 2) {
        const first = frames[0];
        const last = frames[frames.length - 1];
        const dtMin = Math.max(0.05, ((last.timestamp || Date.now()) - (first.timestamp || Date.now())) / 60000);
        if (typeof first.coolantTemp === 'number' && typeof last.coolantTemp === 'number') {
            tempSlopePerMin = (last.coolantTemp - first.coolantTemp) / dtMin;
        }
        if (typeof first.oilPressure === 'number' && typeof last.oilPressure === 'number') {
            oilSlopePerMin = (last.oilPressure - first.oilPressure) / dtMin;
        }
    }

    const coolantNow = store.latestMetrics?.coolantTemp?.value ?? 88.0;
    const speedFactor = (simSpeed - 55) * 0.04;
    const ambientFactor = (simAmbient - 25) * 0.03;
    const effectiveRate = Math.max(-0.5, tempSlopePerMin + speedFactor + ambientFactor);
    const derateRate = Math.min(effectiveRate * 0.35 - 0.15, effectiveRate - 0.25);

    setText('drift-rate-value', `${tempSlopePerMin >= 0 ? '+' : ''}${tempSlopePerMin.toFixed(2)} °C/min`);
    setText('oil-drift-value', `${oilSlopePerMin >= 0 ? '+' : ''}${oilSlopePerMin.toFixed(2)} PSI/min`);

    const countdownEl = document.getElementById('drift-countdown');
    if (countdownEl) {
        if (coolantNow >= 120) {
            countdownEl.textContent = 'CRITICAL: 120°C Head Gasket Limit Breached — Immediate Pull-Over Required';
            countdownEl.className = 'rounded-lg border border-red-200 bg-critical-bg px-3 py-2 font-mono tabular-nums text-xs font-bold text-critical';
        } else if (effectiveRate > 0.25) {
            const minsTo120 = (120 - coolantNow) / effectiveRate;
            countdownEl.textContent = `120°C Critical Limit in ~${minsTo120.toFixed(1)} mins at ${simSpeed} mph (${simAmbient}°C ambient)`;
            countdownEl.className = minsTo120 < 12
                ? 'rounded-lg border border-red-200 bg-critical-bg px-3 py-2 font-mono tabular-nums text-xs font-bold text-critical'
                : 'rounded-lg border border-amber-200 bg-warning-bg px-3 py-2 font-mono tabular-nums text-xs font-semibold text-warning';
        } else {
            countdownEl.textContent = `Thermal Equilibrium Stable (+${Math.max(0, 120 - coolantNow).toFixed(1)}°C headroom to 120°C)`;
            countdownEl.className = 'rounded-lg border border-emerald-200 bg-nominal-bg px-3 py-2 font-mono tabular-nums text-xs font-semibold text-nominal';
        }
    }

    const fullLoadSeries = labels.map((_, idx) => Number(Math.min(132, Math.max(72, coolantNow + effectiveRate * idx * 5)).toFixed(1)));
    const derateSeries = labels.map((_, idx) => Number(Math.min(125, Math.max(72, coolantNow + derateRate * idx * 5)).toFixed(1)));
    const endFull = fullLoadSeries[fullLoadSeries.length - 1];
    const endDerate = derateSeries[derateSeries.length - 1];
    const tempSaved = Math.max(0, endFull - endDerate);

    setText(
        'sim-impact-summary',
        `At ${simSpeed} mph & ${simAmbient}°C ambient: 30m Cruise → ${endFull}°C vs. 45 mph Derate → ${endDerate}°C (${tempSaved.toFixed(1)}°C cooler).`
    );

    updateRulTrajectoryChart(labels, fullLoadSeries, derateSeries, limitSeries);
}

function renderLifecycleScreen(store) {
    if (!document.getElementById('subsystem-stress-list')) return;

    const hasTelemetry = store.rollingHistory.length > 0;
    const incident = store.activeIncident;

    renderPrognosticsSimulator(store, hasTelemetry, incident);

    if (!hasTelemetry && !incident) {
        setText('lifecycle-active-context', 'Idle: Awaiting Telemetry Stream');
        setText('limp-safe-window', 'Awaiting live telemetry — Start Live Stream to begin');
        ['rul-thermostat', 'rul-waterpump', 'rul-oil'].forEach((prefix) => {
            setText(`${prefix}-hours`, '— hrs');
            const bar = document.getElementById(`${prefix}-bar`);
            if (bar) {
                bar.style.width = '0%';
                bar.className = 'h-full rounded-full bg-slate-300 transition-all duration-300';
            }
        });
        setText('driver-guidance-title', 'Awaiting Live Stream');
        setText('driver-guidance-desc', 'Start Live Stream to compute real-time driving limits.');
        setText('driver-speed-cap', '—');
        setText('driver-climate-tip', '—');
        setText('driver-service-window', '—');
        const stressEl = document.getElementById('subsystem-stress-list');
        if (stressEl) {
            stressEl.innerHTML = `
                <div class="rounded-lg border border-borderSubtle bg-canvas p-4 text-xs text-textSecondary">
                    No telemetry frames received yet. Live safety margins and subsystem stress indicators will populate automatically once streaming starts.
                </div>
            `;
        }
        return;
    }

    const lifecycle = incident?.lifecycle || buildLiveNominalLifecycle(store);

    setText('lifecycle-active-context', lifecycle.contextLabel);
    setText('limp-safe-window', lifecycle.safeBanner);

    const applyRulCard = (hoursId, barId, cardData) => {
        setText(hoursId, cardData.hours);
        const bar = document.getElementById(barId);
        if (bar) {
            const barColor = cardData.tone === 'CRITICAL'
                ? 'bg-red-600'
                : (cardData.tone === 'WARNING' ? 'bg-amber-500' : 'bg-emerald-600');
            bar.style.width = `${cardData.pct}%`;
            bar.className = `h-full rounded-full ${barColor} transition-all duration-300`;
        }
    };

    applyRulCard('rul-thermostat-hours', 'rul-thermostat-bar', lifecycle.rulCards.thermostat);
    applyRulCard('rul-waterpump-hours', 'rul-waterpump-bar', lifecycle.rulCards.waterpump);
    applyRulCard('rul-oil-hours', 'rul-oil-bar', lifecycle.rulCards.oil);

    // Live Driver Guidance (derived from active incident + live sensors)
    const m = store.latestMetrics || {};
    const coolant = m.coolantTemp?.value ?? 88.0;
    const oilPress = m.oilPressure?.value ?? 38.0;
    const voltage = m.batteryVoltage?.value ?? 13.8;
    const loadPct = m.engineLoad?.value ?? 68;
    const incType = incident?.type;
    const sev = incident?.severity || 'NOMINAL';

    const guideBadge = document.getElementById('driver-guidance-badge');
    const aiGuide = (incident && store._liveCopilotAdvice?.sourceMode === 'LIVE_AI') ? store._liveCopilotAdvice : null;
    if (guideBadge) {
        const baseText = sev === 'CRITICAL' ? 'DERATE' : (sev === 'WARNING' ? 'CAUTION' : 'NORMAL');
        guideBadge.textContent = aiGuide ? `GROQ AI · ${baseText}` : baseText;
        guideBadge.className = `rounded px-2 py-0.5 font-mono tabular-nums text-[10px] font-semibold ${getStatusPillClasses(sev === 'CRITICAL' ? 'CRITICAL' : (sev === 'WARNING' ? 'WARNING' : 'NOMINAL'))}`;
    }

    if (aiGuide) {
        setText('driver-guidance-title', aiGuide.headline || 'AI Driver Guidance');
        setText('driver-guidance-desc', aiGuide.immediateDriverAction || 'Follow Groq AI recommended precautions.');
        setText('driver-speed-cap', aiGuide.speedCap || (sev === 'CRITICAL' ? '≤ 45 mph / Gentle Throttle' : 'Normal Cruise'));
        setText('driver-climate-tip', aiGuide.climateTip || 'Minimize Heavy Accessory Load');
        setText('driver-service-window', aiGuide.serviceWindow || 'Inspect at next service bay');
    } else if (incType === 'THERMOSTAT_SEIZURE' || coolant > 102) {
        setText('driver-guidance-title', 'Reduce Load & Cool Down');
        setText('driver-guidance-desc', 'Coolant temperature is elevated. Ease off throttle and avoid steep climbs until inspected.');
        setText('driver-speed-cap', '≤ 45 mph / 2,200 RPM');
        setText('driver-climate-tip', 'A/C Off · Cabin Heater Max');
        setText('driver-service-window', 'Inspect within 15–20 mins');
    } else if (incType === 'SENSOR_SHORT') {
        setText('driver-guidance-title', 'Sensor Glitch — Safe to Drive');
        setText('driver-guidance-desc', 'Engine oil and RPM are steady; only the coolant sensor reading spiked. Schedule a wiring check.');
        setText('driver-speed-cap', 'Normal Cruise Authority');
        setText('driver-climate-tip', 'Normal Operation');
        setText('driver-service-window', 'Check connector at next stop');
    } else if (incType === 'ALTERNATOR_FAILURE' || voltage < 12.6) {
        setText('driver-guidance-title', 'Conserve Battery Power');
        setText('driver-guidance-desc', 'Charging voltage is below 12.6V. Minimize electrical accessories to preserve battery reserve.');
        setText('driver-speed-cap', 'Avoid Stop-Start Traffic');
        setText('driver-climate-tip', 'Heated Seats & Defroster Off');
        setText('driver-service-window', 'Service within 25 mins');
    } else if (incType === 'GENERAL_ANOMALY') {
        setText('driver-guidance-title', 'Gentle Driving Recommended');
        setText('driver-guidance-desc', 'Multi-sensor deviation detected. Avoid hard acceleration and inspect at your next convenient stop.');
        setText('driver-speed-cap', '≤ 55 mph / Smooth Throttle');
        setText('driver-climate-tip', 'Minimize Heavy Accessory Load');
        setText('driver-service-window', 'Inspect at next service bay');
    } else {
        setText('driver-guidance-title', 'Normal Driving Conditions');
        setText('driver-guidance-desc', 'All engine, cooling, oil, and charging sensors are operating comfortably inside safe limits.');
        setText('driver-speed-cap', 'Full Cruise Authority');
        setText('driver-climate-tip', 'Normal Operation');
        setText('driver-service-window', 'Routine 5,000 mi Service');
    }

    // Live Subsystem Stress & Margins (100% computed from real-time sensors)
    const thermalMargin = Math.max(0, 120 - coolant);
    const oilMargin = Math.max(0, oilPress - 22);
    const voltMargin = voltage - 12.6;
    const stressRows = [
        {
            label: 'Thermal Headroom (to 120°C limit)',
            detail: `Coolant at ${coolant.toFixed(1)}°C`,
            badge: `+${thermalMargin.toFixed(1)}°C margin`,
            tone: coolant > 102 ? 'CRITICAL' : (coolant > 98 ? 'WARNING' : 'NOMINAL')
        },
        {
            label: 'Oil Lubrication Margin (above 22 PSI floor)',
            detail: `Oil pressure at ${oilPress.toFixed(1)} PSI`,
            badge: `+${oilMargin.toFixed(1)} PSI margin`,
            tone: oilPress < 22 ? 'CRITICAL' : (oilPress < 28 ? 'WARNING' : 'NOMINAL')
        },
        {
            label: 'Charging Bus Reserve (above 12.6V)',
            detail: `Battery bus at ${voltage.toFixed(1)} V`,
            badge: `${voltMargin >= 0 ? '+' : ''}${voltMargin.toFixed(1)} V`,
            tone: voltage < 12.0 ? 'CRITICAL' : (voltage < 12.6 ? 'WARNING' : 'NOMINAL')
        },
        {
            label: 'Engine Load Stress',
            detail: `Current load ${Math.round(loadPct)}%`,
            badge: loadPct > 90 ? 'HIGH LOAD' : (loadPct > 80 ? 'MODERATE' : 'OPTIMAL'),
            tone: loadPct > 92 ? 'CRITICAL' : (loadPct > 84 ? 'WARNING' : 'NOMINAL')
        }
    ];

    const stressEl = document.getElementById('subsystem-stress-list');
    if (stressEl) {
        stressEl.innerHTML = `<div class="space-y-2.5">${stressRows.map((row) => `
            <div class="flex items-center justify-between gap-4 rounded-lg border border-borderSubtle bg-canvas px-4 py-3">
                <div>
                    <div class="text-xs font-semibold text-textPrimary">${row.label}</div>
                    <div class="text-[11px] text-textSecondary">${row.detail}</div>
                </div>
                <span class="rounded px-2.5 py-1 font-mono tabular-nums text-[11px] font-semibold ${getStatusPillClasses(row.tone)} shrink-0">${row.badge}</span>
            </div>
        `).join('')}</div>`;
    }
}

function renderFaultAlertBanner(store) {
    const main = document.querySelector('main');
    if (!main) return;

    let banner = document.getElementById('pf-fault-banner');
    const inc = store.activeIncident;
    const hasReadings = (store.rollingHistory || []).length > 0;

    if (!hasReadings) {
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'pf-fault-banner';
            main.insertBefore(banner, main.firstChild);
        }
        banner.className = 'rounded-xl border border-blue-200 bg-blue-50 px-5 py-3 flex flex-wrap items-center justify-between gap-3';
        banner.innerHTML = `
            <div class="flex items-center gap-3 min-w-0">
                <span class="h-2.5 w-2.5 rounded-full bg-accent shrink-0"></span>
                <div class="text-xs text-textPrimary">
                    <span class="font-semibold">Ready to connect:</span> Start Live Stream to view vehicle telemetry, or open <span class="font-semibold">Test Faults</span> to simulate issues.
                </div>
            </div>
        `;
        return;
    }

    // Diagnostics page already renders the full incident hero card
    if (document.getElementById('rca-incident-title')) {
        if (banner) banner.classList.add('hidden');
        return;
    }

    if (!inc || (inc.severity !== 'CRITICAL' && inc.severity !== 'WARNING')) {
        if (banner) banner.classList.add('hidden');
        return;
    }

    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'pf-fault-banner';
        main.insertBefore(banner, main.firstChild);
    }

    const isCrit = inc.severity === 'CRITICAL';
    banner.className = isCrit
        ? 'rounded-xl border border-red-200 bg-critical-bg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3'
        : 'rounded-xl border border-amber-200 bg-warning-bg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3';
    banner.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
            <span class="h-2.5 w-2.5 rounded-full ${isCrit ? 'bg-red-600 animate-pulse' : 'bg-amber-500'} shrink-0"></span>
            <div class="min-w-0">
                <div class="text-xs font-bold ${isCrit ? 'text-critical' : 'text-warning'} truncate">${inc.title || 'Vehicle Fault Detected'}</div>
                <div class="text-[11px] text-textSecondary truncate">${inc.safeWindowLabel || inc.statusTag || 'Check Faults & AI Repair for recommended actions.'}</div>
            </div>
        </div>
        <a href="diagnostics.html" class="rounded-lg bg-surface border border-borderSubtle px-3.5 py-1.5 text-xs font-semibold text-textPrimary hover:bg-canvas transition shrink-0">View AI Diagnosis &amp; Fix Plan →</a>
    `;
}

export function renderAllViews(store, plausibility, health, rcaResult, handlers = {}) {
    renderHeaderAndSidebar(store, health);
    renderFaultAlertBanner(store);
    renderTwinScreen(store, plausibility, health, rcaResult, handlers);
    renderCanLog(store, handlers);
    renderDiagnosticsScreen(store, rcaResult, handlers);
    renderLifecycleScreen(store);
    if (document.documentElement.classList.contains('dark')) {
        syncChartsTheme(true);
    }
}
