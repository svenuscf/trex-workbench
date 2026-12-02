# Contributing

Start with [project intent](docs/PROJECT_INTENT.md) and [the handoff](docs/HANDOFF.md). Open a focused issue or pull request describing the user-visible behavior and how it was verified.

Use Python 3.12/3.14 and Node 24. Install the pinned Python development dependencies and use `npm ci` with the committed lockfile. Run `python -m pytest -q`, the frontend production build and `python scripts/smoke-test.py` before submitting. The smoke test requires the production build and runs its own loopback-only backend.

Keep demo paths independent of the TRex SDK and hardware. CI must not reach a private network or generate real traffic. Hardware validation belongs in an explicitly authorized isolated installation; document topology assumptions and distinguish SDK serialization from real packet forwarding.

Do not commit virtual environments, node_modules, build output, reports, captures, credentials, private deployment scripts or live screenshots. Do not copy vendor binaries/source into this repository. Preserve explicit ownership, separate protocol state from benchmark streams, and display missing measurements as unavailable.

Use small changes and explain concrete triggers, resulting behavior, tests and remaining limits. CI currently checks API/protocol regressions, frontend type/build correctness and an HTTP demo smoke test. Browser automation and wider hardware coverage remain backlog items.
