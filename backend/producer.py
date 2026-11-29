"""
PulseFleet 1Hz Polymorphic CAN-Bus Telemetry Generator -> Condense Kafka
Publishes synthetic J1939/OEM CAN payloads to stack-overflowed_can-raw.
"""

import json
import math
import os
import random
import sys
import time
from dotenv import load_dotenv
from kafka import KafkaProducer

load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"))

BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "20.219.168.118:9093")
SECURITY_PROTOCOL = os.getenv("KAFKA_SECURITY_PROTOCOL", "SASL_PLAINTEXT")
SASL_MECHANISM = os.getenv("KAFKA_SASL_MECHANISM", "SCRAM-SHA-512")
USERNAME = os.getenv("KAFKA_USERNAME", "stack-overflowed")
PASSWORD = os.getenv("KAFKA_PASSWORD", "")
TOPIC_RAW = os.getenv("TOPIC_CAN_RAW", "stack-overflowed_can-raw")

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


def make_producer() -> KafkaProducer:
    if not PASSWORD:
        print("ERROR: KAFKA_PASSWORD is not set in pulsefleet/.env", file=sys.stderr)
        sys.exit(1)
    return KafkaProducer(
        bootstrap_servers=[BOOTSTRAP],
        security_protocol=SECURITY_PROTOCOL,
        sasl_mechanism=SASL_MECHANISM,
        sasl_plain_username=USERNAME,
        sasl_plain_password=PASSWORD,
        client_id="pulsefleet-can-generator",
        value_serializer=lambda v: json.dumps(v).encode("utf-8"),
    )


def generate_random_fault_targets() -> dict:
    """
    Generate a novel multi-sensor fault profile that avoids hardcoded INC-01 / INC-S1 / INC-E1
    signatures so Condense Stage 3 routes INC-A1 (GENERAL_ANOMALY) and Groq AI must reason
    over the telemetry from scratch.
    """
    base = {
        "coolantTemp": 90.0,
        "radiatorDelta": 14.2,
        "oilPressure": 38.0,
        "oilTemp": 95.0,
        "batteryVoltage": 13.8,
        "engineRpm": 1520,
        "engineLoad": 72,
        "speed": 61.0,
        "boostPressure": 18.5,
    }
    anomalies = [
        ("oilPressure", lambda: round(random.uniform(14.5, 17.8), 1)),
        ("oilTemp", lambda: round(random.uniform(126.0, 134.0), 1)),
        ("boostPressure", lambda: round(random.uniform(3.2, 6.8), 1)),
        ("engineLoad", lambda: random.randint(94, 98)),
        ("engineRpm", lambda: random.randint(2450, 2620)),
        ("coolantTemp", lambda: round(random.uniform(105.5, 111.0), 1)),
    ]
    for key, fn in random.sample(anomalies, random.choice([2, 3])):
        base[key] = fn()
    return base


def build_packet(mode: str, step: int, walk: dict) -> dict:
    ts = int(time.time() * 1000)
    phase = step * 0.45

    if mode == "THERMOSTAT_FAILURE":
        progress = min(1.0, step / 10.0)
        values = {
            "coolantTemp": round(88.4 + progress * 18.4 + math.sin(phase) * 0.15, 1),
            "radiatorDelta": round(max(2.1, 14.2 - progress * 12.1), 1),
            "oilPressure": round(38.0 - progress * 5.6, 1),
            "oilTemp": round(94.0 + progress * 10.2, 1),
            "batteryVoltage": 13.8,
            "engineRpm": 1480,
            "engineLoad": 74,
            "speed": 58.4,
            "boostPressure": 19.1,
        }
    elif mode == "SENSOR_SHORT":
        # Step 1 establishes 88.2C baseline in Stage 2's buffer; Step 2+ spikes to 128.4C (+40.2C/1s)
        # so Stage 2's physical plausibility gate ("Liar Sensor") reliably triggers.
        temp_val = 88.2 if step <= 1 else round(128.4 + math.sin(phase) * 0.6, 1)
        values = {
            "coolantTemp": temp_val,
            "radiatorDelta": 14.2,
            "oilPressure": 38.0,
            "oilTemp": 94.0,
            "batteryVoltage": 13.8,
            "engineRpm": 1480,
            "engineLoad": 72,
            "speed": 62.0,
            "boostPressure": 18.4,
        }
    elif mode == "ALTERNATOR_FAILURE":
        progress = min(1.0, step / 8.0)
        values = {
            "coolantTemp": round(88.2 + math.sin(phase) * 0.4, 1),
            "radiatorDelta": 14.3,
            "oilPressure": 38.0,
            "oilTemp": 94.2,
            "batteryVoltage": round(max(11.8, 13.8 - progress * 1.7), 1),
            "engineRpm": 1480,
            "engineLoad": 72,
            "speed": 62.0,
            "boostPressure": 18.5,
        }
    elif mode == "RANDOM_FAULT":
        targets = walk.get("_random_fault") or generate_random_fault_targets()
        walk["_random_fault"] = targets
        progress = min(1.0, step / 4.0)
        values = {
            "coolantTemp": round(90.0 + (targets["coolantTemp"] - 90.0) * progress + math.sin(phase) * 0.25, 1),
            "radiatorDelta": round(targets["radiatorDelta"] + math.cos(phase) * 0.2, 1),
            "oilPressure": round(38.0 + (targets["oilPressure"] - 38.0) * progress + math.sin(phase) * 0.25, 1),
            "oilTemp": round(95.0 + (targets["oilTemp"] - 95.0) * progress + math.cos(phase) * 0.25, 1),
            "batteryVoltage": round(targets["batteryVoltage"], 1),
            "engineRpm": int(1520 + (targets["engineRpm"] - 1520) * progress),
            "engineLoad": int(72 + (targets["engineLoad"] - 72) * progress),
            "speed": round(targets["speed"] + math.sin(phase * 0.5) * 0.4, 1),
            "boostPressure": round(18.5 + (targets["boostPressure"] - 18.5) * progress + math.cos(phase) * 0.2, 1),
        }
    elif mode == "NORMAL":
        values = {
            "coolantTemp": round(88.0 + math.sin(phase) * 0.6, 1),
            "radiatorDelta": round(14.5 + math.cos(phase) * 0.3, 1),
            "oilPressure": round(38.0 + math.sin(phase * 0.7) * 0.3, 1),
            "oilTemp": round(94.0 + math.cos(phase * 0.5) * 0.3, 1),
            "batteryVoltage": 13.8,
            "engineRpm": 1480,
            "engineLoad": 72,
            "speed": 62.0,
            "boostPressure": 18.5,
        }
    else:  # RANDOM_CAN
        def jitter(cur, step_sz, mean, pull, lo, hi, dec=1):
            val = cur + (random.random() - 0.5) * 2 * step_sz + (mean - cur) * pull
            return round(max(lo, min(hi, val)), dec)

        walk["coolantTemp"] = jitter(walk["coolantTemp"], 1.4, 90.0, 0.08, 82.0, 101.2)
        walk["radiatorDelta"] = jitter(walk["radiatorDelta"], 1.1, 13.5, 0.12, 6.8, 19.5)
        walk["oilPressure"] = jitter(walk["oilPressure"], 1.6, 37.5, 0.12, 23.0, 48.0)
        walk["oilTemp"] = jitter(walk["oilTemp"], 1.0, 96.0, 0.08, 86.0, 112.5)
        walk["batteryVoltage"] = jitter(walk["batteryVoltage"], 0.15, 13.8, 0.25, 13.1, 14.5)
        walk["engineRpm"] = int(jitter(walk["engineRpm"], 95, 1520, 0.14, 1100, 1980, 0))
        walk["engineLoad"] = int(jitter(walk["engineLoad"], 6, 70, 0.14, 38, 89, 0))
        walk["speed"] = jitter(walk["speed"], 2.2, 62.0, 0.14, 48.0, 76.5)
        walk["boostPressure"] = jitter(walk["boostPressure"], 2.5, 19.0, 0.14, 8.0, 34.0)
        values = dict(walk)

    packet = {
        "vin": "VIN-8820",
        "timestamp": ts,
        "scenario": mode,
    }
    for canonical, val in values.items():
        alias = random.choice(ALIAS_VARIANTS[canonical])
        packet[alias] = val
    return packet


def main():
    mode = sys.argv[1].upper() if len(sys.argv) > 1 else "RANDOM_CAN"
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

    print(f"Streaming 1Hz CAN packets to {TOPIC_RAW} on {BOOTSTRAP} (mode={mode}). Press Ctrl+C to stop.")
    step = 0
    try:
        while True:
            step += 1
            pkt = build_packet(mode, step, walk)
            producer.send(TOPIC_RAW, key=pkt["vin"].encode("utf-8"), value=pkt)
            producer.flush(timeout=1.0)
            print(f"[PKT #{step:04d}] {pkt}")
            time.sleep(1.0)
    except KeyboardInterrupt:
        print("\nStopping CAN generator...")
    finally:
        producer.flush(5)
        producer.close()


if __name__ == "__main__":
    main()
