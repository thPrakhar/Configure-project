"""
Condense Stage 3: fmea-incident-router (Transform: Fault & Anomaly Detector)
Consumes stack-overflowed_telemetry-normalized, evaluates deterministic FMEA
signatures, and routes latched incidents to stack-overflowed_incidents.
"""

import time
from typing import Any, Dict, Optional

from common import (
    TOPIC_INCIDENTS,
    TOPIC_TELEMETRY_NORM,
    make_consumer,
    make_producer,
    wait_for_password,
)

"""
Condense Stage 3: fmea-incident-router (Transform: Fault & Anomaly Detector)
Consumes stack-overflowed_telemetry-normalized, evaluates deterministic FMEA
signatures, and routes latched incidents to stack-overflowed_incidents.
"""

import time
from typing import Any, Dict, Optional

from common import (
    TOPIC_INCIDENTS,
    TOPIC_TELEMETRY_NORM,
    make_consumer,
    make_producer,
    wait_for_password,
)

GROUP_ID = "stack-overflowed_stage3-fmea"

# Consecutive-frame counters — prevents noise spikes from flooding incidents topic
_CONSEC: Dict[str, int] = {}
LATCH_FRAMES = 3   # an incident must be detected for N consecutive frames before routing


def evaluate_fmea(enriched: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    vin = enriched.get("vin", "CONNECTED-VEHICLE")
    ts = enriched.get("timestamp", int(time.time() * 1000))
    values = enriched.get("values", {})
    metrics = enriched.get("metrics", {})
    features = enriched.get("features", {})
    sensor_fault = bool(enriched.get("sensorFault"))

    c_val = values.get("coolantTemp")
    r_val = values.get("radiatorDelta")
    rpm_val = values.get("engineRpm", 1480)
    oil_val = values.get("oilPressure", 38.0)

    # --- INC-S1: sensor short / harness fault (immediate — physical impossibility) ---
    if sensor_fault:
        return {
            "id": "INC-S1",
            "vin": vin,
            "timestamp": ts,
            "type": "SENSOR_SHORT",
            "severity": "WARNING",
            "statusTag": "SENSORS GLITCH • REPAIR HARNESS",
            "coolantTemp": c_val,
            "engineRpm": rpm_val,
            "oilPressure": oil_val,
            "values": values,
            "metrics": metrics,
            "features": features,
        }

    # --- INC-01: thermostat seizure (coolant high + radiator delta collapsed) ---
    if c_val is not None and r_val is not None and c_val > 102 and r_val < 3.0 and 1000 <= rpm_val <= 2200:
        return {
            "id": "INC-01",
            "vin": vin,
            "timestamp": ts,
            "type": "THERMOSTAT_SEIZURE",
            "severity": "CRITICAL",
            "statusTag": "CRITICAL: MECHANICAL FAULT",
            "safeDriveMinutes": max(3, round(115 - c_val)),
            "coolantTemp": c_val,
            "radiatorDelta": r_val,
            "engineRpm": rpm_val,
            "oilPressure": oil_val,
            "values": values,
            "metrics": metrics,
            "features": features,
        }

    # --- INC-E1: alternator failure (voltage sag at road speed) ---
    v_val = values.get("batteryVoltage")
    if v_val is not None and v_val < 12.6 and rpm_val >= 1000:
        return {
            "id": "INC-E1",
            "vin": vin,
            "timestamp": ts,
            "type": "ALTERNATOR_FAILURE",
            "severity": "CRITICAL" if v_val < 12.0 else "WARNING",
            "statusTag": "CHARGING DEFICIT • ALTERNATOR",
            "batteryVoltage": v_val,
            "engineRpm": rpm_val,
            "values": values,
            "metrics": metrics,
            "features": features,
        }

    # --- INC-A1 / ADV-01: multi-sensor correlation ---
    # Only fire after LATCH_FRAMES consecutive anomaly frames to suppress jitter noise.
    anomalies = [k for k, m in metrics.items() if m.get("status") in ("CRITICAL", "WARNING")]
    has_crit = any(metrics[k].get("status") == "CRITICAL" for k in anomalies)
    trigger_key = "MULTI_CRIT" if has_crit else ("MULTI_WARN" if len(anomalies) >= 2 else None)

    # Reset all keys that are no longer active
    for key in list(_CONSEC.keys()):
        if key != trigger_key:
            _CONSEC[key] = 0

    if trigger_key:
        _CONSEC[trigger_key] = _CONSEC.get(trigger_key, 0) + 1
        if _CONSEC[trigger_key] >= LATCH_FRAMES:
            return {
                "id": "INC-A1" if has_crit else "ADV-01",
                "vin": vin,
                "timestamp": ts,
                "type": "GENERAL_ANOMALY",
                "severity": "CRITICAL" if has_crit else "WARNING",
                "statusTag": f"{'CRITICAL' if has_crit else 'WARNING'}: MULTI-SENSOR CORRELATION",
                "anomalies": anomalies,
                "values": values,
                "metrics": metrics,
                "features": features,
            }

    return None


def main():
    wait_for_password()
    while True:
        try:
            consumer = make_consumer(TOPIC_TELEMETRY_NORM, GROUP_ID)
            producer = make_producer()
            print(f"[Stage 3: fmea-incident-router] Subscribed to {TOPIC_TELEMETRY_NORM}", flush=True)
            for msg in consumer:
                enriched = msg.value
                if not isinstance(enriched, dict):
                    continue
                incident = evaluate_fmea(enriched)
                if incident:
                    producer.send(
                        TOPIC_INCIDENTS,
                        key=str(incident["vin"]).encode("utf-8"),
                        value=incident,
                    )
                    producer.flush(timeout=1.0)
                    print(f"[Stage 3] Routed {incident['id']} ({incident['type']}) for {incident['vin']}", flush=True)
        except Exception as exc:
            print(f"[Stage 3] Error (retrying in 3s): {exc}", flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
