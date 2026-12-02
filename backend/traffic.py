"""Profile compilation and counter normalization. No engine lifecycle operations."""
import ipaddress


def resolve_gateways(client, ports, vlans_by_port=None):
    """Refresh L3 neighbours before transmission; always leave service mode off."""
    routed = [p['index'] for p in client.get_port_info()
              if p['index'] in ports and p.get('layer_mode') == 'IPv4']
    if not routed:
        return
    client.set_service_mode(ports=routed, enabled=True)
    try:
        client.resolve(ports=routed, retries=2, verbose=False)
        if vlans_by_port:
            for port_id in routed:
                for vlan in sorted({v for v in vlans_by_port.get(port_id, ()) if v is not None}):
                    client.resolve(ports=[port_id], retries=2, verbose=False, vlan=vlan)
    finally:
        client.set_service_mode(ports=routed, enabled=False)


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
        STLFlowStats, STLFlowLatencyStats,
        STLVmFlowVar, STLVmWrFlowVar, STLVmFixIpv4, STLVmFixChecksumHw, CTRexVmInsFixHwCs,
    )
    pkt = Ether()
    if stream.vlan:
        pkt /= Dot1Q(vlan=stream.vlan)

    if stream.ip_version == 6:
        pkt /= IPv6(src=stream.src_ip, dst=stream.dst_ip)
    else:
        pkt /= IP(src=stream.src_ip, dst=stream.dst_ip)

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
    if stream.flows > 1:
        if stream.ip_version == 4:
            end = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.src_ip)) + stream.flows - 1))
            vm = [
                STLVmFlowVar(name='src', min_value=stream.src_ip, max_value=end, size=4, op='inc'),
                STLVmWrFlowVar(fv_name='src', pkt_offset='IP.src'),
            ]
            if stream.protocol in ('UDP', 'TCP'):
                vm.append(STLVmFixChecksumHw(
                    l3_offset='IP',
                    l4_offset=stream.protocol,
                    l4_type=CTRexVmInsFixHwCs.L4_TYPE_UDP if stream.protocol == 'UDP' else CTRexVmInsFixHwCs.L4_TYPE_TCP,
                ))
            else:
                vm.append(STLVmFixIpv4(offset='IP'))
        else:
            low32 = int(ipaddress.IPv6Address(stream.src_ip)) & 0xffffffff
            vm = [
                STLVmFlowVar(name='src', min_value=low32, max_value=low32 + stream.flows - 1, size=4, op='inc'),
                STLVmWrFlowVar(fv_name='src', pkt_offset='IPv6.src', offset_fixup=12),
                STLVmFixChecksumHw(
                    l3_offset='IPv6',
                    l4_offset=stream.protocol,
                    l4_type=CTRexVmInsFixHwCs.L4_TYPE_UDP if stream.protocol == 'UDP' else CTRexVmInsFixHwCs.L4_TYPE_TCP,
                ),
            ]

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

    return STLStream(
        name=f'stream-{stream.id}',
        packet=STLPktBuilder(pkt=pkt, vm=vm),
        mode=tx_mode,
        isg=stream.isg_us,
        flow_stats=(STLFlowLatencyStats if stream.latency else STLFlowStats)(pg_id=stream.pg_id),
    )


def compile_astf(entries):
    from trex.astf.api import (
        ASTFProgram, ASTFProfile, ASTFIPGen, ASTFIPGenDist,
        ASTFIPGenGlobal, ASTFTemplate, ASTFTCPClientTemplate,
        ASTFTCPServerTemplate, ASTFAssociationRule,
    )
    templates = []
    for stream in entries:
        request = b'GET /bench HTTP/1.1\r\nHost: lab\r\n\r\n'
        response = b'x' * stream.response_bytes
        client, server = ASTFProgram(), ASTFProgram()
        client.send(request); client.recv(len(response))
        server.recv(len(request)); server.send(response)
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
    return row | {key: pg_total(flow, source) for key, source in (
        ('tx_packets', 'tx_pkts'), ('rx_packets', 'rx_pkts'),
        ('tx_pps', 'tx_pps'), ('rx_pps', 'rx_pps'),
        ('tx_bps', 'tx_bps_l1'), ('rx_bps', 'rx_bps_l1'))} | {
        'drop_packets': drop_pkts,
        'loss_pct': loss_pct,
        'drop_rate_pps': drop_rate_pps,
        'seq_dropped': seq_dropped,
        'latency_us': lat_data.get('average') if rx_pkts else None,
        'jitter_us': lat_data.get('jitter') if rx_pkts else None,
        'latency_min_us': lat_data.get('total_min') if rx_pkts else None,
        'latency_max_us': lat_data.get('total_max') if rx_pkts else None,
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
