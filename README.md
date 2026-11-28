# PulseFleet — Real-Time Vehicle Health & Predictive Maintenance Digital Twin

**Configure 2026 Hackathon (Condense × Bosch MPS)**  
Built by **Team Stack Overflowed** (`stack-overflowed`).

PulseFleet is a cloud-native, event-driven vehicle predictive maintenance platform running a **4-stage streaming pipeline on Condense** over Kafka (`SASL_PLAINTEXT` / `SCRAM-SHA-512`), paired with a live Digital Twin, deterministic FMEA diagnostics, RUL forecasting, and an optional Gemini AI repair copilot.

---

## Architecture

```mermaid
flowchart LR
  subgraph Condense["Condense Cloud Pipeline (app.condense.io)"]
    S1["Stage 1: can-raw-source<br/>(APP_STAGE=source)"]
    S2["Stage 2: can-telemetry-refiner<br/>(APP_STAGE=refiner)"]
    S3["Stage 3: fmea-incident-router<br/>(APP_STAGE=incidents)"]
    S4["Stage 4: ai-repair-advisor<br/>(APP_STAGE=advisor)"]

    S1 -- "stack-overflowed_can-raw" --> S2
    S2 -- "stack-overflowed_telemetry-normalized" --> S3
    S3 -- "stack-overflowed_incidents" --> S4
  end

  subgraph Bridge["Local / Edge Gateway (127.0.0.1:8080)"]
    GW["backend/gateway.py<br/>Kafka → SSE Stream + /api/diagnose"]
  end

  subgraph UI["Web Dashboard (frontend/)"]
    TWIN["twin.html<br/>Live Digital Twin"]
    DIAG["diagnostics.html<br/>FMEA + AI Copilot"]
    LIFE["lifecycle.html<br/>RUL & Prognostics"]
  end

  S2 -- "telemetry-normalized" --> GW
  S3 -- "incidents" --> GW
  S4 -- "prescriptions" --> GW
  GW -- "SSE (/api/stream)" --> UI
  GW <-- "Gemini REST API (optional)" --> GEM["Google Gemini<br/>(gemini-2.5-flash)"]
```

### Why Stage 1 & the SSE Gateway are structured this way
- **Stage 1 (`can-raw-source`)** generates realistic J1939 CAN-bus hex frames (`0x18FEEF00`, `0x18FEEE00`, `0x0CF00400`, etc.) directly inside Condense so the streaming pipeline runs continuously without requiring physical vehicle hardware.
- **`backend/gateway.py`** bridges Condense Kafka output topics (`telemetry-normalized`, `incidents`, `prescriptions`) to browser Server-Sent Events (`/api/stream`) because Condense Transform containers do not expose a public browser HTTPS/SSE endpoint.

---

## Condense 4-Stage Pipeline (`condense-app/`)

All 4 stages share one container image ([`Dockerfile`](Dockerfile)) selected via `APP_STAGE` and launched in exec form via [`condense-app/run_stage.py`](condense-app/run_stage.py):

| Stage | Condense Name | `APP_STAGE` | Input Topic | Output Topic |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `can-raw-source` | `source` | *(synthetic J1939 CAN generator)* | `stack-overflowed_can-raw` |
| 2 | `can-telemetry-refiner` | `refiner` | `stack-overflowed_can-raw` | `stack-overflowed_telemetry-normalized` |
| 3 | `fmea-incident-router` | `incidents` | `stack-overflowed_telemetry-normalized` | `stack-overflowed_incidents` |
| 4 | `ai-repair-advisor` | `advisor` | `stack-overflowed_incidents` | `stack-overflowed_prescriptions` |

---

## Quick Start (Dashboard + Live Condense Stream)

### 1. Configure environment variables
Copy `.env.example` to `.env` (never commit `.env`):

```bash
cp .env.example .env
```

Fill in your Condense Kafka credentials in `.env`:

```env
KAFKA_BOOTSTRAP=20.219.168.118:9093
KAFKA_USERNAME=stack-overflowed
KAFKA_PASSWORD=your_kafka_password
KAFKA_TOPIC_PREFIX=stack-overflowed_
# Optional: enables live Gemini AI repair plans on POST /api/diagnose
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash
```

### 2. Install Python dependencies & start the Gateway
```bash
pip install kafka-python-ng python-dotenv
python backend/gateway.py
```

### 3. Open the Dashboard
- **Digital Twin:** `http://127.0.0.1:8080/twin.html`
- **Diagnostics & Repair:** `http://127.0.0.1:8080/diagnostics.html`
- **Lifecycle & Predictions:** `http://127.0.0.1:8080/lifecycle.html`

> **Offline / Demo Mode:** The frontend also includes a deterministic browser-side simulator and FMEA engine, so all 3 pages work standalone even without an active Kafka connection.

---

## License & Disclosures
- Licensed under the [MIT License](LICENSE).
- See [DISCLOSURES.md](DISCLOSURES.md) for simulation, AI tooling, and third-party library disclosures.
