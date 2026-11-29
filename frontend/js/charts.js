/**
 * PulseFleet Chart.js Module
 * Handles Twin 1Hz rolling telemetry chart and Diagnostics 60s blackbox replay scrubber.
 */

let rollingChart = null;
let blackboxChart = null;
let rulTrajectoryChart = null;
let replayIntervalId = null;
let replaySpeed = 1.0;
let currentCursorIndex = 59;

function formatRelativeLabels(count) {
    const labels = [];
    for (let i = 0; i < count; i += 1) {
        const offset = count - 1 - i;
        labels.push(offset === 0 ? 'Now (T-0s)' : `T-${offset}s`);
    }
    return labels;
}

export function updateRollingTelemetryChart(rollingHistory = [], baselineCoolant = 88.0) {
    const canvas = document.getElementById('rollingTelemetryChart');
    if (!canvas || typeof window.Chart === 'undefined') return;

    const frames = rollingHistory.slice(-60);
    const labels = formatRelativeLabels(frames.length);
    const coolantData = frames.map((f) => (typeof f.coolantTemp === 'number' ? f.coolantTemp : null));
    const oilData = frames.map((f) => (typeof f.oilPressure === 'number' ? f.oilPressure : null));
    const baselineData = frames.map(() => baselineCoolant);

    if (!rollingChart) {
        const ctx = canvas.getContext('2d');
        rollingChart = new window.Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: 'Coolant Temp (°C)',
                        data: coolantData,
                        yAxisID: 'y',
                        borderColor: '#DC2626',
                        backgroundColor: 'rgba(220, 38, 38, 0.06)',
                        borderWidth: 2,
                        tension: 0.25,
                        pointRadius: 0,
                        pointHoverRadius: 4,
                        fill: false
                    },
                    {
                        label: `Baseline (${baselineCoolant.toFixed(1)}°C)`,
                        data: baselineData,
                        yAxisID: 'y',
                        borderColor: '#94A3B8',
                        borderWidth: 1.5,
                        borderDash: [6, 4],
                        pointRadius: 0,
                        fill: false
                    },
                    {
                        label: 'Oil Pressure (PSI)',
                        data: oilData,
                        yAxisID: 'y1',
                        borderColor: '#0891B2',
                        backgroundColor: 'rgba(8, 145, 178, 0.06)',
                        borderWidth: 2,
                        tension: 0.25,
                        pointRadius: 0,
                        pointHoverRadius: 4,
                        fill: false
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#0F172A',
                        titleFont: { family: 'JetBrains Mono', size: 11 },
                        bodyFont: { family: 'JetBrains Mono', size: 11 },
                        padding: 8
                    }
                },
                scales: {
                    x: {
                        grid: { color: '#F1F5F9' },
                        ticks: {
                            color: '#64748B',
                            font: { family: 'JetBrains Mono', size: 10 },
                            maxTicksLimit: 7
                        }
                    },
                    y: {
                        type: 'linear',
                        position: 'left',
                        min: 20,
                        max: 135,
                        title: { display: true, text: '°C', color: '#DC2626', font: { family: 'JetBrains Mono', size: 10 } },
                        grid: { color: '#E2E8F0' },
                        ticks: {
                            color: '#64748B',
                            font: { family: 'JetBrains Mono', size: 10 }
                        }
                    },
                    y1: {
                        type: 'linear',
                        position: 'right',
                        min: 0,
                        max: 60,
                        title: { display: true, text: 'PSI', color: '#0891B2', font: { family: 'JetBrains Mono', size: 10 } },
                        grid: { drawOnChartArea: false },
                        ticks: {
                            color: '#0891B2',
                            font: { family: 'JetBrains Mono', size: 10 }
                        }
                    }
                }
            }
        });
        return;
    }

    rollingChart.data.labels = labels;
    rollingChart.data.datasets[0].data = coolantData;
    rollingChart.data.datasets[1].data = baselineData;
    rollingChart.data.datasets[2].data = oilData;
    rollingChart.update('none');
}

const cursorLinePlugin = {
    id: 'pulsefleetCursorLine',
    afterDatasetsDraw(chart) {
        const meta = chart.getDatasetMeta(0);
        if (!meta || !meta.data || meta.data.length === 0) return;

        const safeIdx = Math.max(0, Math.min(meta.data.length - 1, currentCursorIndex));
        const point = meta.data[safeIdx];
        if (!point) return;

        const { ctx, chartArea } = chart;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(point.x, chartArea.top);
        ctx.lineTo(point.x, chartArea.bottom);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#2563EB';
        ctx.setLineDash([4, 3]);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(point.x, point.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#2563EB';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.restore();
    }
};

function updateReplayReadout(frames, offset) {
    if (!frames || frames.length === 0) return;

    const clampedOffset = Math.max(-59, Math.min(0, offset));
    const idx = Math.max(0, Math.min(frames.length - 1, frames.length - 1 + clampedOffset));
    currentCursorIndex = idx;

    const frame = frames[idx] || {};
    const prev = frames[Math.max(0, idx - 1)] || frame;
    const baseFrame = frames[0] || frame;

    const coolant = typeof frame.coolantTemp === 'number' ? frame.coolantTemp : 88.0;
    const prevCoolant = typeof prev.coolantTemp === 'number' ? prev.coolantTemp : coolant;
    const oil = typeof frame.oilPressure === 'number' ? frame.oilPressure : 38.0;
    const baseOil = typeof baseFrame.oilPressure === 'number' ? baseFrame.oilPressure : oil;
    const rpm = typeof frame.engineRpm === 'number' ? frame.engineRpm : 1480;
    const radDt = typeof frame.radiatorDelta === 'number' ? frame.radiatorDelta : 14.5;

    const timeLabel = `T${clampedOffset}s`;
    const coolantDelta = coolant - prevCoolant;
    const oilDrift = oil - baseOil;

    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };

    setText('replay-pill-time', timeLabel);
    setText('replay-pill-coolant', `${coolant.toFixed(1)}°C Coolant`);
    setText('replay-pill-oil', `${oil.toFixed(1)} PSI Oil`);
    setText('replay-pill-rpm', `${Math.round(rpm).toLocaleString()} RPM`);

    setText('replay-tile-coolant', `${coolant.toFixed(1)} °C`);
    setText('replay-tile-coolant-delta', `${coolantDelta >= 0 ? '+' : ''}${coolantDelta.toFixed(1)}°C/s delta`);
    setText('replay-tile-oil', `${oil.toFixed(1)} PSI`);
    setText('replay-tile-oil-drift', `${oilDrift >= 0 ? '+' : ''}${oilDrift.toFixed(1)} PSI drift`);
    setText('replay-tile-rpm', `${Math.round(rpm).toLocaleString()} RPM`);
    setText('replay-tile-rad-dt', `${radDt.toFixed(1)} °C`);

    const radStateEl = document.getElementById('replay-tile-rad-state');
    if (radStateEl) {
        if (radDt < 3.0) {
            radStateEl.textContent = 'Radiator Flow: Blocked';
            radStateEl.className = 'mt-0.5 font-mono tabular-nums text-[10px] font-semibold text-critical';
        } else if (radDt < 8.0) {
            radStateEl.textContent = 'Radiator Flow: Restricted';
            radStateEl.className = 'mt-0.5 font-mono tabular-nums text-[10px] font-semibold text-warning';
        } else {
            radStateEl.textContent = 'Radiator Flow: Nominal';
            radStateEl.className = 'mt-0.5 font-mono tabular-nums text-[10px] font-semibold text-nominal';
        }
    }

    if (blackboxChart) {
        blackboxChart.update('none');
    }
}

export function renderBlackboxReplay(frames = [], initialOffset = 0, onCursorChange = null) {
    const canvas = document.getElementById('blackboxReplayChart');
    const scrubber = document.getElementById('blackbox-scrubber');
    if (!canvas || typeof window.Chart === 'undefined') return;

    const safeFrames = frames.slice(-60);
    const labels = formatRelativeLabels(safeFrames.length);
    const coolantData = safeFrames.map((f) => (typeof f.coolantTemp === 'number' ? f.coolantTemp : null));
    const oilData = safeFrames.map((f) => (typeof f.oilPressure === 'number' ? f.oilPressure : null));
    const radData = safeFrames.map((f) => (typeof f.radiatorDelta === 'number' ? f.radiatorDelta : null));

    const sliderOffset = scrubber ? Number(scrubber.value) : initialOffset;

    if (!blackboxChart) {
        const ctx = canvas.getContext('2d');
        blackboxChart = new window.Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: 'Engine Coolant (°C)',
                        data: coolantData,
                        yAxisID: 'y',
                        borderColor: '#DC2626',
                        borderWidth: 2,
                        tension: 0.2,
                        pointRadius: 0
                    },
                    {
                        label: 'Oil Pressure (PSI)',
                        data: oilData,
                        yAxisID: 'y1',
                        borderColor: '#0891B2',
                        borderWidth: 1.8,
                        tension: 0.2,
                        pointRadius: 0
                    },
                    {
                        label: 'Radiator Core ΔT (°C)',
                        data: radData,
                        yAxisID: 'y',
                        borderColor: '#059669',
                        borderWidth: 1.8,
                        tension: 0.2,
                        pointRadius: 0
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: {
                        display: true,
                        position: 'bottom',
                        labels: {
                            boxWidth: 12,
                            color: '#64748B',
                            font: { family: 'JetBrains Mono', size: 10 }
                        }
                    },
                    tooltip: {
                        backgroundColor: '#0F172A',
                        titleFont: { family: 'JetBrains Mono', size: 11 },
                        bodyFont: { family: 'JetBrains Mono', size: 11 }
                    }
                },
                scales: {
                    x: {
                        grid: { color: '#F1F5F9' },
                        ticks: {
                            color: '#64748B',
                            font: { family: 'JetBrains Mono', size: 10 },
                            maxTicksLimit: 7
                        }
                    },
                    y: {
                        type: 'linear',
                        position: 'left',
                        min: 0,
                        max: 135,
                        title: { display: true, text: '°C', color: '#DC2626', font: { family: 'JetBrains Mono', size: 10 } },
                        grid: { color: '#E2E8F0' },
                        ticks: {
                            color: '#64748B',
                            font: { family: 'JetBrains Mono', size: 10 }
                        }
                    },
                    y1: {
                        type: 'linear',
                        position: 'right',
                        min: 0,
                        max: 60,
                        title: { display: true, text: 'PSI', color: '#0891B2', font: { family: 'JetBrains Mono', size: 10 } },
                        grid: { drawOnChartArea: false },
                        ticks: {
                            color: '#0891B2',
                            font: { family: 'JetBrains Mono', size: 10 }
                        }
                    }
                }
            },
            plugins: [cursorLinePlugin]
        });
    } else {
        blackboxChart.data.labels = labels;
        blackboxChart.data.datasets[0].data = coolantData;
        blackboxChart.data.datasets[1].data = oilData;
        blackboxChart.data.datasets[2].data = radData;
    }

    // Store latest frames on canvas for slider/playback access
    canvas._pfFrames = safeFrames;
    updateReplayReadout(safeFrames, sliderOffset);

    if (scrubber && !scrubber.dataset.bound) {
        scrubber.dataset.bound = 'true';
        scrubber.addEventListener('input', () => {
            const val = Number(scrubber.value);
            const activeFrames = canvas._pfFrames || [];
            updateReplayReadout(activeFrames, val);
            if (typeof onCursorChange === 'function') {
                onCursorChange(val);
            }
        });
    }

    const playBtn = document.getElementById('replay-play-btn');
    if (playBtn && !playBtn.dataset.bound) {
        playBtn.dataset.bound = 'true';
        const stopPlayback = () => {
            if (replayIntervalId) {
                clearInterval(replayIntervalId);
                replayIntervalId = null;
            }
            playBtn.dataset.playing = 'false';
            playBtn.textContent = '▶';
        };

        const startPlayback = () => {
            if (replayIntervalId) clearInterval(replayIntervalId);
            playBtn.dataset.playing = 'true';
            playBtn.textContent = '❚❚';
            if (scrubber && Number(scrubber.value) >= 0) {
                scrubber.value = '-59';
            }
            const stepMs = Math.max(120, Math.round(300 / replaySpeed));
            replayIntervalId = setInterval(() => {
                if (!scrubber) {
                    stopPlayback();
                    return;
                }
                const next = Number(scrubber.value) + 1;
                if (next > 0) {
                    stopPlayback();
                    return;
                }
                scrubber.value = String(next);
                const activeFrames = canvas._pfFrames || [];
                updateReplayReadout(activeFrames, next);
                if (typeof onCursorChange === 'function') {
                    onCursorChange(next);
                }
            }, stepMs);
        };

        playBtn.addEventListener('click', () => {
            if (playBtn.dataset.playing === 'true') {
                stopPlayback();
            } else {
                startPlayback();
            }
        });

        document.querySelectorAll('[data-replay-speed]').forEach((btn) => {
            btn.addEventListener('click', () => {
                replaySpeed = Number(btn.dataset.replaySpeed) || 1.0;
                document.querySelectorAll('[data-replay-speed]').forEach((other) => {
                    const isActive = other === btn;
                    other.className = isActive
                        ? 'px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border border-blue-200 text-accent bg-blue-50 font-semibold'
                        : 'px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border border-borderSubtle text-textSecondary bg-surface hover:bg-canvas';
                });
                if (playBtn.dataset.playing === 'true') {
                    startPlayback();
                }
            });
        });
    }
}

export function updateRulTrajectoryChart(labels = [], fullLoadSeries = [], derateSeries = [], limitSeries = []) {
    const canvas = document.getElementById('rulTrajectoryChart');
    if (!canvas || typeof window.Chart === 'undefined') return;

    if (!rulTrajectoryChart) {
        const ctx = canvas.getContext('2d');
        rulTrajectoryChart = new window.Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: 'Current / Cruise (°C)',
                        data: fullLoadSeries,
                        borderColor: '#2563EB',
                        backgroundColor: 'rgba(37, 99, 235, 0.08)',
                        borderWidth: 2.5,
                        tension: 0.25,
                        pointRadius: 3,
                        fill: false
                    },
                    {
                        label: 'Limp-Home Derate (°C)',
                        data: derateSeries,
                        borderColor: '#059669',
                        borderWidth: 2,
                        borderDash: [5, 4],
                        tension: 0.25,
                        pointRadius: 2,
                        fill: false
                    },
                    {
                        label: '120°C Head Gasket Limit',
                        data: limitSeries,
                        borderColor: '#DC2626',
                        borderWidth: 1.5,
                        borderDash: [3, 3],
                        pointRadius: 0,
                        fill: false
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#0F172A',
                        titleFont: { family: 'JetBrains Mono', size: 11 },
                        bodyFont: { family: 'JetBrains Mono', size: 11 },
                        padding: 8
                    }
                },
                scales: {
                    x: {
                        grid: { color: '#F1F5F9' },
                        ticks: { color: '#64748B', font: { family: 'JetBrains Mono', size: 10 } }
                    },
                    y: {
                        min: 70,
                        max: 135,
                        grid: { color: '#E2E8F0' },
                        ticks: { color: '#64748B', font: { family: 'JetBrains Mono', size: 10 } }
                    }
                }
            }
        });
        return;
    }

    rulTrajectoryChart.data.labels = labels;
    rulTrajectoryChart.data.datasets[0].data = fullLoadSeries;
    rulTrajectoryChart.data.datasets[1].data = derateSeries;
    rulTrajectoryChart.data.datasets[2].data = limitSeries;
    rulTrajectoryChart.update('none');
}
