"""RFC-compliant network address policy for TRex Workbench.

Single source of truth for allowed/blocked IPv4 and IPv6 endpoints across
STL/ASTF traffic profiles, VXLAN VTEPs, Endpoint Groups, and BIRD BGP peers/routes.

Precedence (highest to lowest):
  1. Immutable RFC reserved floor (0/8, 127/8, 169.254/16, 224/4 non-mcast,
     240/4; ::/128, ::1/128, fe80::/10, ff00::/8 non-mcast) — always rejected.
  2. Host-enforced TREX_GUI_DENY_CIDRS — always rejected; browser cannot override.
  3. Built-in RFC lab/benchmark defaults (unless TREX_GUI_STRICT_ALLOW_CIDRS=1)
     + host-enforced TREX_GUI_ALLOW_CIDRS
     + operator session overrides (custom CIDRs or confirmed allow_public).
"""
from __future__ import annotations

import ipaddress
import os
import re
import threading
from typing import Any

# Built-in RFC defaults (unicast) with explicit RFC provenance.
DEFAULT_ALLOW_V4_SPECS: tuple[tuple[str, str], ...] = (
    ("10.0.0.0/8", "RFC 1918 Private"),
    ("172.16.0.0/12", "RFC 1918 Private"),
    ("192.168.0.0/16", "RFC 1918 Private"),
    ("100.64.0.0/10", "RFC 6598 Shared / CGNAT"),
    ("198.18.0.0/15", "RFC 2544 Benchmarking"),
    ("192.0.2.0/24", "RFC 5737 TEST-NET-1"),
    ("198.51.100.0/24", "RFC 5737 TEST-NET-2"),
    ("203.0.113.0/24", "RFC 5737 TEST-NET-3"),
    ("20.0.0.0/24", "Legacy TRex default"),
)

DEFAULT_ALLOW_V6_SPECS: tuple[tuple[str, str], ...] = (
    ("fc00::/7", "RFC 4193 ULA"),
    ("2001:db8::/32", "RFC 3849 Documentation"),
    ("2001:2::/48", "RFC 5180 Benchmarking"),
    ("3fff::/20", "RFC 9637 Documentation"),
)

MCAST_NET_V4 = ipaddress.IPv4Network("239.0.0.0/8")   # RFC 2365 Admin-Scoped
MCAST_NET_V6 = ipaddress.IPv6Network("ff05::/16")     # RFC 4291 Site-Local

# Immutable RFC safety floor — never permitted even with allow_public=True.
RESERVED_V4: tuple[tuple[ipaddress.IPv4Network, str], ...] = (
    (ipaddress.IPv4Network("0.0.0.0/8"), "RFC 1122 'this network'"),
    (ipaddress.IPv4Network("127.0.0.0/8"), "RFC 1122 loopback"),
    (ipaddress.IPv4Network("169.254.0.0/16"), "RFC 3927 link-local"),
    (ipaddress.IPv4Network("224.0.0.0/4"), "RFC 5771 multicast"),
    (ipaddress.IPv4Network("240.0.0.0/4"), "RFC 1112 reserved / broadcast"),
)

RESERVED_V6: tuple[tuple[ipaddress.IPv6Network, str], ...] = (
    (ipaddress.IPv6Network("::/128"), "RFC 4291 unspecified"),
    (ipaddress.IPv6Network("::1/128"), "RFC 4291 loopback"),
    (ipaddress.IPv6Network("fe80::/10"), "RFC 4291 link-local"),
    (ipaddress.IPv6Network("ff00::/8"), "RFC 4291 multicast"),
)

DEFAULT_ALLOW_V4: tuple[ipaddress.IPv4Network, ...] = tuple(
    ipaddress.IPv4Network(cidr) for cidr, _ in DEFAULT_ALLOW_V4_SPECS
)
DEFAULT_ALLOW_V6: tuple[ipaddress.IPv6Network, ...] = tuple(
    ipaddress.IPv6Network(cidr) for cidr, _ in DEFAULT_ALLOW_V6_SPECS
)

MAX_SESSION_CIDRS = 64
_SPLIT_RE = re.compile(r"[\s,;]+")

_lock = threading.RLock()
_session_allow_v4: list[ipaddress.IPv4Network] = []
_session_allow_v6: list[ipaddress.IPv6Network] = []
_session_allow_public: bool = False


def _parse_env_cidrs(env_name: str) -> tuple[list[ipaddress.IPv4Network], list[ipaddress.IPv6Network], list[str]]:
    raw = os.getenv(env_name, "").strip()
    v4: list[ipaddress.IPv4Network] = []
    v6: list[ipaddress.IPv6Network] = []
    invalid: list[str] = []
    if not raw:
        return v4, v6, invalid
    for token in _SPLIT_RE.split(raw):
        token = token.strip()
        if not token:
            continue
        try:
            net = ipaddress.ip_network(token, strict=False)
        except ValueError:
            invalid.append(f"{env_name}: {token}")
            continue
        if net.version == 4:
            if net not in v4:
                v4.append(net)
        else:
            if net not in v6:
                v6.append(net)
    return v4, v6, invalid


def strict_mode() -> bool:
    return os.getenv("TREX_GUI_STRICT_ALLOW_CIDRS", "0").strip() == "1"


def _effective_lists() -> dict[str, Any]:
    strict = strict_mode()
    env_allow_v4, env_allow_v6, bad_allow = _parse_env_cidrs("TREX_GUI_ALLOW_CIDRS")
    deny_v4, deny_v6, bad_deny = _parse_env_cidrs("TREX_GUI_DENY_CIDRS")
    with _lock:
        sess_v4 = [] if strict else list(_session_allow_v4)
        sess_v6 = [] if strict else list(_session_allow_v6)
        allow_public = False if strict else _session_allow_public

    base_v4 = [] if strict else list(DEFAULT_ALLOW_V4)
    base_v6 = [] if strict else list(DEFAULT_ALLOW_V6)

    allow_v4: list[ipaddress.IPv4Network] = []
    for n in (*base_v4, *env_allow_v4, *sess_v4):
        if n not in allow_v4:
            allow_v4.append(n)

    allow_v6: list[ipaddress.IPv6Network] = []
    for n in (*base_v6, *env_allow_v6, *sess_v6):
        if n not in allow_v6:
            allow_v6.append(n)

    return {
        "strict": strict,
        "base_v4": base_v4,
        "base_v6": base_v6,
        "env_allow_v4": env_allow_v4,
        "env_allow_v6": env_allow_v6,
        "session_allow_v4": sess_v4,
        "session_allow_v6": sess_v6,
        "allow_v4": allow_v4,
        "allow_v6": allow_v6,
        "deny_v4": deny_v4,
        "deny_v6": deny_v6,
        "allow_public": allow_public,
        "invalid_entries": bad_allow + bad_deny,
    }


def reset_session_policy() -> None:
    """Clear operator session overrides (used by tests and explicit resets)."""
    global _session_allow_public
    with _lock:
        _session_allow_v4.clear()
        _session_allow_v6.clear()
        _session_allow_public = False


def update_session_policy(
    session_allow_cidrs: list[str],
    allow_public: bool,
    confirmation: str | None = None,
) -> dict[str, Any]:
    """Update runtime operator overrides for custom/public test prefixes."""
    global _session_allow_public
    if strict_mode():
        raise ValueError(
            "Host is running with TREX_GUI_STRICT_ALLOW_CIDRS=1; browser session overrides are disabled."
        )
    if allow_public and confirmation != "ALLOW_PUBLIC":
        raise ValueError("Explicit confirmation ('ALLOW_PUBLIC') is required to allow any routable public IP.")
    if len(session_allow_cidrs) > MAX_SESSION_CIDRS:
        raise ValueError(f"At most {MAX_SESSION_CIDRS} custom session CIDRs are supported.")

    deny_v4, deny_v6, _ = _parse_env_cidrs("TREX_GUI_DENY_CIDRS")
    parsed_v4: list[ipaddress.IPv4Network] = []
    parsed_v6: list[ipaddress.IPv6Network] = []

    for raw in session_allow_cidrs:
        token = raw.strip()
        if not token:
            continue
        try:
            net = ipaddress.ip_network(token, strict=False)
        except ValueError as exc:
            raise ValueError(f"Invalid CIDR or IP address: {token!r}") from exc

        if net.version == 4:
            if net.prefixlen < 8:
                raise ValueError(
                    f"Custom IPv4 prefix {net} is broader than /8; use a specific prefix or the explicit 'Allow any public IP' override."
                )
            for res_net, reason in RESERVED_V4:
                if net.subnet_of(res_net):
                    raise ValueError(f"Custom CIDR {net} cannot override RFC reserved range {res_net} ({reason}).")
            for dnet in deny_v4:
                if net.subnet_of(dnet):
                    raise ValueError(f"Custom CIDR {net} is blocked by host TREX_GUI_DENY_CIDRS ({dnet}).")
            if net not in parsed_v4:
                parsed_v4.append(net)
        else:
            if net.prefixlen < 16:
                raise ValueError(
                    f"Custom IPv6 prefix {net} is broader than /16; use a specific prefix or the explicit 'Allow any public IP' override."
                )
            for res_net, reason in RESERVED_V6:
                if net.subnet_of(res_net):
                    raise ValueError(f"Custom CIDR {net} cannot override RFC reserved range {res_net} ({reason}).")
            for dnet in deny_v6:
                if net.subnet_of(dnet):
                    raise ValueError(f"Custom CIDR {net} is blocked by host TREX_GUI_DENY_CIDRS ({dnet}).")
            if net not in parsed_v6:
                parsed_v6.append(net)

    with _lock:
        _session_allow_v4[:] = parsed_v4
        _session_allow_v6[:] = parsed_v6
        _session_allow_public = bool(allow_public)
    return policy_snapshot()


def policy_snapshot() -> dict[str, Any]:
    """Return a JSON-serializable view of the live network policy for /api/state."""
    eff = _effective_lists()
    return {
        "strict": eff["strict"],
        "session_override_allowed": not eff["strict"],
        "allow_public": eff["allow_public"],
        "default_v4": [{"cidr": c, "rfc": r} for c, r in DEFAULT_ALLOW_V4_SPECS] if not eff["strict"] else [],
        "default_v6": [{"cidr": c, "rfc": r} for c, r in DEFAULT_ALLOW_V6_SPECS] if not eff["strict"] else [],
        "env_allow_v4": [str(n) for n in eff["env_allow_v4"]],
        "env_allow_v6": [str(n) for n in eff["env_allow_v6"]],
        "session_allow_v4": [str(n) for n in eff["session_allow_v4"]],
        "session_allow_v6": [str(n) for n in eff["session_allow_v6"]],
        "allow_v4": [str(n) for n in eff["allow_v4"]],
        "allow_v6": [str(n) for n in eff["allow_v6"]],
        "mcast_v4": str(MCAST_NET_V4),
        "mcast_v6": str(MCAST_NET_V6),
        "deny_v4": [str(n) for n in eff["deny_v4"]],
        "deny_v6": [str(n) for n in eff["deny_v6"]],
        "reserved_v4": [{"cidr": str(n), "rfc": r} for n, r in RESERVED_V4],
        "reserved_v6": [{"cidr": str(n), "rfc": r} for n, r in RESERVED_V6],
        "invalid_entries": eff["invalid_entries"],
    }


def _check_reserved_and_deny(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address,
    label: str,
    allow_multicast: bool,
    eff: dict[str, Any],
) -> bool:
    """Validate against immutable RFC reserved floor and TREX_GUI_DENY_CIDRS.

    Returns True if addr is an allowed multicast address (caller skips unicast check).
    """
    if addr.version == 4:
        for dnet in eff["deny_v4"]:
            if addr in dnet:
                raise ValueError(f"{label} ({addr}) is blocked by host policy TREX_GUI_DENY_CIDRS ({dnet}).")
        if allow_multicast and addr in MCAST_NET_V4:
            return True
        for rnet, reason in RESERVED_V4:
            if addr in rnet:
                if rnet == ipaddress.IPv4Network("224.0.0.0/4") and allow_multicast:
                    raise ValueError(
                        f"{label} ({addr}) must use administratively scoped multicast {MCAST_NET_V4} (RFC 2365)."
                    )
                raise ValueError(f"{label} ({addr}) is in RFC reserved range {rnet} ({reason}) and cannot be used.")
        return False

    for dnet in eff["deny_v6"]:
        if addr in dnet:
            raise ValueError(f"{label} ({addr}) is blocked by host policy TREX_GUI_DENY_CIDRS ({dnet}).")
    if allow_multicast and addr in MCAST_NET_V6:
        return True
    for rnet, reason in RESERVED_V6:
        if addr in rnet:
            if rnet == ipaddress.IPv6Network("ff00::/8") and allow_multicast:
                raise ValueError(
                    f"{label} ({addr}) must use site-local multicast {MCAST_NET_V6} (RFC 4291)."
                )
            raise ValueError(f"{label} ({addr}) is in RFC reserved range {rnet} ({reason}) and cannot be used.")
    return False


def _outside_hint(ip_version: int, allow_multicast: bool, eff: dict[str, Any]) -> str:
    if eff["strict"]:
        return "Host runs with TREX_GUI_STRICT_ALLOW_CIDRS=1; update TREX_GUI_ALLOW_CIDRS on the host."
    if ip_version == 4:
        base = "RFC 1918 (10/8, 172.16/12, 192.168/16), RFC 6598 (100.64/10), RFC 2544 (198.18/15), or RFC 5737 test-nets"
        if allow_multicast:
            base += ", or 239/8 UDP multicast"
    else:
        base = "RFC 4193 (fc00::/7), RFC 3849 (2001:db8::/32), RFC 5180 (2001:2::/48), or RFC 9637 (3fff::/20)"
        if allow_multicast:
            base += ", or ff05::/16 UDP multicast"
    return (
        f"Use {base} — or add a custom CIDR / enable public override in System & access "
        "(or set TREX_GUI_ALLOW_CIDRS on the host)."
    )


def validate_ip(raw: str, ip_version: int, label: str, *, allow_multicast: bool = False) -> str:
    """Validate a single IPv4 or IPv6 address against the live network policy."""
    try:
        addr = ipaddress.ip_address(raw.strip())
    except ValueError as exc:
        raise ValueError(f"{label} must be a valid IPv{ip_version} address") from exc
    if addr.version != ip_version:
        raise ValueError(f"{label} must be an IPv{ip_version} address")

    eff = _effective_lists()
    is_mcast = _check_reserved_and_deny(addr, label, allow_multicast, eff)
    if is_mcast:
        return str(addr)

    if eff["allow_public"]:
        return str(addr)

    allowed = eff["allow_v4"] if ip_version == 4 else eff["allow_v6"]
    if not any(addr in n for n in allowed):
        raise ValueError(f"{label} ({addr}) is outside allowed networks. {_outside_hint(ip_version, allow_multicast, eff)}")
    return str(addr)


def _range_overlaps_net(start_int: int, end_int: int, net: ipaddress.IPv4Network | ipaddress.IPv6Network) -> bool:
    return start_int <= int(net.broadcast_address) and end_int >= int(net.network_address)


def validate_ip_range(start_raw: str, count: int, ip_version: int, label: str) -> None:
    """Validate a contiguous host IP sweep [start, start + count - 1]."""
    if count <= 1:
        return
    addr = ipaddress.ip_address(start_raw.strip())
    if addr.version != ip_version:
        raise ValueError(f"{label} must be an IPv{ip_version} address")

    max_int = (1 << 32) - 1 if ip_version == 4 else (1 << 128) - 1
    start_int = int(addr)
    end_int = start_int + count - 1
    if end_int > max_int:
        raise ValueError(f"{label} ({count} addresses from {addr}) overflows IPv{ip_version} address space.")
    if ip_version == 6:
        low32 = start_int & 0xFFFFFFFF
        if low32 + count - 1 > 0xFFFFFFFF:
            raise ValueError(f"{label} overflows the lower 32 bits of the IPv6 address.")

    end_addr = ipaddress.ip_address(end_int)
    eff = _effective_lists()

    # Check deny + immutable RFC reserved overlap across the entire range.
    deny_nets = eff["deny_v4"] if ip_version == 4 else eff["deny_v6"]
    for dnet in deny_nets:
        if _range_overlaps_net(start_int, end_int, dnet):
            raise ValueError(
                f"{label} ({addr}–{end_addr}) crosses host-blocked TREX_GUI_DENY_CIDRS ({dnet})."
            )
    reserved_nets = RESERVED_V4 if ip_version == 4 else RESERVED_V6
    for rnet, reason in reserved_nets:
        if _range_overlaps_net(start_int, end_int, rnet):
            raise ValueError(
                f"{label} ({addr}–{end_addr}) crosses RFC reserved range {rnet} ({reason})."
            )

    if eff["allow_public"]:
        return

    allowed = eff["allow_v4"] if ip_version == 4 else eff["allow_v6"]
    if not any(addr in n and end_addr in n for n in allowed):
        raise ValueError(
            f"{label} ({count} addresses from {addr} to {end_addr}) leaves the allowed network range."
        )


def validate_prefix_range(
    start_prefix: str, count: int, ip_version: int, label: str
) -> ipaddress.IPv4Network | ipaddress.IPv6Network:
    """Validate a BGP route pool of `count` contiguous prefixes starting at `start_prefix`."""
    try:
        net = ipaddress.ip_network(start_prefix.strip(), strict=False)
    except ValueError as exc:
        raise ValueError(f"{label}: invalid CIDR {start_prefix!r}") from exc
    if net.version != ip_version:
        raise ValueError(f"{label}: start_prefix must be IPv{ip_version}")

    max_int = (1 << 32) - 1 if ip_version == 4 else (1 << 128) - 1
    start_int = int(net.network_address)
    end_int = start_int + (count * net.num_addresses) - 1
    if end_int > max_int:
        raise ValueError(f"{label}: {count} prefixes from {net} overflow IPv{ip_version} space.")

    eff = _effective_lists()
    deny_nets = eff["deny_v4"] if ip_version == 4 else eff["deny_v6"]
    for dnet in deny_nets:
        if _range_overlaps_net(start_int, end_int, dnet):
            raise ValueError(f"{label}: prefix range overlaps host-blocked TREX_GUI_DENY_CIDRS ({dnet}).")

    reserved_nets = RESERVED_V4 if ip_version == 4 else RESERVED_V6
    for rnet, reason in reserved_nets:
        if _range_overlaps_net(start_int, end_int, rnet):
            raise ValueError(f"{label}: prefix range overlaps RFC reserved range {rnet} ({reason}).")

    if not eff["allow_public"]:
        allowed = eff["allow_v4"] if ip_version == 4 else eff["allow_v6"]
        parent = next((n for n in allowed if net.subnet_of(n)), None)
        if parent is None:
            raise ValueError(f"{label}: {net} is outside allowed networks. {_outside_hint(ip_version, False, eff)}")
        if end_int > int(parent.broadcast_address):
            raise ValueError(f"{label}: {count} prefixes from {net} exceed allowed parent {parent}.")

    return net
