"""TRex BIRD 2.0 / PyBird BGP configuration builder, validation, and runtime adapter."""
from __future__ import annotations

import ipaddress
import re
from typing import Literal

from pydantic import BaseModel, Field, model_validator

LAB_NETS_V4 = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("20.0.0.0/24"),
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
]
LAB_NETS_V6 = [
    ipaddress.ip_network("fd00::/8"),
    ipaddress.ip_network("2001:db8::/32"),
]
MGMT_NET_V4 = ipaddress.ip_network("192.168.0.0/16")

PEER_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
IFACE_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,32}$")
MAC_RE = re.compile(r"^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$")
COMMUNITY_RE = re.compile(r"^(\d{1,5}):(\d{1,5})$")

MAX_TOTAL_ROUTES = 50_000
MAX_PREVIEW_CHARS = 24_000


def _validate_lab_ip(raw: str, ip_version: int, label: str) -> str:
    try:
        addr = ipaddress.ip_address(raw.strip())
    except ValueError as exc:
        raise ValueError(f"{label} must be a valid IPv{ip_version} address") from exc
    if addr.version != ip_version:
        raise ValueError(f"{label} must be an IPv{ip_version} address")
    if ip_version == 4:
        if addr in MGMT_NET_V4:
            raise ValueError(f"{label} cannot use 192.168/16 management networks")
        if not any(addr in n for n in LAB_NETS_V4):
            raise ValueError(f"{label} must be in 10/8, 172.16/12, or 20.0.0/24")
    else:
        if not any(addr in n for n in LAB_NETS_V6):
            raise ValueError(f"{label} must be in fd00::/8 or 2001:db8::/32")
    return str(addr)


class BgpPeer(BaseModel):
    id: int = Field(ge=1, le=64)
    name: str = Field(min_length=1, max_length=32)
    port: int = Field(default=0, ge=0, le=31)
    ip_version: Literal[4, 6] = 4
    local_ip: str = "10.0.0.3"
    prefix_len: int = Field(default=24, ge=8, le=126)
    local_as: int = Field(default=65000, ge=1, le=4_294_967_295)
    neighbor_ip: str = "10.0.0.1"
    neighbor_as: int = Field(default=65001, ge=1, le=4_294_967_295)
    vlan: int | None = Field(default=None, ge=1, le=4094)
    mac: str | None = None
    router_id: str | None = None
    hold_time: int = Field(default=15, ge=3, le=3600)
    connect_retry: int = Field(default=5, ge=1, le=300)
    next_hop_self: bool = False
    enabled: bool = True

    @model_validator(mode="after")
    def validate_peer(self):
        if not PEER_NAME_RE.match(self.name):
            raise ValueError("Peer name must start with a letter and contain only A-Z, 0-9, or _ (max 32 chars)")
        self.local_ip = _validate_lab_ip(self.local_ip, self.ip_version, f"Peer {self.name} local IP")
        self.neighbor_ip = _validate_lab_ip(self.neighbor_ip, self.ip_version, f"Peer {self.name} neighbor IP")
        if self.local_ip == self.neighbor_ip:
            raise ValueError(f"Peer {self.name}: local IP and neighbor IP must differ")
        if self.ip_version == 4 and not (8 <= self.prefix_len <= 30):
            raise ValueError(f"Peer {self.name}: IPv4 prefix length must be 8-30")
        if self.ip_version == 6 and not (32 <= self.prefix_len <= 126):
            raise ValueError(f"Peer {self.name}: IPv6 prefix length must be 32-126")
        if self.mac is not None:
            cleaned = self.mac.strip().lower()
            if cleaned:
                if not MAC_RE.match(cleaned):
                    raise ValueError(f"Peer {self.name}: MAC must match aa:bb:cc:dd:ee:ff")
                self.mac = cleaned
            else:
                self.mac = None
        if not self.mac:
            self.mac = f"02:00:b1:00:{self.port:02x}:{self.id:02x}"
        if self.router_id is not None and self.router_id.strip():
            try:
                rid = ipaddress.IPv4Address(self.router_id.strip())
            except ValueError as exc:
                raise ValueError(f"Peer {self.name}: router ID must be a valid IPv4 address") from exc
            self.router_id = str(rid)
        else:
            self.router_id = self.local_ip if self.ip_version == 4 else f"10.255.{self.port}.{self.id}"
        return self


class BgpRoutePool(BaseModel):
    id: int = Field(ge=1, le=64)
    name: str = Field(default="Lab prefixes", min_length=1, max_length=60)
    peer_name: str = "all"
    ip_version: Literal[4, 6] = 4
    start_prefix: str = "10.200.0.0/24"
    count: int = Field(default=10, ge=1, le=10_000)
    next_hop: str = "10.0.0.2"
    as_path: list[int] = Field(default_factory=list, max_length=16)
    local_pref: int | None = Field(default=None, ge=0, le=4_294_967_295)
    med: int | None = Field(default=None, ge=0, le=4_294_967_295)
    communities: list[str] = Field(default_factory=list, max_length=16)
    enabled: bool = True

    @model_validator(mode="after")
    def validate_pool(self):
        if self.peer_name != "all" and not PEER_NAME_RE.match(self.peer_name):
            raise ValueError("Route pool peer_name must be 'all' or a valid peer name")
        try:
            net = ipaddress.ip_network(self.start_prefix.strip(), strict=False)
        except ValueError as exc:
            raise ValueError(f"Route pool {self.name}: invalid CIDR {self.start_prefix!r}") from exc
        if net.version != self.ip_version:
            raise ValueError(f"Route pool {self.name}: start_prefix must be IPv{self.ip_version}")
        self.start_prefix = str(net)

        # Verify the entire expanded prefix range stays within allowed lab supernets.
        if self.ip_version == 4:
            if net.subnet_of(MGMT_NET_V4) or MGMT_NET_V4.subnet_of(net):
                raise ValueError(f"Route pool {self.name}: 192.168/16 management prefixes are blocked")
            parent = next((n for n in LAB_NETS_V4 if net.subnet_of(n)), None)
            if parent is None:
                raise ValueError(f"Route pool {self.name}: start prefix must be within 10/8, 172.16/12, or 20.0.0/24")
            last_addr = int(net.network_address) + (self.count * net.num_addresses) - 1
            if last_addr > int(parent.broadcast_address):
                raise ValueError(f"Route pool {self.name}: {self.count} prefixes from {net} exceed {parent}")
        else:
            parent = next((n for n in LAB_NETS_V6 if net.subnet_of(n)), None)
            if parent is None:
                raise ValueError(f"Route pool {self.name}: IPv6 start prefix must be within fd00::/8 or 2001:db8::/32")
            last_addr = int(net.network_address) + (self.count * net.num_addresses) - 1
            if last_addr > int(parent.broadcast_address):
                raise ValueError(f"Route pool {self.name}: {self.count} prefixes from {net} exceed {parent}")

        self.next_hop = _validate_lab_ip(self.next_hop, self.ip_version, f"Route pool {self.name} next-hop")

        for asn in self.as_path:
            if not (1 <= asn <= 4_294_967_295):
                raise ValueError(f"Route pool {self.name}: AS path entry {asn} out of range")

        norm_comms = []
        for c in self.communities:
            m = COMMUNITY_RE.match(c.strip())
            if not m or int(m.group(1)) > 65535 or int(m.group(2)) > 65535:
                raise ValueError(f"Route pool {self.name}: community {c!r} must be ASN:VAL (0-65535:0-65535)")
            norm_comms.append(f"{int(m.group(1))}:{int(m.group(2))}")
        self.communities = norm_comms
        return self


class BgpConfigRequest(BaseModel):
    peers: list[BgpPeer] = Field(default_factory=list, max_length=64)
    route_pools: list[BgpRoutePool] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def validate_bundle(self):
        enabled_peers = [p for p in self.peers if p.enabled]
        if not enabled_peers:
            raise ValueError("Configure and enable at least one BGP peer")
        names = [p.name for p in self.peers]
        if len(set(names)) != len(names):
            raise ValueError("BGP peer names must be unique")
        macs = [(p.port, p.mac) for p in enabled_peers]
        if len(set(macs)) != len(macs):
            raise ValueError("Enabled BGP peers on the same port require unique MAC addresses")
        ips = [(p.port, p.local_ip, p.vlan) for p in enabled_peers]
        if len(set(ips)) != len(ips):
            raise ValueError("Enabled BGP peers on the same port/VLAN require unique local IP addresses")

        known_names = set(names)
        total_routes = 0
        for pool in self.route_pools:
            if not pool.enabled:
                continue
            if pool.peer_name != "all" and pool.peer_name not in known_names:
                raise ValueError(f"Route pool {pool.name} references unknown peer {pool.peer_name!r}")
            total_routes += pool.count
        if total_routes > MAX_TOTAL_ROUTES:
            raise ValueError(f"Combined BGP route count ({total_routes:,}) exceeds {MAX_TOTAL_ROUTES:,} route cap")
        return self


def expand_route_pool(pool: BgpRoutePool) -> list[str]:
    """Expand a validated BgpRoutePool into CIDR strings."""
    net = ipaddress.ip_network(pool.start_prefix, strict=False)
    base = int(net.network_address)
    step = net.num_addresses
    cls = ipaddress.IPv4Address if pool.ip_version == 4 else ipaddress.IPv6Address
    plen = net.prefixlen
    return [f"{cls(base + i * step)}/{plen}" for i in range(pool.count)]


def build_bird_config(
    peers: list[BgpPeer],
    route_pools: list[BgpRoutePool],
    peer_interfaces: dict[str, str] | None = None,
) -> dict:
    """Generate a deterministic, injection-safe BIRD 2.0 configuration."""
    enabled_peers = [p for p in peers if p.enabled]
    enabled_pools = [p for p in route_pools if p.enabled]
    rid = enabled_peers[0].router_id if enabled_peers else "10.255.0.1"

    lines = [
        f"router id {rid};",
        "",
        "protocol device {",
        "    scan time 1;",
        "}",
        "",
    ]

    pool_protos: list[tuple[BgpRoutePool, str]] = []
    total_routes = 0

    for pool in enabled_pools:
        proto_name = f"static_pool_{pool.id}"
        pool_protos.append((pool, proto_name))
        af = "ipv4" if pool.ip_version == 4 else "ipv6"
        attrs: list[str] = []
        for asn in reversed(pool.as_path):
            attrs.append(f"bgp_path.prepend({asn});")
        if pool.local_pref is not None:
            attrs.append(f"bgp_local_pref = {pool.local_pref};")
        if pool.med is not None:
            attrs.append(f"bgp_med = {pool.med};")
        for comm in pool.communities:
            a, b = comm.split(":", 1)
            attrs.append(f"bgp_community.add(({a}, {b}));")
        attr_block = f" {{ {' '.join(attrs)} }}" if attrs else ""

        lines.append(f"protocol static {proto_name} {{")
        lines.append(f"    {af};")
        for cidr in expand_route_pool(pool):
            lines.append(f"    route {cidr} via {pool.next_hop}{attr_block};")
            total_routes += 1
        lines.append("}")
        lines.append("")

    routes_by_peer: dict[str, int] = {}
    for peer in enabled_peers:
        af = "ipv4" if peer.ip_version == 4 else "ipv6"
        matching = [
            (pool, proto_name)
            for pool, proto_name in pool_protos
            if pool.ip_version == peer.ip_version and (pool.peer_name == "all" or pool.peer_name == peer.name)
        ]
        routes_by_peer[peer.name] = sum(pool.count for pool, _ in matching)
        if matching:
            cond = " || ".join(f'proto = "{proto_name}"' for _, proto_name in matching)
            export_stmt = f"export where {cond};"
        else:
            export_stmt = "export none;"

        nhs = "on" if peer.next_hop_self else "off"
        iface = (peer_interfaces or {}).get(peer.name)
        if iface and IFACE_NAME_RE.match(iface):
            neighbor_clause = f"{peer.neighbor_ip} % '{iface}'"
        else:
            neighbor_clause = peer.neighbor_ip
        lines.extend([
            f"protocol bgp {peer.name} {{",
            "    strict bind yes;",
            f"    router id {peer.router_id};",
            f"    local {peer.local_ip} as {peer.local_as};",
            f"    neighbor {neighbor_clause} as {peer.neighbor_as};",
            f"    hold time {peer.hold_time};",
            f"    connect retry time {peer.connect_retry};",
            f"    {af} {{",
            "        import all;",
            f"        {export_stmt}",
            f"        next hop self {nhs};",
            "    };",
            "}",
            "",
        ])

    full_config = "\n".join(lines)
    if len(full_config) > MAX_PREVIEW_CHARS:
        preview = full_config[:MAX_PREVIEW_CHARS] + f"\n# ... truncated ({len(full_config):,} bytes total, {total_routes:,} routes)\n"
    else:
        preview = full_config

    return {
        "config": full_config,
        "config_preview": preview,
        "total_routes": total_routes,
        "routes_by_peer": routes_by_peer,
    }


def parse_bird_protocols(raw_text: str) -> dict[str, dict[str, str]]:
    """Parse `birdcl show protocols` table text returned by PyBirdClient.get_protocols_info()."""
    parsed: dict[str, dict[str, str]] = {}
    if not raw_text:
        return parsed
    for line in raw_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("Name ") or stripped.startswith("BIRD "):
            continue
        parts = stripped.split(None, 5)
        if len(parts) < 4:
            continue
        name = parts[0]
        parsed[name] = {
            "proto": parts[1],
            "table": parts[2],
            "state": parts[3],
            "since": parts[4] if len(parts) > 4 else "",
            "info": parts[5] if len(parts) > 5 else "",
        }
    return parsed
