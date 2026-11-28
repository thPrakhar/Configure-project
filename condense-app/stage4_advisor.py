"""
Condense Stage 4: ai-repair-advisor (AI Predictive & Prescriptive Service)
Consumes stack-overflowed_incidents, calls optional Gemini LLM via GEMINI_API_KEY
env var (with deterministic FMEA fallback), and publishes repair prescriptions
to stack-overflowed_prescriptions.
"""

import json
import os
import time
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
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()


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
            "partsAndTools": ["Thermostat & Housing Kit", "Heavy-Duty ELC Coolant", "Vacuum Filler"],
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


def call_gemini_optional(incident: Dict[str, Any], fallback: Dict[str, Any]) -> Dict[str, Any]:
    if not GEMINI_API_KEY:
        return fallback
    try:
        prompt = (
            "You are a commercial truck predictive maintenance engineer. "
            "Given this synthetic CAN incident JSON (no PII), return ONLY JSON with keys: "
            "headline, immediateDriverAction, possibleReasons (list of 2-3 strings), "
            "mechanicFixSteps (list of 2-3 strings), partsAndTools (list of strings).\n"
            f"Incident: {json.dumps(incident)}"
        )
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={GEMINI_API_KEY}"
        req = urllib.request.Request(
            url,
            data=json.dumps({
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"responseMimeType": "application/json"},
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        text = body["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        return {
            **fallback,
            "sourceMode": "LIVE_AI",
            "sourceLabel": "Condense Stage 4 Gemini AI Advisor",
            "headline": parsed.get("headline", fallback["headline"]),
            "immediateDriverAction": parsed.get("immediateDriverAction", fallback["immediateDriverAction"]),
            "possibleReasons": parsed.get("possibleReasons", fallback["possibleReasons"]),
            "mechanicFixSteps": parsed.get("mechanicFixSteps", fallback["mechanicFixSteps"]),
            "partsAndTools": parsed.get("partsAndTools", fallback["partsAndTools"]),
        }
    except Exception:
        return fallback


def main():
    wait_for_password()
    while True:
        try:
            consumer = make_consumer(TOPIC_INCIDENTS, GROUP_ID)
            producer = make_producer()
            print(f"[Stage 4: ai-repair-advisor] Subscribed to {TOPIC_INCIDENTS}", flush=True)
            for msg in consumer:
                incident = msg.value
                if not isinstance(incident, dict):
                    continue
                fallback = deterministic_prescription(incident)
                prescription = call_gemini_optional(incident, fallback)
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
