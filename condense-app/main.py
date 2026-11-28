"""
PulseFleet Condense Application: vehicle-health-engine
Lightweight zero-framework edition (only kafka-python-ng + Python stdlib).
Runs inside Condense (app.condense.io) to:
1. Consume raw polymorphic CAN packets from stack-overflowed_can-raw
2. Normalize aliases, run Liar-Sensor plausibility & FMEA rules in real time
3. Produce enriched frames to stack-overflowed_telemetry-normalized
4. Route latched incidents to stack-overflowed_incidents
5. Expose SSE (/api/stream) and health (/health) endpoints on $portNumber
"""

import json
import os
import queue
import re
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, Any

from kafka import KafkaConsumer, KafkaProducer

BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP") or os.getenv("KAFKA-BOOTSTRAP") or "20.219.168.118:9093"
SECURITY_PROTOCOL = os.getenv("KAFKA_SECURITY_PROTOCOL", "SASL_PLAINTEXT")
SASL_MECHANISM = os.getenv("KAFKA_SASL_MECHANISM", "SCRAM-SHA-512")
USERNAME = os.getenv("KAFKA_USERNAME") or os.getenv("KAFKA-USERNAME") or "stack-overflowed"
PASSWORD = os.getenv("KAFKA_PASSWORD") or os.getenv("KAFKA-PASSWORD") or ""

TOPIC_RAW = os.getenv("TOPIC_CAN_RAW", "stack-overflowed_can-raw")
TOPIC_NORM = os.getenv("TOPIC_TELEMETRY_NORM", "stack-overflowed_telemetry-normalized")
TOPIC_INCIDENTS = os.getenv("TOPIC_INCIDENTS", "stack-overflowed_incidents")
GROUP_ID = os.getenv("KAFKA_GROUP_ID", "stack-overflowed_vehicle-health-engine")

SENSOR_SPECS = {
    "coolantTemp": {"aliases": ["coolanttemp", "enginetemp", "enginetemperature", "spn110", "tempc", "coolant"], "unit": "°C", "subsystem": "THERMAL", "nominal": (80, 98), "crit_max": 105},
    "radiatorDelta": {"aliases": ["radiatordelta", "raddeltat", "radiatortempdiff", "deltatemp"], "unit": "°C", "subsystem": "THERMAL", "nominal": (8, 25), "crit_min": 3},
    "oilPressure": {"aliases": ["oilpressure", "oilpress", "oilpsi", "spn100", "lubepsi"], "unit": "PSI", "subsystem": "LUBRICATION", "nominal": (25, 55), "crit_min": 18},
    "oilTemp": {"aliases": ["oiltemp", "oiltemperature", "engineoiltemp", "spn175"], "unit": "°C", "subsystem": "LUBRICATION", "nominal": (85, 110), "crit_max": 125},
    "batteryVoltage": {"aliases": ["batteryvoltage", "batteryvolts", "battv", "sysvoltage", "spn168", "voltage"], "unit": "V", "subsystem": "ELECTRICAL", "nominal": (13.4, 14.4), "crit_min": 12.0, "crit_max": 15.2},
    "engineRpm": {"aliases": ["enginerpm", "rpm", "enginespeed", "spn190", "tacho"], "unit": "RPM", "subsystem": "POWERTRAIN", "nominal": (650, 2200), "crit_max": 2400},
    "engineLoad": {"aliases": ["engineload", "loadpct", "spn92", "load"], "unit": "%", "subsystem": "POWERTRAIN", "nominal": (10, 85), "crit_max": 95},
    "speed": {"aliases": ["speed", "vehiclespeed", "speedkmh", "speedmph", "spn84"], "unit": "mph", "subsystem": "POWERTRAIN", "nominal": (0, 75), "crit_max": 80},
    "boostPressure": {"aliases": ["boostpressure", "boostpsi", "turboboost", "intakeboost", "spn102", "mappsi", "boost"], "unit": "PSI", "subsystem": "POWERTRAIN", "nominal": (5, 32), "crit_max": 38},
}

ALIAS_MAP = {}
for canon, spec in SENSOR_SPECS.items():
    ALIAS_MAP[canon.lower()] = canon
    for a in spec["aliases"]:
        ALIAS_MAP[re.sub(r"[^a-z0-9]", "", a.lower())] = canon

history_by_vin: Dict[str, deque] = {}
subscribers_lock = threading.Lock()
subscribers: set[queue.Queue] = set()
stats = {"processed": 0, "incidents": 0, "sensor_glitches_suppressed": 0, "kafka_connected": False}


def classify(canon: str, val: float) -> str:
    spec = SENSOR_SPECS[canon]
    if "crit_max" in spec and val > spec["crit_max"]:
        return "CRITICAL"
    if "crit_min" in spec and val < spec["crit_min"]:
        return "CRITICAL"
    lo, hi = spec["nominal"]
    if val < lo or val > hi:
        return "WARNING"
    return "NOMINAL"


def process_packet(raw: Dict[str, Any]) -> Dict[str, Any]:
    vin = str(raw.get("vin", "VIN-8820"))
    ts = int(raw.get("timestamp", time.time() * 1000))
    values: Dict[str, float] = {}
    metrics: Dict[str, Any] = {}

    for rk, rv in raw.items():
        if rk in ("vin", "timestamp", "scenario") or isinstance(rv, (bool, dict, list)) or rv is None:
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
            "value": num,
            "unit": spec["unit"],
            "subsystem": spec["subsystem"],
            "status": classify(canon, num),
        }

    buf = history_by_vin.setdefault(vin, deque(maxlen=60))
    prev = buf[-1] if len(buf) > 0 else None
    buf.append({"timestamp": ts, **values})

    sensor_fault = False
    incident = None
    c_val = values.get("coolantTemp")
    r_val = values.get("radiatorDelta")
    rpm_val = values.get("engineRpm", 1480)
    oil_val = values.get("oilPressure", 38.0)

    if c_val is not None and prev and "coolantTemp" in prev:
        if abs(c_val - prev["coolantTemp"]) > 25 and abs(rpm_val - prev.get("engineRpm", rpm_val)) < 150 and abs(oil_val - prev.get("oilPressure", oil_val)) < 4:
            sensor_fault = True
            stats["sensor_glitches_suppressed"] += 1
            incident = {
                "id": "INC-S1",
                "type": "SENSOR_SHORT",
                "severity": "WARNING",
                "statusTag": "SENSORS GLITCH • REPAIR HARNESS",
                "vin": vin,
                "timestamp": ts,
            }

    if not sensor_fault and c_val is not None and r_val is not None:
        if c_val > 102 and r_val < 3.0 and 1000 <= rpm_val <= 2200:
            stats["incidents"] += 1
            incident = {
                "id": "INC-01",
                "type": "THERMOSTAT_SEIZURE",
                "severity": "CRITICAL",
                "safeDriveMinutes": max(3, round(115 - c_val)),
                "vin": vin,
                "timestamp": ts,
            }

    stats["processed"] += 1
    return {
        "vin": vin,
        "timestamp": ts,
        "scenario": raw.get("scenario", "CONDENSE_LIVE"),
        "rawPacket": raw,
        "values": values,
        "metrics": metrics,
        "sensorFault": sensor_fault,
        "incident": incident,
    }


def broadcast_sse(payload: Dict[str, Any]):
    with subscribers_lock:
        targets = list(subscribers)
    for q in targets:
        if q.full():
            try:
                q.get_nowait()
            except queue.Empty:
                pass
        try:
            q.put_nowait(payload)
        except queue.Full:
            pass


def kafka_worker():
    if not PASSWORD:
        print("WARNING: KAFKA_PASSWORD / KAFKA-PASSWORD not set; Kafka worker disabled.")
        return

    consumer = KafkaConsumer(
        TOPIC_RAW,
        bootstrap_servers=[BOOTSTRAP],
        security_protocol=SECURITY_PROTOCOL,
        sasl_mechanism=SASL_MECHANISM,
        sasl_plain_username=USERNAME,
        sasl_plain_password=PASSWORD,
        group_id=GROUP_ID,
        auto_offset_reset="latest",
    )
    producer = KafkaProducer(
        bootstrap_servers=[BOOTSTRAP],
        security_protocol=SECURITY_PROTOCOL,
        sasl_mechanism=SASL_MECHANISM,
        sasl_plain_username=USERNAME,
        sasl_plain_password=PASSWORD,
    )
    stats["kafka_connected"] = True
    print(f"Condense worker subscribed to {TOPIC_RAW} on {BOOTSTRAP}")

    try:
        for msg in consumer:
            try:
                raw = json.loads(msg.value.decode("utf-8"))
            except Exception:
                continue

            enriched = process_packet(raw)
            key_bytes = enriched["vin"].encode("utf-8")

            producer.send(TOPIC_NORM, key=key_bytes, value=json.dumps(enriched).encode("utf-8"))
            if enriched["incident"]:
                producer.send(TOPIC_INCIDENTS, key=key_bytes, value=json.dumps(enriched["incident"]).encode("utf-8"))
            producer.flush(timeout=1.0)
            broadcast_sse(enriched)
    finally:
        consumer.close()
        producer.close()


class EngineHandler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path == "/health" or self.path == "/":
            body = json.dumps({"status": "ok", "service": "vehicle-health-engine", **stats}).encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/api/stream":
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()

            q: queue.Queue = queue.Queue(maxsize=100)
            with subscribers_lock:
                subscribers.add(q)
            try:
                while True:
                    try:
                        payload = q.get(timeout=15)
                        line = f"data: {json.dumps(payload)}\n\n".encode("utf-8")
                    except queue.Empty:
                        line = b": keepalive\n\n"
                    self.wfile.write(line)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                with subscribers_lock:
                    subscribers.discard(q)
            return

        self.send_response(404)
        self._cors()
        self.end_headers()

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    t = threading.Thread(target=kafka_worker, daemon=True)
    t.start()
    port = int(os.getenv("portNumber") or os.getenv("PORT") or "8080")
    print(f"Starting vehicle-health-engine HTTP/SSE server on 0.0.0.0:{port}")
    ThreadingHTTPServer(("0.0.0.0", port), EngineHandler).serve_forever()
