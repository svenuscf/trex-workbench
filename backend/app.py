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
import re
import socket
import subprocess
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

from .routing import BgpConfigRequest, build_bird_config, parse_bird_protocols

ROOT = Path(__file__).resolve().parent.parent
LIVE_ENABLED = os.getenv("TREX_GUI_ALLOW_LIVE_TRAFFIC", "0") == "1"
ENGINE_CONTROL = os.getenv("TREX_GUI_ENGINE_CONTROL", "0") == "1"
ENGINE_BACKEND = os.getenv("TREX_GUI_ENGINE_BACKEND", "systemd").lower()
STL_UNIT = os.getenv("TREX_GUI_STL_UNIT", "trex-workbench-engine.service")
ASTF_UNIT = os.getenv("TREX_GUI_ASTF_UNIT", "trex-workbench-astf.service")
COMPOSE_DIR = os.getenv("TREX_GUI_COMPOSE_DIR", "")
DOCKER_SERVICE = os.getenv("TREX_GUI_DOCKER_SERVICE", "trex")
UNIT_RE = re.compile(r"^[A-Za-z0-9_.@-]+\.service$")
SERVICE_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
MAC_RE = re.compile(r"^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$")


def _normalize_mac(value: str | None, label: str) -> str | None:
    if value is None:
        return None
    cleaned = value.strip().lower()
    if not cleaned:
        return None
    if not MAC_RE.match(cleaned):
        raise ValueError(f"{label} must be a valid MAC address (aa:bb:cc:dd:ee:ff)")
    return cleaned
SDK = Path(os.getenv("TREX_SDK", "/opt/trex/current/automation/trex_control_plane/interactive"))
SERVER = os.getenv("TREX_SERVER", "127.0.0.1")
PYBIRD_PORT = int(os.getenv("TREX_PYBIRD_PORT", "4509"))
REPORTS = Path(os.getenv("TREX_GUI_REPORTS", str(Path.home() / ".local/state/trex-workbench/reports")))

LAB_NETS = tuple(
    ipaddress.ip_network(n)
    for n in (
        "10.0.0.0/8",
        "172.16.0.0/12",
        "20.0.0.0/24",
        "198.18.0.0/15",   # RFC 2544 benchmarking interconnect
        "192.0.2.0/24",    # RFC 5737 TEST-NET-1
        "198.51.100.0/24", # RFC 5737 TEST-NET-2
        "203.0.113.0/24",  # RFC 5737 TEST-NET-3
    )
)
MCAST_NET_V4 = ipaddress.ip_network("239.0.0.0/8")
LAB_NETS_V6 = tuple(ipaddress.ip_network(n) for n in ("fd00::/8", "2001:db8::/32"))
MCAST_NET_V6 = ipaddress.ip_network("ff05::/16")
MAX_GARP_PER_PORT = 32


def rate_limits() -> dict[str, float]:
    """Deployment-configurable rate caps. Default allows full 10 GbE (100% line rate)."""
    return {
        "pps": float(os.getenv("TREX_GUI_MAX_PPS", "14880952")),
        "mbps": float(os.getenv("TREX_GUI_MAX_MBPS", "10000")),
        "percent": min(100.0, float(os.getenv("TREX_GUI_MAX_PERCENT", "100"))),
        "duration": int(os.getenv("TREX_GUI_MAX_DURATION", "300")),
    }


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


class ArpRequest(Ports):
    announce_streams: bool = True


class ArpSchedule(Ports):
    interval: int = Field(default=30, ge=5, le=120)
    duration: int | None = Field(default=None, ge=5, le=86400)
    announce_streams: bool = True


class OptionalPorts(BaseModel):
    ports: list[int] | None = Field(default=None, max_length=32)


class Membership(Ports):
    group: str = "239.1.1.1"
    interval: int = Field(default=30, ge=5, le=120)
    duration: int = Field(default=300, ge=5, le=300)
    vlan: int | None = Field(default=None, ge=1, le=4094)

    @model_validator(mode="after")
    def scoped_group(self):
        if ipaddress.IPv4Address(self.group) not in MCAST_NET_V4:
            raise ValueError("Use a 239.0.0.0/8 lab multicast group")
        return self


class PacketFields(BaseModel):
    name: str = Field(default="IPv4 UDP baseline", min_length=1, max_length=80)
    ports: list[int] = Field(default_factory=lambda: [0, 1], min_length=1, max_length=32)
    ip_version: Literal[4, 6] = 4
    protocol: Literal["UDP", "TCP", "ICMP", "ICMPv6"] = "UDP"
    src_ip: str = "10.0.0.2"
    dst_ip: str = "20.0.0.2"
    src_port: int = Field(default=1025, ge=1, le=65535)
    dst_port: int = Field(default=80, ge=1, le=65535)
    icmp_type: int = Field(default=8, ge=0, le=255)
    icmp_code: int = Field(default=0, ge=0, le=255)
    frame_size: int = Field(default=128, ge=64, le=9000)
    vlan: int | None = Field(default=None, ge=1, le=4094)
    outer_vlan: int | None = Field(default=None, ge=1, le=4094)
    dscp: int = Field(default=0, ge=0, le=63)
    ecn: int = Field(default=0, ge=0, le=3)
    ttl: int = Field(default=64, ge=1, le=255)
    src_mac: str | None = None
    dst_mac: str | None = None
    vxlan_enabled: bool = False
    vxlan_vni: int = Field(default=10000, ge=1, le=16_777_215)
    vxlan_src_ip: str | None = None
    vxlan_dst_ip: str | None = None
    vxlan_udp_port: int = Field(default=4789, ge=1, le=65535)
    vxlan_src_port: int = Field(default=49152, ge=1, le=65535)
    vxlan_dscp: int = Field(default=0, ge=0, le=63)
    vxlan_ecn: int = Field(default=0, ge=0, le=3)
    vxlan_ttl: int = Field(default=64, ge=1, le=255)
    vxlan_inner_src_mac: str | None = None
    vxlan_inner_dst_mac: str | None = None
    flows: int = Field(default=1, ge=1, le=65536)
    dst_flows: int = Field(default=1, ge=1, le=4096)
    src_port_count: int = Field(default=1, ge=1, le=64512)
    dst_port_count: int = Field(default=1, ge=1, le=64512)
    vm_op: Literal["inc", "random"] = "inc"
    vm_cache_size: int = Field(default=0, ge=0, le=65535)
    flow_stats: Literal["off", "basic", "latency"] | None = None
    rate: float = Field(default=1000, gt=0, allow_inf_nan=False)
    unit: Literal["pps", "mbps", "percent"] = "pps"
    tx_mode: Literal["continuous", "single_burst", "multi_burst"] = "continuous"
    total_pkts: int = Field(default=1000, ge=1, le=10_000_000)
    burst_pkts: int = Field(default=100, ge=1, le=1_000_000)
    burst_count: int = Field(default=10, ge=1, le=100_000)
    ibg_us: float = Field(default=100_000.0, ge=0.0, le=60_000_000.0, allow_inf_nan=False)
    isg_us: float = Field(default=0.0, ge=0.0, le=60_000_000.0, allow_inf_nan=False)
    duration: int = Field(default=10, ge=1, le=300)
    latency: bool = True
    cps: int = Field(default=100, ge=1, le=10000)
    response_bytes: int = Field(default=1024, ge=64, le=1_048_576)

    @model_validator(mode="after")
    def validate_packet(self):
        self.src_mac = _normalize_mac(self.src_mac, "Source MAC")
        self.dst_mac = _normalize_mac(self.dst_mac, "Destination MAC")
        self.vxlan_inner_src_mac = _normalize_mac(self.vxlan_inner_src_mac, "VXLAN inner source MAC")
        self.vxlan_inner_dst_mac = _normalize_mac(self.vxlan_inner_dst_mac, "VXLAN inner destination MAC")

        if self.outer_vlan is not None and self.vlan is None:
            raise ValueError("802.1ad QinQ outer S-Tag requires an inner 802.1Q VLAN tag")

        src = ipaddress.ip_address(self.src_ip)
        dst = ipaddress.ip_address(self.dst_ip)
        if src.version != self.ip_version or dst.version != self.ip_version:
            raise ValueError(f"Source and destination addresses must both be IPv{self.ip_version}")

        if self.flow_stats is None:
            self.flow_stats = "latency" if self.latency else "basic"
        else:
            self.latency = self.flow_stats == "latency"

        mgmt = ipaddress.ip_network("192.168.0.0/16")
        if self.ip_version == 4:
            if self.protocol == "ICMPv6":
                raise ValueError("ICMPv6 requires IPv6; use ICMP for IPv4")
            if src in mgmt or dst in mgmt:
                raise ValueError("Home management networks cannot be traffic-profile endpoints")
            if not any(src in n for n in LAB_NETS):
                raise ValueError("Use lab addresses in 10/8, 172.16/12, 20.0.0/24, 198.18/15 (RFC 2544), or RFC 5737 test-nets")
            dst_allowed = any(dst in n for n in LAB_NETS) or (self.protocol == "UDP" and dst in MCAST_NET_V4)
            if not dst_allowed:
                raise ValueError("Use lab addresses in 10/8, 172.16/12, 20.0.0/24, 198.18/15, RFC 5737, or 239/8 multicast for UDP")
            base = int(src)
            last = ipaddress.IPv4Address(base + self.flows - 1)
            if not any(src in n and last in n for n in LAB_NETS):
                raise ValueError("Source flow range leaves the private lab network")
            if self.dst_flows > 1:
                dbase = int(dst)
                dlast = ipaddress.IPv4Address(dbase + self.dst_flows - 1)
                if dlast in mgmt or not any(dst in n and dlast in n for n in LAB_NETS):
                    raise ValueError("Destination / VIP flow range leaves the allowed lab network")
        else:
            if self.protocol == "ICMP":
                raise ValueError("Use ICMPv6 for IPv6 streams")
            if not any(src in n for n in LAB_NETS_V6):
                raise ValueError("Use IPv6 lab addresses in fd00::/8 or 2001:db8::/32")
            dst_allowed = any(dst in n for n in LAB_NETS_V6) or (self.protocol == "UDP" and dst in MCAST_NET_V6)
            if not dst_allowed:
                raise ValueError("Use IPv6 lab addresses in fd00::/8, 2001:db8::/32, or ff05::/16 multicast for UDP")
            if self.flows > 1 or self.dst_flows > 1:
                if self.protocol == "ICMPv6":
                    raise ValueError("ICMPv6 streams currently support 1 source/destination flow (hardware checksum limit)")
            if self.flows > 1:
                low32 = int(src) & 0xffffffff
                if low32 + self.flows - 1 > 0xffffffff:
                    raise ValueError("IPv6 source flow range overflows the lower 32 bits")
                last_v6 = ipaddress.IPv6Address(int(src) + self.flows - 1)
                if not any(src in n and last_v6 in n for n in LAB_NETS_V6):
                    raise ValueError("IPv6 source flow range leaves the lab prefix")
            if self.dst_flows > 1:
                dlow32 = int(dst) & 0xffffffff
                if dlow32 + self.dst_flows - 1 > 0xffffffff:
                    raise ValueError("IPv6 destination flow range overflows the lower 32 bits")
                dlast_v6 = ipaddress.IPv6Address(int(dst) + self.dst_flows - 1)
                if not any(dst in n and dlast_v6 in n for n in LAB_NETS_V6):
                    raise ValueError("IPv6 destination flow range leaves the lab prefix")

        if self.protocol in ("UDP", "TCP"):
            if self.src_port_count > 1 and self.src_port + self.src_port_count - 1 > 65535:
                raise ValueError("Source port sweep range exceeds 65535")
            if self.dst_port_count > 1 and self.dst_port + self.dst_port_count - 1 > 65535:
                raise ValueError("Destination port sweep range exceeds 65535")

        if self.vxlan_enabled:
            if not self.vxlan_src_ip or not self.vxlan_dst_ip:
                raise ValueError("VXLAN encapsulation requires outer source and destination VTEP IPv4 addresses")
            try:
                vsrc = ipaddress.IPv4Address(self.vxlan_src_ip.strip())
                vdst = ipaddress.IPv4Address(self.vxlan_dst_ip.strip())
            except ValueError as exc:
                raise ValueError("VXLAN outer VTEP endpoints must be valid IPv4 addresses") from exc
            self.vxlan_src_ip = str(vsrc)
            self.vxlan_dst_ip = str(vdst)
            if vsrc in mgmt or vdst in mgmt:
                raise ValueError("Home management networks cannot be VXLAN VTEP endpoints")
            if not any(vsrc in n for n in LAB_NETS):
                raise ValueError("VXLAN source VTEP must be in 10/8, 172.16/12, or 20.0.0/24")
            if not (any(vdst in n for n in LAB_NETS) or vdst in MCAST_NET_V4):
                raise ValueError("VXLAN destination VTEP must be in 10/8, 172.16/12, 20.0.0/24, or 239/8 multicast")
        else:
            if self.vxlan_src_ip is not None and not self.vxlan_src_ip.strip():
                self.vxlan_src_ip = None
            if self.vxlan_dst_ip is not None and not self.vxlan_dst_ip.strip():
                self.vxlan_dst_ip = None

        outer_l2 = 14 + (4 if self.outer_vlan else 0) + (4 if self.vlan else 0)
        encap = 50 if self.vxlan_enabled else 0
        inner_l3 = 40 if self.ip_version == 6 else 20
        inner_l4 = 20 if self.protocol == "TCP" else 8
        min_frame = max(64, outer_l2 + encap + inner_l3 + inner_l4 + 4)
        if self.frame_size < min_frame:
            raise ValueError(f"Frame size must be at least {min_frame} bytes for the configured headers")

        if len(set(self.ports)) != len(self.ports) or any(p < 0 or p > 31 for p in self.ports):
            raise ValueError("Select unique valid port IDs")
        limits = rate_limits()
        cap = limits[self.unit]
        if self.rate > cap:
            raise ValueError(f"Rate exceeds configured limit: {cap:g} {self.unit} per port")
        if self.duration > limits["duration"]:
            raise ValueError(f"Duration exceeds configured limit: {int(limits['duration'])} s")
        if self.protocol == "TCP" and self.latency:
            raise ValueError("STL latency counters require UDP or ICMP; disable latency for TCP")
        return self


class EndpointGroup(BaseModel):
    id: int = Field(ge=1, le=65535)
    name: str = Field(min_length=1, max_length=60)
    port: int = Field(default=0, ge=0, le=31)
    ip_version: Literal[4, 6] = 4
    base_ip: str = "10.0.0.2"
    count: int = Field(default=1, ge=1, le=4096)
    gateway: str | None = None
    vlan: int | None = Field(default=None, ge=1, le=4094)
    outer_vlan: int | None = Field(default=None, ge=1, le=4094)
    mac: str | None = None
    vtep_ip: str | None = None
    vni: int | None = Field(default=None, ge=1, le=16_777_215)
    igmp_group: str | None = None

    @model_validator(mode="after")
    def validate_group(self):
        self.mac = _normalize_mac(self.mac, "Endpoint group MAC")
        if self.outer_vlan is not None and self.vlan is None:
            raise ValueError("Endpoint group QinQ outer S-Tag requires an inner 802.1Q VLAN tag")
        addr = ipaddress.ip_address(self.base_ip.strip())
        if addr.version != self.ip_version:
            raise ValueError(f"Endpoint group base IP must be IPv{self.ip_version}")
        self.base_ip = str(addr)
        if self.vtep_ip is not None:
            cleaned = self.vtep_ip.strip()
            self.vtep_ip = str(ipaddress.IPv4Address(cleaned)) if cleaned else None
        if self.gateway is not None:
            cleaned = self.gateway.strip()
            self.gateway = str(ipaddress.ip_address(cleaned)) if cleaned else None
        if self.igmp_group is not None:
            cleaned = self.igmp_group.strip()
            if cleaned:
                g = ipaddress.IPv4Address(cleaned)
                if g not in MCAST_NET_V4:
                    raise ValueError("Endpoint group IGMP group must be in 239.0.0.0/8")
                self.igmp_group = str(g)
            else:
                self.igmp_group = None
        return self


class Stream(PacketFields):
    id: int = Field(ge=1, le=65535)
    port: int = Field(default=0, ge=0, le=31)
    pg_id: int = Field(ge=1, le=65535)
    enabled: bool = True
    src_group_id: int | None = None
    dst_group_id: int | None = None


class Profile(PacketFields):
    continuous: bool = False
    arp_keepalive: bool = True
    streams: list[Stream] = Field(default_factory=list, max_length=64)
    endpoint_groups: list[EndpointGroup] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def stream_ids(self):
        if len({s.id for s in self.streams}) != len(self.streams):
            raise ValueError("Stream IDs must be unique")
        if len({s.pg_id for s in self.streams}) != len(self.streams):
            raise ValueError("Each stream requires its own unique packet group ID")
        if len({g.id for g in self.endpoint_groups}) != len(self.endpoint_groups):
            raise ValueError("Endpoint group IDs must be unique")
        if self.streams and not any(s.enabled for s in self.streams):
            raise ValueError("Enable at least one stream")
        return self

    def entries(self):
        if self.streams:
            return [s for s in self.streams if s.enabled]
        fields = self.model_dump(exclude={"streams", "endpoint_groups"})
        return [Stream(**fields, id=i + 1, port=port, pg_id=100 + port)
                for i, port in enumerate(self.ports)]


class Start(BaseModel):
    confirmation: Literal["START"]
    continuous: bool | None = None
    duration: int | None = Field(default=None, ge=1, le=300)
    arp_keepalive: bool | None = None


class EngineSwitch(BaseModel):
    mode: Literal["STL", "ASTF"]
    confirmation: Literal["SWITCH"]


def _demo_burst_state(entry: Stream, pps: float, elapsed: float) -> tuple[float, float, bool]:
    """Return (cumulative_packets, current_pps, finished) for a finite burst stream."""
    t = elapsed - entry.isg_us / 1e6
    if t <= 0:
        return 0.0, 0.0, False
    if entry.tx_mode == "single_burst":
        sent = min(float(entry.total_pkts), pps * t)
        done = sent >= entry.total_pkts
        return sent, 0.0 if done else pps, done
    # multi_burst
    burst_dur = entry.burst_pkts / max(pps, 1e-6)
    gap_dur = entry.ibg_us / 1e6
    cycle = burst_dur + gap_dur
    total_cap = float(entry.burst_pkts * entry.burst_count)
    if cycle <= 0:
        return total_cap, 0.0, True
    completed_bursts = int(t // cycle)
    if completed_bursts >= entry.burst_count:
        return total_cap, 0.0, True
    in_cycle = t - completed_bursts * cycle
    if in_cycle < burst_dur:
        sent = completed_bursts * entry.burst_pkts + min(float(entry.burst_pkts), pps * in_cycle)
        done = sent >= total_cap
        return min(total_cap, sent), 0.0 if done else pps, done
    sent = float((completed_bursts + 1) * entry.burst_pkts)
    done = completed_bursts + 1 >= entry.burst_count
    return min(total_cap, sent), 0.0, done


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
        self.astf_prev_tg: dict[str, tuple[float, float]] = {}
        self.memberships: dict[tuple, dict] = {}
        self.arp_schedules: dict[int, dict] = {}
        self.bgp_config: BgpConfigRequest | None = None
        self.bgp_active = False
        self.bgp_ports: set[int] = set()
        self.bgp_interfaces: dict[str, str] = {}
        self.bgp_started = 0.0
        self.bgp_summary: dict = {}
        self.bgp_probe_cache: tuple[float, bool] = (0.0, False)

    def event(self, text: str, level="info"):
        self.events.insert(0, {"id": uuid.uuid4().hex, "time": time.time(), "text": text, "level": level})
        self.events = self.events[:80]

    def close(self):
        self.leave_memberships()
        self.arp_schedules.clear()
        self.bgp_clear(quiet=True)
        if self.client:
            if self.running and self.profile and self.profile.continuous:
                self.client.stop(ports=self.profile.ports) if self.mode == "STL" else self.client.stop()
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

        new_client = None
        new_version = "3.08 (demo)"
        if connection.driver == "live":
            if not SDK.exists():
                raise HTTPException(503, f"TRex SDK not installed at {SDK}")
            if str(SDK) not in sys.path:
                sys.path.insert(0, str(SDK))
            if connection.mode == "STL":
                from trex.stl.api import STLClient
                new_client = STLClient(server=SERVER, username="workbench", verbose_level="error", sync_timeout=3, async_timeout=3)
            else:
                from trex.astf.api import ASTFClient
                new_client = ASTFClient(server=SERVER, username="workbench", verbose_level="error", sync_timeout=3, async_timeout=3)
            try:
                new_client.connect()
                version = new_client.get_server_version()
                new_version = str(version.get("version", "Unknown"))
            except Exception as exc:
                try:
                    new_client.disconnect(stop_traffic=False, release_ports=False)
                except Exception:
                    pass
                msg = str(exc)
                if "RPC configuration mismatch" in msg or "server RPC configuration" in msg:
                    other = "STL" if connection.mode == "ASTF" else "ASTF"
                    flag = "--astf" if connection.mode == "ASTF" else "--stl"
                    raise HTTPException(
                        409,
                        f"Engine mode mismatch: live TRex server is running in {other} mode, not {connection.mode}. "
                        f"Restart TRex on the host with -i {flag} for live {connection.mode}, or switch to Demo engine to preview {connection.mode}.",
                    ) from exc
                raise

        self.leave_memberships()
        self.arp_schedules.clear()
        self.bgp_clear(quiet=True)
        if self.client:
            self.client.disconnect(stop_traffic=False, release_ports=True)
        self.connected = True
        self.client = new_client
        self.owned = []
        self.profile = None
        self.driver, self.mode = connection.driver, connection.mode
        self.version = new_version
        self.history = []
        self.packets = 0
        self.stream_map = []
        self.demo_counts = {}
        self.astf_prev_tg = {}
        self.started = 0
        self.last_result = "No test run in this session"
        self.previous_tick = time.monotonic()
        self.event(f"Connected to {self.mode} · {'synthetic demo' if self.driver == 'demo' else 'live TRex SDK'}")

    def switch_engine_mode(self, body: EngineSwitch):
        if self.running:
            raise HTTPException(409, "Stop the current run before switching engine mode")
        if self.driver == "demo":
            self.connect(Connection(driver="demo", mode=body.mode))
            return
        if not LIVE_ENABLED or not ENGINE_CONTROL:
            raise HTTPException(
                403,
                "Engine mode switching is locked. Enable TREX_GUI_ALLOW_LIVE_TRAFFIC=1 and "
                "TREX_GUI_ENGINE_CONTROL=1 with least-privilege systemd units or Docker Compose on the host.",
            )

        if ENGINE_BACKEND == "docker":
            compose_path = Path(COMPOSE_DIR) if COMPOSE_DIR else None
            if not compose_path or not (compose_path / "docker-compose.yml").is_file():
                raise HTTPException(500, "TREX_GUI_COMPOSE_DIR must point to a directory containing docker-compose.yml")
            if not SERVICE_RE.match(DOCKER_SERVICE):
                raise HTTPException(500, f"Invalid configured Docker service name: {DOCKER_SERVICE}")
            target_label = f"docker:{DOCKER_SERVICE}"
            cmd = ["docker", "compose", "up", "-d", "--force-recreate", "--no-deps", DOCKER_SERVICE]
            run_kwargs = {"cwd": str(compose_path), "env": os.environ | {"TREX_MODE": body.mode.lower()}}
        else:
            unit = STL_UNIT if body.mode == "STL" else ASTF_UNIT
            if not UNIT_RE.match(unit):
                raise HTTPException(500, f"Invalid configured systemd unit name: {unit}")
            target_label = unit
            cmd = ["sudo", "-n", "/usr/bin/systemctl", "start", unit]
            run_kwargs = {}

        self.leave_memberships()
        self.arp_schedules.clear()
        self.bgp_clear(quiet=True)
        if self.client:
            try:
                self.client.disconnect(stop_traffic=False, release_ports=True)
            except Exception:
                pass
        self.client = None
        self.connected = False
        self.owned = []
        self.profile = None

        self.event(f"Switching live TRex engine to {body.mode} via {target_label}…", "warning")
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
                **run_kwargs,
            )
        except Exception as exc:
            raise HTTPException(409, f"Failed to switch engine ({target_label}): {exc}") from exc
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout).strip() or f"exit status {proc.returncode}"
            raise HTTPException(409, f"Cannot switch {target_label}: {detail}")

        deadline = time.monotonic() + 25.0
        last_err = "TRex RPC server did not become ready in time"
        while time.monotonic() < deadline:
            try:
                self.connect(Connection(driver="live", mode=body.mode))
                self.event(f"Live TRex engine switched to {body.mode} ({target_label})", "success")
                return
            except HTTPException as exc:
                last_err = str(exc.detail)
            except Exception as exc:
                last_err = str(exc)
            time.sleep(1.0)
        raise HTTPException(409, f"Started {target_label}, but live {body.mode} did not respond: {last_err}")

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
        self.arp_schedules.clear()
        self.bgp_clear(quiet=True)
        if self.driver == "live":
            self.client.release(ports=self.owned) if self.mode == "STL" else self.client.release()
        self.owned = []
        self.profile = None
        self.event("Released this session's ports")

    def protocol_ports(self, ports, idle=True):
        self.require(True)
        self.ports()
        if self.mode != "STL" or not set(ports) <= set(self.owned):
            raise HTTPException(409, "Acquire the selected STL ports first")
        if idle and (self.running or (self.driver == "live" and self.client.get_active_ports())):
            raise HTTPException(409, "Stop traffic before changing port protocols")

    def _stream_arp_context(self, ports, announce_streams=True):
        """Gather per-port VLANs and bounded IPv4 GARP targets from active profile streams."""
        vlans_by_port: dict[int, set[int]] = {p: set() for p in ports}
        stream_ips: dict[int, list[tuple[str, int | None]]] = {p: [] for p in ports}
        if self.profile and self.mode == "STL":
            for entry in self.profile.entries():
                if entry.port not in vlans_by_port:
                    continue
                # Underlay IP is outer VTEP IPv4 when VXLAN is enabled; inner IPv4 otherwise.
                wire_ip = entry.vxlan_src_ip if entry.vxlan_enabled else (entry.src_ip if entry.ip_version == 4 else None)
                if not wire_ip:
                    continue
                # Single-tag 802.1Q VLANs can be ARP-resolved directly; skip QinQ double-tag resolve.
                if entry.vlan is not None and entry.outer_vlan is None:
                    vlans_by_port[entry.port].add(entry.vlan)
                if announce_streams and entry.outer_vlan is None:
                    pair = (wire_ip, entry.vlan)
                    if pair not in stream_ips[entry.port] and len(stream_ips[entry.port]) < MAX_GARP_PER_PORT:
                        stream_ips[entry.port].append(pair)
        return vlans_by_port, stream_ips

    def _send_arp_probes(self, ports, stream_ips: dict[int, list[tuple[str, int | None]]], include_streams=True) -> int:
        """Send gateway-targeted ARP requests (tpa=gateway) plus GARP for port + enabled IPv4 stream IPs."""
        sent = 0
        if self.driver == "live":
            if not hasattr(self.client, "push_packets"):
                return 0
            from .protocols import send_arp_request, send_garp
            info = {p["index"]: p for p in self.client.get_port_info()}
            for port in ports:
                p = info.get(port, {})
                mac = p.get("src_mac")
                if p.get("layer_mode") != "IPv4" or not mac:
                    continue
                gw_ip = p.get("dest")
                targets: list[tuple[str, int | None]] = []
                base_ip = p.get("src_ipv4")
                if base_ip:
                    targets.append((base_ip, None))
                if include_streams:
                    for pair in stream_ips.get(port, []):
                        if pair not in targets and len(targets) < MAX_GARP_PER_PORT:
                            targets.append(pair)
                for src_ip, vlan in targets:
                    if gw_ip:
                        try:
                            ipaddress.IPv4Address(gw_ip)
                            send_arp_request(self.client, port, mac, src_ip, gw_ip, vlan=vlan)
                            sent += 1
                        except ValueError:
                            pass
                    send_garp(self.client, port, mac, src_ip, vlan=vlan)
                    sent += 1
            return sent
        # Demo accounting: count gateway-targeted ARP + GARP per unique target
        for port in ports:
            base_ip = "10.0.0.2" if port == 0 else "20.0.0.2"
            targets = [(base_ip, None)]
            if include_streams:
                for pair in stream_ips.get(port, []):
                    if pair not in targets and len(targets) < MAX_GARP_PER_PORT:
                        targets.append(pair)
            sent += len(targets) * 2
        return sent

    def arp(self, ports, announce_streams=True):
        self.protocol_ports(ports)
        vlans_by_port, stream_ips = self._stream_arp_context(ports, announce_streams=announce_streams)
        if self.driver == "live":
            from .traffic import resolve_gateways
            resolve_gateways(self.client, ports, vlans_by_port=vlans_by_port, bgp_ports=self.bgp_ports)
        probe_count = self._send_arp_probes(ports, stream_ips, include_streams=announce_streams)
        vlan_count = sum(len(v) for v in vlans_by_port.values())
        extra = []
        if vlan_count:
            extra.append(f"{vlan_count} VLAN(s)")
        if probe_count:
            extra.append(f"{probe_count} GW-ARP/GARP sent")
        suffix = f" ({', '.join(extra)})" if extra else ""
        self.event(f"{'Synthetic ' if self.driver == 'demo' else ''}ARP resolution completed on ports {ports}{suffix}")

    def schedule_arp(self, body: ArpSchedule, auto_run=False):
        self.protocol_ports(body.ports, idle=False)
        info = {p["index"]: p for p in self.client.get_port_info()} if self.driver == "live" else {}
        now_wall = time.time()
        now_mono = time.monotonic()
        active_ports = set(self.client.get_active_ports()) if self.driver == "live" else (set(self.profile.ports) if self.running and self.profile else set())
        vlans_by_port, stream_ips = self._stream_arp_context(body.ports, announce_streams=body.announce_streams)
        for port in body.ports:
            p = info.get(port, {"layer_mode": "IPv4", "src_ipv4": "10.0.0.2" if port == 0 else "20.0.0.2",
                                "dest": "10.0.0.1" if port == 0 else "20.0.0.1",
                                "src_mac": f"02:00:00:00:00:{port+1:02x}"})
            if p.get("layer_mode") != "IPv4":
                if auto_run:
                    continue
                raise HTTPException(422, f"Port {port} requires configured IPv4 mode for ARP keepalive")
            idle_port = port not in active_ports and not self.running
            if self.driver == "live" and idle_port and not auto_run:
                from .traffic import resolve_gateways
                resolve_gateways(self.client, [port], vlans_by_port={port: vlans_by_port.get(port, set())}, bgp_ports=self.bgp_ports)
            probes = self._send_arp_probes([port], stream_ips, include_streams=body.announce_streams)
            self.arp_schedules[port] = {
                "port": port,
                "source": p.get("src_ipv4") or "—",
                "gateway": p.get("dest") or "—",
                "interval": body.interval,
                "announce_streams": body.announce_streams,
                "auto_run": auto_run,
                "expires": (now_wall + body.duration) if body.duration is not None else None,
                "next": now_mono + body.interval,
                "next_send": now_wall + body.interval,
                "cycles": 1,
                "garps_sent": probes,
                "last_sent": now_wall,
            }
        dur_label = "continuous until Stop" if body.duration is None else f"{body.duration}s limit"
        prefix = "Auto periodic" if auto_run else "Periodic"
        self.event(f"{prefix} GW-ARP/GARP keepalive started on {body.ports} every {body.interval}s ({dur_label})")

    def stop_arp(self, ports=None, only_auto=False):
        removed = []
        for port, row in list(self.arp_schedules.items()):
            if only_auto and not row.get("auto_run"):
                continue
            if ports is None or port in ports:
                del self.arp_schedules[port]
                removed.append(port)
        if removed:
            self.event(f"Periodic GW-ARP/GARP keepalive stopped on ports {sorted(removed)}")

    def send_membership(self, row, leave=False):
        if self.driver == "live":
            from .protocols import send_membership
            send_membership(self.client, row, leave)
        row["reports"] += 0 if leave else 1
        row["last_sent"] = time.time()

    def join(self, body: Membership):
        self.protocol_ports(body.ports)
        if len(set(self.memberships) | {(p, body.group) for p in body.ports}) > 32:
            raise HTTPException(422, "Maximum 32 port/group memberships")
        info = {p["index"]: p for p in self.client.get_port_info()} if self.driver == "live" else {}
        rows = []
        for port in body.ports:
            p = info.get(port, {"layer_mode": "IPv4", "src_ipv4": "10.0.0.2" if port == 0 else "20.0.0.2",
                                "src_mac": f"02:00:00:00:00:{port+1:02x}", "vlan": "-"})
            if p.get("layer_mode") != "IPv4" or (body.vlan is None and p.get("vlan", "-") != "-"):
                raise HTTPException(422, "IGMPv2 requires an untagged port with configured IPv4")
            if not any(ipaddress.IPv4Address(p["src_ipv4"]) in n for n in LAB_NETS):
                raise HTTPException(422, "IGMP source must be a configured lab IP")
            now_wall = time.time()
            rows.append({
                "port": port, "group": body.group, "source": p["src_ipv4"], "mac": p["src_mac"],
                "vlan": body.vlan, "interval": body.interval, "expires": now_wall + body.duration,
                "next": time.monotonic() + 1, "next_send": now_wall + 1,
                "reports": 0, "last_sent": None,
            })
        for row in rows:
            self.send_membership(row)
            self.memberships[row["port"], row["group"]] = row
        vlan_note = f" (VLAN {body.vlan})" if body.vlan else ""
        self.event(f"IGMPv2 unsolicited reports started for {body.group}{vlan_note} on {body.ports}; every {body.interval}s, {body.duration}s limit")

    def leave_memberships(self, ports=None, group=None):
        for key, row in list(self.memberships.items()):
            if (ports is None or row["port"] in ports) and (group is None or row["group"] == group):
                try:
                    self.send_membership(row, leave=True)
                except Exception as exc:
                    self.event(f"IGMP leave failed on P{row['port']}: {exc}", "error")
                finally:
                    del self.memberships[key]

    def protocol_tick(self):
        if not self.memberships and not self.arp_schedules:
            return
        if self.driver == "live":
            self.owned = self.client.get_acquired_ports()
        now_wall = time.time()
        now_mono = time.monotonic()

        for key, row in list(self.memberships.items()):
            if row["port"] not in self.owned:
                del self.memberships[key]
                self.event(f"IGMP reporting stopped: port {row['port']} ownership lost", "warning")
                continue
            if now_wall >= row["expires"]:
                self.leave_memberships([row["port"]], row["group"])
                self.event(f"IGMPv2 session expired: P{row['port']} {row['group']}")
            elif now_mono >= row["next"]:
                try:
                    self.send_membership(row)
                    row["next"] = now_mono + row["interval"]
                    row["next_send"] = now_wall + row["interval"]
                except Exception as exc:
                    del self.memberships[key]
                    self.event(f"IGMP reporting stopped on P{row['port']}: {exc}", "error")

        active_ports = set(self.client.get_active_ports()) if (self.driver == "live" and self.arp_schedules) else set()
        for port, row in list(self.arp_schedules.items()):
            if port not in self.owned:
                del self.arp_schedules[port]
                self.event(f"Periodic ARP stopped: port {port} ownership lost", "warning")
                continue
            if row["expires"] is not None and now_wall >= row["expires"]:
                del self.arp_schedules[port]
                self.event(f"Periodic GW-ARP/GARP session expired on P{port}")
            elif now_mono >= row["next"]:
                try:
                    vlans_by_port, stream_ips = self._stream_arp_context([port], announce_streams=row["announce_streams"])
                    if self.driver == "live" and not self.running and port not in active_ports:
                        from .traffic import resolve_gateways
                        resolve_gateways(self.client, [port], vlans_by_port=vlans_by_port, bgp_ports=self.bgp_ports)
                    probes = self._send_arp_probes([port], stream_ips, include_streams=row["announce_streams"])
                    row["cycles"] += 1
                    row["garps_sent"] += probes
                    row["last_sent"] = now_wall
                    row["next"] = now_mono + row["interval"]
                    row["next_send"] = now_wall + row["interval"]
                except Exception as exc:
                    del self.arp_schedules[port]
                    self.event(f"Periodic ARP stopped on P{port}: {exc}", "error")

    def _astf_active(self, port_ids: list[int] | None = None) -> bool:
        """Detect active live ASTF traffic reliably on TRex v3.08.

        On v3.08 ASTF, is_traffic_active() can return empty set() even while the
        profile is in STATE_TX. Prefer get_profiles_state() and get_active_ports(owned=False).
        """
        if hasattr(self.client, "get_profiles_state"):
            try:
                states = self.client.get_profiles_state() or {}
                if any(
                    st in ("STATE_TX", "STATE_ASTF_PARSE", "STATE_ASTF_BUILD", "STATE_ASTF_CLEANUP")
                    for st in states.values()
                ):
                    return True
            except Exception:
                pass
        if hasattr(self.client, "get_active_ports"):
            try:
                if self.client.get_active_ports(owned=False):
                    return True
            except TypeError:
                if self.client.get_active_ports():
                    return True
            except Exception:
                pass
        ids = port_ids if port_ids is not None else [p["id"] for p in self.ports()]
        if not ids:
            return False
        if hasattr(self.client, "is_traffic_active"):
            try:
                return bool(self.client.is_traffic_active(ports=ids))
            except TypeError:
                return bool(self.client.is_traffic_active())
        return False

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
            if any(e.ip_version != 4 or e.protocol != "TCP" or e.vlan is not None or e.tx_mode != "continuous" for e in entries):
                raise HTTPException(422, "ASTF templates must be untagged IPv4 TCP in continuous mode")
            if len({e.dst_port for e in entries}) != len(entries):
                raise HTTPException(422, "ASTF templates need unique destination ports for server association")
            if sum(e.cps for e in entries) > 10000:
                raise HTTPException(422, "Combined ASTF rate exceeds 10,000 CPS")
        else:
            limits = rate_limits()
            speeds = {p["id"]: (p.get("speed") or 10) for p in self.ports()}
            for port in targets:
                raw_speed = float(speeds.get(port, 10) or 10)
                # TRex clamps get_link_speed() to 200G on 400G CX-7 NICs (trex-core#1185);
                # honor explicit TREX_GUI_MAX_MBPS > 10G when validating mbps/pps rates.
                port_speed_gbps = max(raw_speed, limits["mbps"] / 1000.0) if limits["mbps"] > 10000 else raw_speed
                port_entries = [e for e in entries if e.port == port]
                combined_pct = 0.0
                for e in port_entries:
                    if e.unit == "percent":
                        combined_pct += e.rate
                    elif e.unit == "mbps":
                        combined_pct += (e.rate / (port_speed_gbps * 1000.0)) * 100.0
                    else:
                        combined_pct += (e.rate * (e.frame_size + 20) * 8.0 / (port_speed_gbps * 1e9)) * 100.0
                if combined_pct > limits["percent"] + 1e-4:
                    raise HTTPException(
                        422,
                        f"Combined L1 rate on port {port} is {combined_pct:.1f}% of {port_speed_gbps:g}G (limit {limits['percent']:g}%)",
                    )
                unit_budget = sum(e.rate / limits[e.unit] for e in port_entries)
                if unit_budget > 1.000001:
                    raise HTTPException(422, f"Combined rate on port {port} exceeds the configured per-port budget")
        links = {p["id"]: p["link"] for p in self.ports()}
        if any(not links.get(i) for i in targets):
            raise HTTPException(409, "A selected port has no link")
        mapping = [{"id": e.id, "name": e.name, "port": e.port if self.mode == "STL" else None,
                    "pg_id": e.pg_id if (self.mode == "STL" and e.flow_stats != "off") else None,
                    "flow_stats": e.flow_stats if self.mode == "STL" else "basic",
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
                requested = {e.pg_id for e in entries if e.flow_stats != "off"}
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
                if self._astf_active(targets):
                    raise HTTPException(409, "Stop existing ASTF traffic before compiling")
                self.profile = None
                self.stream_map = []
                self.astf_prev_tg = {}
                # Do not call clear_profile() here: on TRex v3.08 ASTF, calling
                # clear_profile() in STATE_ASTF_LOADED triggers a C++ assert(astf_db)
                # crash in TrexAstfPerProfile::remove(). load_profile() replaces cleanly.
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

    def start(self, body: Start | None = None):
        self.require(True)
        if self.running:
            raise HTTPException(409, "A run is already active")
        if not self.profile:
            raise HTTPException(409, "Apply a profile before starting")
        if body is not None:
            updates = {}
            if body.continuous is not None:
                updates["continuous"] = body.continuous
            if body.duration is not None:
                limits = rate_limits()
                if body.duration > limits["duration"]:
                    raise HTTPException(422, f"Duration exceeds configured limit: {int(limits['duration'])} s")
                updates["duration"] = body.duration
            if body.arp_keepalive is not None:
                updates["arp_keepalive"] = body.arp_keepalive
            if updates:
                self.profile = self.profile.model_copy(update=updates)
        links = {p["id"]: p["link"] for p in self.ports()}
        if not set(self.profile.ports) <= set(self.owned):
            raise HTTPException(409, "Port ownership changed; acquire and apply again")
        if any(not links.get(p) for p in self.profile.ports):
            raise HTTPException(409, "A selected port lost its link")
        if self.driver == "live":
            active = self.client.get_active_ports() if self.mode == "STL" else self._astf_active(self.profile.ports)
            if (set(active) & set(self.profile.ports)) if self.mode == "STL" else active:
                raise HTTPException(409, "Selected engine/ports already have active traffic")
            if self.mode == "STL":
                from .traffic import resolve_gateways
                vlans_by_port, stream_ips = self._stream_arp_context(self.profile.ports, announce_streams=True)
                resolve_gateways(self.client, self.profile.ports, vlans_by_port=vlans_by_port, bgp_ports=self.bgp_ports)
                probes = self._send_arp_probes(self.profile.ports, stream_ips, include_streams=True)
                probe_note = f" + {probes} GW-ARP/GARP sent" if probes else ""
                self.event(f"Gateway ARP preflight completed on configured IPv4 ports{probe_note}")
                self.client.start(ports=self.profile.ports, mult="1", duration=-1 if self.profile.continuous else self.profile.duration, force=False)
            else:
                self.client.start(mult=1, duration=-1 if self.profile.continuous else self.profile.duration,
                                  client_mask=sum(1 << p for p in self.profile.ports if p % 2 == 0),
                                  e_duration=0, t_duration=0 if self.profile.continuous else 5)
        self.running = True
        self.started = self.previous_tick = time.monotonic()
        self.demo_counts = {}
        self.astf_prev_tg = {}
        self.last_result = "Running"
        self.event("Started continuous run; Stop ends traffic" if self.profile.continuous else f"Started bounded {self.profile.duration}s run", "run")
        if self.mode == "STL" and self.profile.continuous and self.profile.arp_keepalive:
            missing = [p for p in self.profile.ports if p not in self.arp_schedules]
            if missing and (self.driver == "demo" or hasattr(self.client, "push_packets")):
                self.schedule_arp(ArpSchedule(ports=missing, interval=30, duration=None, announce_streams=True), auto_run=True)

    def stop(self):
        self.require(True)
        if self.driver == "demo" and self.running:
            self.snapshot()  # Account for the final interval before stopping.
        live_astf_active = self.driver == "live" and self.mode == "ASTF" and bool(self.owned) and self._astf_active()
        if self.driver == "live" and (self.running or live_astf_active):
            self.client.stop(ports=self.profile.ports) if self.mode == "STL" else self.client.stop()
        if self.running or live_astf_active:
            self.event("Operator stopped this session's run", "warning")
        self.running = False
        self.stop_arp(only_auto=True)
        self.last_result = "Stopped by operator"

    def _pybird_available(self, force: bool = False) -> bool:
        if self.driver == "demo":
            return True
        if not self.connected:
            return False
        now = time.monotonic()
        if not force and (now - self.bgp_probe_cache[0]) < 5.0:
            return self.bgp_probe_cache[1]
        ok = False
        try:
            with socket.create_connection((SERVER, PYBIRD_PORT), timeout=0.35):
                ok = True
        except OSError:
            ok = False
        self.bgp_probe_cache = (now, ok)
        return ok

    def _pybird_client(self):
        if str(SDK) not in sys.path:
            sys.path.insert(0, str(SDK))
        from trex.pybird.pybird_zmq_client import PyBirdClient
        return PyBirdClient(ip=SERVER, port=PYBIRD_PORT, verbose_level="error", sync_timeout=3)

    def bgp_preview(self, body: BgpConfigRequest) -> dict:
        built = build_bird_config(body.peers, body.route_pools)
        return {
            "config_preview": built["config_preview"],
            "total_routes": built["total_routes"],
            "routes_by_peer": built["routes_by_peer"],
            "peers": len([p for p in body.peers if p.enabled]),
        }

    def _set_service_mode(self, ports, enabled=True, filtered=False, mask=None):
        if self.mode == "ASTF":
            self.client.set_service_mode(enabled=enabled, filtered=filtered, mask=mask)
        else:
            self.client.set_service_mode(ports=ports, enabled=enabled, filtered=filtered, mask=mask)

    def bgp_apply(self, body: BgpConfigRequest):
        self.require(True)
        if self.running:
            raise HTTPException(409, "Stop active traffic before modifying BGP peers or namespaces")
        self.ports()
        enabled_peers = [p for p in body.peers if p.enabled]
        peer_ports = {p.port for p in enabled_peers}
        if not peer_ports <= set(self.owned):
            raise HTTPException(409, f"Acquire BGP peer port(s) {sorted(peer_ports)} before applying BGP")

        built = build_bird_config(body.peers, body.route_pools)
        if self.driver == "live":
            if not self._pybird_available(force=True):
                raise HTTPException(
                    503,
                    f"TRex PyBird server is not reachable at {SERVER}:{PYBIRD_PORT}. "
                    "Start TRex with --software --bird-server and stack: linux_based.",
                )
            from trex.common.trex_client import BGP_MASK, NO_TCP_UDP_MASK
            mask = BGP_MASK | NO_TCP_UDP_MASK
            prev_specs = (
                {(p.port, p.mac, p.local_ip, p.prefix_len, p.vlan) for p in self.bgp_config.peers if p.enabled}
                if self.bgp_config
                else set()
            )
            next_specs = {(p.port, p.mac, p.local_ip, p.prefix_len, p.vlan) for p in enabled_peers}
            nodes_changed = (not self.bgp_active) or (prev_specs != next_specs)

            all_ports = sorted(peer_ports | (self.bgp_ports & set(self.owned)))
            removed_ports = sorted((self.bgp_ports & set(self.owned)) - peer_ports)
            if nodes_changed and all_ports:
                self.client.set_port_attr(ports=sorted(peer_ports), promiscuous=True)
                self._set_service_mode(all_ports, enabled=True)
                if hasattr(self.client, "namespace_remove_all"):
                    try:
                        self.client.namespace_remove_all(ports=all_ports)
                    except Exception:
                        pass
                for peer in enabled_peers:
                    kwargs = {"node_port": peer.port, "mac": peer.mac}
                    if peer.ip_version == 4:
                        kwargs["ipv4"] = peer.local_ip
                        kwargs["ipv4_subnet"] = peer.prefix_len
                    else:
                        kwargs["ipv6_enabled"] = True
                        kwargs["ipv6"] = peer.local_ip
                        kwargs["ipv6_subnet"] = peer.prefix_len
                    if peer.vlan is not None:
                        kwargs["vlans"] = [peer.vlan]
                    self.client.set_bird_node(**kwargs)
                # Discover exact per-peer BIRD veth names so multiple same-subnet peers bind cleanly.
                iface_map: dict[str, str] = {}
                if hasattr(self.client, "set_namespace"):
                    for port_id in sorted(peer_ports):
                        port_peers = [p for p in enabled_peers if p.port == port_id]
                        mac_to_name = {p.mac.lower(): p.name for p in port_peers if p.mac}
                        try:
                            info = self.client.set_namespace(
                                port_id, method="get_nodes_info", macs_list=list(mac_to_name.keys())
                            )
                            nodes = (info or {}).get("result", {}).get("nodes", [])
                            for node in nodes:
                                mac = ((node.get("ether") or {}).get("src") or "").lower()
                                veth = node.get("linux-veth-internal")
                                if mac in mac_to_name and veth:
                                    iface_map[mac_to_name[mac]] = veth
                        except Exception:
                            pass
                self.bgp_interfaces = iface_map
                if removed_ports and self.mode == "STL":
                    self._set_service_mode(removed_ports, enabled=False)
                self._set_service_mode(sorted(peer_ports), enabled=False, filtered=True, mask=mask)

            if self.bgp_interfaces:
                built = build_bird_config(body.peers, body.route_pools, peer_interfaces=self.bgp_interfaces)

            pb = self._pybird_client()
            pb.connect()
            try:
                pb.acquire(force=True)
                pb.set_config(built["config"])
            finally:
                try:
                    pb.release()
                except Exception:
                    pass
                try:
                    pb.disconnect()
                except Exception:
                    pass

        self.bgp_config = body
        self.bgp_active = True
        self.bgp_ports = peer_ports
        self.bgp_started = time.time()
        self.bgp_summary = built
        self.event(
            f"Applied BGP BIRD config: {len(enabled_peers)} peer(s) on P{sorted(peer_ports)}, "
            f"{built['total_routes']:,} route(s) advertised",
            "success",
        )

    def bgp_clear(self, quiet: bool = False):
        if not quiet:
            self.require(True)
            if self.running:
                raise HTTPException(409, "Stop active traffic before withdrawing BGP peers")
        was_active = self.bgp_active
        prev_ports = set(self.bgp_ports)
        if self.driver == "live" and (was_active or not quiet):
            if self._pybird_available(force=True):
                try:
                    pb = self._pybird_client()
                    pb.connect()
                    try:
                        pb.acquire(force=True)
                        pb.set_empty_config()
                    finally:
                        try:
                            pb.release()
                        except Exception:
                            pass
                        try:
                            pb.disconnect()
                        except Exception:
                            pass
                except Exception as exc:
                    if not quiet:
                        raise HTTPException(409, f"Failed to clear PyBird config: {exc}") from exc
            if self.client and prev_ports and not self.running:
                owned_prev = sorted(prev_ports & set(self.owned))
                if owned_prev:
                    try:
                        self._set_service_mode(owned_prev, enabled=True)
                        if hasattr(self.client, "namespace_remove_all"):
                            self.client.namespace_remove_all(ports=owned_prev)
                        self._set_service_mode(owned_prev, enabled=False)
                    except Exception:
                        pass

        self.bgp_config = None
        self.bgp_active = False
        self.bgp_ports.clear()
        self.bgp_interfaces.clear()
        self.bgp_started = 0.0
        self.bgp_summary = {}
        if not quiet and was_active:
            self.event("Withdrew BGP routes and stopped BIRD peers", "warning")

    def _bgp_snapshot(self) -> dict:
        available = self._pybird_available()
        cfg = self.bgp_config
        routes_by_peer = self.bgp_summary.get("routes_by_peer", {})
        total_routes = self.bgp_summary.get("total_routes", 0)
        config_preview = self.bgp_summary.get("config_preview", "")
        err: str | None = None
        proto_map: dict[str, dict[str, str]] = {}

        if self.driver == "live" and available and self.bgp_active:
            try:
                pb = self._pybird_client()
                pb.connect()
                try:
                    raw_info = pb.get_protocols_info()
                    proto_map = parse_bird_protocols(raw_info)
                finally:
                    try:
                        pb.disconnect()
                    except Exception:
                        pass
            except Exception as exc:
                err = str(exc)

        peer_rows = []
        if cfg:
            since_demo = time.strftime("%H:%M:%S", time.localtime(self.bgp_started)) if self.bgp_started else ""
            for p in cfg.peers:
                if not p.enabled:
                    state, info, since = "down", "Disabled", ""
                elif self.driver == "demo":
                    state, info, since = "up", "Established", since_demo
                else:
                    live = proto_map.get(p.name, {})
                    state = live.get("state", "start")
                    info = live.get("info", "Connecting") or state
                    since = live.get("since", "")
                peer_rows.append(
                    p.model_dump()
                    | {
                        "state": state,
                        "info": info,
                        "since": since,
                        "routes_advertised": routes_by_peer.get(p.name, 0) if p.enabled else 0,
                    }
                )

        return {
            "available": available,
            "active": self.bgp_active,
            "server_port": PYBIRD_PORT,
            "peers": peer_rows,
            "route_pools": [rp.model_dump() for rp in cfg.route_pools] if cfg else [],
            "total_routes": total_routes,
            "config_preview": config_preview,
            "error": err,
        }

    def snapshot(self):
        base = {"connected": self.connected, "driver": self.driver, "mode": self.mode,
                "live_enabled": LIVE_ENABLED, "engine_control": LIVE_ENABLED and ENGINE_CONTROL,
                "engine": "Synthetic demo" if self.driver == "demo" else f"TRex · {SERVER}",
                "events": self.events, "owned": self.owned, "profile": self.profile.model_dump() if self.profile else None,
                "version": self.version, "limits": rate_limits(),
                "sample_time": time.time(), "last_result": self.last_result,
                "memberships": [{k: v for k, v in m.items() if k != "next"} for m in self.memberships.values()],
                "arp_schedules": [{k: v for k, v in a.items() if k != "next"} for a in self.arp_schedules.values()],
                "bgp": self._bgp_snapshot()}
        if not self.connected:
            return base | {"ports": [], "running": False, "metrics": None, "history": self.history, "raw": None, "port_stats": [], "stream_stats": []}
        now = time.monotonic()
        elapsed = max(0, now - self.started) if self.started else 0
        ports = self.ports()
        from .traffic import demo_latency_histogram, port_counter, stl_counter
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
            all_finite = bool(entries) and self.mode == "STL" and all(e.tx_mode != "continuous" for e in entries)
            all_bursts_done = all_finite
            eff_elapsed = elapsed if (not p or p.continuous) else min(elapsed, p.duration)
            for entry, row in zip(entries, self.stream_map):
                pps = entry.rate if entry.unit == "pps" else entry.rate * (1e6 if entry.unit == "mbps" else 1e8) / ((entry.frame_size + 20) * 8)
                if self.mode == "ASTF":
                    pps = entry.cps * max(1, math.ceil(entry.response_bytes / 1400)) * 2
                if self.mode == "STL" and entry.tx_mode != "continuous":
                    if self.running or self.started > 0:
                        cum, cur_rate, done = _demo_burst_state(entry, pps, eff_elapsed)
                        self.demo_counts[entry.id] = max(self.demo_counts.get(entry.id, 0.0), cum)
                        current = cur_rate * (1 + .015 * math.sin(elapsed * 2 + entry.id)) if self.running else 0
                        all_bursts_done = all_bursts_done and done
                    else:
                        current = 0
                        all_bursts_done = False
                else:
                    self.demo_counts[entry.id] = self.demo_counts.get(entry.id, 0.0) + pps * seconds
                    current = pps * (1 + .015 * math.sin(elapsed * 2 + entry.id)) if self.running else 0
                count = int(self.demo_counts.get(entry.id, 0.0))
                rx_count = int(count * .999)
                drop_count = max(0, count - rx_count)
                rx_current = current * .999
                demo_hist = demo_latency_histogram(rx_count, entry.id) if (rx_count > 0 and row["latency"]) else demo_latency_histogram(0, entry.id)
                if demo_hist["samples"] > 0:
                    weighted_sum = sum(
                        ((b["start_us"] + b["end_us"]) * 0.5) * b["count"]
                        for b in demo_hist["buckets"]
                    )
                    mean_lat = round(weighted_sum / demo_hist["samples"], 1)
                else:
                    mean_lat = None
                astf_cps = (entry.cps * (1 + .02 * math.sin(elapsed * 2 + entry.id))) if (self.running and self.mode == "ASTF") else 0.0
                astf_holding = min(entry.flows, int(entry.cps * 2)) if (self.running and self.mode == "ASTF") else 0
                astf_opened = int(entry.cps * eff_elapsed) if (self.running and self.mode == "ASTF" or (self.mode == "ASTF" and self.started > 0)) else 0
                astf_closed = max(0, astf_opened - astf_holding) if self.mode == "ASTF" else 0
                astf_tx_bps = (astf_cps * 34.0 * 8.0) if self.mode == "ASTF" else (current * (entry.frame_size + 20) * 8)
                astf_rx_bps = (astf_cps * entry.response_bytes * 8.0) if self.mode == "ASTF" else (rx_current * (entry.frame_size + 20) * 8)
                stream_stats.append(row | {"available": True, "tx_pps": current, "rx_pps": rx_current,
                    "tx_bps": astf_tx_bps, "rx_bps": astf_rx_bps,
                    "tx_packets": count, "rx_packets": rx_count,
                    "drop_packets": drop_count,
                    "loss_pct": (drop_count / count * 100.0) if count > 0 else None,
                    "drop_rate_pps": max(0.0, current - rx_current),
                    "seq_dropped": drop_count if row["latency"] else None,
                    "latency_us": mean_lat,
                    "jitter_us": round(1.8 + (entry.id % 3) * 0.4, 1) if mean_lat is not None else None,
                    "latency_min_us": demo_hist["min_us"],
                    "latency_max_us": demo_hist["max_us"],
                    "latency_last_max_us": demo_hist["last_max_us"],
                    "latency_p50_us": demo_hist["p50"],
                    "latency_p95_us": demo_hist["p95"],
                    "latency_p99_us": demo_hist["p99"],
                    "latency_p999_us": demo_hist["p999"],
                    "latency_samples": demo_hist["samples"],
                    "latency_histogram": demo_hist["buckets"],
                    "cps": astf_cps if self.mode == "ASTF" else None,
                    "active_flows": astf_holding if self.mode == "ASTF" else 0,
                    "established_flows": int(astf_holding * .95) if self.mode == "ASTF" else None,
                    "sessions_opened": astf_opened if self.mode == "ASTF" else None,
                    "sessions_closed": astf_closed if self.mode == "ASTF" else None,
                    "session_drops": 0 if self.mode == "ASTF" else None,
                    "retransmits": 0 if self.mode == "ASTF" else None,
                    "latency_errors": {"dropped": drop_count, "out_of_order": 0, "dup": 0} if row["latency"] else {},
                    "raw": {"source": "synthetic", "histogram": demo_hist["raw_histogram"]}})
            if self.running and all_bursts_done:
                self.running = False
                self.last_result = "Completed finite burst · synthetic result"
                self.event("Finite burst demo run completed", "success")
                for row in stream_stats:
                    row["tx_pps"] = 0
                    row["rx_pps"] = 0
                    row["tx_bps"] = 0
                    row["rx_bps"] = 0
            metrics = {key: sum(row[key] for row in stream_stats) for key in
                       ("tx_pps", "rx_pps", "tx_bps", "rx_bps", "tx_packets", "rx_packets", "active_flows")}
            if self.mode == "ASTF":
                metrics.update(
                    cps=sum(row["cps"] or 0.0 for row in stream_stats),
                    established_flows=sum(row["established_flows"] or 0 for row in stream_stats),
                    sessions_opened=sum(row["sessions_opened"] or 0 for row in stream_stats),
                    sessions_closed=sum(row["sessions_closed"] or 0 for row in stream_stats),
                    session_drops=sum(row["session_drops"] or 0 for row in stream_stats),
                )
            lat = [row["latency_us"] for row in stream_stats if row["latency_us"] is not None]
            metrics.update(cpu=min(95.0, 3.4 + (metrics["tx_bps"] / 2e10) * 62.0),
                           latency_us=sum(lat) / len(lat) if lat else None)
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
            port_ids = [port["id"] for port in ports]
            raw = self.client.get_stats(ports=port_ids)
            total, glob = raw.get("total", {}), raw.get("global", {})
            latency = raw.get("latency", {})
            latency_values = [
                v.get("latency", {}).get("average")
                for v in (latency.values() if isinstance(latency, dict) else [])
                if isinstance(v, dict)
            ]
            averages = [x for x in latency_values if isinstance(x, (int, float))]
            traffic_block = raw.get("traffic", {})
            client_traffic = traffic_block.get("client", {}) if isinstance(traffic_block, dict) else {}
            global_drops = (
                (client_traffic.get("tcps_drops") or 0)
                + (client_traffic.get("tcps_conndrops") or 0)
                + (client_traffic.get("tcps_timeoutdrop") or 0)
                + (client_traffic.get("tcps_keepdrops") or 0)
                + (client_traffic.get("tcps_testdrops") or 0)
            )
            metrics = {"tx_pps": total.get("tx_pps", 0), "rx_pps": total.get("rx_pps", 0),
                       "tx_bps": total.get("tx_bps_L1", total.get("tx_bps", 0)), "rx_bps": total.get("rx_bps_L1", total.get("rx_bps", 0)),
                       "tx_packets": total.get("opackets", 0), "rx_packets": total.get("ipackets", 0),
                       "cpu": glob.get("cpu_util", 0), "latency_us": sum(averages) / len(averages) if averages else None,
                       "cps": glob.get("tx_cps", 0.0),
                       "active_flows": client_traffic.get("m_active_flows", glob.get("active_flows", 0)),
                       "established_flows": client_traffic.get("m_est_flows", 0),
                       "sessions_opened": client_traffic.get("tcps_connects", 0),
                       "sessions_closed": client_traffic.get("tcps_closed", 0),
                       "session_drops": global_drops}
            port_stats = [port_counter(port, raw) for port in ports]
            if self.mode == "STL":
                pgids = [row["pg_id"] for row in self.stream_map if row.get("pg_id") is not None]
                pg = self.client.get_pgid_stats(pgids) if pgids else {}
                stream_stats = [
                    (
                        row
                        | {
                            "available": False,
                            "tx_pps": None, "rx_pps": None, "tx_bps": None, "rx_bps": None,
                            "tx_packets": None, "rx_packets": None, "drop_packets": None,
                            "loss_pct": None, "drop_rate_pps": None, "seq_dropped": None,
                            "latency_us": None, "jitter_us": None, "latency_min_us": None,
                            "latency_max_us": None, "latency_last_max_us": None,
                            "latency_p50_us": None, "latency_p95_us": None, "latency_p99_us": None,
                            "latency_p999_us": None, "latency_samples": 0, "latency_histogram": [],
                            "latency_errors": {}, "raw": {"flow_stats": "off"},
                        }
                    )
                    if row.get("pg_id") is None
                    else stl_counter(row, pg)
                    for row in self.stream_map
                ]
                measured = [row["latency_us"] for row in stream_stats if row["latency_us"] is not None]
                metrics["latency_us"] = sum(measured) / len(measured) if measured else None
                raw["workbench_pg_stats"] = pg
            elif self.stream_map and self.profile:
                tg_names = [r["tg_name"] for r in self.stream_map if r.get("tg_name")]
                available_tgs = set(self.client.get_tg_names()) if hasattr(self.client, "get_tg_names") else set(tg_names)
                query_tgs = [n for n in tg_names if n in available_tgs]
                groups = self.client.get_traffic_tg_stats(query_tgs, skip_zero=False) if query_tgs else {}
                for row in self.stream_map:
                    tg_name = row["tg_name"]
                    group = groups.get(tg_name, {})
                    client_stats = group.get("client", {}) if isinstance(group, dict) else {}
                    attempts = client_stats.get("tcps_connattempt")
                    if attempts is None:
                        attempts = client_stats.get("tcps_connects")
                    tg_cps = None
                    if isinstance(attempts, (int, float)):
                        prev = self.astf_prev_tg.get(tg_name)
                        if prev is not None and now > prev[0]:
                            tg_cps = max(0.0, (attempts - prev[1]) / (now - prev[0]))
                        elif client_stats.get("m_traffic_duration"):
                            tg_cps = max(0.0, attempts / float(client_stats["m_traffic_duration"]))
                        self.astf_prev_tg[tg_name] = (now, float(attempts))
                    has_drops = any(k in client_stats for k in ("tcps_drops", "tcps_conndrops", "tcps_timeoutdrop", "tcps_keepdrops", "tcps_testdrops"))
                    tg_drops = (
                        (client_stats.get("tcps_drops") or 0)
                        + (client_stats.get("tcps_conndrops") or 0)
                        + (client_stats.get("tcps_timeoutdrop") or 0)
                        + (client_stats.get("tcps_keepdrops") or 0)
                        + (client_stats.get("tcps_testdrops") or 0)
                    ) if has_drops else None
                    has_retx = any(k in client_stats for k in ("tcps_rexmttimeo", "tcps_rexmttimeo_syn"))
                    tg_retx = (
                        (client_stats.get("tcps_rexmttimeo") or 0)
                        + (client_stats.get("tcps_rexmttimeo_syn") or 0)
                    ) if has_retx else None
                    stream_stats.append(row | {"available": bool(group),
                        "tx_pps": client_stats.get("m_tx_pps_r"),
                        "rx_pps": client_stats.get("m_rx_pps_r"),
                        "tx_bps": client_stats.get("m_tx_bw_l7_r"),
                        "rx_bps": client_stats.get("m_rx_bw_l7_r"),
                        "latency_us": None, "jitter_us": None,
                        "tx_packets": client_stats.get("tcps_sndpack"),
                        "rx_packets": client_stats.get("tcps_rcvpack"),
                        "cps": tg_cps,
                        "active_flows": client_stats.get("m_active_flows"),
                        "established_flows": client_stats.get("m_est_flows"),
                        "sessions_opened": client_stats.get("tcps_connects"),
                        "sessions_closed": client_stats.get("tcps_closed"),
                        "session_drops": tg_drops,
                        "retransmits": tg_retx,
                        "raw": group})
                raw["workbench_template_stats"] = groups
            active = bool(set(self.client.get_active_ports()) & set(self.profile.ports)) if self.mode == "STL" and self.profile else self._astf_active(port_ids) if self.mode == "ASTF" else False
            if self.mode == "ASTF" and active and self.owned:
                self.running = True
                for port in ports:
                    if port["owned"] and port["state"] == "IDLE":
                        port["state"] = "TRANSMITTING"
            elif self.running and not active:
                self.event("Live engine reports run complete", "success")
                self.last_result = "Engine stopped · inspect counters for pass/fail"
                self.running = False
            else:
                self.running = self.running and active
        self.previous_tick = now
        stream_samples = {}
        for row in stream_stats:
            sid = str(row.get("id"))
            tx_pps_v = row.get("tx_pps") or 0.0
            rx_pps_v = row.get("rx_pps") or 0.0
            drop_pps_v = (
                row.get("drop_rate_pps")
                if row.get("drop_rate_pps") is not None
                else max(0.0, tx_pps_v - rx_pps_v)
            )
            stream_samples[sid] = {
                "name": row.get("name") or f"Stream {sid}",
                "pg_id": row.get("pg_id"),
                "port": row.get("port"),
                "tx_bps": float(row.get("tx_bps") or 0.0),
                "rx_bps": float(row.get("rx_bps") or 0.0),
                "tx_pps": float(tx_pps_v),
                "rx_pps": float(rx_pps_v),
                "drop_pps": float(drop_pps_v),
                "latency_us": row.get("latency_us"),
                "cps": row.get("cps"),
                "active_flows": row.get("active_flows"),
            }
        self.history.append({
            "time": time.time(),
            "tx": metrics["tx_bps"],
            "rx": metrics["rx_bps"],
            "streams": stream_samples,
        })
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
                    bench.arp_schedules.clear()
                    bench.event(f"Port protocol worker stopped reporting: {exc}", "error")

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


@app.post("/api/engine/mode")
def engine_mode(body: EngineSwitch):
    return operation(lambda: bench.switch_engine_mode(body))


@app.post("/api/acquire")
def acquire(body: Ports):
    return operation(lambda: bench.acquire(body))


@app.post("/api/release")
def release():
    return operation(bench.release)


@app.post("/api/arp")
def arp(body: ArpRequest):
    return operation(lambda: bench.arp(body.ports, announce_streams=body.announce_streams))


@app.post("/api/arp/schedule")
def arp_schedule(body: ArpSchedule):
    return operation(lambda: bench.schedule_arp(body))


@app.post("/api/arp/stop")
def arp_stop(body: OptionalPorts = OptionalPorts()):
    return operation(lambda: bench.stop_arp(body.ports))


@app.post("/api/igmp/join")
def igmp_join(body: Membership):
    return operation(lambda: bench.join(body))


@app.post("/api/igmp/leave")
def igmp_leave(body: Membership):
    def leave():
        bench.protocol_ports(body.ports)
        bench.leave_memberships(body.ports, body.group)
        bench.event(f"IGMPv2 reporting stopped for {body.group} on {body.ports}")
    return operation(leave)


@app.post("/api/bgp/preview")
def bgp_preview(body: BgpConfigRequest):
    with bench.lock:
        return bench.bgp_preview(body)


@app.post("/api/bgp/apply")
def bgp_apply(body: BgpConfigRequest):
    return operation(lambda: bench.bgp_apply(body))


@app.post("/api/bgp/clear")
def bgp_clear():
    return operation(lambda: bench.bgp_clear(quiet=False))


@app.post("/api/profile")
def profile(body: Profile):
    return operation(lambda: bench.apply(body))


@app.post("/api/start")
def start(body: Start):
    return operation(lambda: bench.start(body))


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
