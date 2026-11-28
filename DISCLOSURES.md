# Project Disclosures

## 1. Simulated Data & Telemetry
- Vehicle telemetry and J1939 CAN-bus frames (`can-raw-source` / `backend/producer.py` / browser fallback stream) are **synthetically generated** to simulate realistic operating curves and fault scenarios (e.g., thermostat stuck closed, oil pressure drop, battery/alternator degradation) without requiring physical vehicle hardware.

## 2. Diagnostic & AI Systems
- **Deterministic FMEA Engine:** Core anomaly detection, fault classification (`INC-01`, `INC-S1`, `INC-E1`, `INC-A1`), and Remaining Useful Life (RUL) calculations use a deterministic rule-based FMEA engine in both [`condense-app/stage3_incidents.py`](condense-app/stage3_incidents.py) and [`frontend/js/rca.js`](frontend/js/rca.js).
- **Optional Generative AI Copilot:** When `GEMINI_API_KEY` is configured in the environment, [`backend/gateway.py`](backend/gateway.py) (`POST /api/diagnose`) and [`condense-app/stage4_advisor.py`](condense-app/stage4_advisor.py) call Google's Gemini REST API (`gemini-2.5-flash`) to generate structured root-cause explanations and repair steps. If no key is provided, the system falls back cleanly to deterministic prescriptions.
- **Development Tooling:** AI coding assistants were used during development for code generation, refactoring, debugging, and documentation.

## 3. Prebuilt / Third-Party Components & Licenses
No proprietary or closed-source UI templates were used; the dashboard (`frontend/`) was custom-built using standard open-source libraries:

| Component | Purpose | License |
| :--- | :--- | :--- |
| [Tailwind CSS](https://tailwindcss.com/) (CDN) | Utility CSS styling | MIT License |
| [Chart.js 4.4.3](https://www.chartjs.org/) (CDN) | Real-time telemetry & RUL charts | MIT License |
| [Inter](https://rsms.me/inter/) & [JetBrains Mono](https://www.jetbrains.com/lp/mono/) | UI & monospace typography | SIL Open Font License 1.1 |
| [`kafka-python-ng`](https://github.com/wbarnha/kafka-python-ng) | Pure-Python Kafka client (`SCRAM-SHA-512`) | Apache License 2.0 |
| [`python-dotenv`](https://github.com/theskumar/python-dotenv) | Local `.env` loading | BSD-3-Clause License |
