# Project intent

## Why this exists

TRex offers a capable open traffic engine, but composing tests and interpreting counters through Python or a console can be a barrier. The intention is to make those capabilities approachable through a cohesive tester workflow: ports → protocols → traffic items → compile → run → inspect results.

The interaction reference is the established Ixia/Spirent instrument model: a dense traffic-item table, editors attached to their items, explicit port ownership, independent port protocols, obvious run state, and clear port/stream statistics. Use familiar interaction patterns without claiming affiliation, copying proprietary assets, or promising feature parity.

## Technical direction

Retain the official C++/DPDK packet engine and Python SDK. Python is the control plane, not the per-packet processing path; a Rust rewrite is not needed to improve the current UI or traffic-generation speed. React/TypeScript handles presentation; a small FastAPI adapter owns SDK calls and normalizes counters.

Support STL and ASTF as distinct workspaces, acknowledging their different ownership and measurement models. Do not hide engine mode differences behind fake equivalence. Keep synthetic demo data unmistakably separate from live hardware measurements.

## Product principles

- Existing traffic items retain their own settings and have a nearby, expandable editor.
- Adding multiple streams should be ordinary, not an advanced scripting exercise.
- Timed versus Continuous is an explicit operator choice; Stop must remain available while running.
- ARP and multicast membership preparation belong to ports and stay independent of benchmark streams.
- Missing data is unavailable, not zero. Show actual PG/template identities and preserve raw evidence.
- Report what was measured; do not infer a forwarding pass or loss rate from unrelated global counters.
- A new contributor must be able to run a realistic synthetic workflow without lab credentials or hardware.

## Near-term success criteria

Reliable multi-stream compile/start/stop; understandable per-port/per-PG measurements; protocol preparation with visible results; a compact UI in both themes; portable local setup; CI that exercises the synthetic workflow; and clear documentation of live validation gaps.

The handoff backlog in [HANDOFF.md](HANDOFF.md) separates the completed baseline from remaining work. This document records direction, not a claim that the entire TRex API is already exposed.
