"""Profile compilation and counter normalization. No engine lifecycle operations."""
import ipaddress
import math


def resolve_gateways(client, ports, vlans_by_port=None, bgp_ports=None):
    """Refresh L3 neighbours before transmission; preserve filtered BGP service mode if active."""
    routed = [p['index'] for p in client.get_port_info()
              if p['index'] in ports and p.get('layer_mode') == 'IPv4']
    if not routed:
        return
    bgp_set = set(bgp_ports or ())
    client.set_service_mode(ports=routed, enabled=True)
    try:
        client.resolve(ports=routed, retries=2, verbose=False)
        if vlans_by_port:
            for port_id in routed:
                for vlan in sorted({v for v in vlans_by_port.get(port_id, ()) if v is not None}):
                    client.resolve(ports=[port_id], retries=2, verbose=False, vlan=vlan)
    finally:
        plain_ports = [p for p in routed if p not in bgp_set]
        keep_bgp_ports = [p for p in routed if p in bgp_set]
        if plain_ports:
            client.set_service_mode(ports=plain_ports, enabled=False)
        if keep_bgp_ports:
            try:
                from trex.common.trex_client import BGP_MASK, NO_TCP_UDP_MASK
                mask = BGP_MASK | NO_TCP_UDP_MASK
            except ImportError:
                mask = 3
            client.set_service_mode(ports=keep_bgp_ports, enabled=False, filtered=True, mask=mask)


def stream_id(result):
    """v3.08 RC.data collapses a single stream ID to an int, including zero."""
    if isinstance(result, (list, tuple)) and len(result) == 1:
        result = result[0]
    if isinstance(result, int) and not isinstance(result, bool) and result >= 0:
        return result
    raise ValueError(f"Unexpected TRex stream ID response: {result!r}")


def port_pg_ids(client, ports):
    """Refresh engine definitions, including streams left by a failed session."""
    groups = {}
    for port_id in ports:
        port = client.get_port(port_id)
        rc = port.sync_streams()
        if not rc:
            raise RuntimeError(f"Cannot synchronize streams on port {port_id}: {rc}")
        groups[port_id] = {stream.get_pg_id() for stream in port.get_all_streams().values()
                           if stream.get_pg_id() is not None}
    return groups


def compile_stl(stream):
    from trex.stl.api import (
        Ether, Dot1Q, IP, IPv6, UDP, TCP, ICMP, ICMPv6EchoRequest, Raw,
        STLPktBuilder, STLStream, STLTXCont, STLTXSingleBurst, STLTXMultiBurst,
        STLFlowStats, STLFlowLatencyStats, STLScVmRaw,
        STLVmFlowVar, STLVmWrFlowVar, STLVmFixIpv4, STLVmFixChecksumHw, CTRexVmInsFixHwCs,
    )
    try:
        from trex.stl.api import STLStreamDstMAC_PKT
    except ImportError:
        STLStreamDstMAC_PKT = 1

    ether_kwargs = {}
    if getattr(stream, 'src_mac', None):
        ether_kwargs['src'] = stream.src_mac
    if getattr(stream, 'dst_mac', None):
        ether_kwargs['dst'] = stream.dst_mac
    pkt = Ether(**ether_kwargs)

    outer_vlan = getattr(stream, 'outer_vlan', None)
    if outer_vlan and stream.vlan:
        from scapy.layers.l2 import Dot1AD
        pkt /= Dot1AD(vlan=outer_vlan) / Dot1Q(vlan=stream.vlan)
    elif stream.vlan:
        pkt /= Dot1Q(vlan=stream.vlan)

    vxlan_enabled = bool(getattr(stream, 'vxlan_enabled', False))
    if vxlan_enabled:
        from scapy.layers.vxlan import VXLAN
        outer_tos = ((getattr(stream, 'vxlan_dscp', 0) & 0x3f) << 2) | (getattr(stream, 'vxlan_ecn', 0) & 0x03)
        pkt /= IP(
            src=stream.vxlan_src_ip,
            dst=stream.vxlan_dst_ip,
            tos=outer_tos,
            ttl=getattr(stream, 'vxlan_ttl', 64),
        )
        pkt /= UDP(
            sport=getattr(stream, 'vxlan_src_port', 49152),
            dport=getattr(stream, 'vxlan_udp_port', 4789),
        )
        pkt /= VXLAN(flags=0x08, vni=getattr(stream, 'vxlan_vni', 10000))
        pkt /= Ether(
            src=getattr(stream, 'vxlan_inner_src_mac', None) or '02:00:00:00:01:01',
            dst=getattr(stream, 'vxlan_inner_dst_mac', None) or '02:00:00:00:02:02',
        )

    tos_or_tc = ((getattr(stream, 'dscp', 0) & 0x3f) << 2) | (getattr(stream, 'ecn', 0) & 0x03)
    ttl = getattr(stream, 'ttl', 64)
    if stream.ip_version == 6:
        pkt /= IPv6(src=stream.src_ip, dst=stream.dst_ip, tc=tos_or_tc, hlim=ttl)
    else:
        pkt /= IP(src=stream.src_ip, dst=stream.dst_ip, tos=tos_or_tc, ttl=ttl)

    if stream.protocol == 'UDP':
        pkt /= UDP(sport=stream.src_port, dport=stream.dst_port)
    elif stream.protocol == 'TCP':
        pkt /= TCP(sport=stream.src_port, dport=stream.dst_port, flags='S')
    elif stream.protocol == 'ICMP':
        pkt /= ICMP(type=stream.icmp_type, code=stream.icmp_code)
    elif stream.protocol == 'ICMPv6':
        pkt /= ICMPv6EchoRequest(type=stream.icmp_type, code=stream.icmp_code)

    pkt /= Raw(b'x' * max(0, stream.frame_size - 4 - len(pkt)))

    vm = []
    vm_op = getattr(stream, 'vm_op', 'inc') or 'inc'
    dst_flows = int(getattr(stream, 'dst_flows', 1) or 1)
    src_port_count = int(getattr(stream, 'src_port_count', 1) or 1)
    dst_port_count = int(getattr(stream, 'dst_port_count', 1) or 1)
    vm_cache_size = int(getattr(stream, 'vm_cache_size', 0) or 0)

    ip_layer = ('IP:1' if vxlan_enabled else 'IP') if stream.ip_version == 4 else 'IPv6'
    l4_layer = f'{stream.protocol}:1' if (vxlan_enabled and stream.protocol == 'UDP') else stream.protocol

    if stream.flows > 1:
        if stream.ip_version == 4:
            end = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.src_ip)) + stream.flows - 1))
            vm.extend([
                STLVmFlowVar(name='src_ip', min_value=stream.src_ip, max_value=end, size=4, op=vm_op),
                STLVmWrFlowVar(fv_name='src_ip', pkt_offset=f'{ip_layer}.src'),
            ])
        else:
            low32 = int(ipaddress.IPv6Address(stream.src_ip)) & 0xffffffff
            vm.extend([
                STLVmFlowVar(name='src_ip', min_value=low32, max_value=low32 + stream.flows - 1, size=4, op=vm_op),
                STLVmWrFlowVar(fv_name='src_ip', pkt_offset='IPv6.src', offset_fixup=12),
            ])

    if dst_flows > 1:
        if stream.ip_version == 4:
            dend = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.dst_ip)) + dst_flows - 1))
            vm.extend([
                STLVmFlowVar(name='dst_ip', min_value=stream.dst_ip, max_value=dend, size=4, op=vm_op),
                STLVmWrFlowVar(fv_name='dst_ip', pkt_offset=f'{ip_layer}.dst'),
            ])
        else:
            dlow32 = int(ipaddress.IPv6Address(stream.dst_ip)) & 0xffffffff
            vm.extend([
                STLVmFlowVar(name='dst_ip', min_value=dlow32, max_value=dlow32 + dst_flows - 1, size=4, op=vm_op),
                STLVmWrFlowVar(fv_name='dst_ip', pkt_offset='IPv6.dst', offset_fixup=12),
            ])

    if stream.protocol in ('UDP', 'TCP'):
        if src_port_count > 1:
            vm.extend([
                STLVmFlowVar(name='sport', min_value=stream.src_port, max_value=stream.src_port + src_port_count - 1, size=2, op=vm_op),
                STLVmWrFlowVar(fv_name='sport', pkt_offset=f'{l4_layer}.sport'),
            ])
        if dst_port_count > 1:
            vm.extend([
                STLVmFlowVar(name='dport', min_value=stream.dst_port, max_value=stream.dst_port + dst_port_count - 1, size=2, op=vm_op),
                STLVmWrFlowVar(fv_name='dport', pkt_offset=f'{l4_layer}.dport'),
            ])

    if vm:
        if stream.ip_version == 4:
            if not vxlan_enabled and stream.protocol in ('UDP', 'TCP'):
                vm.append(STLVmFixChecksumHw(
                    l3_offset='IP',
                    l4_offset=stream.protocol,
                    l4_type=CTRexVmInsFixHwCs.L4_TYPE_UDP if stream.protocol == 'UDP' else CTRexVmInsFixHwCs.L4_TYPE_TCP,
                ))
            else:
                vm.append(STLVmFixIpv4(offset=ip_layer))
        elif not vxlan_enabled and stream.protocol in ('UDP', 'TCP'):
            vm.append(STLVmFixChecksumHw(
                l3_offset='IPv6',
                l4_offset=stream.protocol,
                l4_type=CTRexVmInsFixHwCs.L4_TYPE_UDP if stream.protocol == 'UDP' else CTRexVmInsFixHwCs.L4_TYPE_TCP,
            ))

    vm_arg = STLScVmRaw(vm, cache_size=vm_cache_size) if (vm and vm_cache_size > 0) else vm

    rate_key = {'pps': 'pps', 'mbps': 'bps_L1', 'percent': 'percentage'}[stream.unit]
    rate_val = stream.rate * (1e6 if stream.unit == 'mbps' else 1)
    if stream.tx_mode == 'single_burst':
        tx_mode = STLTXSingleBurst(total_pkts=stream.total_pkts, **{rate_key: rate_val})
    elif stream.tx_mode == 'multi_burst':
        tx_mode = STLTXMultiBurst(
            pkts_per_burst=stream.burst_pkts,
            ibg=stream.ibg_us,
            count=stream.burst_count,
            **{rate_key: rate_val},
        )
    else:
        tx_mode = STLTXCont(**{rate_key: rate_val})

    fs_mode = getattr(stream, 'flow_stats', None)
    if fs_mode is None:
        fs_mode = 'latency' if stream.latency else 'basic'
    if fs_mode == 'off':
        fs_obj = None
    elif fs_mode == 'latency':
        fs_obj = STLFlowLatencyStats(pg_id=stream.pg_id)
    else:
        fs_obj = STLFlowStats(pg_id=stream.pg_id)

    stream_kwargs = {
        'name': f'stream-{stream.id}',
        'packet': STLPktBuilder(pkt=pkt, vm=vm_arg),
        'mode': tx_mode,
        'isg': stream.isg_us,
        'flow_stats': fs_obj,
    }
    if getattr(stream, 'src_mac', None):
        stream_kwargs['mac_src_override_by_pkt'] = True
    if getattr(stream, 'dst_mac', None):
        stream_kwargs['mac_dst_override_mode'] = STLStreamDstMAC_PKT

    return STLStream(**stream_kwargs)


def compile_astf(entries):
    from trex.astf.api import (
        ASTFProgram, ASTFProfile, ASTFIPGen, ASTFIPGenDist,
        ASTFIPGenGlobal, ASTFTemplate, ASTFTCPClientTemplate,
        ASTFTCPServerTemplate, ASTFAssociationRule,
    )
    templates = []
    for stream in entries:
        request = b'GET /bench HTTP/1.1\r\nHost: lab\r\n\r\n'
        client, server = ASTFProgram(), ASTFProgram()
        client.send(request); client.recv(stream.response_bytes)
        server.recv(len(request))
        remaining = stream.response_bytes
        while remaining > 0:
            chunk = min(65536, remaining)
            server.send(b'x' * chunk)
            remaining -= chunk
        end = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.src_ip)) + stream.flows - 1))
        gen = ASTFIPGen(
            glob=ASTFIPGenGlobal(ip_offset='1.0.0.0'),
            dist_client=ASTFIPGenDist(ip_range=[stream.src_ip, end], distribution='seq'),
            dist_server=ASTFIPGenDist(ip_range=[stream.dst_ip, stream.dst_ip], distribution='seq'),
        )
        templates.append(ASTFTemplate(
            client_template=ASTFTCPClientTemplate(program=client, ip_gen=gen, cps=stream.cps, port=stream.dst_port),
            server_template=ASTFTCPServerTemplate(program=server, assoc=ASTFAssociationRule(port=stream.dst_port)),
            tg_name=f'stream-{stream.id}',
        ))
    return ASTFProfile(default_ip_gen=gen, templates=templates)


def value(mapping, key):
    return mapping.get(key, mapping.get(str(key), {}))


def pg_total(flow, key):
    data = flow.get(key)
    if not isinstance(data, dict):
        return None  # Missing data is unavailable, not a measured zero.
    if 'total' in data:
        return data['total']
    values = [v for k, v in data.items() if str(k).isdigit() and isinstance(v, (int, float))]
    return sum(values) if values else None


def _finite_num(val):
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def bucket_upper_us(start_us: int) -> int:
    """Upper bound (microseconds) of a Cisco TRex logarithmic histogram bucket."""
    if start_us <= 0:
        return 10
    return start_us + (10 ** (len(str(start_us)) - 1))


def summarize_latency_histogram(raw_hist, total_min=None, total_max=None):
    """Normalize a TRex logarithmic latency histogram and estimate percentiles.

    TRex groups packet latencies into logarithmic microsecond bins:
      0 -> [0, 10), 10 -> [10, 20), ..., 90 -> [90, 100), 100 -> [100, 200), ...
    Percentiles are linearly interpolated within the matching bucket and clamped
    to [total_min, total_max] when those measured bounds fall inside that bucket.
    """
    empty = {
        'buckets': [],
        'samples': 0,
        'p50': None,
        'p95': None,
        'p99': None,
        'p999': None,
    }
    if not isinstance(raw_hist, dict) or not raw_hist:
        return empty

    parsed = []
    for k, v in raw_hist.items():
        try:
            start = int(k)
        except (TypeError, ValueError):
            continue
        if start < 0 or isinstance(v, bool) or not isinstance(v, (int, float)):
            continue
        count = int(v)
        if count > 0:
            parsed.append((start, bucket_upper_us(start), count))

    if not parsed:
        return empty

    parsed.sort(key=lambda item: item[0])
    total = sum(item[2] for item in parsed)
    t_min = _finite_num(total_min)
    t_max = _finite_num(total_max)

    buckets = []
    cum = 0
    for start, end, count in parsed:
        cum += count
        buckets.append({
            'start_us': start,
            'end_us': end,
            'count': count,
            'pct': round((count / total) * 100.0, 3),
            'cum_pct': round((cum / total) * 100.0, 3),
        })

    def percentile(q: float) -> float:
        target = (q / 100.0) * total
        seen = 0
        for start, end, count in parsed:
            if seen + count >= target:
                frac = max(0.0, min(1.0, (target - seen) / count))
                lo = float(start)
                hi = float(end)
                if t_min is not None and start <= t_min <= end:
                    lo = max(lo, t_min)
                if t_max is not None and start <= t_max <= end:
                    hi = min(hi, t_max)
                if hi < lo:
                    lo, hi = float(start), float(end)
                return round(lo + frac * (hi - lo), 1)
            seen += count
        last_start, last_end, _ = parsed[-1]
        if t_max is not None and last_start <= t_max <= last_end:
            return round(t_max, 1)
        return float(last_end)

    return {
        'buckets': buckets,
        'samples': total,
        'p50': percentile(50.0),
        'p95': percentile(95.0),
        'p99': percentile(99.0),
        'p999': percentile(99.9),
    }


def demo_latency_histogram(rx_count: int, stream_id: int = 1):
    """Build a deterministic synthetic TRex latency histogram summing to rx_count."""
    if rx_count <= 0:
        return {
            'buckets': [],
            'samples': 0,
            'min_us': None,
            'max_us': None,
            'last_max_us': None,
            'p50': None,
            'p95': None,
            'p99': None,
            'p999': None,
            'raw_histogram': {},
        }

    # Right-skewed switch/router profile across authentic TRex bucket boundaries.
    if stream_id % 2 == 1:
        weights = [(0, 0.06), (10, 0.56), (20, 0.24), (30, 0.09), (40, 0.034), (50, 0.0115), (100, 0.004), (200, 0.0005)]
    else:
        weights = [(0, 0.04), (10, 0.48), (20, 0.30), (30, 0.11), (40, 0.045), (50, 0.018), (100, 0.006), (200, 0.001)]

    raw_hist = {}
    allocated = 0
    for start, w in weights:
        cnt = int(rx_count * w)
        if cnt > 0:
            raw_hist[start] = cnt
            allocated += cnt
    # Place any rounding remainder into the modal 10-20 us bucket so totals match rx_count.
    remainder = rx_count - allocated
    if remainder > 0:
        raw_hist[10] = raw_hist.get(10, 0) + remainder

    keys = sorted(raw_hist.keys())
    lowest = keys[0]
    highest = keys[-1]
    min_us = round(lowest + (8.2 if lowest == 0 else 1.4 + (stream_id % 3) * 0.3), 1)
    max_us = round(highest + (bucket_upper_us(highest) - highest) * 0.62, 1)
    last_max_us = round(max(min_us, max_us - (bucket_upper_us(highest) - highest) * 0.22), 1)

    summary = summarize_latency_histogram(raw_hist, total_min=min_us, total_max=max_us)
    return summary | {
        'min_us': min_us,
        'max_us': max_us,
        'last_max_us': last_max_us,
        'raw_histogram': raw_hist,
    }


def stl_counter(row, raw):
    flow = value(raw.get('flow_stats', {}), row['pg_id'])
    latency = value(raw.get('latency', {}), row['pg_id'])
    lat_data = latency.get('latency', {}) if isinstance(latency, dict) else {}
    err_cntrs = latency.get('err_cntrs', {}) if isinstance(latency, dict) else {}
    tx_pkts = pg_total(flow, 'tx_pkts')
    rx_pkts = pg_total(flow, 'rx_pkts')
    tx_pps = pg_total(flow, 'tx_pps')
    rx_pps = pg_total(flow, 'rx_pps')
    drop_pkts = max(0, tx_pkts - rx_pkts) if (tx_pkts is not None and rx_pkts is not None) else None
    loss_pct = (drop_pkts / tx_pkts * 100.0) if (drop_pkts is not None and tx_pkts > 0) else None
    drop_rate_pps = max(0.0, tx_pps - rx_pps) if (tx_pps is not None and rx_pps is not None) else None
    seq_dropped = err_cntrs.get('dropped') if (row.get('latency') and isinstance(err_cntrs, dict) and 'dropped' in err_cntrs) else None

    has_lat = bool(row.get('latency') and rx_pkts)
    lat_avg = _finite_num(lat_data.get('average')) if has_lat else None
    lat_jit = _finite_num(lat_data.get('jitter')) if has_lat else None
    lat_min = _finite_num(lat_data.get('total_min')) if has_lat else None
    lat_max = _finite_num(lat_data.get('total_max')) if has_lat else None
    lat_last_max = _finite_num(lat_data.get('last_max')) if has_lat else None
    hist_summary = (
        summarize_latency_histogram(lat_data.get('histogram'), total_min=lat_min, total_max=lat_max)
        if has_lat
        else summarize_latency_histogram({})
    )

    return row | {key: pg_total(flow, source) for key, source in (
        ('tx_packets', 'tx_pkts'), ('rx_packets', 'rx_pkts'),
        ('tx_pps', 'tx_pps'), ('rx_pps', 'rx_pps'),
        ('tx_bps', 'tx_bps_l1'), ('rx_bps', 'rx_bps_l1'))} | {
        'drop_packets': drop_pkts,
        'loss_pct': loss_pct,
        'drop_rate_pps': drop_rate_pps,
        'seq_dropped': seq_dropped,
        'latency_us': lat_avg,
        'jitter_us': lat_jit,
        'latency_min_us': lat_min,
        'latency_max_us': lat_max,
        'latency_last_max_us': lat_last_max,
        'latency_p50_us': hist_summary['p50'],
        'latency_p95_us': hist_summary['p95'],
        'latency_p99_us': hist_summary['p99'],
        'latency_p999_us': hist_summary['p999'],
        'latency_samples': hist_summary['samples'],
        'latency_histogram': hist_summary['buckets'],
        'latency_errors': err_cntrs,
        'rx_by_port': flow.get('rx_pkts', {}), 'active_flows': None,
        'available': bool(flow), 'raw': {'flow': flow, 'latency': latency}}


def port_counter(port, raw):
    stats = value(raw, port['id'])
    return {'port': port['id'], 'link': port['link'], 'state': port['state'],
        **{dest: stats.get(source) for dest, source in (
            ('tx_pps', 'tx_pps'), ('rx_pps', 'rx_pps'), ('tx_packets', 'opackets'),
            ('rx_packets', 'ipackets'), ('tx_bps', 'tx_bps_L1'), ('rx_bps', 'rx_bps_L1'),
            ('tx_errors', 'oerrors'), ('rx_errors', 'ierrors'))}}
