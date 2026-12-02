# TRex Workbench

[![CI](https://github.com/svenuscf/trex-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/svenuscf/trex-workbench/actions/workflows/ci.yml)

An open-source traffic-testing workbench for Cisco TRex, with an instrument-style workflow inspired by Ixia and Spirent: reserve ports, compose multiple traffic items, compile, run, and inspect per-port and per-stream results.

The web UI uses React/TypeScript and a Python/FastAPI adapter to the official TRex Python SDK. TRex's existing C++/DPDK engine generates the traffic. This project does not rewrite that engine and is not affiliated with Ixia or Spirent.

**Status: early functional prototype, version 0.2.** STL has passed low-rate, bidirectional hardware tests. ASTF profile compilation has been checked against the real SDK, but live ASTF has not yet been validated. A clearly labelled synthetic demo works without TRex or special hardware.

## What works

- Light/dark themes and a traffic-item table with add, duplicate, enable, remove and inline editing. Each existing item opens its editor directly below its row.
- Multiple IPv4 UDP/TCP STL streams per port, with optional VLAN tagging, source-IP variation, frame size, individual rates and unique packet group IDs.
- Multiple ASTF TCP request/response templates, named template groups, client pools, CPS and response payload sizes.
- Non-forced port acquisition; compile and confirmation before Start; **Timed** and **Continuous** runs; manual Stop.
- Per-port and per-PG/template statistics, throughput history, raw-counter inspection, JSON profiles and snapshot reports.
- Automatic IPv4 gateway ARP preparation before STL runs, plus manual Resolve ARP.
- Compact, expandable port-protocol controls for basic IGMPv2 report generation: Join, periodic unsolicited reports, Leave and session expiry.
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

Install and start the official TRex engine separately, with only the intended test NICs configured. The app never starts the engine, binds drivers, changes a switch or firewall, or resets a host. Start TRex in STL or ASTF mode to match the selected workspace; the GUI cannot change a running engine's mode.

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

**Limits:** combined STL rates per port are capped at 100,000 pps, 100 Mbps or 1% line rate, with mixed units sharing a conservative combined budget. ASTF has a 10,000 total CPS cap and a 64 KiB response limit. Supported lab addresses are currently hardcoded to `10/8`, `172.16/12` and the isolated example range `20.0.0/24`. The last range is public address space and must remain isolated. `192.168/16` management destinations are rejected. These limits require development before general deployment.

**ARP:** each STL Start temporarily enters service mode on configured IPv4 ports, resolves gateways, and leaves service mode before traffic. A resolution error prevents Start. This prepares the configured port IPs; it does not emulate arbitrary hosts or resolve every source IP generated by a stream's VM.

**IGMPv2:** selected, acquired, untagged IPv4 lab ports can send reports for administratively scoped `239/8` groups. Reports repeat after one second and then at the configured 5–120 second interval, for a 5–300 second session. Up to 32 port/group combinations are supported. Leave, expiry, Release or graceful backend shutdown ends reporting. Benchmark Stop is independent of IGMP reporting. This is **unsolicited packet generation**, not a full IGMP host: incoming queries, report suppression, querier tracking and multicast receive configuration are not implemented. Submitted reports do not prove DUT membership or multicast forwarding. Packet fields follow [RFC 2236](https://www.rfc-editor.org/rfc/rfc2236).

Reports identify demo versus live sources and retain raw counters. Port totals include background/control traffic, so their Tx/Rx difference alone is not a packet-loss verdict. Reports default to `~/.local/state/trex-workbench/reports`, or `TREX_GUI_REPORTS`, and are kept out of Git.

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
```

GitHub Actions runs backend tests on Python 3.12 and 3.14, builds the frontend with Node 24, and smoke-tests the built app's synthetic workflow. It requires no TRex SDK, credentials, NICs or private-network access and never runs live traffic.

Optional, on a machine with the official SDK installed:

```sh
.venv/bin/python -m tests.sdk_offline
```

This checks real SDK serialization using a stub transport; it does not connect to an engine.

The development baseline includes 37 passing API/protocol tests. Hardware observations: a three-second 100 pps-per-port UDP test delivered 300/300 packets in each direction; a Continuous run stopped by the operator delivered 987/987 per stream. Those are functional checks, not line-rate or calibrated latency certification. Real ASTF, multicast forwarding and exhaustive hardware combinations remain unverified.

## Scope and contributing

Not yet implemented: PCAP replay, complete IGMP host behavior, EMU integration, IPv6 packet construction, burst scheduling, hierarchical traffic-item groups, RFC benchmark suites, durable session recovery, application authentication or multi-user arbitration. This is not commercial tester feature parity.

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/HANDOFF.md](docs/HANDOFF.md) before continuing. Private installation scripts, credentials, network diagrams, captures, reports and live screenshots are intentionally excluded. Cisco TRex is an external dependency with its own license; its source and binaries are not redistributed here.

MIT licensed; see [LICENSE](LICENSE).
