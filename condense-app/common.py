"""
Shared Kafka configuration, sensor registry, and helper utilities
for PulseFleet Condense pipeline stages.
"""

import json
import os
import re
import time
from typing import Any, Dict, Tuple

from kafka import KafkaConsumer, KafkaProducer

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"))
except ImportError:
    pass

BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP") or os.getenv("KAFKA-BOOTSTRAP") or "20.219.168.118:9093"
SECURITY_PROTOCOL = os.getenv("KAFKA_SECURITY_PROTOCOL", "SASL_PLAINTEXT")
SASL_MECHANISM = os.getenv("KAFKA_SASL_MECHANISM", "SCRAM-SHA-512")
USERNAME = os.getenv("KAFKA_USERNAME") or os.getenv("KAFKA-USERNAME") or "stack-overflowed"
PASSWORD = os.getenv("KAFKA_PASSWORD") or os.getenv("KAFKA-PASSWORD") or ""

TOPIC_CAN_RAW = os.getenv("TOPIC_CAN_RAW", "stack-overflowed_can-raw")
TOPIC_TELEMETRY_NORM = os.getenv("TOPIC_TELEMETRY_NORM", "stack-overflowed_telemetry-normalized")
TOPIC_INCIDENTS = os.getenv("TOPIC_INCIDENTS", "stack-overflowed_incidents")
TOPIC_PRESCRIPTIONS = os.getenv("TOPIC_PRESCRIPTIONS", "stack-overflowed_prescriptions")

SENSOR_SPECS: Dict[str, Dict[str, Any]] = {
    "coolantTemp": {"label": "Coolant Temperature", "aliases": ["coolanttemp", "enginetemp", "enginetemperature", "spn110", "tempc", "coolant"], "unit": "°C", "subsystem": "THERMAL", "nominal": (80, 98), "crit_max": 105},
    "radiatorDelta": {"label": "Radiator Core ΔT", "aliases": ["radiatordelta", "raddeltat", "radiatortempdiff", "deltatemp"], "unit": "°C", "subsystem": "THERMAL", "nominal": (8, 25), "crit_min": 3},
    "oilPressure": {"label": "Engine Oil Pressure", "aliases": ["oilpressure", "oilpress", "oilpsi", "spn100", "lubepsi"], "unit": "PSI", "subsystem": "LUBRICATION", "nominal": (25, 55), "crit_min": 18},
    "oilTemp": {"label": "Engine Oil Temperature", "aliases": ["oiltemp", "oiltemperature", "engineoiltemp", "spn175"], "unit": "°C", "subsystem": "LUBRICATION", "nominal": (85, 110), "crit_max": 125},
    "batteryVoltage": {"label": "System Voltage", "aliases": ["batteryvoltage", "batteryvolts", "battv", "sysvoltage", "spn168", "voltage"], "unit": "V", "subsystem": "ELECTRICAL", "nominal": (13.4, 14.4), "crit_min": 12.0, "crit_max": 15.2},
    "engineRpm": {"label": "Engine Crank Speed", "aliases": ["enginerpm", "rpm", "enginespeed", "spn190", "tacho"], "unit": "RPM", "subsystem": "POWERTRAIN", "nominal": (650, 2200), "crit_max": 2400},
    "engineLoad": {"label": "Engine Load", "aliases": ["engineload", "loadpct", "spn92", "load"], "unit": "%", "subsystem": "POWERTRAIN", "nominal": (10, 85), "crit_max": 95},
    "speed": {"label": "Vehicle Speed", "aliases": ["speed", "vehiclespeed", "speedkmh", "speedmph", "spn84"], "unit": "mph", "subsystem": "POWERTRAIN", "nominal": (0, 75), "crit_max": 80},
    "boostPressure": {"label": "Turbo Boost Pressure", "aliases": ["boostpressure", "boostpsi", "turboboost", "intakeboost", "spn102", "mappsi", "boost"], "unit": "PSI", "subsystem": "POWERTRAIN", "nominal": (5, 32), "crit_max": 38},
}

ALIAS_MAP: Dict[str, str] = {}
for _canon, _spec in SENSOR_SPECS.items():
    ALIAS_MAP[_canon.lower()] = _canon
    for _alias in _spec["aliases"]:
        ALIAS_MAP[re.sub(r"[^a-z0-9]", "", _alias.lower())] = _canon


def classify_metric(canon: str, val: float) -> str:
    spec = SENSOR_SPECS[canon]
    if "crit_max" in spec and val > spec["crit_max"]:
        return "CRITICAL"
    if "crit_min" in spec and val < spec["crit_min"]:
        return "CRITICAL"
    lo, hi = spec["nominal"]
    if val < lo or val > hi:
        return "WARNING"
    return "NOMINAL"


def normalize_raw_packet(raw: Dict[str, Any]) -> Tuple[Dict[str, float], Dict[str, Any]]:
    values: Dict[str, float] = {}
    metrics: Dict[str, Any] = {}
    for rk, rv in raw.items():
        if rk in ("vin", "vehicleId", "model", "engine", "timestamp", "scenario") or isinstance(rv, (bool, dict, list)) or rv is None:
            continue
        stripped = re.sub(r"[^a-z0-9]", "", str(rk).lower())
        canon = ALIAS_MAP.get(stripped)
        if not canon:
            continue
        try:
            num = float(rv)
        except (TypeError, ValueError):
            continue
        if stripped == "speedkmh":
            num = round(num * 0.621371, 1)
        spec = SENSOR_SPECS[canon]
        values[canon] = num
        metrics[canon] = {
            "rawKey": rk,
            "label": spec["label"],
            "value": num,
            "unit": spec["unit"],
            "subsystem": spec["subsystem"],
            "status": classify_metric(canon, num),
        }
    return values, metrics


def make_consumer(topic: str, group_id: str) -> KafkaConsumer:
    return KafkaConsumer(
        topic,
        bootstrap_servers=[BOOTSTRAP],
        security_protocol=SECURITY_PROTOCOL,
        sasl_mechanism=SASL_MECHANISM,
        sasl_plain_username=USERNAME,
        sasl_plain_password=PASSWORD,
        group_id=group_id,
        auto_offset_reset="latest",
        value_deserializer=lambda v: json.loads(v.decode("utf-8")),
    )


def make_producer() -> KafkaProducer:
    return KafkaProducer(
        bootstrap_servers=[BOOTSTRAP],
        security_protocol=SECURITY_PROTOCOL,
        sasl_mechanism=SASL_MECHANISM,
        sasl_plain_username=USERNAME,
        sasl_plain_password=PASSWORD,
        value_serializer=lambda v: json.dumps(v).encode("utf-8"),
    )


def wait_for_password():
    while not (os.getenv("KAFKA_PASSWORD") or os.getenv("KAFKA-PASSWORD")):
        print("Waiting for KAFKA_PASSWORD / KAFKA-PASSWORD env var...", flush=True)
        time.sleep(5)
