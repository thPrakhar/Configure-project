# PulseFleet — Real-Time Car Health & Predictive Maintenance Digital Twin

> **Configure 2026 Hackathon (Condense × Bosch MPS)** · Built by **Team Stack Overflowed** (`stack-overflowed`)

**Live App:** [`https://vehicle-health-configure.onrender.com/twin.html`](https://vehicle-health-configure.onrender.com/twin.html) *(Render Free tier — allow ~40s to wake if idle)*

---

## What Problem Does It Solve?

Modern cars stream dozens of engine sensors every second, yet drivers only see a vague **Check Engine** light *after* something breaks—or worse, get stranded by a false alarm from a loose sensor wire.

**PulseFleet** turns live J1939/CAN-bus telemetry from a single connected passenger car (`VIN-8820` / `CONNECTED-CAR-01`, 2.0L Turbo GDI) into **plain-English health insights, false-alarm protection, and actionable repair & driving guidance** in real time using a **4-stage Condense streaming pipeline**.

### Key Highlights
- **100% Real-Time on Condense:** All telemetry, fault injection, FMEA routing, and AI repair plans flow live over Condense + Kafka (`SASL_PLAINTEXT` / `SCRAM-SHA-512`)—no fake browser-only simulator.
- **"Liar Sensor" Plausibility Gate:** Distinguishes a real overheat (`INC-01`) from a faulty coolant sensor wire (`INC-S1`, `+40°C/1s` jump while RPM & oil stay flat) and suppresses unnecessary emergency shutdowns.
- **Live Groq AI + Deterministic FMEA:** Known faults trigger instant FMEA rules; unseen multi-sensor faults (`6. Random Fault`) are analyzed live by **Groq AI** (auto-discovering enabled models like `llama-3.1-8b-instant` / `openai/gpt-oss-20b`) to explain **why it happened**, **what to do**, and **safe driving limits**.
- **Spacious 4-Page Zero-Scroll UI:**
  1. **Vehicle Overview (`twin.html`):** Live sensor cards, subsystem health, plausibility check, and dual-axis (`°C` / `PSI`) rolling chart.
  2. **Faults & AI Repair (`diagnostics.html`):** Focused tabs for **AI Repair Plan**, **What Happened (Timeline)**, and **60s Blackbox Replay**.
  3. **Health & Forecast (`lifecycle.html`):** Focused tabs for **Driver Guidance & RUL** (powered by Groq AI + live safety margins) and **Thermal Forecast & Sliders**.
  4. **CAN Packet Log (`can-log.html`):** Live J1939 packet inspector with subsystem filters.

---

## Architecture

```mermaid
flowchart LR
  subgraph Condense["Condense Cloud Pipeline (app.condense.io)"]
    S1["Stage 1: CAN-raw-source<br/>(APP_STAGE=stage1_source)"]
    S2["Stage 2: CAN-telemetry-refiner<br/>(APP_STAGE=stage2_refiner)"]
    S3["Stage 3: FMEA-incident-router<br/>(APP_STAGE=stage3_incidents)"]
    S4["Stage 4: AI-repair-advisor<br/>(APP_STAGE=stage4_advisor)"]

    S1 -- "stack-overflowed_can-raw" --> S2
    S2 -- "stack-overflowed_telemetry-normalized" --> S3
    S3 -- "stack-overflowed_incidents" --> S4
  end

  subgraph Bridge["Gateway & Persistence (backend/gateway.py)"]
    GW["Kafka → SSE (/api/stream)<br/>Scenario Injector (/api/scenario)<br/>AI Proxy (/api/diagnose)"]
    DB[("SQLite History<br/>/api/history")]
    GW --> DB
  end

  subgraph UI["4-Page Web Dashboard (frontend/)"]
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
  S4 <-- "Groq REST API" --> GROQ["Groq LLM<br/>(auto-discovered chat model)"]
  GW <-- "Groq REST API" --> GROQ
```

---

## How Condense Powers the Pipeline (`condense-app/`)

All 4 Condense Transforms share one Docker image ([`Dockerfile`](Dockerfile)) launched in exec form via [`condense-app/run_stage.py`](condense-app/run_stage.py) (preserving hyphenated Condense env vars like `KAFKA-PASSWORD` and `GROQ-API-KEY`):

| Stage | Condense Transform | `APP_STAGE` | What It Does |
| :--- | :--- | :--- | :--- |
| **1** | `CAN-raw-source` | `stage1_source` | Generates synthetic 1Hz J1939 CAN packets (`coolantTemp`, `oilPressure`, `batteryVoltage`, `engineRpm`, etc.) with randomized key aliases into `stack-overflowed_can-raw`. |
| **2** | `CAN-telemetry-refiner` | `stage2_refiner` | Normalizes polymorphic CAN keys, computes rolling slopes/features, and runs the **Liar Sensor** plausibility check into `stack-overflowed_telemetry-normalized`. |
| **3** | `FMEA-incident-router` | `stage3_incidents` | Evaluates deterministic FMEA rules (`INC-01`, `INC-S1`, `INC-E1`, `INC-A1` with a 3-frame latch to filter noise) into `stack-overflowed_incidents`. |
| **4** | `AI-repair-advisor` | `stage4_advisor` | Calls Groq AI (with a 20s per-incident cache & deterministic FMEA fallback) to publish structured fix plans & driver guidance into `stack-overflowed_prescriptions`. |

---

## Tech Stack

- **Streaming Backbone:** Condense (`app.condense.io`) + Managed Kafka (`SASL_PLAINTEXT` / `SCRAM-SHA-512`)
- **Backend & Persistence:** Python 3, `kafka-python-ng`, `python-dotenv`, `sqlite3` (`backend/gateway.py`)
- **AI Diagnostics:** Groq REST API (`llama-3.1-8b-instant` / auto-discovered enabled chat model) + deterministic FMEA engine
- **Frontend:** Vanilla ES Modules (`frontend/js/`), Tailwind CSS (CDN), Chart.js 4.4.3 (dual Y-axis live & replay charts)

---

## Quick Start (Run Locally)

### 1. Configure environment variables
Copy `.env.example` to `.env` (never commit `.env`):

```bash
cp .env.example .env
```

Fill in your credentials in `.env`:

```env
KAFKA_BOOTSTRAP=20.219.168.118:9093
KAFKA_USERNAME=stack-overflowed
KAFKA_PASSWORD=your_kafka_password

# Optional: enables live Groq AI on POST /api/diagnose
GROQ_API_KEY=your_groq_api_key
GROQ_MODEL=llama-3.1-8b-instant
```

### 2. Install dependencies & start the Gateway
```bash
pip install -r requirements.txt
python backend/gateway.py
```

Open **`http://127.0.0.1:8080/twin.html`** (or use the hosted Render link above).

---

## How to Reproduce the Demo

1. Click **Start Live Stream** in the top-right bar to connect to the live Condense SSE stream.
2. Click **Test Faults** (bottom-right pill) to inject scenarios directly into `stack-overflowed_can-raw`:
   - **3. Engine Overheat (Thermostat):** Coolant climbs toward `106.8°C` while radiator ΔT collapses → triggers `INC-01`.
   - **4. Faulty Sensor Wire (Glitch):** Instant `+40°C` jump with flat RPM & oil → Stage 2 flags `INC-S1` and suppresses false engine shutdown.
   - **6. Random Fault (Groq AI):** Generates an unseen multi-sensor anomaly (`INC-A1`) → open **Faults & AI Repair** (`diagnostics.html`) and click **Analyze with Groq AI**, then inspect **What Happened** and **60s Blackbox Replay** tabs.
3. Open **Health & Forecast** (`lifecycle.html`) to view **Driver Guidance & RUL** and test the **Thermal Forecast & Sliders** tab (`Cruise Speed` & `Ambient Temp`).
4. Open **CAN Packet Log** (`can-log.html`) to inspect live normalized J1939 frames by subsystem.

---

## Challenges, Limitations & Next Steps

### Challenges Solved
- **Condense Hyphenated Env Vars:** POSIX `sh -c` strips env vars containing hyphens (`KAFKA-PASSWORD`, `GROQ-API-KEY`); solved via exec-form `CMD ["python3", "/app/condense-app/run_stage.py"]` in `Dockerfile`.
- **Groq Model Availability Across Accounts:** Added automatic `/openai/v1/models` discovery on `404 model_not_found` in both `gateway.py` and `stage4_advisor.py`.
- **Incident Flooding & UI Lag:** Added a 3-frame latch in Stage 3, incremental DOM prepending for the CAN log, and `requestAnimationFrame` render batching.

### Current Limitations
- **Single-Car Scope:** Intentionally scoped to deep powertrain diagnostics for one connected passenger car (`VIN-8820` / `CONNECTED-CAR-01`).
- **Synthetic Telemetry & Heuristic RUL:** CAN frames are synthetically generated per hackathon sandbox rules; RUL hours use physics-informed thermal-headroom heuristics rather than models trained on proprietary OEM failure logs.
- **Render Free Tier Cold Start:** Hosted demo sleeps after 15 minutes of inactivity (~40s wake-up on first visit).

### Next Steps
- Ingest live OBD-II / J1939 hardware streams via an edge MQTT gateway into `stack-overflowed_can-raw`.
- Calibrate Weibull RUL curves against historical vehicle maintenance logs.

---

## License & Disclosures
- Licensed under the [MIT License](LICENSE).
- See [DISCLOSURES.md](DISCLOSURES.md) for synthetic data, Groq AI, AI coding assistant, and third-party library disclosures.
