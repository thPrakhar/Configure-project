"""
Condense Stage 2: can-telemetry-refiner (Transform: Normalizer & Plausibility Gate)
Consumes stack-overflowed_can-raw, normalizes polymorphic aliases, computes
rolling 10s slopes + predictive ETA, detects Liar-Sensor spikes, and produces
to stack-overflowed_telemetry-normalized.
"""

import time
from collections import deque
from typing import Any, Dict

from common import (
    SENSOR_SPECS,
    TOPIC_CAN_RAW,
    TOPIC_TELEMETRY_NORM,
    make_consumer,
    make_producer,
    normalize_raw_packet,
    wait_for_password,
)

GROUP_ID = "stack-overflowed_stage2-refiner"
history_by_vin: Dict[str, deque] = {}


def compute_features(buf: deque, values: Dict[str, float]) -> Dict[str, Any]:
    features: Dict[str, Any] = {}
    prev = buf[-2] if len(buf) >= 2 else None
    oldest = buf[0] if len(buf) >= 1 else None
    newest = buf[-1] if len(buf) >= 1 else None
    elapsed = max(1.0, ((newest["timestamp"] - oldest["timestamp"]) / 1000.0) if (oldest and newest) else 1.0)

    for key, val in values.items():
        spec = SENSOR_SPECS[key]
        prev_val = prev.get(key, val) if prev else val
        old_val = oldest.get(key, val) if oldest else val
        slope_per_sec = (val - old_val) / elapsed
        eta_sec = None
        if "crit_max" in spec and val < spec["crit_max"] and slope_per_sec > 0.08:
            eta_sec = round((spec["crit_max"] - val) / slope_per_sec)
        elif "crit_min" in spec and val > spec["crit_min"] and slope_per_sec < -0.08:
            eta_sec = round((val - spec["crit_min"]) / abs(slope_per_sec))

        features[key] = {
            "stepJump1s": round(val - prev_val, 2),
            "slope10s": round(slope_per_sec * 10, 1),
            "timeToCriticalSec": eta_sec if (eta_sec is not None and eta_sec <= 600) else None,
        }
    return features


def main():
    wait_for_password()
    while True:
        try:
            consumer = make_consumer(TOPIC_CAN_RAW, GROUP_ID)
            producer = make_producer()
            print(f"[Stage 2: can-telemetry-refiner] Subscribed to {TOPIC_CAN_RAW}", flush=True)
            for msg in consumer:
                raw = msg.value
                if not isinstance(raw, dict):
                    continue
                vin = str(raw.get("vin") or raw.get("vehicleId") or "CONNECTED-VEHICLE")
                ts = int(raw.get("timestamp", time.time() * 1000))
                values, metrics = normalize_raw_packet(raw)

                buf = history_by_vin.setdefault(vin, deque(maxlen=15))
                prev = buf[-1] if len(buf) > 0 else None
                buf.append({"timestamp": ts, **values})
                features = compute_features(buf, values)

                # Physical plausibility gate ("Liar Sensor")
                sensor_fault = False
                c_val = values.get("coolantTemp")
                rpm_val = values.get("engineRpm", 1480)
                oil_val = values.get("oilPressure", 38.0)
                if c_val is not None and prev and "coolantTemp" in prev:
                    if abs(c_val - prev["coolantTemp"]) > 25 and abs(rpm_val - prev.get("engineRpm", rpm_val)) < 150 and abs(oil_val - prev.get("oilPressure", oil_val)) < 4:
                        sensor_fault = True

                enriched = {
                    "vin": vin,
                    "model": raw.get("model"),
                    "engine": raw.get("engine"),
                    "timestamp": ts,
                    "scenario": raw.get("scenario", "CONDENSE_LIVE"),
                    "rawPacket": raw,
                    "values": values,
                    "metrics": metrics,
                    "features": features,
                    "sensorFault": sensor_fault,
                }
                producer.send(TOPIC_TELEMETRY_NORM, key=vin.encode("utf-8"), value=enriched)
                producer.flush(timeout=1.0)
        except Exception as exc:
            print(f"[Stage 2] Error (retrying in 3s): {exc}", flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
