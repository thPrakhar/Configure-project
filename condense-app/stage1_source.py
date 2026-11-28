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
        walk["coolantTemp"] = jitter(walk["coolantTemp"], 1.4, 90.0, 0.08, 82.0, 101.2)
        walk["radiatorDelta"] = jitter(walk["radiatorDelta"], 1.1, 13.5, 0.12, 6.8, 19.5)
        walk["oilPressure"] = jitter(walk["oilPressure"], 1.6, 37.5, 0.12, 23.0, 48.0)
        walk["oilTemp"] = jitter(walk["oilTemp"], 1.0, 96.0, 0.08, 86.0, 112.5)
        walk["batteryVoltage"] = jitter(walk["batteryVoltage"], 0.15, 13.8, 0.25, 13.1, 14.5)
        walk["engineRpm"] = int(jitter(walk["engineRpm"], 95, 1520, 0.14, 1100, 1980, 0))
        walk["engineLoad"] = int(jitter(walk["engineLoad"], 6, 70, 0.14, 38, 89, 0))
        walk["speed"] = jitter(walk["speed"], 2.2, 62.0, 0.14, 48.0, 76.5)
        walk["boostPressure"] = jitter(walk["boostPressure"], 2.5, 19.0, 0.14, 8.0, 34.0)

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
