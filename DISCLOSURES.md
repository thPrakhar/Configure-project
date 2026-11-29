# Project Disclosures

## 1. Simulated Data & Telemetry
- Vehicle telemetry and J1939 CAN-bus frames (`condense-app/stage1_source.py` and `backend/producer.py`) are **synthetically generated** to simulate realistic single-vehicle operating curves and fault scenarios (thermostat stuck closed, wiring harness short, alternator charging deficit, and randomized multi-sensor anomalies) without requiring physical vehicle hardware.

## 2. Diagnostic & AI Systems
- **Deterministic FMEA Engine:** Core anomaly detection, fault classification (`INC-01`, `INC-S1`, `INC-E1`, `INC-A1`), and Remaining Useful Life (RUL) headroom calculations use a deterministic rule-based FMEA engine in [`condense-app/stage3_incidents.py`](condense-app/stage3_incidents.py) and [`frontend/js/rca.js`](frontend/js/rca.js).
- **Live Generative AI Repair Advisor (Groq):** When `GROQ_API_KEY` (or `GROQ-API-KEY`) is configured on the server/Condense environment, [`condense-app/stage4_advisor.py`](condense-app/stage4_advisor.py) and [`backend/gateway.py`](backend/gateway.py) (`POST /api/diagnose`) call Groq's REST API (`llama-3.3-70b-versatile`) to synthesize root-cause explanations, driver actions, and mechanic checklists from live fault telemetry. If no key is provided, both fall back cleanly to deterministic FMEA prescriptions.
- **AI Development Tooling:** Google Antigravity AI coding assistant was used during the 48-hour hackathon window to help scaffold frontend UI components, refactor JavaScript/Python modules, debug Condense Docker/Kafka connectivity, and draft documentation. All generated code was reviewed, syntax-checked (`python -m py_compile`), and tested end-to-end against the live Condense Kafka pipeline and browser UI by the team.

## 3. Prebuilt / Third-Party Components & Licenses
No proprietary or closed-source UI templates were used; the dashboard (`frontend/`) was custom-built using standard open-source libraries:

| Component | Purpose | License |
| :--- | :--- | :--- |
| [Tailwind CSS](https://tailwindcss.com/) (CDN) | Utility CSS styling | MIT License |
| [Chart.js 4.4.3](https://www.chartjs.org/) (CDN) | Real-time telemetry & RUL charts | MIT License |
| [Inter](https://rsms.me/inter/) & [JetBrains Mono](https://www.jetbrains.com/lp/mono/) | UI & monospace typography | SIL Open Font License 1.1 |
| [`kafka-python-ng`](https://github.com/wbarnha/kafka-python-ng) | Pure-Python Kafka client (`SCRAM-SHA-512`) | Apache License 2.0 |
| [`python-dotenv`](https://github.com/theskumar/python-dotenv) | Local `.env` loading | BSD-3-Clause License |
