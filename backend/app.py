"""Single-operator TRex Workbench. Bind to loopback and access through SSH.

Demo and live are separate drivers. Live traffic is locked by default. No route
starts the TRex process, binds NICs, resets ports or executes uploaded Python.
"""
from __future__ import annotations

import ipaddress
import json
import math
import os
from pathlib import Path
import sys
import threading
import time
from typing import Literal
from urllib.parse import urlsplit
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, model_validator

ROOT = Path(__file__).resolve().parent.parent
LIVE_ENABLED = os.getenv("TREX_GUI_ALLOW_LIVE_TRAFFIC", "0") == "1"
SDK = Path(os.getenv("TREX_SDK", "/opt/trex/current/automation/trex_control_plane/interactive"))
SERVER = os.getenv("TREX_SERVER", "127.0.0.1")
REPORTS = Path(os.getenv("TREX_GUI_REPORTS", str(Path.home() / ".local/state/trex-workbench/reports")))
LAB_NETS = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "20.0.0.0/24"))


class Connection(BaseModel):
    driver: Literal["demo", "live"] = "demo"
    mode: Literal["STL", "ASTF"] = "STL"


class Ports(BaseModel):
    ports: list[int] = Field(min_length=1, max_length=32)

    @model_validator(mode="after")
    def unique(self):
        if len(set(self.ports)) != len(self.ports) or any(p < 0 or p > 31 for p in self.ports):
            raise ValueError("Select unique port IDs between 0 and 31")
        return self


class Membership(Ports):
    group: str = '239.1.1.1'
    interval: int = Field(default=30, ge=5, le=120)
    duration: int = Field(default=300, ge=5, le=300)

    @model_validator(mode='after')
    def scoped_group(self):
        if ipaddress.IPv4Address(self.group) not in ipaddress.IPv4Network('239.0.0.0/8'):
            raise ValueError('Use a 239.0.0.0/8 lab multicast group')
        return self


class PacketFields(BaseModel):
    name: str = Field(default="IPv4 UDP baseline", min_length=1, max_length=80)
    ports: list[int] = Field(default_factory=lambda: [0, 1], min_length=1, max_length=32)
    protocol: Literal["UDP", "TCP"] = "UDP"
    src_ip: str = "10.0.0.2"
    dst_ip: str = "20.0.0.2"
    src_port: int = Field(default=1025, ge=1, le=65535)
    dst_port: int = Field(default=80, ge=1, le=65535)
    frame_size: int = Field(default=128, ge=64, le=9000)
    vlan: int | None = Field(default=None, ge=1, le=4094)
    flows: int = Field(default=1, ge=1, le=4096)
    rate: float = Field(default=1000, gt=0, allow_inf_nan=False)
    unit: Literal["pps", "mbps", "percent"] = "pps"
    duration: int = Field(default=10, ge=1, le=300)
    latency: bool = True
    cps: int = Field(default=100, ge=1, le=10000)
    response_bytes: int = Field(default=1024, ge=64, le=65536)

    @model_validator(mode="after")
    def validate_packet(self):
        for address in [self.src_ip, self.dst_ip]:
            ip = ipaddress.ip_address(address)
            if ip.version != 4 or not any(ip in n for n in LAB_NETS):
                raise ValueError("Use lab addresses in 10/8, 172.16/12 or the existing isolated 20.0.0/24 test network")
            if ip in ipaddress.ip_network("192.168.0.0/16"):
                raise ValueError("Home management networks cannot be traffic-profile endpoints")
        if len(set(self.ports)) != len(self.ports) or any(p < 0 or p > 31 for p in self.ports):
            raise ValueError("Select unique valid port IDs")
        cap = {"pps": 100000, "mbps": 100, "percent": 1}[self.unit]
        if self.rate > cap:
            raise ValueError(f"Initial live safety limit: {cap} {self.unit} per port")
        if self.protocol == "TCP" and self.latency:
            raise ValueError("STL latency counters require the UDP profile; disable latency for TCP")
        base = int(ipaddress.IPv4Address(self.src_ip))
        last = ipaddress.IPv4Address(base + self.flows - 1)
        if not any(ipaddress.IPv4Address(base) in n and last in n for n in LAB_NETS):
            raise ValueError("Source flow range leaves the private lab network")
        return self


class Stream(PacketFields):
    id: int = Field(ge=1, le=65535)
    port: int = Field(default=0, ge=0, le=31)
    pg_id: int = Field(ge=1, le=65535)
    enabled: bool = True


class Profile(PacketFields):
    continuous: bool = False
    streams: list[Stream] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def stream_ids(self):
        if len({s.id for s in self.streams}) != len(self.streams):
            raise ValueError("Stream IDs must be unique")
        if len({s.pg_id for s in self.streams}) != len(self.streams):
            raise ValueError("Each stream requires its own unique packet group ID")
        if self.streams and not any(s.enabled for s in self.streams):
            raise ValueError("Enable at least one stream")
        return self

    def entries(self):
        if self.streams:
            return [s for s in self.streams if s.enabled]
        fields = self.model_dump(exclude={"streams"})
        return [Stream(**fields, id=i+1, port=port, pg_id=100+port)
                for i, port in enumerate(self.ports)]


class Start(BaseModel):
    confirmation: Literal["START"]


class Bench:
    def __init__(self):
        self.lock = threading.RLock()
        self.connected = False
        self.driver = "demo"
        self.mode = "STL"
        self.client = None
        self.version = "3.08 (demo)"
        self.profile: Profile | None = None
        self.owned: list[int] = []
        self.running = False
        self.started = 0.0
        self.previous_tick = time.monotonic()
        self.packets = 0
        self.events: list[dict] = []
        self.last_result = "No test run in this session"
        self.history: list[dict] = []
        self.stream_map: list[dict] = []
        self.demo_counts: dict[int, float] = {}
        self.memberships: dict[tuple, dict] = {}

    def event(self, text: str, level="info"):
        self.events.insert(0, {"id": uuid.uuid4().hex, "time": time.time(), "text": text, "level": level})
        self.events = self.events[:80]

    def close(self):
        self.leave_memberships()
        if self.client:
            if self.running and self.profile and self.profile.continuous:
                self.client.stop(ports=self.profile.ports) if self.mode == 'STL' else self.client.stop()
                self.running = False
            # A graceful web restart must not leave idle ports reserved by a
            # dead SDK session, and must not stop an active bounded run.
            self.client.disconnect(stop_traffic=False, release_ports=not self.running)
            self.client = None

    def require(self, write=False):
        if not self.connected:
            raise HTTPException(409, "Connect to a demo or live engine first")
        if write and self.driver == "live" and not LIVE_ENABLED:
            raise HTTPException(403, "Live controls locked. Explicitly enable TREX_GUI_ALLOW_LIVE_TRAFFIC=1 on the backend when the lab is ready")

    def connect(self, connection: Connection):
        if self.running:
            raise HTTPException(409, "Stop the current run before changing connections")
        self.leave_memberships()
        if self.client:
            self.client.disconnect(stop_traffic=False, release_ports=True)
        self.connected = False
        self.client = None
        self.owned = []
        self.profile = None
        self.driver, self.mode = connection.driver, connection.mode
        self.history = []
        self.packets = 0
        self.stream_map = []
        self.demo_counts = {}
        self.started = 0
        self.last_result = "No test run in this session"
        if self.driver == "live":
            if not SDK.exists():
                raise HTTPException(503, f"TRex SDK not installed at {SDK}")
            if str(SDK) not in sys.path:
                sys.path.insert(0, str(SDK))
            if self.mode == "STL":
                from trex.stl.api import STLClient
                self.client = STLClient(server=SERVER, username="workbench", verbose_level="error", sync_timeout=3, async_timeout=3)
            else:
                from trex.astf.api import ASTFClient
                self.client = ASTFClient(server=SERVER, username="workbench", verbose_level="error", sync_timeout=3, async_timeout=3)
            try:
                self.client.connect()
                version = self.client.get_server_version()
                self.version = str(version.get("version", "Unknown"))
            except Exception:
                try:
                    self.client.disconnect(stop_traffic=False, release_ports=True)
                except Exception:
                    pass
                self.client = None
                raise
        self.connected = True
        if self.driver == "demo":
            self.version = "3.08 (demo)"
        self.previous_tick = time.monotonic()
        self.event(f"Connected to {self.mode} · {'synthetic demo' if self.driver == 'demo' else 'live TRex SDK'}")

    def ports(self):
        if self.driver == "demo":
            return [{"id": i, "name": f"Demo port {i}", "pci": f"0000:06:00.{i}", "mac": f"02:00:00:00:00:{i+1:02x}",
                     "link": i < 2, "speed": 10, "owned": i in self.owned,
                     "state": "TRANSMITTING" if self.running and i in self.owned else "ACQUIRED" if i in self.owned else "AVAILABLE"}
                    for i in range(4)]
        info = self.client.get_port_info()
        self.owned = self.client.get_acquired_ports()
        return [{"id": p.get("index", i), "name": p.get("description", p.get("driver", "TRex port")),
                 "pci": p.get("pci_addr", "—"), "mac": p.get("src_mac", "—"),
                 "link": p.get("link") == "UP" if isinstance(p.get("link"), str) else bool(p.get("link", {}).get("up", False)), "speed": p.get("speed", 0),
                 "owned": p.get("index", i) in self.owned, "state": p.get("status", p.get("state", "UNKNOWN")).upper(),
                 "source_ip": p.get("src_ipv4"), "gateway": p.get("dest"), "gateway_mac": p.get("arp")}
                for i, p in enumerate(info)]

    def acquire(self, ports: Ports):
        self.require(True)
        if self.running:
            raise HTTPException(409, "Cannot change ownership during a run")
        valid = {p["id"] for p in self.ports()}
        if not set(ports.ports) <= valid:
            raise HTTPException(422, "Unknown port ID")
        if set(ports.ports) <= set(self.owned):
            return
        if self.driver == "live":
            if self.mode == "STL":
                self.client.acquire(ports=ports.ports, force=False)
            else:
                self.client.acquire(force=False)
            self.owned = self.client.get_acquired_ports()
        else:
            self.owned = ports.ports[:] if self.mode == "STL" else list(valid)
        self.event(f"Acquired ports {', '.join(map(str, self.owned))} without forcing ownership")

    def release(self):
        self.require(True)
        if self.running:
            raise HTTPException(409, "Stop the run before releasing ports")
        self.leave_memberships()
        if self.driver == "live":
            self.client.release(ports=self.owned) if self.mode == "STL" else self.client.release()
        self.owned = []
        self.profile = None
        self.event("Released this session's ports")

    def protocol_ports(self, ports, idle=True):
        self.require(True)
        self.ports()
        if self.mode != 'STL' or not set(ports) <= set(self.owned):
            raise HTTPException(409, 'Acquire the selected STL ports first')
        if idle and (self.running or (self.driver == 'live' and self.client.get_active_ports())):
            raise HTTPException(409, 'Stop traffic before changing port protocols')

    def arp(self, ports):
        self.protocol_ports(ports)
        if self.driver == 'live':
            from .traffic import resolve_gateways
            resolve_gateways(self.client, ports)
        self.event(f"{'Synthetic ' if self.driver == 'demo' else ''}ARP resolution completed on ports {ports}")

    def send_membership(self, row, leave=False):
        if self.driver == 'live':
            from .protocols import send_membership
            send_membership(self.client, row, leave)
        row['reports'] += 0 if leave else 1
        row['last_sent'] = time.time()

    def join(self, body):
        self.protocol_ports(body.ports)
        if len(set(self.memberships) | {(p, body.group) for p in body.ports}) > 32:
            raise HTTPException(422, 'Maximum 32 port/group memberships')
        info = {p['index']: p for p in self.client.get_port_info()} if self.driver == 'live' else {}
        rows = []
        for port in body.ports:
            p = info.get(port, {'layer_mode': 'IPv4', 'src_ipv4': '10.0.0.2' if port == 0 else '20.0.0.2',
                                'src_mac': f'02:00:00:00:00:{port+1:02x}', 'vlan': '-'})
            if p.get('layer_mode') != 'IPv4' or p.get('vlan', '-') != '-':
                raise HTTPException(422, 'IGMPv2 requires an untagged port with configured IPv4')
            if not any(ipaddress.IPv4Address(p['src_ipv4']) in n for n in LAB_NETS):
                raise HTTPException(422, 'IGMP source must be a configured lab IP')
            rows.append({'port': port, 'group': body.group, 'source': p['src_ipv4'], 'mac': p['src_mac'],
                         'interval': body.interval, 'expires': time.time() + body.duration,
                         'next': time.monotonic() + 1, 'reports': 0, 'last_sent': None})
        for row in rows:
            self.send_membership(row)
            self.memberships[row['port'], row['group']] = row
        self.event(f"IGMPv2 unsolicited reports started for {body.group} on {body.ports}; {body.duration}s limit")

    def leave_memberships(self, ports=None, group=None):
        for key, row in list(self.memberships.items()):
            if (ports is None or row['port'] in ports) and (group is None or row['group'] == group):
                try:
                    self.send_membership(row, leave=True)
                except Exception as exc:
                    self.event(f"IGMP leave failed on P{row['port']}: {exc}", 'error')
                finally:
                    del self.memberships[key]

    def protocol_tick(self):
        if not self.memberships:
            return
        if self.driver == 'live':
            self.owned = self.client.get_acquired_ports()
        for key, row in list(self.memberships.items()):
            if row['port'] not in self.owned:
                del self.memberships[key]
                self.event(f"IGMP reporting stopped: port {row['port']} ownership lost", 'warning')
                continue
            if time.time() >= row['expires']:
                self.leave_memberships([row['port']], row['group'])
                self.event(f"IGMPv2 session expired: P{row['port']} {row['group']}")
            elif time.monotonic() >= row['next']:
                try:
                    self.send_membership(row)
                    row['next'] = time.monotonic() + row['interval']
                except Exception as exc:
                    del self.memberships[key]
                    self.event(f"IGMP reporting stopped on P{row['port']}: {exc}", 'error')

    def apply(self, profile: Profile):
        from .traffic import compile_stl, compile_astf, stream_id, port_pg_ids
        self.require(True)
        if self.running:
            raise HTTPException(409, "Stop the current run before compiling")
        self.ports()  # Refresh ownership before any change.
        entries = profile.entries()
        if self.mode == "ASTF" and not profile.streams:
            entries = entries[:1]
        targets = profile.ports
        if not set(targets) <= set(self.owned):
            raise HTTPException(409, "Acquire the profile ports first")
        if self.mode == "STL" and any(e.port not in targets for e in entries):
            raise HTTPException(422, "Every enabled stream Tx port must be selected")
        if self.mode == "STL":
            targets = sorted({entry.port for entry in entries})
            profile = profile.model_copy(update={"ports": targets})
        if self.mode == "ASTF":
            if any((port ^ 1) not in targets for port in targets):
                raise HTTPException(422, "ASTF requires complete even/odd client/server port pairs")
            if any(e.protocol != "TCP" or e.vlan is not None for e in entries):
                raise HTTPException(422, "ASTF templates must be untagged TCP")
            if len({e.dst_port for e in entries}) != len(entries):
                raise HTTPException(422, "ASTF templates need unique destination ports for server association")
            if sum(e.cps for e in entries) > 10000:
                raise HTTPException(422, "Combined ASTF rate exceeds 10,000 CPS")
        else:
            for port in targets:
                budget = sum(e.rate / {"pps": 100000, "mbps": 100, "percent": 1}[e.unit]
                             for e in entries if e.port == port)
                if budget > 1.00000001:
                    raise HTTPException(422, f"Combined rate on port {port} exceeds the initial per-port budget")
        links = {p["id"]: p["link"] for p in self.ports()}
        if any(not links.get(i) for i in targets):
            raise HTTPException(409, "A selected port has no link")
        mapping = [{"id": e.id, "name": e.name, "port": e.port if self.mode == "STL" else None,
                    "pg_id": e.pg_id if self.mode == "STL" else None,
                    "tg_name": f"stream-{e.id}" if self.mode == "ASTF" else None,
                    "stream_id": None, "latency": e.latency if self.mode == "STL" else False}
                   for e in entries]
        if self.driver == "live":
            if self.mode == "STL":
                compiled = [compile_stl(e) for e in entries]
                previous = (set(self.profile.ports) if self.profile else set()) | {r["port"] for r in self.stream_map if r["port"] is not None}
                if not previous <= set(self.owned):
                    raise HTTPException(409, "Previous profile ports are no longer owned; reacquire before replacing")
                replacing = set(targets) | previous
                definitions = port_pg_ids(self.client, links)
                old_pgids = set().union(*(ids for p, ids in definitions.items() if p in replacing))
                foreign_pgids = set().union(*(ids for p, ids in definitions.items() if p not in replacing))
                active = self.client.get_active_pgids()
                other_pgids = set(active.get("flow_stats", [])) | set(active.get("latency", []))
                requested = {e.pg_id for e in entries}
                if ((requested & other_pgids) - old_pgids) or (requested & foreign_pgids):
                    raise HTTPException(409, "A requested PG ID is already in use by another stream")
                if set(self.client.get_active_ports()) & (set(targets) | previous):
                    raise HTTPException(409, "Stop existing port traffic before compiling")
                self.profile = None
                self.stream_map = []
                self.client.remove_all_streams(ports=sorted(set(targets) | previous))
                for entry, stream, row in zip(entries, compiled, mapping):
                    # Track the attempted port/PG before the RPC so even a
                    # partially successful RPC can be cleaned up on retry.
                    self.stream_map.append(row)
                    ids = self.client.add_streams(stream, ports=[entry.port])
                    row["stream_id"] = stream_id(ids)
            else:
                compiled = compile_astf(entries)
                if self.client.is_traffic_active():
                    raise HTTPException(409, "Stop existing ASTF traffic before compiling")
                self.profile = None
                self.stream_map = []
                self.client.load_profile(compiled)
        else:
            counts = {}
            for row in mapping:
                port = row["port"]
                row["stream_id"] = counts.get(port, 0) if self.mode == "STL" else None
                counts[port] = counts.get(port, 0) + 1
        self.profile = profile
        self.stream_map = mapping
        self.demo_counts = {}
        self.started = 0
        self.packets = 0
        self.event(f"Compiled {len(entries)} {self.mode} {'streams' if self.mode == 'STL' else 'templates'}: {profile.name}")

    def start(self):
        self.require(True)
        if self.running:
            raise HTTPException(409, "A run is already active")
        if not self.profile:
            raise HTTPException(409, "Apply a profile before starting")
        links = {p["id"]: p["link"] for p in self.ports()}
        if not set(self.profile.ports) <= set(self.owned):
            raise HTTPException(409, "Port ownership changed; acquire and apply again")
        if any(not links.get(p) for p in self.profile.ports):
            raise HTTPException(409, "A selected port lost its link")
        if self.driver == "live":
            active = self.client.get_active_ports() if self.mode == "STL" else self.client.is_traffic_active()
            if (set(active) & set(self.profile.ports)) if self.mode == "STL" else active:
                raise HTTPException(409, "Selected engine/ports already have active traffic")
            if self.mode == "STL":
                from .traffic import resolve_gateways
                resolve_gateways(self.client, self.profile.ports)
                self.event("Gateway ARP preflight completed on configured IPv4 ports")
                self.client.start(ports=self.profile.ports, mult="1", duration=-1 if self.profile.continuous else self.profile.duration, force=False)
            else:
                self.client.start(mult=1, duration=-1 if self.profile.continuous else self.profile.duration,
                                  client_mask=sum(1 << p for p in self.profile.ports if p % 2 == 0),
                                  e_duration=5, t_duration=5)
        self.running = True
        self.started = self.previous_tick = time.monotonic()
        self.last_result = "Running"
        self.event('Started continuous run; Stop ends traffic' if self.profile.continuous else f"Started bounded {self.profile.duration}s run", "run")

    def stop(self):
        self.require(True)
        if self.driver == "demo" and self.running:
            self.snapshot()  # Account for the final interval before stopping.
        if self.driver == "live" and self.running:
            self.client.stop(ports=self.profile.ports) if self.mode == "STL" else self.client.stop()
        if self.running:
            self.event("Operator stopped this session's run", "warning")
        self.running = False
        self.last_result = "Stopped by operator"

    def snapshot(self):
        base = {"connected": self.connected, "driver": self.driver, "mode": self.mode,
                "live_enabled": LIVE_ENABLED, "engine": "Synthetic demo" if self.driver == "demo" else f"TRex · {SERVER}",
                "events": self.events, "owned": self.owned, "profile": self.profile.model_dump() if self.profile else None,
                "version": self.version, "limits": {"pps": 100000, "mbps": 100, "percent": 1, "duration": 300},
                "sample_time": time.time(), "last_result": self.last_result,
                "memberships": list(self.memberships.values())}
        if not self.connected:
            return base | {"ports": [], "running": False, "metrics": None, "history": self.history, "raw": None, "port_stats": [], "stream_stats": []}
        now = time.monotonic()
        elapsed = max(0, now - self.started) if self.started else 0
        ports = self.ports()
        from .traffic import port_counter, stl_counter, value
        stream_stats = []
        if self.driver == "demo":
            p = self.profile
            seconds = max(0, (now if p.continuous else min(now, self.started + p.duration)) - max(self.previous_tick, self.started)) if self.running and p else 0
            if self.running and p and not p.continuous and elapsed >= p.duration:
                self.running = False
                self.last_result = "Completed duration · synthetic result"
                self.event("Bounded demo run completed", "success")
            entries = p.entries() if p else []
            if self.mode == "ASTF" and p and not p.streams:
                entries = entries[:1]
            for entry, row in zip(entries, self.stream_map):
                pps = entry.rate if entry.unit == "pps" else entry.rate * (1e6 if entry.unit == "mbps" else 1e8) / ((entry.frame_size + 20) * 8)
                if self.mode == "ASTF":
                    pps = entry.cps * max(1, math.ceil(entry.response_bytes / 1400)) * 2
                self.demo_counts[entry.id] = self.demo_counts.get(entry.id, 0) + pps * seconds
                current = pps * (1 + .015 * math.sin(elapsed * 2 + entry.id)) if self.running else 0
                count = int(self.demo_counts[entry.id])
                stream_stats.append(row | {"available": True, "tx_pps": current, "rx_pps": current * .999,
                    "tx_bps": current * (entry.frame_size + 20) * 8, "rx_bps": current * (entry.frame_size + 20) * 8 * .999,
                    "tx_packets": count, "rx_packets": int(count * .999),
                    "latency_us": 14.2 + entry.id * .3 if count > 0 and row["latency"] else None,
                    "jitter_us": .6 if count > 0 and row["latency"] else None,
                    "active_flows": min(entry.flows, entry.cps * 2) if self.running and self.mode == "ASTF" else 0,
                    "latency_errors": {}, "raw": {"source": "synthetic"}})
            metrics = {key: sum(row[key] for row in stream_stats) for key in
                       ("tx_pps", "rx_pps", "tx_bps", "rx_bps", "tx_packets", "rx_packets", "active_flows")}
            lat = [row["latency_us"] for row in stream_stats if row["latency_us"] is not None]
            metrics.update(cpu=3.4 + metrics["tx_pps"] / 100000 * 4,
                           latency_us=sum(lat)/len(lat) if lat else None)
            raw = {"source": "Synthetic demo — not hardware measurements"}
            port_stats = []
            for port in ports:
                chosen = [r for r in stream_stats if r["port"] == port["id"]] if self.mode == "STL" else stream_stats if p and port["id"] in p.ports else []
                port_stats.append({"port": port["id"], "link": port["link"], "state": port["state"],
                    **{key: sum(r[key] for r in chosen) / (len(p.ports) if self.mode == "ASTF" and p else 1)
                       for key in ("tx_pps", "rx_pps", "tx_bps", "rx_bps", "tx_packets", "rx_packets")},
                    "tx_errors": 0, "rx_errors": 0})
        else:
            # SDK defaults to acquired ports; read-only sessions own none.
            raw = self.client.get_stats(ports=[port["id"] for port in ports])
            total, glob = raw.get("total", {}), raw.get("global", {})
            latency = raw.get("latency", {})
            latency_values = [v.get("latency", {}).get("average") for v in latency.values() if isinstance(v, dict)]
            averages = [x for x in latency_values if isinstance(x, (int, float))]
            metrics = {"tx_pps": total.get("tx_pps", 0), "rx_pps": total.get("rx_pps", 0),
                       "tx_bps": total.get("tx_bps_L1", total.get("tx_bps", 0)), "rx_bps": total.get("rx_bps_L1", total.get("rx_bps", 0)),
                       "tx_packets": total.get("opackets", 0), "rx_packets": total.get("ipackets", 0),
                       "cpu": glob.get("cpu_util", 0), "latency_us": sum(averages)/len(averages) if averages else None,
                       "active_flows": raw.get("traffic", {}).get("client", {}).get("m_active_flows", 0)}
            port_stats = [port_counter(port, raw) for port in ports]
            if self.mode == "STL":
                pgids = [row["pg_id"] for row in self.stream_map]
                pg = self.client.get_pgid_stats(pgids) if pgids else {}
                stream_stats = [stl_counter(row, pg) for row in self.stream_map]
                measured = [row['latency_us'] for row in stream_stats if row['latency_us'] is not None]
                metrics['latency_us'] = sum(measured) / len(measured) if measured else None
                raw["workbench_pg_stats"] = pg
            elif self.stream_map:
                groups = self.client.get_traffic_tg_stats([r["tg_name"] for r in self.stream_map], skip_zero=False)
                for row in self.stream_map:
                    group = groups.get(row["tg_name"], {})
                    client_stats = group.get("client", {})
                    stream_stats.append(row | {"available": bool(group), "tx_pps": None, "rx_pps": None,
                        "tx_bps": None, "rx_bps": None, "latency_us": None, "jitter_us": None,
                        "tx_packets": client_stats.get("tcps_sndpack"), "rx_packets": client_stats.get("tcps_rcvpack"),
                        "active_flows": client_stats.get("m_active_flows"), "raw": group})
                raw["workbench_template_stats"] = groups
            active = bool(set(self.client.get_active_ports()) & set(self.profile.ports)) if self.mode == "STL" and self.profile else bool(self.client.is_traffic_active()) if self.mode == "ASTF" else False
            if self.running and not active:
                self.event("Live engine reports run complete", "success")
                self.last_result = "Engine stopped · inspect counters for pass/fail"
            self.running = self.running and active
        self.previous_tick = now
        self.history.append({"time": time.time(), "tx": metrics["tx_bps"], "rx": metrics["rx_bps"]})
        self.history = self.history[-90:]
        for port in ports:
            if self.driver == "demo":
                port["state"] = "TRANSMITTING" if self.running and self.profile and port["id"] in self.profile.ports else "ACQUIRED" if port["owned"] else "AVAILABLE"
        return base | {"ports": ports, "running": self.running, "metrics": metrics, "history": self.history,
                       "last_result": self.last_result, "elapsed": (elapsed if self.profile.continuous else min(elapsed, self.profile.duration)) if self.profile else 0, "raw": raw,
                       "port_stats": port_stats, "stream_stats": stream_stats}


bench = Bench()


@asynccontextmanager
async def lifespan(app):
    stop_protocols = threading.Event()
    def protocol_loop():
        while not stop_protocols.wait(0.5):
            with bench.lock:
                try:
                    bench.protocol_tick()
                except Exception as exc:
                    bench.memberships.clear()
                    bench.event(f"Port protocol worker stopped reporting: {exc}", 'error')
    worker = threading.Thread(target=protocol_loop, daemon=True)
    worker.start()
    yield
    stop_protocols.set()
    worker.join(timeout=2)
    with bench.lock:
        try:
            bench.close()
        except Exception as exc:
            bench.event(f"SDK shutdown: {exc}", "warning")


app = FastAPI(title="TRex Workbench", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.middleware("http")
async def local_only(request: Request, call_next):
    host = urlsplit("//" + request.headers.get("host", "")).hostname
    if host not in ("localhost", "127.0.0.1", "::1", "testserver"):
        return JSONResponse({"detail": "Loopback Host required; use the SSH tunnel"}, status_code=403)
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("origin")
        if origin and urlsplit(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
            return JSONResponse({"detail": "Cross-origin controls blocked"}, status_code=403)
        if request.headers.get("x-trex-workbench") != "1":
            return JSONResponse({"detail": "Control header required"}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    response.headers["Cache-Control"] = "no-store"
    return response


def operation(fn):
    with bench.lock:
        try:
            fn()
            return bench.snapshot()
        except HTTPException:
            raise
        except Exception as exc:
            bench.event(str(exc), "error")
            raise HTTPException(409, str(exc)) from exc


@app.get("/api/state")
def state():
    return operation(lambda: None)


@app.post("/api/connect")
def connect(body: Connection):
    return operation(lambda: bench.connect(body))


@app.post("/api/acquire")
def acquire(body: Ports):
    return operation(lambda: bench.acquire(body))


@app.post("/api/release")
def release():
    return operation(bench.release)


@app.post('/api/arp')
def arp(body: Ports):
    return operation(lambda: bench.arp(body.ports))


@app.post('/api/igmp/join')
def igmp_join(body: Membership):
    return operation(lambda: bench.join(body))


@app.post('/api/igmp/leave')
def igmp_leave(body: Membership):
    def leave():
        bench.protocol_ports(body.ports)
        bench.leave_memberships(body.ports, body.group)
        bench.event(f'IGMPv2 reporting stopped for {body.group} on {body.ports}')
    return operation(leave)


@app.post("/api/profile")
def profile(body: Profile):
    return operation(lambda: bench.apply(body))


@app.post("/api/start")
def start(body: Start):
    return operation(bench.start)


@app.post("/api/stop")
def stop():
    return operation(bench.stop)


@app.post("/api/report")
def report():
    with bench.lock:
        snapshot = bench.snapshot()
        REPORTS.mkdir(parents=True, exist_ok=True, mode=0o700)
        ident = uuid.uuid4().hex
        path = REPORTS / f"{ident}.json"
        path.write_text(json.dumps(snapshot, indent=2, default=str))
        path.chmod(0o600)
        return {"url": f"/api/reports/{ident}", "source": bench.driver}


@app.get("/api/reports/{ident}")
def download(ident: str):
    if len(ident) != 32 or any(c not in "0123456789abcdef" for c in ident):
        raise HTTPException(404)
    path = REPORTS / f"{ident}.json"
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path, filename=f"trex-result-{ident[:8]}.json")


dist = ROOT / "frontend/dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
