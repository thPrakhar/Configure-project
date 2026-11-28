# PulseFleet Telematics Console

Zero-build, modular single-vehicle telematics web application built with vanilla ES modules, Tailwind CSS (Play CDN), and Chart.js.

## File Structure

- `frontend/twin.html` — Digital Twin & Live Telemetry (live subsystem health, plausibility verification, operating envelope, 60s rolling telemetry chart)
- `frontend/diagnostics.html` — Diagnostic Studio & Root Cause Analysis (3-step causal failure timeline, ranked causes, interactive 60s blackbox replay scrubber, JSON snapshot export)
- `frontend/js/state.js` — In-memory telematics store (`VIN-8820`) with a 60-slot rolling ring buffer and `sessionStorage` state sync across pages
- `frontend/js/adapter.js` — Polymorphic CAN/OEM payload normalizer (`SENSOR_ALIASES`), subsystem classifier, baseline deviation calculator, and physical plausibility checker
- `frontend/js/rca.js` — Deterministic 60s history traversal engine for failure sequence reconstruction and lifecycle projection
- `frontend/js/charts.js` — Chart.js live telemetry stream and interactive blackbox replay scrubber
- `frontend/js/ui.js` — Reactive DOM patching across all three screens
- `frontend/js/mockStream.js` — 1Hz simulated CAN stream and floating scenario test dock

## Running Locally

Because the application uses native `<script type="module">`, serve the `frontend/` directory over HTTP rather than opening files directly via `file://`:

```bash
cd pulsefleet/frontend
python -m http.server 8080
```

Then open `http://localhost:8080/twin.html`.
