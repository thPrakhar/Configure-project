"""
Condense Stage 4: ai-repair-advisor (AI Predictive & Prescriptive Service)
Consumes stack-overflowed_incidents, calls Groq LLM via GROQ_API_KEY / GROQ-API-KEY
env var (with deterministic FMEA fallback), and publishes repair prescriptions
to stack-overflowed_prescriptions.
"""

import json
import os
import time
import urllib.error
import urllib.request
from typing import Any, Dict

from common import (
    TOPIC_INCIDENTS,
    TOPIC_PRESCRIPTIONS,
    make_consumer,
    make_producer,
    wait_for_password,
)

GROUP_ID = "stack-overflowed_stage4-advisor"
GROQ_API_KEY = (os.getenv("GROQ_API_KEY") or os.getenv("GROQ-API-KEY") or "").strip()
GROQ_MODEL = (os.getenv("GROQ_MODEL") or os.getenv("GROQ-MODEL") or "llama-3.1-8b-instant").strip()

# Cache Groq responses per (vin, incidentId, type) for 20s to avoid hitting rate limits on 1Hz streams
_GROQ_CACHE: Dict[str, Dict[str, Any]] = {}
GROQ_CACHE_TTL_SEC = 20.0


def deterministic_prescription(incident: Dict[str, Any]) -> Dict[str, Any]:
    inc_type = incident.get("type", "GENERAL_ANOMALY")
    inc_id = incident.get("id", "INC-01")
    vin = incident.get("vin", "CONNECTED-VEHICLE")

    if inc_type == "SENSOR_SHORT":
        return {
            "incidentId": inc_id,
            "vin": vin,
            "timestamp": incident.get("timestamp"),
            "sourceMode": "DETERMINISTIC_FALLBACK",
            "sourceLabel": "Condense Stage 4 Deterministic FMEA",
            "headline": "Wiring Harness Short Isolated — Mechanical Cooling Safe",
            "immediateDriverAction": "Continue safe operation — roadside derate suppressed. Inspect SPN 110 pigtail at next stop.",
            "possibleReasons": [
                "Intermittent 5V short or loose ground on SPN 110 coolant sensor harness.",
                "Oil pressure & engine RPM covariance remained flat (mechanical overheat ruled out)."
            ],
            "mechanicFixSteps": [
                "Inspect 2-pin coolant sensor connector near thermostat housing for moisture or backed-out pins.",
                "Run harness wiggle test while monitoring J1939 SPN 110 readout."
            ],
            "partsAndTools": ["SPN 110 Temp Sensor", "2-Pin Deutsch Pigtail Kit", "Multimeter"],
        }

    if inc_type == "THERMOSTAT_SEIZURE":
        mins = incident.get("safeDriveMinutes", 8)
        coolant = incident.get("coolantTemp", 106.8)
        rad_dt = incident.get("radiatorDelta", 2.1)
        return {
            "incidentId": inc_id,
            "vin": vin,
            "timestamp": incident.get("timestamp"),
            "sourceMode": "DETERMINISTIC_FALLBACK",
            "sourceLabel": "Condense Stage 4 Deterministic FMEA",
            "headline": f"Thermostat Stuck Closed ({coolant}°C Coolant / {rad_dt}°C Radiator ΔT)",
            "immediateDriverAction": f"Derate to 45 mph / <=1,250 RPM and pull into nearest bay within ~{mins} mins.",
            "possibleReasons": [
                "Thermostat wax pellet seized closed (89%): block heat cannot circulate to radiator core.",
                "Water pump impeller slip (9%): secondary possibility if thermostat passes bench lift test."
            ],
            "mechanicFixSteps": [
                "Drain upper coolant safely and remove thermostat housing.",
                "Replace thermostat & seal kit, vacuum-purge air pockets, and verify ΔT recovers to 10–18°C."
            ],
            "partsAndTools": ["Thermostat & Housing Kit", "OAT Extended-Life Coolant", "Vacuum Filler"],
        }

    if inc_type == "ALTERNATOR_FAILURE":
        volts = incident.get("batteryVoltage", 12.1)
        rpm = incident.get("engineRpm", 1480)
        return {
            "incidentId": inc_id,
            "vin": vin,
            "timestamp": incident.get("timestamp"),
            "sourceMode": "DETERMINISTIC_FALLBACK",
            "sourceLabel": "Condense Stage 4 Deterministic FMEA",
            "headline": f"Silent Alternator / Charging Deficit ({volts}V at {int(rpm)} RPM)",
            "immediateDriverAction": "Switch off non-essential cab loads (HVAC/aux) and do NOT shut off engine until parked at service bay (may not restart).",
            "possibleReasons": [
                "Alternator voltage regulator or rectifier diode failure (86%): bus dropped below 12.6V despite cruising RPM.",
                "Serpentine belt slip or tensioner fatigue (11%): check drive pulley slip under electrical load."
            ],
            "mechanicFixSteps": [
                "Load-test alternator output at 1,500 RPM and inspect serpentine belt tensioner.",
                "Clean battery bank terminals and verify primary ECM ground strap resistance."
            ],
            "partsAndTools": ["24SI/28SI Alternator Assembly", "Serpentine Belt & Tensioner", "Multimeter"],
        }

    anomalies = incident.get("anomalies", [])
    return {
        "incidentId": inc_id,
        "vin": vin,
        "timestamp": incident.get("timestamp"),
        "sourceMode": "DETERMINISTIC_FALLBACK",
        "sourceLabel": "Condense Stage 4 Generalized FMEA",
        "headline": f"Multi-Sensor Anomaly Detected: {', '.join(anomalies) or 'Powertrain Check'}",
        "immediateDriverAction": "Reduce engine load and schedule inspection at next service bay.",
        "possibleReasons": [f"Out-of-band telemetry detected on: {', '.join(anomalies) or 'active sensors'}."],
        "mechanicFixSteps": ["Run J1939 diagnostic scan and inspect affected subsystem connectors & fluid levels."],
        "partsAndTools": ["J1939 Diagnostic Interface"],
    }


def call_groq_optional(incident: Dict[str, Any], fallback: Dict[str, Any]) -> Dict[str, Any]:
    if not GROQ_API_KEY:
        return fallback

    cache_key = f"{incident.get('vin', '')}:{incident.get('id', '')}:{incident.get('type', '')}"
    now = time.time()
    cached = _GROQ_CACHE.get(cache_key)
    if cached and (now - cached["ts"]) < GROQ_CACHE_TTL_SEC:
        return {**cached["data"], "timestamp": incident.get("timestamp")}

    try:
        prompt = (
            "You are a senior passenger car predictive maintenance engineer. "
            "Analyze this live synthetic CAN-bus fault incident and telemetry (no PII) and return ONLY valid JSON with keys: "
            "headline (string), immediateDriverAction (string), speedCap (short string e.g. '<= 45 mph / 2,200 RPM'), "
            "climateTip (short string e.g. 'A/C Off, Heater Max'), serviceWindow (short string e.g. 'Inspect within 20 mins'), "
            "possibleReasons (array of 2-3 concise strings explaining WHY it happened), "
            "mechanicFixSteps (array of 2-3 concise strings explaining WHAT to do), partsAndTools (array of strings).\n"
            f"Incident & Telemetry: {json.dumps(incident)}"
        )
        def _post_groq(m: str) -> Dict[str, Any]:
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
                    "Authorization": f"Bearer {GROQ_API_KEY}",
                    "User-Agent": "PulseFleet/1.0",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            return json.loads(body["choices"][0]["message"]["content"])

        used_model = GROQ_MODEL
        try:
            parsed = _post_groq(used_model)
        except urllib.error.HTTPError as err:
            if err.code == 404:
                m_req = urllib.request.Request(
                    "https://api.groq.com/openai/v1/models",
                    headers={"Authorization": f"Bearer {GROQ_API_KEY}", "User-Agent": "PulseFleet/1.0"},
                    method="GET",
                )
                with urllib.request.urlopen(m_req, timeout=6) as mr:
                    mdata = json.loads(mr.read().decode("utf-8"))
                ids = [
                    x.get("id", "")
                    for x in mdata.get("data", [])
                    if x.get("id") and not any(k in x["id"].lower() for k in ("whisper", "tts", "guard", "safeguard"))
                ]
                used_model = next((i for i in ids if "llama" in i.lower()), ids[0] if ids else GROQ_MODEL)
                parsed = _post_groq(used_model)
            else:
                raise

        result = {
            **fallback,
            "sourceMode": "LIVE_AI",
            "sourceLabel": f"Condense Stage 4 Groq AI ({used_model})",
            "headline": parsed.get("headline", fallback["headline"]),
            "immediateDriverAction": parsed.get("immediateDriverAction", fallback["immediateDriverAction"]),
            "speedCap": parsed.get("speedCap", ""),
            "climateTip": parsed.get("climateTip", ""),
            "serviceWindow": parsed.get("serviceWindow", ""),
            "possibleReasons": parsed.get("possibleReasons", fallback["possibleReasons"]),
            "mechanicFixSteps": parsed.get("mechanicFixSteps", fallback["mechanicFixSteps"]),
            "partsAndTools": parsed.get("partsAndTools", fallback["partsAndTools"]),
        }
        _GROQ_CACHE[cache_key] = {"ts": now, "data": result}
        return result
    except Exception as exc:
        print(f"[Stage 4] Groq fallback ({exc})", flush=True)
        return fallback


def main():
    wait_for_password()
    while True:
        try:
            consumer = make_consumer(TOPIC_INCIDENTS, GROUP_ID)
            producer = make_producer()
            print(f"[Stage 4: ai-repair-advisor] Subscribed to {TOPIC_INCIDENTS} (Groq enabled={bool(GROQ_API_KEY)})", flush=True)
            for msg in consumer:
                incident = msg.value
                if not isinstance(incident, dict):
                    continue
                fallback = deterministic_prescription(incident)
                prescription = call_groq_optional(incident, fallback)
                producer.send(
                    TOPIC_PRESCRIPTIONS,
                    key=str(prescription["vin"]).encode("utf-8"),
                    value=prescription,
                )
                producer.flush(timeout=1.0)
                print(f"[Stage 4] Published prescription for {prescription['incidentId']} ({prescription['sourceMode']})", flush=True)
        except Exception as exc:
            print(f"[Stage 4] Error (retrying in 3s): {exc}", flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
