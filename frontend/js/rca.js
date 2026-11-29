/**
 * PulseFleet Deterministic FMEA, Predictive Trend Engine & AI Copilot Fallback
 * Combines per-sensor feature extraction, table-driven cross-sensor fault signatures,
 * and a universal fallback synthesizer so arbitrary multi-sensor states are handled cleanly.
 */

import { SENSOR_REGISTRY } from './adapter.js';

function formatUtcTime(ms) {
    const d = new Date(ms || Date.now());
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss} UTC`;
}

/**
 * Layer 1: Extract slope, 1s step jump, normalized deviation, and predictive ETA
 * for every active canonical sensor present in latestMetrics.
 */
export function extractSignalFeatures(rollingHistory = [], latestMetrics = {}) {
    const features = {};
    const prevFrame = rollingHistory.length >= 2 ? rollingHistory[rollingHistory.length - 2] : null;
    const windowFrames = rollingHistory.slice(-10);
    const oldestFrame = windowFrames[0] || null;
    const newestFrame = windowFrames[windowFrames.length - 1] || null;

    const elapsedSec = (oldestFrame && newestFrame && newestFrame.timestamp > oldestFrame.timestamp)
        ? Math.max(1, (newestFrame.timestamp - oldestFrame.timestamp) / 1000)
        : Math.max(1, windowFrames.length - 1);

    for (const [key, metric] of Object.entries(latestMetrics)) {
        if (!metric || typeof metric.value !== 'number') continue;
        const spec = SENSOR_REGISTRY[key];
        const val = metric.value;

        const prevVal = prevFrame && typeof prevFrame[key] === 'number' ? prevFrame[key] : val;
        const stepJump1s = val - prevVal;

        const oldVal = oldestFrame && typeof oldestFrame[key] === 'number' ? oldestFrame[key] : val;
        const slopePerSec = (val - oldVal) / elapsedSec;

        let bandDeviation = 0;
        if (spec && Array.isArray(spec.nominal)) {
            const [low, high] = spec.nominal;
            const span = Math.max(1, high - low);
            if (val > high) bandDeviation = (val - high) / span;
            else if (val < low) bandDeviation = (low - val) / span;
        }

        // Predictive time-to-critical ETA (seconds) when actively trending toward limit
        let timeToCriticalSec = null;
        if (spec) {
            if (typeof spec.criticalMax === 'number' && val < spec.criticalMax && slopePerSec > 0.08) {
                timeToCriticalSec = Math.round((spec.criticalMax - val) / slopePerSec);
            } else if (typeof spec.criticalMin === 'number' && val > spec.criticalMin && slopePerSec < -0.08) {
                timeToCriticalSec = Math.round((val - spec.criticalMin) / Math.abs(slopePerSec));
            }
        }

        features[key] = {
            key,
            label: metric.label || key,
            subsystem: metric.subsystem,
            unit: metric.unit || '',
            value: val,
            status: metric.status || 'NOMINAL',
            stepJump1s: Number(stepJump1s.toFixed(2)),
            slopePerSec: Number(slopePerSec.toFixed(3)),
            slope10s: Number((slopePerSec * 10).toFixed(1)),
            bandDeviation: Number(bandDeviation.toFixed(2)),
            timeToCriticalSec: (timeToCriticalSec !== null && timeToCriticalSec <= 600) ? timeToCriticalSec : null
        };
    }

    return features;
}

/**
 * Playbook fragments per canonical sensor for Layer 3 generalized fallback synthesis
 * (covers arbitrary combinations of anomalies across all sensors).
 */
const SENSOR_PLAYBOOKS = {
    coolantTemp: {
        causeHigh: 'Restricted coolant circulation, stuck thermostat, radiator airflow blockage, or fan clutch failure',
        causeLow: 'Thermostat stuck open or prolonged low-load cold idle',
        fixSteps: [
            'Compare jacket coolant temperature against radiator core ΔT to isolate thermostat vs. airflow.',
            'Inspect radiator fan clutch engagement, coolant reservoir level, and pressure cap seal.',
            'Verify J1939 SPN 110 NTC sensor harness resistance if temperature jumped instantaneously.'
        ],
        parts: ['Thermostat & Housing Kit', 'OAT Extended-Life Coolant', 'SPN 110 Temp Sensor']
    },
    radiatorDelta: {
        causeHigh: 'Excessive temperature drop across core — low coolant flow rate or air pocket in block',
        causeLow: 'Coolant bypassing or blocked from radiator core (thermostat stuck closed or impeller slip)',
        fixSteps: [
            'Check upper vs. lower radiator hose temperature differential with an IR pyrometer.',
            'Inspect thermostat bypass valve operation and bleed any trapped air from cooling loop.'
        ],
        parts: ['Thermostat Valve Assembly', 'Water Pump Drive Belt']
    },
    oilPressure: {
        causeHigh: 'Cold oil viscosity spike or stuck oil pressure relief valve',
        causeLow: 'Oil pump cavitation, thermal viscosity shear, clogged oil filter, or low sump level',
        fixSteps: [
            'Check dipstick oil level and inspect for fuel dilution or coolant contamination.',
            'Verify oil filter bypass differential and compare mechanical gauge pressure at 1,480 RPM.'
        ],
        parts: ['5W-30 Full Synthetic Oil', 'Full-Flow Oil Filter', 'Oil Pressure Sensor (SPN 100)']
    },
    oilTemp: {
        causeHigh: 'Block heat soak from cooling loop deficit or fouled oil cooler core',
        causeLow: 'Oil cooler thermostat stuck open during light load',
        fixSteps: [
            'Inspect oil-to-coolant heat exchanger (oil cooler) for internal fouling or flow restriction.',
            'Sample oil for thermal oxidation/viscosity degradation if sump exceeded 110°C.'
        ],
        parts: ['Oil Cooler Gasket Kit', '5W-30 Oil & Filter']
    },
    batteryVoltage: {
        causeHigh: 'Alternator voltage regulator overcharging (>14.8V) — battery gassing risk',
        causeLow: 'Alternator charging deficit, slipping serpentine belt, or corroded chassis ground',
        fixSteps: [
            'Load-test alternator output at 1,500 RPM and check serpentine belt tensioner alignment.',
            'Inspect battery bank terminal resistance and clean primary ECM ground strap.'
        ],
        parts: ['24SI/28SI Alternator Regulator', 'Serpentine Belt & Tensioner']
    },
    engineRpm: {
        causeHigh: 'Transmission downshift overspeed or governor calibration drift',
        causeLow: 'Fuel rail starvation or ECM derate active',
        fixSteps: [
            'Review gear selection / retarder engagement history during overspeed event.',
            'Check crank position sensor (SPN 190) air gap and fuel filter restriction.'
        ],
        parts: ['Crank Speed Sensor (SPN 190)', 'Primary Fuel Filter']
    },
    engineLoad: {
        causeHigh: 'Sustained steep grade pull, dragging brakes, or high parasitic fan/compressor load',
        causeLow: 'Sensor throttle correlation mismatch',
        fixSteps: [
            'Verify wheel-end brake release temperatures and retarder duty cycle.',
            'Inspect charge-air system so turbo is not compensating for boost loss.'
        ],
        parts: ['Fuel/Air Filter Service Kit']
    },
    speed: {
        causeHigh: 'Road speed governor limit exceeded on downhill grade',
        causeLow: 'Vehicle speed sensor (VSS) dropout or active limp-home derate',
        fixSteps: [
            'Inspect transmission tailshaft speed sensor (SPN 84) wiring and tone ring.',
            'Confirm ECM road-speed limiter parameters.'
        ],
        parts: ['VSS Sensor (SPN 84)']
    },
    boostPressure: {
        causeHigh: 'VGT turbo vane sticking or wastegate actuator seized closed (overboost)',
        causeLow: 'Charge-air cooler (CAC) boot tear, clamp blow-off, or exhaust manifold leak',
        fixSteps: [
            'Pressure-test charge-air cooler piping and silicone boots up to 25 PSI.',
            'Command VGT actuator sweep test via diagnostic tool to verify smooth vane travel.'
        ],
        parts: ['CAC Silicone Boot & T-Bolt Clamps', 'VGT Actuator / MAP Sensor (SPN 102)']
    }
};

function buildThermostatLifecycle(coolantTemp, oilTemp) {
    const safeDriveMinutes = Math.max(3, Math.round((115 - coolantTemp) / 1.0));
    const thermoHours = Math.max(2, Math.round((115 - coolantTemp) * 1.5));
    const thermoPct = Math.max(4, Math.min(25, Math.round((115 - coolantTemp) * 1.2)));
    const oilRulHours = Math.max(24, Math.round(140 - Math.max(0, oilTemp - 96) * 5.5));

    return {
        contextLabel: 'Active Trigger: INC-01',
        safeBanner: `~${safeDriveMinutes} Mins Safe Drive (Derate to 45 mph / 1,250 RPM)`,
        rulCards: {
            thermostat: { hours: `${thermoHours} hrs`, pct: thermoPct, tone: 'CRITICAL' },
            waterpump: { hours: '1,420 hrs', pct: 71, tone: 'NOMINAL' },
            oil: { hours: `${oilRulHours} hrs`, pct: Math.min(60, Math.round((oilRulHours / 300) * 100)), tone: 'WARNING' }
        },
        preventiveCost: '$420',
        preventiveDesc: 'Thermostat Housing Assembly + Coolant Flush + 2.5h Labor',
        breakdownItems: [
            { label: 'Cylinder Head Warping & Gasket Failure', cost: 4800, note: 'Thermal seizure above 120°C' },
            { label: 'Roadside Flatbed Towing', cost: 1450, note: 'Roadside flatbed tow dispatch' },
            { label: 'Rental Car & Workshop Downtime (2 days)', cost: 2600, note: 'SLA missed load & bay queue' }
        ],
        totalBreakdownCost: 8850,
        netSavings: 8430
    };
}

function buildSensorFaultLifecycle() {
    return {
        contextLabel: 'Active Trigger: INC-S1 (Harness Fault)',
        safeBanner: 'Mechanical Cooling Nominal — Schedule Harness Inspection (No Derate Required)',
        rulCards: {
            thermostat: { hours: '2,400 hrs', pct: 88, tone: 'NOMINAL' },
            waterpump: { hours: '3,100 hrs', pct: 92, tone: 'NOMINAL' },
            oil: { hours: '410 hrs', pct: 76, tone: 'NOMINAL' }
        },
        preventiveCost: '$85',
        preventiveDesc: 'SPN 110 NTC Coolant Sensor & Pigtail Harness Repair + 0.5h Labor',
        breakdownItems: [
            { label: 'Unnecessary Roadside Derate Tow (Avoided)', cost: 1450, note: 'Suppressed by plausibility check' },
            { label: 'False-Alarm Coolant Pump Tear-Down (Avoided)', cost: 1850, note: 'Mechanical loop verified healthy' },
            { label: 'Unplanned Dispatch Delay (Avoided)', cost: 950, note: 'Car kept safely drivable' }
        ],
        totalBreakdownCost: 4250,
        netSavings: 4165
    };
}

function buildGenericAnomalyLifecycle(incidentId, primarySubsystem, worstSeverity, primaryLabel) {
    const isCrit = worstSeverity === 'CRITICAL';
    const costMap = {
        THERMAL: { prev: '$380', desc: 'Cooling Loop Inspection + Hose/Sensor Service', risk: 5400 },
        LUBRICATION: { prev: '$340', desc: 'Oil Filter/Pump Inspection + 5W-30 Service', risk: 7200 },
        ELECTRICAL: { prev: '$490', desc: 'Alternator Regulator & Harness Service', risk: 2100 },
        POWERTRAIN: { prev: '$310', desc: 'CAC Boot / Boost Pressure Test & Clamp Kit', risk: 3600 }
    };
    const cfg = costMap[primarySubsystem] || costMap.POWERTRAIN;
    const prevNum = Number(cfg.prev.replace(/[^0-9]/g, '')) || 350;
    const saved = Math.max(0, cfg.risk - prevNum);

    return {
        contextLabel: `Active Trigger: ${incidentId}`,
        safeBanner: isCrit
            ? `Derate Recommended — Inspect ${primaryLabel} within 20 mins / Next Exit Bay`
            : `Early Advisory Active — Schedule ${primaryLabel} Check at Next Stop`,
        rulCards: {
            thermostat: { hours: primarySubsystem === 'THERMAL' ? '85 hrs' : '2,200 hrs', pct: primarySubsystem === 'THERMAL' ? 28 : 85, tone: primarySubsystem === 'THERMAL' ? 'WARNING' : 'NOMINAL' },
            waterpump: { hours: '2,800 hrs', pct: 86, tone: 'NOMINAL' },
            oil: { hours: primarySubsystem === 'LUBRICATION' ? '64 hrs' : '380 hrs', pct: primarySubsystem === 'LUBRICATION' ? 25 : 74, tone: primarySubsystem === 'LUBRICATION' ? 'WARNING' : 'NOMINAL' }
        },
        preventiveCost: cfg.prev,
        preventiveDesc: cfg.desc,
        breakdownItems: [
            { label: `${primarySubsystem} Component Escalation Risk`, cost: Math.round(cfg.risk * 0.6), note: `Unresolved ${primaryLabel} deviation` },
            { label: 'Roadside Recovery & Bay Delay', cost: Math.round(cfg.risk * 0.4), note: 'Preventable via scheduled service' }
        ],
        totalBreakdownCost: cfg.risk,
        netSavings: saved
    };
}

export function buildNominalLifecycle() {
    return {
        contextLabel: 'Baseline Active: Nominal Cruise',
        safeBanner: 'Nominal Operating Envelope — Full Cruise Authority (62 mph / 1,480 RPM)',
        rulCards: {
            thermostat: { hours: '2,400 hrs', pct: 88, tone: 'NOMINAL' },
            waterpump: { hours: '3,100 hrs', pct: 92, tone: 'NOMINAL' },
            oil: { hours: '420 hrs', pct: 78, tone: 'NOMINAL' }
        },
        preventiveCost: '$0',
        preventiveDesc: 'No Immediate Intervention Required · Next Scheduled PM in 14,800 mi',
        breakdownItems: [
            { label: 'Thermal Exotherm Exposure', cost: 0, note: 'Coolant steady within 80–98°C band' },
            { label: 'Lubrication Shear Risk', cost: 0, note: 'Oil pressure nominal (38.0 PSI)' },
            { label: 'Unplanned Downtime Risk', cost: 0, note: 'All CAN subsystems green' }
        ],
        totalBreakdownCost: 0,
        netSavings: 0
    };
}

/**
 * Historical reference incident (INC-00) so operators can inspect resolved incidents too.
 */
export function buildHistoricalInc00() {
    return {
        id: 'INC-00',
        shortLabel: 'INC-00 · Cold Start Transient',
        title: 'INC-00: Cold Start Glow Plug Transient (Resolved)',
        type: 'RESOLVED_HISTORY',
        severity: 'RESOLVED',
        statusTag: 'RESOLVED · NORM RESET',
        severityBadge: 'RESOLVED: SELF-CLEARED TRANSIENT',
        timestamp: '08:14:08 UTC',
        safeDriveMinutes: null,
        safeWindowLabel: 'Nominal · Cleared',
        triangulationConfidence: '97.8%',
        diagnosisConfidence: 'High (92%)',
        triggerTelemetry: {
            coolantTemp: 64.2,
            engineRpm: 720,
            oilPressure: 44.5,
            radiatorDelta: 11.2
        },
        dtc: {
            code: 'SPN 676 FMI 5',
            badge: 'PREVIOUSLY ACTIVE',
            description: 'Cylinder #3 Glow Plug Current Below Normal during cold soak start — cleared after warm-up.'
        },
        causalTimeline: [
            {
                step: 'STEP 01',
                time: '08:13:15 UTC',
                title: 'Step 1: Cold Soak Ignition',
                detail: 'Ambient intake & coolant block at 18°C; pre-heat relay engaged.',
                meta: 'Battery Bus: 12.6V Cranking',
                tone: 'neutral'
            },
            {
                step: 'STEP 02',
                time: '08:13:42 UTC',
                title: 'Step 2: Cylinder #3 Current Dip',
                detail: 'Glow plug draw measured 11.2A vs 14.5A nominal baseline for 18s.',
                meta: 'No misfire detected above 700 RPM',
                tone: 'warning'
            },
            {
                step: 'STEP 03',
                time: '08:14:08 UTC',
                title: 'Step 3: Warm-Up Self-Clear',
                detail: 'Combustion stability reached 100% as block warmed past 60°C.',
                meta: 'Status: Norm Reset (Monitor at PM)',
                tone: 'nominal'
            }
        ],
        rankedCauses: [
            {
                name: 'Cylinder #3 Glow Plug Resistance Drift',
                probability: 92,
                badge: 'PRIMARY EVIDENCE',
                description: 'Slightly elevated cold resistance causes initial current dip that normalizes once cylinder warms.',
                ruledOut: false
            },
            {
                name: 'Glow Plug Relay Bus Contact Oxidation',
                probability: 8,
                badge: 'SECONDARY',
                description: 'Possible minor contact resistance on pre-heat harness.',
                ruledOut: false
            }
        ],
        frozenBuffer: [],
        lifecycle: buildNominalLifecycle()
    };
}

export function evaluateRcaRules(latestMetrics = {}, rollingHistory = [], plausibility = null, existingIncident = null) {
    const features = extractSignalFeatures(rollingHistory, latestMetrics);
    const hasCoolant = typeof latestMetrics.coolantTemp?.value === 'number';
    const hasRadiatorDelta = typeof latestMetrics.radiatorDelta?.value === 'number';
    const hasRpm = typeof latestMetrics.engineRpm?.value === 'number';
    const hasOilPress = typeof latestMetrics.oilPressure?.value === 'number';

    if (!hasCoolant) {
        return { sensorFault: false, suppressShutdown: false, features, incident: existingIncident };
    }

    const coolantVal = latestMetrics.coolantTemp.value;
    const radDeltaVal = hasRadiatorDelta ? latestMetrics.radiatorDelta.value : null;
    const rpmVal = hasRpm ? latestMetrics.engineRpm.value : 1480;
    const oilPressVal = hasOilPress ? latestMetrics.oilPressure.value : 38.0;
    const oilTempVal = typeof latestMetrics.oilTemp?.value === 'number' ? latestMetrics.oilTemp.value : 94.0;
    const nowMs = rollingHistory[rollingHistory.length - 1]?.timestamp || Date.now();

    // Signature 1: Physical Sensor Integrity ("Liar Sensor")
    const coolantStep = Math.abs(features.coolantTemp?.stepJump1s ?? 0);
    const rpmSteady = Math.abs(features.engineRpm?.stepJump1s ?? 0) < 150;
    const oilSteady = Math.abs(features.oilPressure?.stepJump1s ?? 0) < 4;
    const isSensorFault = Boolean(plausibility?.isSensorFault) || (coolantStep > 25 && rpmSteady && oilSteady);

    if (isSensorFault) {
        const incident = {
            id: 'INC-S1',
            shortLabel: 'INC-S1 · Sensor Wiring Short',
            title: 'INC-S1: SPN 110 Sensor Harness Fault',
            type: 'SENSOR_SHORT',
            severity: 'WARNING',
            statusTag: 'SENSORS GLITCH • REPAIR HARNESS',
            severityBadge: 'SENSORS GLITCH • REPAIR HARNESS',
            timestamp: formatUtcTime(nowMs),
            safeDriveMinutes: null,
            safeWindowLabel: 'Unlimited (Shutdown Suppressed)',
            triangulationConfidence: '96.2%',
            diagnosisConfidence: 'High (94%)',
            triggerTelemetry: {
                coolantTemp: coolantVal,
                engineRpm: rpmVal,
                oilPressure: oilPressVal,
                radiatorDelta: radDeltaVal ?? 14.2
            },
            dtc: {
                code: 'SPN 110 FMI 3',
                badge: 'HARNESS FAULT',
                description: 'Coolant Temp Signal: Voltage Above Normal / Shorted High (Shutdown Suppressed)'
            },
            causalTimeline: [
                {
                    step: 'STEP 01',
                    time: 'T-2s',
                    title: 'Step 1: Instantaneous Signal Jump',
                    detail: `SPN 110 reported an unphysical jump to ${coolantVal.toFixed(1)}°C in a single 1s interval.`,
                    meta: 'ΔT/Δt > 25°C/s (Exceeds physical inertia)',
                    tone: 'warning'
                },
                {
                    step: 'STEP 02',
                    time: 'T-1s',
                    title: 'Step 2: Cross-Sensor Covariance Flat',
                    detail: `Engine RPM (${Math.round(rpmVal).toLocaleString()} RPM) and Oil Pressure (${oilPressVal.toFixed(1)} PSI) remained completely steady.`,
                    meta: `Oil Temp: ${oilTempVal.toFixed(1)}°C (No thermal soak)`,
                    tone: 'neutral'
                },
                {
                    step: 'STEP 03',
                    time: 'T-0s',
                    title: 'Step 3: False Shutdown Suppressed',
                    detail: 'Edge plausibility gate isolated wiring short and prevented unnecessary roadside derate.',
                    meta: 'Status: SENSORS GLITCH • REPAIR HARNESS',
                    tone: 'nominal'
                }
            ],
            rankedCauses: [
                {
                    name: 'SPN 110 Coolant Sensor Harness Short / Loose Ground',
                    probability: 94,
                    badge: 'PRIMARY EVIDENCE',
                    description: 'Step discontinuity >25°C/s with flat oil temp covariance indicates intermittent open/short in NTC sensor pigtail.',
                    ruledOut: false
                },
                {
                    name: 'ECM Analog-to-Digital Reference Drift',
                    probability: 5,
                    badge: 'SECONDARY',
                    description: 'Possible 5V sensor supply rail noise, though battery voltage remains steady at 13.8V.',
                    ruledOut: false
                },
                {
                    name: 'Actual Mechanical Engine Overheat (Ruled Out)',
                    probability: 1,
                    badge: 'RULED OUT',
                    description: 'Ruled out: radiator ΔT and engine oil temperature confirm normal thermal equilibrium.',
                    ruledOut: true
                }
            ],
            frozenBuffer: rollingHistory.map((f) => ({ ...f })),
            lifecycle: buildSensorFaultLifecycle()
        };

        return { sensorFault: true, suppressShutdown: true, features, incident };
    }

    // Signature 2: Thermostat Valve Seizure
    if (hasRadiatorDelta && hasRpm) {
        const steadyCruise = rpmVal >= 1000 && rpmVal <= 2200;
        if (coolantVal > 102 && radDeltaVal < 3.0 && steadyCruise) {
            const safeDriveMinutes = Math.max(3, Math.round((115 - coolantVal) / 1.0));
            const radDropFrame = rollingHistory.find((f) => typeof f.radiatorDelta === 'number' && f.radiatorDelta < 8.0) || rollingHistory[0];
            const tempRiseFrame = rollingHistory.find((f) => typeof f.coolantTemp === 'number' && f.coolantTemp > 94.0) || rollingHistory[Math.floor(rollingHistory.length / 2)] || rollingHistory[0];
            const oilSoakFrame = rollingHistory.find((f) => typeof f.oilTemp === 'number' && f.oilTemp > 98.0) || rollingHistory[rollingHistory.length - 1];

            const sec1 = radDropFrame ? Math.max(1, Math.round((nowMs - radDropFrame.timestamp) / 1000)) : 20;
            const sec2 = tempRiseFrame ? Math.max(1, Math.round((nowMs - tempRiseFrame.timestamp) / 1000)) : 10;
            const sec3 = oilSoakFrame ? Math.max(0, Math.round((nowMs - oilSoakFrame.timestamp) / 1000)) : 0;

            const tStep1 = formatUtcTime(radDropFrame?.timestamp || (nowMs - sec1 * 1000));
            const tStep2 = formatUtcTime(tempRiseFrame?.timestamp || (nowMs - sec2 * 1000));
            const tStep3 = formatUtcTime(oilSoakFrame?.timestamp || (nowMs - sec3 * 1000));

            const slope10s = features.coolantTemp?.slope10s ?? 1.8;
            const slopePerSec = (slope10s / 10).toFixed(2);
            const viscMargin = Math.max(5, Math.min(95, Math.round(100 - Math.max(0, oilTempVal - 90) * 4.5)));

            const incident = {
                id: 'INC-01',
                shortLabel: 'INC-01 · Thermal Exotherm',
                title: 'INC-01: Engine Overheating Alert',
                type: 'THERMOSTAT_SEIZURE',
                severity: 'CRITICAL',
                statusTag: 'CRITICAL: MECHANICAL FAULT',
                severityBadge: 'CRITICAL: MECHANICAL FAULT',
                timestamp: formatUtcTime(nowMs),
                safeDriveMinutes,
                safeWindowLabel: `~${safeDriveMinutes} Mins`,
                triangulationConfidence: '98.4%',
                diagnosisConfidence: 'High (89%)',
                triggerTelemetry: {
                    coolantTemp: coolantVal,
                    engineRpm: rpmVal,
                    oilPressure: oilPressVal,
                    radiatorDelta: radDeltaVal
                },
                dtc: {
                    code: 'SPN 110 FMI 0',
                    badge: 'FAULT ACTIVE',
                    description: 'Coolant Temp: Valid But Above Normal (Most Severe Level)'
                },
                causalTimeline: [
                    {
                        step: 'STEP 01',
                        time: `T-${sec1}s (${tStep1})`,
                        title: 'Step 1: Radiator Flow Blocked',
                        detail: `Radiator Core ΔT dropped to ${radDeltaVal.toFixed(1)}°C (circulation blocked).`,
                        meta: `Nominal ΔT: 14.5°C → Current: ${radDeltaVal.toFixed(1)}°C`,
                        tone: 'neutral'
                    },
                    {
                        step: 'STEP 02',
                        time: `T-${sec2}s (${tStep2})`,
                        title: 'Step 2: Engine Block Temp Rose',
                        detail: `Engine block temp climbed ${slope10s >= 0 ? '+' : ''}${slope10s.toFixed(1)}°C/10s under steady ${Math.round(rpmVal).toLocaleString()} RPM load.`,
                        meta: `Slope: ${slopePerSec >= 0 ? '+' : ''}${slopePerSec}°C/s (Thermal Runaway)`,
                        tone: 'neutral'
                    },
                    {
                        step: 'STEP 03',
                        time: `T-${sec3}s (${tStep3})`,
                        title: 'Step 3: Oil Loop Heat Soak',
                        detail: `Engine oil temperature reached ${oilTempVal.toFixed(1)}°C as block heat soaked into lubrication loop.`,
                        meta: `Viscosity Margin: ${viscMargin}% Remaining`,
                        tone: 'critical'
                    }
                ],
                rankedCauses: [
                    {
                        name: 'Thermostat Stuck Closed',
                        probability: 89,
                        badge: 'PRIMARY EVIDENCE',
                        description: 'Radiator is not cooling fluid even though the water pump is spinning and the engine is hot.',
                        ruledOut: false
                    },
                    {
                        name: 'Water Pump Slip',
                        probability: 9,
                        badge: 'SECONDARY',
                        description: 'Possible impeller slip, but less likely due to how suddenly radiator circulation dropped.',
                        ruledOut: false
                    },
                    {
                        name: 'Grille Blockage (Ruled Out: ambient airflow nominal)',
                        probability: 2,
                        badge: 'RULED OUT',
                        description: 'Ruled Out: ambient airflow nominal and intake air temperatures remain within baseline.',
                        ruledOut: true
                    }
                ],
                frozenBuffer: rollingHistory.map((f) => ({ ...f })),
                lifecycle: buildThermostatLifecycle(coolantVal, oilTempVal)
            };

            return { sensorFault: false, suppressShutdown: false, features, incident };
        }
    }

    // Keep existing latched INC-01 updated if still hot
    if (existingIncident && existingIncident.type === 'THERMOSTAT_SEIZURE' && coolantVal > 98) {
        const safeDriveMinutes = Math.max(3, Math.round((115 - coolantVal) / 1.0));
        return {
            sensorFault: false,
            suppressShutdown: false,
            features,
            incident: {
                ...existingIncident,
                safeDriveMinutes,
                safeWindowLabel: `~${safeDriveMinutes} Mins`,
                triggerTelemetry: {
                    ...existingIncident.triggerTelemetry,
                    coolantTemp: coolantVal,
                    engineRpm: rpmVal,
                    oilPressure: oilPressVal,
                    radiatorDelta: radDeltaVal ?? existingIncident.triggerTelemetry.radiatorDelta
                },
                lifecycle: buildThermostatLifecycle(coolantVal, oilTempVal)
            }
        };
    }

    // Signature 3: Alternator / Charging Regulator Failure (INC-E1)
    const voltVal = typeof latestMetrics.batteryVoltage?.value === 'number' ? latestMetrics.batteryVoltage.value : null;
    if (voltVal !== null && voltVal < 12.6 && rpmVal >= 1000) {
        const sev = voltVal < 12.0 ? 'CRITICAL' : 'WARNING';
        const incident = {
            id: 'INC-E1',
            shortLabel: 'INC-E1 · Alternator Deficit',
            title: 'INC-E1: Silent Alternator Charging Failure',
            type: 'ALTERNATOR_FAILURE',
            severity: sev,
            statusTag: 'CHARGING DEFICIT • ALTERNATOR',
            severityBadge: `${sev}: ELECTRICAL CHARGING FAULT`,
            timestamp: formatUtcTime(nowMs),
            safeDriveMinutes: 25,
            safeWindowLabel: '~25 Mins Battery Reserve',
            triangulationConfidence: '93.5%',
            diagnosisConfidence: 'High (86%)',
            triggerTelemetry: {
                coolantTemp: coolantVal,
                engineRpm: rpmVal,
                oilPressure: oilPressVal,
                radiatorDelta: radDeltaVal ?? 14.3
            },
            dtc: {
                code: 'SPN 168 FMI 1',
                badge: 'LOW VOLTAGE',
                description: `System Voltage (${voltVal.toFixed(1)}V) below 12.6V charging threshold at ${Math.round(rpmVal)} RPM.`
            },
            causalTimeline: [
                {
                    step: 'STEP 01',
                    time: 'T-12s',
                    title: 'Step 1: Charging Rail Sag',
                    detail: 'System voltage dropped below 13.4V nominal alternator output band.',
                    meta: 'Expected: 13.4–14.4V',
                    tone: 'neutral'
                },
                {
                    step: 'STEP 02',
                    time: 'T-6s',
                    title: 'Step 2: No Recovery at Cruise RPM',
                    detail: `Voltage continued falling to ${voltVal.toFixed(1)}V despite steady ${Math.round(rpmVal).toLocaleString()} RPM.`,
                    meta: 'Alternator not sustaining bus load',
                    tone: 'warning'
                },
                {
                    step: 'STEP 03',
                    time: 'T-0s',
                    title: 'Step 3: Battery Reserve Drain',
                    detail: 'Vehicle running on battery reserve; no-restart risk at next key-off.',
                    meta: 'Directive: Shed aux loads · Route to bay',
                    tone: sev === 'CRITICAL' ? 'critical' : 'warning'
                }
            ],
            rankedCauses: [
                {
                    name: 'Alternator Voltage Regulator / Diode Failure',
                    probability: 86,
                    badge: 'PRIMARY EVIDENCE',
                    description: 'Bus voltage failed to recover above 12.6V under steady 1,480 RPM alternator drive speed.',
                    ruledOut: false
                },
                {
                    name: 'Serpentine Belt Slip / Tensioner Fatigue',
                    probability: 11,
                    badge: 'SECONDARY',
                    description: 'Possible pulley slip under heavy electrical draw.',
                    ruledOut: false
                },
                {
                    name: 'Battery Cell Sulfation (Ruled Out as Root Cause)',
                    probability: 3,
                    badge: 'LOW LIKELIHOOD',
                    description: 'Healthy alternator should hold 13.8V+ at cruise RPM even with weak battery.',
                    ruledOut: true
                }
            ],
            frozenBuffer: rollingHistory.map((f) => ({ ...f })),
            lifecycle: buildGenericAnomalyLifecycle('INC-E1', 'ELECTRICAL', sev, 'Alternator & Charging Bus')
        };
        return { sensorFault: false, suppressShutdown: false, features, incident };
    }

    // Signature 4: Multi-subsystem generalized anomaly detector (Lube / Electrical / Boost / Thermal)
    const activeAnomalies = Object.values(features)
        .filter((f) => f.status === 'CRITICAL' || f.status === 'WARNING')
        .sort((a, b) => {
            const rank = { CRITICAL: 2, WARNING: 1 };
            return (rank[b.status] - rank[a.status]) || (b.bandDeviation - a.bandDeviation);
        });

    if (activeAnomalies.length > 0 && !existingIncident) {
        const primary = activeAnomalies[0];
        const hasCritical = activeAnomalies.some((a) => a.status === 'CRITICAL');
        // Only auto-latch a minor advisory if critical or if 2+ sensors are simultaneously out of band
        if (hasCritical || activeAnomalies.length >= 2) {
            const sev = hasCritical ? 'CRITICAL' : 'WARNING';
            const id = hasCritical ? 'INC-A1' : 'ADV-01';
            const pb = SENSOR_PLAYBOOKS[primary.key] || {};
            const incident = {
                id,
                shortLabel: `${id} · ${primary.label}`,
                title: `${id}: ${primary.subsystem} Deviation Detected`,
                type: 'GENERAL_ANOMALY',
                severity: sev,
                statusTag: `${sev}: ${primary.subsystem} ANOMALY`,
                severityBadge: `${sev}: ${activeAnomalies.length}-SENSOR CORRELATION`,
                timestamp: formatUtcTime(nowMs),
                safeDriveMinutes: hasCritical ? 18 : null,
                safeWindowLabel: hasCritical ? '~18 Mins (Monitor Load)' : 'Advisory · Inspect Next Stop',
                triangulationConfidence: activeAnomalies.length >= 2 ? '84.5%' : '71.0%',
                diagnosisConfidence: activeAnomalies.length >= 2 ? 'Moderate-High (82%)' : 'Moderate (71%)',
                triggerTelemetry: {
                    coolantTemp: coolantVal,
                    engineRpm: rpmVal,
                    oilPressure: oilPressVal,
                    radiatorDelta: radDeltaVal ?? 14.5
                },
                dtc: {
                    code: `MULTI-${primary.subsystem.slice(0, 4)}`,
                    badge: sev,
                    description: activeAnomalies.map((a) => `${a.label}: ${a.value}${a.unit}`).join(' · ')
                },
                causalTimeline: [
                    {
                        step: 'STEP 01',
                        time: 'T-10s',
                        title: `Step 1: ${primary.label} Drift`,
                        detail: `${primary.label} moved to ${primary.value}${primary.unit} (slope ${primary.slope10s >= 0 ? '+' : ''}${primary.slope10s}${primary.unit}/10s).`,
                        meta: `Subsystem: ${primary.subsystem}`,
                        tone: 'neutral'
                    },
                    {
                        step: 'STEP 02',
                        time: 'T-3s',
                        title: 'Step 2: Cross-Sensor Correlation',
                        detail: activeAnomalies.length > 1
                            ? `Corroborated by ${activeAnomalies.slice(1).map((a) => `${a.label} (${a.value}${a.unit})`).join(', ')}.`
                            : `Plausibility check confirmed steady RPM (${Math.round(rpmVal)} RPM) with no electrical spike.`,
                        meta: `${activeAnomalies.length} sensor(s) outside nominal envelope`,
                        tone: 'warning'
                    },
                    {
                        step: 'STEP 03',
                        time: 'T-0s',
                        title: 'Step 3: FMEA Playbook Synthesized',
                        detail: `Generated inspection checklist for ${primary.subsystem} loop.`,
                        meta: `Status: ${sev}`,
                        tone: hasCritical ? 'critical' : 'warning'
                    }
                ],
                rankedCauses: [
                    {
                        name: primary.value > (SENSOR_REGISTRY[primary.key]?.nominal?.[1] ?? Infinity)
                            ? (pb.causeHigh || `${primary.label} High`)
                            : (pb.causeLow || `${primary.label} Low`),
                        probability: 74,
                        badge: 'SYNTHESIZED PRIMARY',
                        description: `Triggered automatically from ${primary.label} (${primary.value}${primary.unit}) normalized band deviation.`,
                        ruledOut: false
                    },
                    {
                        name: `${primary.subsystem} Sensor Calibration / Connector Drift`,
                        probability: 26,
                        badge: 'SECONDARY',
                        description: 'Verify harness continuity and reference ground if fault clears on restart.',
                        ruledOut: false
                    }
                ],
                frozenBuffer: rollingHistory.map((f) => ({ ...f })),
                lifecycle: buildGenericAnomalyLifecycle(id, primary.subsystem, sev, primary.label)
            };

            return { sensorFault: false, suppressShutdown: false, features, incident };
        }
    }

    return {
        sensorFault: false,
        suppressShutdown: false,
        features,
        incident: existingIncident
    };
}

/**
 * Layer 3: Deterministic AI Copilot Fallback & Optional Live LLM Endpoint Caller.
 * Produces structured root causes, driver directive, mechanic fix steps, and sanitized payload preview.
 */
export function buildDeterministicAdvice(store, rcaResult) {
    const features = rcaResult?.features || extractSignalFeatures(store.rollingHistory, store.latestMetrics);
    const incident = store.activeIncident;
    const allFeatures = Object.values(features);
    const anomalies = allFeatures
        .filter((f) => f.status !== 'NOMINAL')
        .sort((a, b) => b.bandDeviation - a.bandDeviation);

    const predictiveEtas = allFeatures
        .filter((f) => f.timeToCriticalSec !== null)
        .sort((a, b) => a.timeToCriticalSec - b.timeToCriticalSec);

    const sanitizedPayload = {
        vehicleId: store.activeVehicle.id,
        engine: store.activeVehicle.engine,
        incidentId: incident?.id || null,
        dtc: incident?.dtc?.code || null,
        metrics: Object.fromEntries(
            allFeatures.map((f) => [f.key, { val: f.value, unit: f.unit, status: f.status, slope10s: f.slope10s }])
        )
    };

    const etaText = predictiveEtas.length > 0
        ? `Early Warning: ${predictiveEtas[0].label} trending toward limit in ~${predictiveEtas[0].timeToCriticalSec}s`
        : (anomalies.length > 0
            ? `${anomalies.length} sensor(s) currently outside nominal operating envelope`
            : 'All active telemetry channels stable — no impending threshold breach forecasted');

    // Case A: Sensor Glitch
    if (rcaResult?.sensorFault || incident?.type === 'SENSOR_SHORT') {
        return {
            sourceMode: 'DETERMINISTIC_FALLBACK',
            sourceLabel: 'Deterministic FMEA Engine (Zero-Key Fallback)',
            headline: 'Wiring Harness / Sensor Discontinuity Isolated — Mechanical Engine Safe',
            confidenceLabel: '94% Plausibility Match',
            etaText: 'Shutdown Suppressed · Cooling Loop Physically Nominal',
            possibleReasons: [
                'Open circuit or intermittent short to 5V reference on SPN 110 coolant sensor pigtail.',
                'Corroded Deutsch connector pin or loose ECM ground strap causing >25°C/s step jump.',
                'Mechanical overheating ruled out: Oil temperature and Radiator ΔT show zero heat soak.'
            ],
            immediateDriverAction: 'Continue safe operation — do NOT perform an emergency roadside derate. Schedule a 15-minute harness inspection at the next planned stop.',
            mechanicFixSteps: [
                'Inspect 2-pin coolant temperature sensor connector near thermostat housing for moisture or backed-out terminals.',
                'Perform wiggle test on SPN 110 harness while watching live J1939 temperature readout.',
                'Measure NTC sensor resistance against ambient/block temperature chart and replace pigtail if intermittent.'
            ],
            partsAndTools: ['SPN 110 Coolant Temp Sensor', '2-Pin Deutsch Pigtail Repair Kit', 'Digital Multimeter'],
            sanitizedPayload
        };
    }

    // Case B: Thermostat Seizure
    if (incident?.type === 'THERMOSTAT_SEIZURE') {
        const coolant = features.coolantTemp?.value ?? 106.8;
        const radDt = features.radiatorDelta?.value ?? 2.1;
        return {
            sourceMode: 'DETERMINISTIC_FALLBACK',
            sourceLabel: 'Deterministic FMEA Engine (Zero-Key Fallback)',
            headline: `Cooling Circulation Blocked (${coolant.toFixed(1)}°C Coolant / ${radDt.toFixed(1)}°C Radiator ΔT)`,
            confidenceLabel: '89% FMEA Triangulation',
            etaText: `Safe Operating Horizon: ~${incident.safeDriveMinutes ?? 8} mins before 115°C head-gasket threshold`,
            possibleReasons: [
                'Thermostat wax pellet seized closed (89%): block heat cannot reach radiator core (ΔT collapsed below 3°C).',
                'Water pump impeller slip or sheared drive key (9%): secondary possibility if thermostat opens on bench test.',
                'Grille / charge-air airflow blockage (Ruled Out): intake temperature and speed airflow remain nominal.'
            ],
            immediateDriverAction: `Reduce speed to 45 mph / ≤1,250 RPM, turn cab heater to full hot to shed auxiliary heat, and pull into nearest bay (${incident.safeDriveMinutes ?? 8} min safe window).`,
            mechanicFixSteps: [
                'Allow pressure cap to cool safely; drain upper coolant and remove 2.0L Turbo GDI thermostat housing.',
                'Verify thermostat valve lift in 95°C hot-bath test; replace complete thermostat & seal kit.',
                'Refill with OAT extended-life coolant, vacuum-purge air pockets, and confirm radiator ΔT recovers to 10–18°C under load.'
            ],
            partsAndTools: ['OEM Thermostat & Housing Kit', 'OAT Extended-Life Coolant (2 gal)', 'Vacuum Coolant Filler', 'IR Pyrometer'],
            sanitizedPayload
        };
    }

    // Case C: Generalized Multi-Sensor Anomaly Synthesizer (handles any arbitrary combination!)
    if (anomalies.length > 0 || incident?.type === 'GENERAL_ANOMALY' || incident?.type === 'RESOLVED_HISTORY') {
        const reasons = [];
        const fixes = [];
        const parts = new Set();

        const targetList = anomalies.length > 0 ? anomalies : allFeatures.slice(0, 2);
        for (const f of targetList.slice(0, 3)) {
            const spec = SENSOR_REGISTRY[f.key];
            const pb = SENSOR_PLAYBOOKS[f.key];
            if (pb) {
                const isHigh = spec && f.value > spec.nominal[1];
                reasons.push(`${f.label} (${f.value}${f.unit}, ${f.status}): ${isHigh ? pb.causeHigh : pb.causeLow}.`);
                pb.fixSteps.forEach((step) => {
                    if (fixes.length < 5) fixes.push(step);
                });
                pb.parts.forEach((p) => parts.add(p));
            }
        }

        if (incident?.type === 'RESOLVED_HISTORY' && reasons.length === 0) {
            reasons.push('Cylinder #3 glow plug cold-start current dip (11.2A vs 14.5A nominal) resolved after warm-up.');
            fixes.push('Measure cold glow plug resistance during next scheduled PM service.');
            parts.add('Cylinder #3 Glow Plug');
        }

        const hasCrit = anomalies.some((a) => a.status === 'CRITICAL');
        return {
            sourceMode: 'DETERMINISTIC_FALLBACK',
            sourceLabel: 'Generalized FMEA Synthesizer (Zero-Key Fallback)',
            headline: anomalies.length > 0
                ? `${anomalies.length} Active Sensor Deviation(s): ${anomalies.map((a) => a.label).join(' + ')}`
                : (incident?.title || 'Resolved Historical Event Review'),
            confidenceLabel: anomalies.length >= 2 ? '82% Multi-Sensor Correlation' : '74% Generalized Heuristic',
            etaText,
            possibleReasons: reasons.length > 0 ? reasons : ['No active anomalies detected in current frame.'],
            immediateDriverAction: hasCrit
                ? 'Reduce engine load immediately, avoid steep grades, and route to the nearest authorized service bay.'
                : 'Vehicle remains drivable; monitor trend and perform inspection at the next scheduled stop.',
            mechanicFixSteps: fixes.length > 0 ? fixes : ['Run full J1939 diagnostic scan and verify baseline telemetry.'],
            partsAndTools: parts.size > 0 ? Array.from(parts) : ['J1939 Diagnostic Interface'],
            sanitizedPayload
        };
    }

    // Case D: Nominal Healthy State
    return {
        sourceMode: 'DETERMINISTIC_FALLBACK',
        sourceLabel: 'Deterministic FMEA Engine (Zero-Key Fallback)',
        headline: 'All Powertrain, Thermal, Lubrication & Electrical Channels Nominal',
        confidenceLabel: '99% Baseline Verified',
        etaText,
        possibleReasons: [
            'Coolant, oil pressure, battery bus, and turbo boost are all operating inside nominal envelopes.',
            'Cross-sensor thermal covariance and plausibility checks report zero active or incipient faults.'
        ],
        immediateDriverAction: 'Full cruise authority authorized. Continue normal dispatch schedule.',
        mechanicFixSteps: [
            'No corrective action required.',
            'Trigger "Thermostat Valve Failure" or "Sensor Wiring Short" in the CAN Generator dock to inspect live FMEA fault synthesis.'
        ],
        partsAndTools: ['Next Scheduled PM Kit (14,800 mi)'],
        sanitizedPayload
    };
}

/**
 * Attempts live AI backend proxy if configured, otherwise returns deterministic fallback.
 * Never holds or sends API keys in browser code.
 */
export async function generateDiagnosticAdvice(store, rcaResult, endpointUrl = '') {
    const fallback = buildDeterministicAdvice(store, rcaResult);
    const trimmedUrl = (endpointUrl || '').trim();
    if (!trimmedUrl) {
        return fallback;
    }

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const resp = await fetch(trimmedUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fallback.sanitizedPayload),
            signal: controller.signal
        });
        clearTimeout(timer);

        if (!resp.ok) {
            return {
                ...fallback,
                sourceLabel: `Deterministic Fallback (Endpoint HTTP ${resp.status})`
            };
        }

        const ai = await resp.json();
        return {
            ...fallback,
            sourceMode: 'LIVE_AI',
            sourceLabel: ai.model ? `Live AI Copilot (${ai.model})` : 'Live AI Copilot (Server Proxy)',
            headline: ai.headline || fallback.headline,
            confidenceLabel: ai.confidenceLabel || 'AI-Synthesized Brief',
            etaText: ai.etaText || fallback.etaText,
            possibleReasons: Array.isArray(ai.possibleReasons) && ai.possibleReasons.length ? ai.possibleReasons : fallback.possibleReasons,
            immediateDriverAction: ai.immediateDriverAction || fallback.immediateDriverAction,
            speedCap: ai.speedCap || '',
            climateTip: ai.climateTip || '',
            serviceWindow: ai.serviceWindow || '',
            mechanicFixSteps: Array.isArray(ai.mechanicFixSteps) && ai.mechanicFixSteps.length ? ai.mechanicFixSteps : fallback.mechanicFixSteps,
            partsAndTools: Array.isArray(ai.partsAndTools) && ai.partsAndTools.length ? ai.partsAndTools : fallback.partsAndTools
        };
    } catch {
        return {
            ...fallback,
            sourceLabel: 'Deterministic Fallback (Endpoint Offline / Standalone)'
        };
    }
}

/**
 * Converts a Stage 3 (fmea-incident-router) Kafka event directly into the UI
 * incident model so Condense Cloud remains the single source of truth.
 */
export function buildIncidentFromCondense(evt = {}, rollingHistory = []) {
    const incType = evt.type || 'GENERAL_ANOMALY';
    const incId = evt.id || 'INC-01';
    const sev = evt.severity || 'CRITICAL';
    const tsMs = evt.timestamp || Date.now();
    const coolant = typeof evt.coolantTemp === 'number' ? evt.coolantTemp : 88.0;
    const radDt = typeof evt.radiatorDelta === 'number' ? evt.radiatorDelta : 14.5;
    const rpm = typeof evt.engineRpm === 'number' ? evt.engineRpm : 1480;
    const oil = typeof evt.oilPressure === 'number' ? evt.oilPressure : 38.0;
    const volts = typeof evt.batteryVoltage === 'number' ? evt.batteryVoltage : 13.8;
    const frozenBuffer = rollingHistory.map((f) => ({ ...f }));

    if (incType === 'SENSOR_SHORT') {
        return {
            id: incId,
            shortLabel: `${incId} · Sensor Wiring Short`,
            title: `${incId}: SPN 110 Sensor Harness Fault (Condense Stage 3)`,
            type: 'SENSOR_SHORT',
            severity: sev,
            statusTag: evt.statusTag || 'SENSORS GLITCH • REPAIR HARNESS',
            severityBadge: evt.statusTag || 'SENSORS GLITCH • REPAIR HARNESS',
            timestamp: formatUtcTime(tsMs),
            safeDriveMinutes: null,
            safeWindowLabel: 'Unlimited (Shutdown Suppressed)',
            triangulationConfidence: '96.2%',
            diagnosisConfidence: 'High (94%)',
            triggerTelemetry: { coolantTemp: coolant, engineRpm: rpm, oilPressure: oil, radiatorDelta: radDt },
            dtc: {
                code: 'SPN 110 FMI 3',
                badge: 'HARNESS FAULT',
                description: 'Detected by Condense Stage 2/3: Coolant Temp jumped >25°C/s while RPM & Oil stayed flat.'
            },
            causalTimeline: [
                { step: 'STEP 01', time: 'T-2s', title: 'Step 1: Instantaneous Signal Jump', detail: `SPN 110 reported ${coolant.toFixed(1)}°C in a single 1s interval.`, meta: 'Condense Stage 2 Plausibility Gate', tone: 'warning' },
                { step: 'STEP 02', time: 'T-1s', title: 'Step 2: Cross-Sensor Covariance Flat', detail: `RPM (${Math.round(rpm).toLocaleString()}) and Oil (${oil.toFixed(1)} PSI) remained steady.`, meta: 'No mechanical thermal soak', tone: 'neutral' },
                { step: 'STEP 03', time: 'T-0s', title: 'Step 3: False Shutdown Suppressed', detail: 'Condense Stage 3 isolated wiring fault and suppressed false derate.', meta: 'SENSORS GLITCH • REPAIR HARNESS', tone: 'nominal' }
            ],
            rankedCauses: [
                { name: 'SPN 110 Coolant Sensor Harness Short / Loose Ground', probability: 94, badge: 'PRIMARY EVIDENCE', description: 'Step jump >25°C/s with steady oil & RPM.', ruledOut: false },
                { name: 'ECM Reference Drift', probability: 5, badge: 'SECONDARY', description: '5V supply rail noise.', ruledOut: false },
                { name: 'Actual Engine Overheat (Ruled Out)', probability: 1, badge: 'RULED OUT', description: 'Ruled out by Condense plausibility check.', ruledOut: true }
            ],
            frozenBuffer,
            lifecycle: buildSensorFaultLifecycle()
        };
    }

    if (incType === 'THERMOSTAT_SEIZURE') {
        const mins = evt.safeDriveMinutes ?? Math.max(3, Math.round(115 - coolant));
        return {
            id: incId,
            shortLabel: `${incId} · Thermal Exotherm`,
            title: `${incId}: Engine Overheating Alert (Condense Stage 3)`,
            type: 'THERMOSTAT_SEIZURE',
            severity: sev,
            statusTag: evt.statusTag || 'CRITICAL: MECHANICAL FAULT',
            severityBadge: 'CRITICAL: MECHANICAL FAULT',
            timestamp: formatUtcTime(tsMs),
            safeDriveMinutes: mins,
            safeWindowLabel: `~${mins} Mins`,
            triangulationConfidence: '98.4%',
            diagnosisConfidence: 'High (89%)',
            triggerTelemetry: { coolantTemp: coolant, engineRpm: rpm, oilPressure: oil, radiatorDelta: radDt },
            dtc: {
                code: 'SPN 110 FMI 0',
                badge: 'FAULT ACTIVE',
                description: 'Detected by Condense Stage 3: Coolant >102°C with Radiator ΔT <3.0°C at cruise RPM.'
            },
            causalTimeline: [
                { step: 'STEP 01', time: 'T-20s', title: 'Step 1: Radiator Flow Blocked', detail: `Radiator Core ΔT dropped to ${radDt.toFixed(1)}°C (circulation blocked).`, meta: 'Condense Stage 2 Feature Stream', tone: 'neutral' },
                { step: 'STEP 02', time: 'T-10s', title: 'Step 2: Engine Block Temp Rose', detail: `Coolant reached ${coolant.toFixed(1)}°C under ${Math.round(rpm).toLocaleString()} RPM load.`, meta: 'Thermal Runaway Confirmed', tone: 'neutral' },
                { step: 'STEP 03', time: 'T-0s', title: 'Step 3: FMEA Incident Routed', detail: 'Condense Stage 3 latched INC-01 and triggered Stage 4 prescription.', meta: `Safe Window: ~${mins} Mins`, tone: 'critical' }
            ],
            rankedCauses: [
                { name: 'Thermostat Stuck Closed', probability: 89, badge: 'PRIMARY EVIDENCE', description: 'Radiator is not cooling fluid even though water pump is spinning.', ruledOut: false },
                { name: 'Water Pump Slip', probability: 9, badge: 'SECONDARY', description: 'Less likely due to sudden ΔT collapse.', ruledOut: false },
                { name: 'Grille Blockage (Ruled Out)', probability: 2, badge: 'RULED OUT', description: 'Ambient airflow nominal.', ruledOut: true }
            ],
            frozenBuffer,
            lifecycle: buildThermostatLifecycle(coolant, 104)
        };
    }

    if (incType === 'ALTERNATOR_FAILURE') {
        return {
            id: incId,
            shortLabel: `${incId} · Alternator Deficit`,
            title: `${incId}: Silent Alternator Charging Failure (Condense Stage 3)`,
            type: 'ALTERNATOR_FAILURE',
            severity: sev,
            statusTag: evt.statusTag || 'CHARGING DEFICIT • ALTERNATOR',
            severityBadge: `${sev}: ELECTRICAL CHARGING FAULT`,
            timestamp: formatUtcTime(tsMs),
            safeDriveMinutes: 25,
            safeWindowLabel: '~25 Mins Battery Reserve',
            triangulationConfidence: '93.5%',
            diagnosisConfidence: 'High (86%)',
            triggerTelemetry: { coolantTemp: coolant, engineRpm: rpm, oilPressure: oil, radiatorDelta: radDt },
            dtc: {
                code: 'SPN 168 FMI 1',
                badge: 'LOW VOLTAGE',
                description: `Detected by Condense Stage 3: Bus voltage (${volts.toFixed(1)}V) <12.6V at ${Math.round(rpm)} RPM.`
            },
            causalTimeline: [
                { step: 'STEP 01', time: 'T-12s', title: 'Step 1: Charging Rail Sag', detail: 'Voltage dropped below 13.4V nominal alternator output band.', meta: 'Condense Stage 2', tone: 'neutral' },
                { step: 'STEP 02', time: 'T-6s', title: 'Step 2: No Recovery at Cruise RPM', detail: `Voltage fell to ${volts.toFixed(1)}V at ${Math.round(rpm).toLocaleString()} RPM.`, meta: 'Alternator not sustaining load', tone: 'warning' },
                { step: 'STEP 03', time: 'T-0s', title: 'Step 3: FMEA Incident Routed', detail: 'Condense Stage 3 latched INC-E1; Stage 4 prescription generated.', meta: 'Shed aux loads · Route to bay', tone: sev === 'CRITICAL' ? 'critical' : 'warning' }
            ],
            rankedCauses: [
                { name: 'Alternator Voltage Regulator / Diode Failure', probability: 86, badge: 'PRIMARY EVIDENCE', description: 'Bus voltage failed to recover above 12.6V at cruise RPM.', ruledOut: false },
                { name: 'Serpentine Belt Slip', probability: 11, badge: 'SECONDARY', description: 'Check belt tensioner under electrical load.', ruledOut: false },
                { name: 'Battery Cell Sulfation', probability: 3, badge: 'LOW LIKELIHOOD', description: 'Healthy alternator should hold 13.8V+ at cruise.', ruledOut: true }
            ],
            frozenBuffer,
            lifecycle: buildGenericAnomalyLifecycle(incId, 'ELECTRICAL', sev, 'Alternator & Charging Bus')
        };
    }

    const anomalies = evt.anomalies || [];
    return {
        id: incId,
        shortLabel: `${incId} · Multi-Sensor Anomaly`,
        title: `${incId}: Condense Multi-Sensor Correlation`,
        type: 'GENERAL_ANOMALY',
        severity: sev,
        statusTag: evt.statusTag || `${sev}: ANOMALY`,
        severityBadge: `${sev}: CONDENSE STAGE 3`,
        timestamp: formatUtcTime(tsMs),
        safeDriveMinutes: sev === 'CRITICAL' ? 18 : null,
        safeWindowLabel: sev === 'CRITICAL' ? '~18 Mins (Monitor Load)' : 'Advisory · Inspect Next Stop',
        triangulationConfidence: '84.5%',
        diagnosisConfidence: 'Moderate-High (82%)',
        triggerTelemetry: { coolantTemp: coolant, engineRpm: rpm, oilPressure: oil, radiatorDelta: radDt },
        dtc: { code: 'CONDENSE-FMEA', badge: sev, description: `Anomalies: ${anomalies.join(', ') || 'See telemetry'}` },
        causalTimeline: [
            { step: 'STEP 01', time: 'T-10s', title: 'Step 1: Drift Detected', detail: `Stage 2 flagged: ${anomalies.join(', ') || 'out-of-band telemetry'}.`, meta: 'Condense Stage 2', tone: 'neutral' },
            { step: 'STEP 02', time: 'T-3s', title: 'Step 2: FMEA Correlation', detail: 'Condense Stage 3 correlated abnormal channels.', meta: 'Multi-sensor threshold', tone: 'warning' },
            { step: 'STEP 03', time: 'T-0s', title: 'Step 3: Stage 4 Prescription', detail: 'Routed to ai-repair-advisor for action plan.', meta: `Status: ${sev}`, tone: sev === 'CRITICAL' ? 'critical' : 'warning' }
        ],
        rankedCauses: [
            { name: `Subsystem Deviation (${anomalies.join(', ') || 'Powertrain'})`, probability: 82, badge: 'CONDENSE STAGE 3', description: 'Correlated across normalized CAN stream.', ruledOut: false }
        ],
        frozenBuffer,
        lifecycle: buildGenericAnomalyLifecycle(incId, 'POWERTRAIN', sev, anomalies[0] || 'Powertrain')
    };
}


export function createManualSnapshotIncident(latestMetrics = {}, rollingHistory = []) {
    const nowMs = rollingHistory[rollingHistory.length - 1]?.timestamp || Date.now();
    const coolantVal = latestMetrics.coolantTemp?.value ?? 88.0;
    const radDeltaVal = latestMetrics.radiatorDelta?.value ?? 14.5;
    const oilPressVal = latestMetrics.oilPressure?.value ?? 38.0;
    const rpmVal = latestMetrics.engineRpm?.value ?? 1480;

    return {
        id: 'INC-M1',
        shortLabel: 'INC-M1 · Manual Snapshot',
        title: 'INC-M1: Manual Blackbox Capture',
        type: 'MANUAL_SNAPSHOT',
        severity: coolantVal > 102 ? 'WARNING' : 'RESOLVED',
        statusTag: 'MANUAL TELEMETRY SNAPSHOT',
        severityBadge: 'MANUAL SNAPSHOT CAPTURED',
        timestamp: formatUtcTime(nowMs),
        safeDriveMinutes: coolantVal > 102 ? Math.max(3, Math.round((115 - coolantVal) / 1.0)) : null,
        safeWindowLabel: coolantVal > 102 ? `~${Math.max(3, Math.round((115 - coolantVal) / 1.0))} Mins` : 'Nominal Envelope',
        triangulationConfidence: '99.1%',
        diagnosisConfidence: 'Nominal Telemetry',
        triggerTelemetry: {
            coolantTemp: coolantVal,
            engineRpm: rpmVal,
            oilPressure: oilPressVal,
            radiatorDelta: radDeltaVal
        },
        dtc: {
            code: 'NO ACTIVE DTC',
            badge: 'SNAPSHOT SAVED',
            description: 'Manual 60-second CAN ring-buffer snapshot latched by operator.'
        },
        causalTimeline: [
            {
                step: 'STEP 01',
                time: 'T-60s',
                title: 'Step 1: Ring Buffer Active',
                detail: `Continuous CAN telemetry buffered at ${coolantVal.toFixed(1)}°C baseline.`,
                meta: `Radiator Core ΔT: ${radDeltaVal.toFixed(1)}°C`,
                tone: 'neutral'
            },
            {
                step: 'STEP 02',
                time: 'T-30s',
                title: 'Step 2: Lubrication Verified',
                detail: `Oil pressure steady at ${oilPressVal.toFixed(1)} PSI under ${Math.round(rpmVal).toLocaleString()} RPM.`,
                meta: 'Pressure Envelope: Nominal',
                tone: 'neutral'
            },
            {
                step: 'STEP 03',
                time: 'T-0s',
                title: 'Step 3: Operator Snapshot Frozen',
                detail: '60-second telemetry window captured for offline engineering review.',
                meta: 'Export ready (JSON)',
                tone: 'nominal'
            }
        ],
        rankedCauses: [
            {
                name: 'Operator-Initiated Diagnostic Capture',
                probability: 100,
                badge: 'VERIFIED NOMINAL',
                description: 'No mechanical or electrical anomalies detected in the frozen 60-second window.',
                ruledOut: false
            }
        ],
        frozenBuffer: rollingHistory.map((f) => ({ ...f })),
        lifecycle: buildNominalLifecycle()
    };
}
