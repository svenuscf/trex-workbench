# TRex Workbench

[![CI](https://github.com/svenuscf/trex-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/svenuscf/trex-workbench/actions/workflows/ci.yml)

An open-source traffic-testing workbench for Cisco TRex, with an instrument-style workflow inspired by Ixia and Spirent: reserve ports, compose multiple traffic items, compile, run, and inspect per-port and per-stream results.

The web UI uses React/TypeScript and a Python/FastAPI adapter to the official TRex Python SDK. TRex's existing C++/DPDK engine generates the traffic. This project does not rewrite that engine and is not affiliated with Ixia or Spirent.

**Status: functional prototype, version 0.3.** STL has passed low-rate, bidirectional hardware tests. ICMP, IPv6, Single/Multi-Burst, and ASTF profile compilation have been verified offline against the real TRex v3.08 SDK; live hardware validation of those new profiles remains pending. A clearly labelled synthetic demo works without TRex or special hardware.

## What works

- Light/dark themes, sticky live telemetry/run bar, reusable **Endpoint Groups (Device Groups)** with 1-click Bidirectional / Unidirectional / Full-Mesh Traffic Item generation (defaulting to native L2/L3 with opt-in VXLAN overlay encapsulation), an uninterrupted traffic-item matrix (with preset library, add, duplicate, enable, remove, JSON import/export, and per-port rate budget meters), and a docked 3-tab Stream Inspector (`Headers & L2–L4`, `QoS & Encap`, and `Framing, Rate & Burst`).
- Multiple IPv4 and IPv6 STL streams per port (`UDP`, `TCP`, `ICMP`, `ICMPv6`), **DSCP / ECN** (IPv4 TOS / IPv6 TC), **TTL / Hop-Limit**, optional **L2 Source / Destination MAC overrides**, single-tag **802.1Q VLAN** and **802.1ad QinQ** double-tagging, **VXLAN** outer encapsulation (RFC 7348, UDP 4789, 24-bit VNI, outer/inner DSCP/ECN & MACs), **Multi-Field `STLVM`** (source IP up to 65,536, destination/VIP sweep up to 4,096, source/destination L4 port sweeps, random/sequential ops, optional `cache_size` pre-caching, and `PG Flow Stats: Off / Basic / Latency`), a 1-click **LB Stress / 400G Jammer Wizard**, frame-size presets, Continuous / Single Burst (`STLTXSingleBurst`) / Multi-Burst (`STLTXMultiBurst`) TX modes, and unique packet group IDs.
- Built-in traffic stream presets (IMIX Standard, Bidirectional UDP Latency, ICMPv4 Ping, Jumbo 9000 B, TCP SYN Sweep, QoS EF + RoCEv2 ECN, 802.1ad QinQ Double-Tagged, VXLAN Fabric Overlay, Microburst Buffer Stress, Single Burst Counter Proof, Multicast UDP `239.1.1.1`, IPv6 UDP, ICMPv6 Echo, and ASTF HTTP Small/Medium/Heavy).
- Multiple ASTF TCP request/response templates, named template groups, client pools, CPS and response payload sizes.
- Non-forced port acquisition; compile and confirmation before Start; **Timed** and **Continuous** runs; manual Stop.
- Per-port and per-PG/template statistics, interactive aggregate throughput chart (`Overlay` / `Mirror` / `Split`) and **Per-Stream Flow Telemetry** chart (`Lines` & `Stacked` area across L1/L7 throughput, PPS, drop rate, latency, CPS and holding flows with per-stream series toggles), per-PG STL latency distribution histograms with Linear/Log Y-axis, CDF curve and bucket-interpolated percentiles (`p50`/`p95`/`p99`/`p99.9`), inline raw-counter JSON inspection, JSON profiles and snapshot reports.
- Automatic IPv4 gateway ARP preparation (including stream VLANs) + Gratuitous ARP (GARP) announcements for stream source IPs, manual Resolve ARP, and bounded periodic ARP/GARP keepalive schedules.
- **BGP Routing / Route Injection (BIRD 2.0 via TRex `PyBirdClient :4509`)**: configure IPv4/IPv6 eBGP/iBGP speakers inside TRex Linux namespaces (`--software --bird-server`, `stack: linux_based`, filtered BGP service mode), expand prefix pools up to 10,000 routes per pool (50,000 total) with optional AS-Path prepending, Local-Pref, MED, communities and third-party next-hop, preview generated `bird.conf`, monitor live `Established` state, and bridge injected prefixes directly into the Traffic Matrix.
- Expandable port-protocol controls for periodic IGMPv2 report generation (optional 802.1Q VLAN tag): Join, periodic unsolicited reports, per-row Leave and session expiry.
- Read-only terminal monitor, including per-port and per-stream counters.

See [project intent](docs/PROJECT_INTENT.md), [architecture](docs/ARCHITECTURE.md) and [the next-agent handoff](docs/HANDOFF.md).

## Quick start: no hardware needed

Use Python 3.12 or 3.14, Node.js 24, and npm. Run from the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.lock
npm --prefix frontend ci
npm --prefix frontend run build
bash scripts/start-backend.sh
```

Open [localhost:8765](http://127.0.0.1:8765). Select **Demo engine**, Connect, select linked demo ports and Acquire. Edit the streams, Compile, choose Timed or Continuous and recompile after configuration changes, then tick the confirmation and Start. Demo counters are synthetic; no packets leave the machine.

The launcher uses `.venv/bin/python`, an existing installation environment if available, or `python3`. Override it with `TREX_GUI_PYTHON=/path/to/python`.

For frontend development, run `npm --prefix frontend run dev` alongside the backend; Vite proxies `/api` to localhost:8765. The built frontend is served by FastAPI for normal operation.

## Connect to real TRex

Install and start the official TRex engine separately, with only the intended test NICs configured. By default the app never starts or restarts the engine, binds drivers, changes a switch or firewall, or resets a host. Start TRex in STL or ASTF mode to match the selected workspace. If you want one-click STL/ASTF daemon switching from the UI on a dedicated single-operator host, you can explicitly opt in with `TREX_GUI_ENGINE_CONTROL=1` plus two conflicting systemd units (`TREX_GUI_STL_UNIT` / `TREX_GUI_ASTF_UNIT`) and a least-privilege sudoers rule permitting only `systemctl start` on those two unit names.

Run the backend on the TRex host, using a Python environment compatible with that TRex SDK:

```sh
export TREX_SDK=/opt/trex/current/automation/trex_control_plane/interactive
export TREX_SERVER=127.0.0.1
bash scripts/start-backend.sh
```

Live connections are **read-only by default**. After configuring an isolated test path, restart the backend with `TREX_GUI_ALLOW_LIVE_TRAFFIC=1` to enable acquisition and traffic controls. This flag is deliberate operator configuration, not user authentication.

Access a remote installation through an SSH tunnel:

```sh
ssh -N -L 127.0.0.1:8765:127.0.0.1:8765 operator@your-trex-host
```

Keep web and RPC access private. The launcher binds the web app to loopback; restrict TRex RPC ports using the host's firewall. This prototype has no application login or multi-user isolation and must not be exposed directly on a LAN or the public internet. See [operating constraints](docs/ARCHITECTURE.md#operating-constraints).

## Traffic and protocol behavior

**STL IDs:** GUI item IDs identify rows; stream IDs returned by TRex are local to each transmitting port; `pg_id` identifies a packet measurement group across transmitting and receiving ports. Statistics are per group, not per individual generated source-IP flow. UDP latency uses `STLFlowLatencyStats`; basic counters use `STLFlowStats`. Missing measurements display `—`, including latency with zero received packets.

**ASTF:** the SDK reserves the whole engine. Select complete even/odd port pairs for traffic. Templates apply across those pairs; destination ports must differ for server association. Per-template counters currently represent client-side TCP totals. Do not interpret them as independently measured template throughput or latency.

**Run modes:** Timed permits 1–300 seconds. Continuous passes `duration=-1` to TRex and runs until Stop. Closing the browser does not stop either mode. Graceful backend shutdown stops its own Continuous run and releases ports; idle shutdown releases reservations without stopping another process's traffic. An abrupt crash may leave traffic or reservations behind. Inspect the engine before attempting recovery; there is no force-acquire UI.

**Limits:** combined STL rates per port default to full **10 GbE line rate** (100% / 10,000 Mbps / 14,880,952 pps @ 64 B), validated against actual port link speed (`TREX_GUI_MAX_PERCENT`, `TREX_GUI_MAX_MBPS`, `TREX_GUI_MAX_PPS`, `TREX_GUI_MAX_DURATION` allow tighter deployment caps). ASTF has a 10,000 total CPS cap and a 1 MiB (`1,048,576 B`) chunked response limit (with a target Mbps/Gbps calculator that auto-solves CPS and payload size). Supported lab addresses are `10/8`, `172.16/12`, `20.0.0/24` (plus `239/8` UDP destination) for IPv4, and `fd00::/8`, `2001:db8::/32` (plus `ff05::/16` UDP destination) for IPv6. `192.168/16` management destinations are rejected.

**ARP:** each STL Start resolves configured IPv4 gateway MACs (including unique stream 802.1Q VLANs) and sends Gratuitous ARP (GARP) for enabled IPv4 stream source IPs. Continuous STL runs also default to an automatic 30-second periodic keepalive (gateway-targeted RFC 826 ARP requests plus GARP via `push_packets`) so DUT ARP entries do not age out during long runs; manual periodic schedules (continuous until Stop or bounded) are also available under **Port protocols**. This does not replace a full ARP/ND responder for large VM-generated host pools.

**IGMPv2:** selected, acquired IPv4 lab ports can send unsolicited reports (untagged or optional 802.1Q VLAN tag) for administratively scoped `239/8` groups. Reports repeat after one second and then at the configured 5–120 second interval, for a 5–300 second session. Up to 32 port/group combinations are supported. Per-row Leave, expiry, Release or graceful backend shutdown ends reporting. Benchmark Stop is independent of IGMP reporting. This is **unsolicited packet generation**, not a full IGMP host: incoming queries, report suppression, querier tracking and multicast receive configuration are not implemented. Submitted reports do not prove DUT membership or multicast forwarding. Packet fields follow [RFC 2236](https://www.rfc-editor.org/rfc/rfc2236).

Reports identify demo versus live sources and retain raw counters. Port totals include background/control traffic (such as switch ARP/LLDP), so their Tx/Rx difference alone is not a forwarding loss verdict. Per-PG stream counters track tagged test streams, reporting `Tx − Rx` loss %, live drop rate (`pps`), and exact sequence-gap drops (`err_cntrs.dropped`) when latency tracking is enabled. Reports default to `~/.local/state/trex-workbench/reports`, or `TREX_GUI_REPORTS`, and are kept out of Git.

## Terminal monitor

```sh
python3 scripts/monitor.py --once
python3 scripts/monitor.py
```

The monitor reads the Workbench API, refreshes every two seconds, and never acquires ports or starts/stops traffic. Press `q` to exit. Use `--url` to change the API address.

## Tests and CI

```sh
.venv/bin/python -m pytest -q
npm --prefix frontend ci
npm --prefix frontend run build
.venv/bin/python scripts/smoke-test.py
npm --prefix frontend run test:e2e
```

GitHub Actions runs backend tests on Python 3.12 and 3.14, builds the frontend with Node 24, smoke-tests the built app's synthetic workflow, and executes the Playwright E2E suite in headless Chromium. It requires no TRex SDK, credentials, NICs or private-network access and never runs live traffic.

Optional, on a machine with the official SDK installed:

```sh
.venv/bin/python -m tests.sdk_offline
```

This checks real SDK serialization (UDP, TCP, ICMP, IPv6, ICMPv6, Single/Multi-Burst, and ASTF) using a stub transport; it does not connect to an engine.

The development baseline includes 43 passing API/protocol tests and 8 Playwright browser tests. Real STL forwarding, latency/jitter, and drop tracking have been observed on 10 GbE hardware; live ASTF, IPv6/ICMP hardware paths, multicast forwarding, and calibrated latency certification remain unverified.

## Roadmap & planned enhancements

Ordered roughly from fastest incremental wins to deeper commercial-tester parity:

1. **Automated benchmarking (RFC 2544 / Y.1564):**
   - Binary-search zero-loss throughput, latency, and frame-size sweeps (`64–1500 B` / jumbo) orchestrated over the existing STL compile/start/stop and PG drop counters, exporting structured test reports.
2. **Engine & protocol depth:**
   - **PCAP replay** (bounded `.pcap` upload/selection with loop, rate, and burst controls).
   - **TRex EMU integration** backing Endpoint Groups for full stateful host emulation (ARP/ND responder for large host pools, query-responsive IGMPv2/v3, DHCP, BGP).
3. **Operations & workspace durability:**
   - Persisted local workspace/profile library and run-history comparison across backend restarts.
   - Configurable allowed-network profiles (alongside the existing `TREX_GUI_MAX_*` rate cap overrides), optional multi-user authentication/arbitration, and further modularization of `backend/app.py`.

## Scope and contributing

This project is an open-source operator workbench and does not claim commercial tester feature parity. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/HANDOFF.md](docs/HANDOFF.md) before continuing. Private installation scripts, credentials, network diagrams, captures, reports and live screenshots are intentionally excluded. Cisco TRex is an external dependency with its own license; its source and binaries are not redistributed here.

MIT licensed; see [LICENSE](LICENSE).
