"""
Condense Stage 1: can-raw-source (Input Telemetry Generator)
Emits 1Hz polymorphic CAN packets into stack-overflowed_can-raw.
"""

import os
import random
import time

from common import TOPIC_CAN_RAW, make_producer, wait_for_password

ALIAS_VARIANTS = {
    "coolantTemp": ["coolant_temp", "spn110", "enginetemp", "temp_c"],
    "radiatorDelta": ["rad_delta_t", "radiator_delta", "delta_temp"],
    "oilPressure": ["oil_psi", "spn100", "lube_psi", "oil_press"],
    "oilTemp": ["oil_temp", "spn175", "engine_oil_temp"],
    "batteryVoltage": ["batt_v", "spn168", "sys_voltage"],
    "engineRpm": ["rpm", "spn190", "engine_speed"],
    "engineLoad": ["load_pct", "spn92", "engine_load"],
    "speed": ["speed_mph", "spn84", "vehicle_speed"],
    "boostPressure": ["boost_psi", "spn102", "turbo_boost"],
}


def jitter(cur: float, step_sz: float, mean: float, pull: float, lo: float, hi: float, dec: int = 1) -> float:
    val = cur + (random.random() - 0.5) * 2 * step_sz + (mean - cur) * pull
    return round(max(lo, min(hi, val)), dec)


def main():
    wait_for_password()
    vin = os.getenv("VEHICLE_ID", "CONNECTED-TRUCK-01")
    producer = make_producer()
    walk = {
        "coolantTemp": 88.2,
        "radiatorDelta": 14.4,
        "oilPressure": 38.2,
        "oilTemp": 94.5,
        "batteryVoltage": 13.8,
        "engineRpm": 1485,
        "engineLoad": 72,
        "speed": 62.0,
        "boostPressure": 18.6,
    }
    print(f"[Stage 1: can-raw-source] Streaming 1Hz to {TOPIC_CAN_RAW}", flush=True)
    seq = 0
    while True:
        seq += 1
        walk["coolantTemp"] = jitter(walk["coolantTemp"], 0.25, 88.5, 0.15, 86.0, 91.5)
        walk["radiatorDelta"] = jitter(walk["radiatorDelta"], 0.2, 14.5, 0.18, 13.0, 16.0)
        walk["oilPressure"] = jitter(walk["oilPressure"], 0.3, 38.2, 0.18, 36.0, 41.0)
        walk["oilTemp"] = jitter(walk["oilTemp"], 0.2, 95.0, 0.15, 92.0, 98.5)
        walk["batteryVoltage"] = jitter(walk["batteryVoltage"], 0.04, 13.8, 0.25, 13.5, 14.2)
        walk["engineRpm"] = int(jitter(walk["engineRpm"], 18, 1480, 0.18, 1380, 1620, 0))
        walk["engineLoad"] = int(jitter(walk["engineLoad"], 1.5, 68, 0.18, 58, 78, 0))
        walk["speed"] = jitter(walk["speed"], 0.4, 62.0, 0.18, 59.0, 65.5)
        walk["boostPressure"] = jitter(walk["boostPressure"], 0.4, 18.5, 0.18, 16.0, 21.5)

        pkt = {"vin": vin, "timestamp": int(time.time() * 1000), "scenario": "CONDENSE_SOURCE"}
        for canon, val in walk.items():
            pkt[random.choice(ALIAS_VARIANTS[canon])] = val

        producer.send(TOPIC_CAN_RAW, key=vin.encode("utf-8"), value=pkt)
        producer.flush(timeout=1.0)
        if seq % 10 == 1:
            print(f"[Stage 1] Published PKT #{seq}", flush=True)
        time.sleep(1.0)


if __name__ == "__main__":
    main()
