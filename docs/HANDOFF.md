# Handoff for the next agent or contributor

## Start here

Read `README.md`, `docs/PROJECT_INTENT.md`, then `docs/ARCHITECTURE.md`. Run the unit tests, production build and synthetic smoke test using the README commands. No lab access is required to continue UI or backend work.

This repository is the portable public source. Private deployment scripts, live screenshots, captures and network records are intentionally absent. Do not infer access to a home/lab installation from the existence of this code. Obtain the operator's current topology and authorization before interacting with real equipment.

## Completed baseline, 2026-12-02

- STL and ASTF workspaces; synthetic demo; dark/light themes.
- Multiple streams/templates with individual settings, PG/template group mapping, per-port and per-group results.
- Click a row's Edit action to expand/collapse its editor directly under that row. Switching rows preserves independent settings.
- Timed/Continuous modes, confirmation before Start, real manual Stop.
- Compact collapsed protocol bar, automatic/manual gateway ARP, basic bounded IGMPv2 unsolicited reports and Leave.
- Scalar/list stream-ID compatibility, valid ID zero, partial-compile cleanup, idle ownership release on graceful shutdown.
- Modular React/TypeScript frontend (`frontend/src/components/`, `styles/tokens.css` + `workbench.css`) with sticky telemetry/run strip, uninterrupted Traffic Matrix + docked tabbed Stream Inspector (`Headers & L2–L4` / `Framing, Rate & Burst`), preset library (`presets.ts`), dynamic port selectors, real-time IPv4/IPv6 pre-compile validation, per-port rate budget meters, interactive SVG throughput chart with hover inspection and pause, sortable/filterable statistics with inline raw JSON inspection, keyboard-accessible modal (`Escape`), resilient first-load retry UX, and narrow-viewport support.
- STL protocols & TX modes: IPv4/IPv6 (`UDP`, `TCP`, `ICMP`, `ICMPv6`), Single Burst (`STLTXSingleBurst`), Multi-Burst (`STLTXMultiBurst`), `isg` start delay, IPv4 `239/8` & IPv6 `ff05::/16` multicast UDP destinations, VLAN-aware gateway ARP + RFC 5227 stream GARP announcements, and bounded periodic ARP/GARP keepalive alongside periodic IGMPv2 (with optional VLAN tag and per-row Stop/Leave).
- 41 API/protocol tests; real TRex v3.08 SDK offline profile compilation (UDP, TCP, ICMP, IPv6, ICMPv6, Single/Multi-Burst, ASTF); frontend production build; 8 Playwright E2E browser tests integrated into GitHub Actions CI.
- Functional low-rate real STL tests: 300/300 packets each way in a three-second run; 987/987 each way in a Continuous run stopped by the operator. These are observations, not reproducible public hardware fixtures or performance certifications.

The operator's installation was left idle with no IGMP schedule. Public-source portability changes were not deployed back to that installation during publication.

## Important discoveries to preserve

1. `add_streams()` on real TRex v3.08 can return an integer, not a list. Zero is valid.
2. After a partial compile, local metadata alone is insufficient; synchronize the engine's definitions before cleanup.
3. A connected engine and acquired ports do not prove the routed test path works. Explicit ARP preparation fixed an observed one-way failure.
4. An unowned read-only session must request explicit visible port IDs for SDK `get_stats()`; SDK defaults use owned ports.
5. A stream with no received packets must not display zero latency as a measurement.
6. ARP preparation only covers configured port IPs. VM-generated hosts require proper return paths or emulation.
7. IGMP reports currently provide packet generation only: no query-response timing, suppression or verified DUT group state.
8. One tested v3.08 binary crashed before NIC initialization with `--arp-refresh-period 0`; do not blindly add that option as a workaround. Engine startup is outside this app.
9. On live TRex v3.08 ASTF, `is_traffic_active()` without explicit `ports=[...]` raises `action requires at least one port` when no ports are owned yet, and `get_stats()['latency']` returns `[]` (a list) rather than `{}`. Always pass explicit visible port IDs and guard `isinstance(latency, dict)`.
10. On live TRex v3.08 ASTF, `load_profile()` uploads the profile without populating the client's `tg_names_dict`, and `get_tg_names()` returns `[]` until `start()` activates the profile. Always call `get_tg_names()` first and only query `get_traffic_tg_stats()` for names present in `get_tg_names()`.
11. Never call `ASTFClient.clear_profile()` in `STATE_ASTF_LOADED` on TRex v3.08: it hits a C++ `Assertion 'astf_db' failed` SIGABRT in `TrexAstfPerProfile::remove()` and leaves `_transmit_wait_on_state()` hanging indefinitely. `load_profile()` replaces profiles cleanly; run duration/continuous changes are passed directly to `/api/start` without recompiling.
12. On live TRex v3.08 ASTF, passing non-zero `e_duration` or `t_duration` alongside `duration=-1` stops a Continuous run after that many seconds (~5 s). Continuous ASTF must pass `e_duration=0, t_duration=0`.
13. On live TRex v3.08 ASTF, `is_traffic_active(ports=...)` and `get_port_info()[i]['status']` can report empty / `IDLE` even while actively transmitting (`STATE_TX`). Detect active ASTF via `get_profiles_state()` (`STATE_TX`/`PARSE`/`BUILD`/`CLEANUP`) and `get_active_ports(owned=False)` so `running` stays true and `Stop` stays enabled.

## Suggested next work

See the prioritized [Roadmap & planned enhancements](../README.md#roadmap--planned-enhancements) in `README.md`. Key next tracks:

1. Per-PG latency histogram charts (TRex already returns `histogram` buckets) and STL QoS/encap headers (`DSCP/ECN`, `QinQ`, `VXLAN`, `TTL`, MAC overrides).
2. Commercial-style **Endpoint Groups (Device Groups) → Traffic Items** abstraction tying ports, VLANs, CIDRs, ARP/GARP, IGMP, and future EMU hosts to stream bindings.
3. Automated **RFC 2544 / Y.1564** binary-search throughput and frame-size sweep runner.
4. PCAP replay, live ASTF validation (with explicit engine mode-mismatch reporting), and TRex EMU integration for full stateful host emulation (ARP/ND responder, query-responsive IGMP, DHCP, BGP).
5. Durable workspace/profile persistence across restarts, configurable allowed-network profiles, and splitting `backend/app.py` into smaller modules without changing tested semantics.

## Known limits

No live ASTF verification, live IPv6/ICMP/burst hardware certification, multicast forwarding certification, line-rate benchmark, calibrated latency accuracy, IPv6 ND responder, PCAP replay, multi-user arbitration, application login or durable session store. IGMP and periodic ARP sessions are bounded separately from benchmark run mode.

Continuous mode relies on operator Stop or graceful backend shutdown, not browser lifetime. A hard crash is not guaranteed to stop traffic.

## Definition of done for a follow-up

Keep synthetic and hardware data separate, pass the existing CI, add meaningful regression checks for changed behavior, document remaining measurement gaps, and update this handoff when the baseline changes. Do not add credentials, live state files, home addresses, device identifiers, captures or private launchers to the public history.
