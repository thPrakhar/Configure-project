"""
PulseFleet Local Frontend & Kafka-to-SSE Gateway
Consumes Condense output topics (normalized telemetry, incidents, prescriptions)
and streams them over SSE (/api/stream) to the browser UI, plus serves frontend/.
"""

import json
import mimetypes
import os
import queue
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict

from dotenv import load_dotenv
from kafka import KafkaConsumer, KafkaProducer

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
DB_PATH = Path(os.getenv("PULSEFLEET_DB", str(BASE_DIR / "pulsefleet_history.db")))
load_dotenv(BASE_DIR / ".env")
db_lock = threading.Lock()


def init_db():
    with db_lock:
        conn = sqlite3.connect(DB_PATH)
        conn.execute(
            "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, vin TEXT, ts INTEGER, payload TEXT NOT NULL)"
        )
        conn.commit()
        conn.close()


def save_event(kind: str, payload: Dict[str, Any]):
    try:
        with db_lock:
            conn = sqlite3.connect(DB_PATH)
            conn.execute(
                "INSERT INTO events (kind, vin, ts, payload) VALUES (?, ?, ?, ?)",
                (kind, str(payload.get("vin", "")), int(payload.get("timestamp") or time.time() * 1000), json.dumps(payload)),
            )
            conn.execute(
                "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 100)"
            )
            conn.commit()
            conn.close()
    except Exception:
        pass


def load_history(limit: int = 20) -> Dict[str, Any]:
    try:
        with db_lock:
            conn = sqlite3.connect(DB_PATH)
            rows = conn.execute(
                "SELECT kind, payload FROM events ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            conn.close()
        incidents = [json.loads(p) for k, p in rows if k == "incident"]
        prescriptions = [json.loads(p) for k, p in rows if k == "prescription"]
        return {"incidents": incidents, "prescriptions": prescriptions}
    except Exception:
        return {"incidents": [], "prescriptions": []}

import sys
sys.path.insert(0, str(BASE_DIR / "backend"))
from producer import build_packet, generate_random_fault_targets  # noqa: E402

BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "20.219.168.118:9093")
SECURITY_PROTOCOL = os.getenv("KAFKA_SECURITY_PROTOCOL", "SASL_PLAINTEXT")
SASL_MECHANISM = os.getenv("KAFKA_SASL_MECHANISM", "SCRAM-SHA-512")
USERNAME = os.getenv("KAFKA_USERNAME", "stack-overflowed")
PASSWORD = os.getenv("KAFKA_PASSWORD", "")

TOPIC_RAW = os.getenv("TOPIC_CAN_RAW", "stack-overflowed_can-raw")
TOPIC_NORM = os.getenv("TOPIC_TELEMETRY_NORM", "stack-overflowed_telemetry-normalized")
TOPIC_INCIDENTS = os.getenv("TOPIC_INCIDENTS", "stack-overflowed_incidents")
TOPIC_PRESCRIPTIONS = os.getenv("TOPIC_PRESCRIPTIONS", "stack-overflowed_prescriptions")
GROUP_ID = os.getenv("KAFKA_GATEWAY_GROUP", "stack-overflowed_ui-gateway")
GROQ_API_KEY = (os.getenv("GROQ_API_KEY") or os.getenv("GROQ-API-KEY") or "").strip()
GROQ_MODEL = (os.getenv("GROQ_MODEL") or os.getenv("GROQ-MODEL") or "llama-3.1-8b-instant").strip()


def pick_available_groq_model(api_key: str) -> str:
    """Query Groq /models and pick the best available chat model if the configured one is 404."""
    req = urllib.request.Request(
        "https://api.groq.com/openai/v1/models",
        headers={"Authorization": f"Bearer {api_key}", "User-Agent": "PulseFleet/1.0"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=6) as r:
        data = json.loads(r.read().decode("utf-8"))
    ids = [
        m.get("id", "")
        for m in data.get("data", [])
        if m.get("id") and not any(x in m["id"].lower() for x in ("whisper", "tts", "guard", "safeguard"))
    ]
    for pref in ("llama-3.1-8b-instant", "llama-3.3-70b-versatile", "openai/gpt-oss-20b", "qwen", "llama", "gemma"):
        for mid in ids:
            if pref in mid.lower():
                return mid
    return ids[0] if ids else "llama-3.1-8b-instant"


def call_groq_json(api_key: str, model: str, prompt: str) -> tuple[dict, str]:
    """Call Groq chat completions; on 404 model_not_found, auto-discover an enabled model and retry once."""
    def _post(m: str) -> dict:
        req = urllib.request.Request(
            "https://api.groq.com/openai/v1/chat/completions",
            data=json.dumps({
                "model": m,
                "messages": [
                    {"role": "system", "content": "Respond only with valid JSON matching the requested schema."},
                    {"role": "user", "content": prompt},
                ],
                "response_format": {"type": "json_object"},
                "temperature": 0.2,
            }).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
                "User-Agent": "PulseFleet/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=8) as r:
            raw_resp = json.loads(r.read().decode("utf-8"))
        return json.loads(raw_resp["choices"][0]["message"]["content"])

    try:
        return _post(model), model
    except urllib.error.HTTPError as err:
        if err.code == 404:
            fallback_model = pick_available_groq_model(api_key)
            return _post(fallback_model), fallback_model
        raise

subscribers_lock = threading.Lock()
subscribers: set[queue.Queue] = set()
latest_state: Dict[str, Any] = {"telemetry": None, "incident": None, "prescription": None}
stats = {"telemetry_rx": 0, "incidents_rx": 0, "prescriptions_rx": 0, "kafka_connected": False}

scenario_lock = threading.Lock()
active_scenario = {"mode": None, "step": 0}
walk_state = {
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


def broadcast(event_type: str, payload: Dict[str, Any]):
    msg = {"eventType": event_type, "payload": payload}
    with subscribers_lock:
        targets = list(subscribers)
    for q in targets:
        if q.full():
            try:
                q.get_nowait()
            except queue.Empty:
                pass
        try:
            q.put_nowait(msg)
        except queue.Full:
            pass


def kafka_consumer_loop():
    if not PASSWORD:
        print("ERROR: KAFKA_PASSWORD not set in pulsefleet/.env", flush=True)
        return

    desired_topics = [TOPIC_NORM, TOPIC_INCIDENTS, TOPIC_PRESCRIPTIONS]
    while True:
        try:
            probe = KafkaConsumer(
                bootstrap_servers=[BOOTSTRAP],
                security_protocol=SECURITY_PROTOCOL,
                sasl_mechanism=SASL_MECHANISM,
                sasl_plain_username=USERNAME,
                sasl_plain_password=PASSWORD,
            )
            available = probe.topics()
            probe.close()
            topics = [t for t in desired_topics if t in available] or [TOPIC_NORM]

            consumer = KafkaConsumer(
                *topics,
                bootstrap_servers=[BOOTSTRAP],
                security_protocol=SECURITY_PROTOCOL,
                sasl_mechanism=SASL_MECHANISM,
                sasl_plain_username=USERNAME,
                sasl_plain_password=PASSWORD,
                group_id=f"{GROUP_ID}-{os.getpid()}",
                auto_offset_reset="latest",
                value_deserializer=lambda v: json.loads(v.decode("utf-8")),
            )
            stats["kafka_connected"] = True
            print(f"[Gateway] Subscribed to {', '.join(topics)}", flush=True)
            for msg in consumer:
                data = msg.value
                if not isinstance(data, dict):
                    continue
                with scenario_lock:
                    active_mode = active_scenario["mode"]

                if msg.topic == TOPIC_NORM:
                    if active_mode and data.get("scenario") != active_mode:
                        continue
                    stats["telemetry_rx"] += 1
                    latest_state["telemetry"] = data
                    broadcast("telemetry", data)
                elif msg.topic == TOPIC_INCIDENTS:
                    if active_mode and data.get("vin") != "VIN-8820":
                        continue
                    stats["incidents_rx"] += 1
                    latest_state["incident"] = data
                    save_event("incident", data)
                    broadcast("incident", data)
                elif msg.topic == TOPIC_PRESCRIPTIONS:
                    if active_mode and data.get("vin") != "VIN-8820":
                        continue
                    stats["prescriptions_rx"] += 1
                    latest_state["prescription"] = data
                    save_event("prescription", data)
                    broadcast("prescription", data)
        except Exception as exc:
            stats["kafka_connected"] = False
            print(f"[Gateway] Kafka consumer error (retrying in 3s): {exc}", flush=True)
            time.sleep(3)


def scenario_injector_loop():
    if not PASSWORD:
        return
    producer = None
    while True:
        time.sleep(1.0)
        with scenario_lock:
            mode = active_scenario["mode"]
            if not mode:
                continue
            active_scenario["step"] += 1
            step = active_scenario["step"]
        try:
            if producer is None:
                producer = KafkaProducer(
                    bootstrap_servers=[BOOTSTRAP],
                    security_protocol=SECURITY_PROTOCOL,
                    sasl_mechanism=SASL_MECHANISM,
                    sasl_plain_username=USERNAME,
                    sasl_plain_password=PASSWORD,
                    value_serializer=lambda v: json.dumps(v).encode("utf-8"),
                )
            pkt = build_packet(mode, step, walk_state)
            producer.send(TOPIC_RAW, key=pkt["vin"].encode("utf-8"), value=pkt)
            producer.flush(timeout=1.0)
        except Exception as exc:
            print(f"[Gateway] Scenario injector error: {exc}", flush=True)
            producer = None


class GatewayHandler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, status_code: int, payload: Dict[str, Any]):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_error_page(self, status_code: int, title: str, message: str, detail: str = ""):
        accept = (self.headers.get("Accept") or "").lower()
        if self.path.startswith("/api/") or "application/json" in accept:
            body = {"error": title, "message": message, "status": status_code}
            if detail:
                body["detail"] = detail
            self._send_json(status_code, body)
            return

        err_file = FRONTEND_DIR / "error.html"
        if err_file.is_file():
            html = err_file.read_text(encoding="utf-8")
            inject = (
                f"<script>"
                f"window.__PF_ERROR_CODE__={json.dumps(str(status_code))};"
                f"window.__PF_ERROR_TITLE__={json.dumps(title)};"
                f"window.__PF_ERROR_MSG__={json.dumps(message)};"
                f"window.__PF_ERROR_DETAIL__={json.dumps(detail)};"
                f"</script>"
            )
            html = html.replace("</head>", f"{inject}\n</head>", 1)
            data = html.encode("utf-8")
            self.send_response(status_code)
            self._cors()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self._send_json(status_code, {"error": title, "message": message, "status": status_code})

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_PUT(self):
        self._send_error_page(405, "Method Not Allowed", "PUT is not supported on this endpoint.")

    def do_DELETE(self):
        self._send_error_page(405, "Method Not Allowed", "DELETE is not supported on this endpoint.")

    def do_PATCH(self):
        self._send_error_page(405, "Method Not Allowed", "PATCH is not supported on this endpoint.")

    def do_POST(self):
        try:
            self._handle_post()
        except Exception as exc:
            self._send_error_page(500, "Internal Server Error", "Unexpected server error while processing request.", str(exc))

    def _handle_post(self):
        if self.path == "/api/diagnose":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            except Exception as exc:
                self._send_error_page(400, "Bad Request", "Malformed JSON body in /api/diagnose.", str(exc))
                return
            if not GROQ_API_KEY:
                self._send_error_page(503, "Service Unavailable", "GROQ_API_KEY not configured; using deterministic fallback.")
                return
            try:
                prompt = (
                    "You are a senior passenger car predictive maintenance engineer. "
                    "Analyze this synthetic CAN telemetry summary & fault logs (no PII) and return ONLY valid JSON with keys: "
                    "headline (string), confidenceLabel (string), etaText (string), "
                    "speedCap (short string), climateTip (short string), serviceWindow (short string), "
                    "possibleReasons (array of 2-3 concise strings explaining why it happened), "
                    "immediateDriverAction (string), "
                    "mechanicFixSteps (array of 2-3 concise strings explaining what to do), "
                    "partsAndTools (array of strings).\n"
                    f"Telemetry: {json.dumps(payload)}"
                )
                parsed, used_model = call_groq_json(GROQ_API_KEY, GROQ_MODEL, prompt)
                parsed["model"] = used_model
                resp_bytes = json.dumps(parsed).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)
            except Exception as exc:
                detail = str(exc)
                if hasattr(exc, "read"):
                    try:
                        detail = exc.read().decode("utf-8", errors="ignore") or detail
                    except Exception:
                        pass
                err_bytes = json.dumps({"error": detail, "model": GROQ_MODEL}).encode("utf-8")
                self.send_response(502)
                self._cors()
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(err_bytes)))
                self.end_headers()
                self.wfile.write(err_bytes)
            return

        if self.path == "/api/scenario":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            except Exception as exc:
                self._send_error_page(400, "Bad Request", "Malformed JSON body in /api/scenario.", str(exc))
                return
            mode = body.get("mode")
            with scenario_lock:
                # CONDENSE_LIVE / RANDOM_CAN / None -> return to Stage 1 Condense live stream
                active_scenario["mode"] = mode if mode in ("NORMAL", "THERMOSTAT_FAILURE", "SENSOR_SHORT", "ALTERNATOR_FAILURE", "RANDOM_FAULT") else None
                active_scenario["step"] = 0
                if active_scenario["mode"] == "RANDOM_FAULT":
                    walk_state["_random_fault"] = generate_random_fault_targets()
                if active_scenario["mode"] is None:
                    latest_state["incident"] = None
                    latest_state["prescription"] = None
            self._send_json(200, {"ok": True, "mode": active_scenario["mode"] or "CONDENSE_LIVE"})
            return
        self._send_error_page(404, "Endpoint Not Found", f"Unknown POST route: {self.path}")

    def do_GET(self):
        try:
            self._handle_get()
        except Exception as exc:
            self._send_error_page(500, "Internal Server Error", "Unexpected server error while serving page.", str(exc))

    def _handle_get(self):
        if self.path == "/health":
            resp = json.dumps({"status": "ok", "service": "pulsefleet-gateway", **stats}).encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)
            return

        if self.path == "/api/latest":
            resp = json.dumps(latest_state).encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)
            return

        if self.path == "/api/history":
            resp = json.dumps(load_history(20)).encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)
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
                if latest_state["telemetry"] is not None:
                    self.wfile.write(f"data: {json.dumps({'eventType': 'telemetry', 'payload': latest_state['telemetry']})}\n\n".encode("utf-8"))
                    self.wfile.flush()
                while True:
                    try:
                        item = q.get(timeout=15)
                        self.wfile.write(f"data: {json.dumps(item)}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                with subscribers_lock:
                    subscribers.discard(q)
            return

        # Serve frontend static files
        rel = self.path.split("?")[0].lstrip("/") or "twin.html"
        if ".." in rel or rel.startswith("."):
            self._send_error_page(403, "Access Restricted", "Direct access to hidden or parent paths is forbidden.")
            return
        target = (FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(FRONTEND_DIR.resolve())):
            self._send_error_page(403, "Access Restricted", "Path traversal is forbidden.")
            return
        if not target.is_file():
            self._send_error_page(404, "Page Not Found", f"The requested resource '{rel}' does not exist.")
            return
        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format, *args):
        return


class QuietGatewayServer(ThreadingHTTPServer):
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # Ignore benign browser pre-connect / SSE client disconnect errors on Windows
        return


def main():
    init_db()
    threading.Thread(target=kafka_consumer_loop, daemon=True).start()
    threading.Thread(target=scenario_injector_loop, daemon=True).start()
    port = int(os.getenv("PORT") or os.getenv("GATEWAY_PORT") or "8080")
    host = os.getenv("GATEWAY_HOST", "0.0.0.0")
    server = QuietGatewayServer((host, port), GatewayHandler)
    print(f"[Gateway] UI + Condense SSE running at http://127.0.0.1:{port}/twin.html", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
