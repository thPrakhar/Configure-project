# PulseFleet — Real-Time Single-Vehicle Health & Predictive Maintenance Digital Twin

**Configure 2026 Hackathon (Condense × Bosch MPS)**  
Built by **Team Stack Overflowed** (`stack-overflowed`).

PulseFleet is a real-time, event-driven **single-vehicle predictive maintenance digital twin** (`VIN-8820` / `CONNECTED-CAR-01`, Connected Passenger Car (Sedan) / 2.0L Turbo GDI (4-Cyl)) running a **4-stage streaming pipeline on Condense** over Kafka (`SASL_PLAINTEXT` / `SCRAM-SHA-512`), paired with a spacious 4-page light-mode telemetry UI, deterministic FMEA + "Liar Sensor" plausibility gating, physics-informed RUL forecasting, SQLite incident persistence (`/api/history`), and live **Groq AI (`llama-3.3-70b-versatile`)** root-cause & driver guidance.

> **Live Hosted App:** [`https://vehicle-health-configure.onrender.com/twin.html`](https://vehicle-health-configure.onrender.com/twin.html) *(Render Free tier — allow ~40s cold-start on first hit)*

---

## Architecture

```mermaid
flowchart LR
  subgraph Condense["Condense Cloud Pipeline (app.condense.io)"]
    S1["Stage 1: CAN-raw-source<br/>(APP_STAGE=stage1_source)"]
    S2["Stage 2: CAN-telemetry-refiner<br/>(APP_STAGE=stage2_refiner)"]
    S3["Stage 3: FMEA-incident-router<br/>(APP_STAGE=stage3_incidents)"]
    S4["Stage 4: ai-repair-advisor<br/>(APP_STAGE=stage4_advisor)"]

    S1 -- "stack-overflowed_can-raw" --> S2
    S2 -- "stack-overflowed_telemetry-normalized" --> S3
    S3 -- "stack-overflowed_incidents" --> S4
  end

  subgraph Bridge["Gateway & Persistence (backend/gateway.py)"]
    GW["Kafka → SSE (/api/stream)<br/>Scenario Injector (/api/scenario)<br/>AI Proxy (/api/diagnose)"]
    DB[("SQLite History<br/>/api/history")]
    GW --> DB
  end

  subgraph UI["Web Dashboard (frontend/)"]
    TWIN["twin.html<br/>Vehicle Overview"]
    DIAG["diagnostics.html<br/>Faults & AI Repair"]
    LIFE["lifecycle.html<br/>Health & Forecast"]
    LOG["can-log.html<br/>CAN Packet Log"]
  end

  UI -- "POST /api/scenario" --> GW
  GW -- "stack-overflowed_can-raw" --> S2
  S2 -- "telemetry-normalized" --> GW
  S3 -- "incidents" --> GW
  S4 -- "prescriptions" --> GW
  GW -- "SSE (/api/stream)" --> UI
  S4 <-- "Groq REST API" --> GROQ["Groq LLM<br/>(llama-3.3-70b-versatile)"]
  GW <-- "Groq REST API" --> GROQ
```

### Why the Pipeline & Gateway Are Structured This Way
- **100% Condense-Backed Streaming:** All telemetry, fault scenarios (`Normal Cruise`, `Thermostat Failure`, `Sensor Wiring Short`, `Alternator Deficit`, and `Random Fault Anomaly`), and AI prescriptions flow through Kafka and Condense Transforms — there is no fake browser-only simulator.
- **`backend/gateway.py`** bridges Condense Kafka output topics (`telemetry-normalized`, `incidents`, `prescriptions`) to browser Server-Sent Events (`/api/stream`), persists incidents/prescriptions to SQLite (`/api/history`), and injects interactive fault scenarios into `stack-overflowed_can-raw`.

---

## Condense 4-Stage Pipeline (`condense-app/`)

All 4 stages share one container image ([`Dockerfile`](Dockerfile)) selected via `APP_STAGE` and launched in exec form via [`condense-app/run_stage.py`](condense-app/run_stage.py) (preserving hyphenated Condense env vars such as `KAFKA-PASSWORD` and `GROQ-API-KEY`):

| Stage | Condense Name | `APP_STAGE` | Input Topic | Output Topic |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `CAN-raw-source` | `stage1_source` | *(synthetic J1939 CAN generator)* | `stack-overflowed_can-raw` |
| 2 | `CAN-telemetry-refiner` | `stage2_refiner` | `stack-overflowed_can-raw` | `stack-overflowed_telemetry-normalized` |
| 3 | `FMEA-incident-router` | `stage3_incidents` | `stack-overflowed_telemetry-normalized` | `stack-overflowed_incidents` |
| 4 | `ai-repair-advisor` | `stage4_advisor` | `stack-overflowed_incidents` | `stack-overflowed_prescriptions` |

---

## Quick Start & Demo Reproduction

### 1. Configure environment variables
Copy `.env.example` to `.env` (never commit `.env`):

```bash
cp .env.example .env
```

Fill in your Condense Kafka credentials (and optional Groq key) in `.env`:

```env
KAFKA_BOOTSTRAP=20.219.168.118:9093
KAFKA_USERNAME=stack-overflowed
KAFKA_PASSWORD=your_kafka_password
# Optional: enables live Groq AI diagnostics on Stage 4 & POST /api/diagnose
GROQ_API_KEY=your_groq_api_key
GROQ_MODEL=llama-3.3-70b-versatile
```

### 2. Install Python dependencies & start the Gateway
```bash
pip install -r requirements.txt
python backend/gateway.py
```

### 3. Reproduce the Demo
1. Open **`http://127.0.0.1:8080/twin.html`** (or the live Render URL) and click **Start Live Stream** in the top bar.
2. Open **Test Faults** in the bottom-right pill:
   - **Thermostat Overheat (`INC-01`):** Click **3. Engine Overheat (Thermostat)** → watch coolant climb toward `106.8°C` while radiator ΔT collapses.
   - **Liar Sensor Plausibility Gate (`INC-S1`):** Click **4. Faulty Sensor Wire (Glitch)** → Stage 2 detects a `+40°C/1s` jump with flat RPM & oil pressure and suppresses false emergency shutdown.
   - **Live Groq AI on Unseen Faults (`INC-A1`):** Click **6. Random Fault (Groq AI)**, open **`diagnostics.html`**, and click **Analyze with Groq AI** to inspect live root-cause reasoning and repair steps.
3. **Health Forecast & Driver Guidance:** Open **`lifecycle.html`** to see live Groq AI driver limits, subsystem safety margins, and adjust the **Cruise Speed** / **Ambient Temp** sliders.
4. **Raw Packet Inspector:** Open **`can-log.html`** to inspect normalized J1939 frames filtered by subsystem.

---

## Challenges, Limitations & Next Steps

### Challenges Solved
- **Condense Hyphenated Env Vars:** POSIX `sh -c` strips env vars containing hyphens (`KAFKA-PASSWORD`, `GROQ-API-KEY`); resolved by using exec-form `CMD ["python3", "/app/condense-app/run_stage.py"]` in `Dockerfile`.
- **Noisy Baseline vs. Incident Flooding:** Added a 3-consecutive-frame latch in Stage 3 (`stage3_incidents.py`) and tightened Stage 1 cruise jitter so transient sensor noise does not flood `stack-overflowed_incidents`.

### Current Limitations
- **Single-Vehicle Scope:** Designed specifically for deep powertrain diagnostics on one connected passenger car (`VIN-8820` / `CONNECTED-CAR-01`) rather than multi-vehicle fleet dispatch.
- **Synthetic Telemetry & Physics-Informed RUL Heuristics:** CAN frames are synthetically generated (`stage1_source.py` / `producer.py`); RUL hours use deterministic thermal-headroom heuristics rather than models trained on proprietary OEM failure logs.

### Next Steps
- Ingest live J1939 CAN hardware via an edge MQTT/OBD-II gateway into `stack-overflowed_can-raw`.
- Calibrate Weibull RUL parameters against historical fleet maintenance records.

---

## License & Disclosures
- Licensed under the [MIT License](LICENSE).
- See [DISCLOSURES.md](DISCLOSURES.md) for simulation, AI tooling, and third-party library disclosures.
