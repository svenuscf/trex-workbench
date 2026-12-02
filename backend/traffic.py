"""Profile compilation and counter normalization. No engine lifecycle operations."""
import ipaddress


def resolve_gateways(client, ports):
    """Refresh L3 neighbours before transmission; always leave service mode off."""
    routed = [p['index'] for p in client.get_port_info()
              if p['index'] in ports and p.get('layer_mode') == 'IPv4']
    if not routed:
        return
    client.set_service_mode(ports=routed, enabled=True)
    try:
        client.resolve(ports=routed, retries=2, verbose=False)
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
    from trex.stl.api import (Ether, Dot1Q, IP, UDP, TCP, Raw, STLPktBuilder,
        STLStream, STLTXCont, STLFlowStats, STLFlowLatencyStats,
        STLVmFlowVar, STLVmWrFlowVar, STLVmFixChecksumHw, CTRexVmInsFixHwCs)
    pkt = Ether()
    if stream.vlan:
        pkt /= Dot1Q(vlan=stream.vlan)
    pkt /= IP(src=stream.src_ip, dst=stream.dst_ip)
    pkt /= UDP(sport=stream.src_port, dport=stream.dst_port) if stream.protocol == 'UDP' else TCP(sport=stream.src_port, dport=stream.dst_port, flags='S')
    pkt /= Raw(b'x' * max(0, stream.frame_size - 4 - len(pkt)))
    vm = []
    if stream.flows > 1:
        end = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.src_ip)) + stream.flows - 1))
        vm = [STLVmFlowVar(name='src', min_value=stream.src_ip, max_value=end, size=4, op='inc'),
              STLVmWrFlowVar(fv_name='src', pkt_offset='IP.src'),
              STLVmFixChecksumHw(l3_offset='IP', l4_offset=stream.protocol,
                  l4_type=CTRexVmInsFixHwCs.L4_TYPE_UDP if stream.protocol == 'UDP' else CTRexVmInsFixHwCs.L4_TYPE_TCP)]
    rate = {'pps': 'pps', 'mbps': 'bps_L1', 'percent': 'percentage'}[stream.unit]
    value = stream.rate * (1e6 if stream.unit == 'mbps' else 1)
    return STLStream(name=f'stream-{stream.id}', packet=STLPktBuilder(pkt=pkt, vm=vm),
                     mode=STLTXCont(**{rate: value}),
                     flow_stats=(STLFlowLatencyStats if stream.latency else STLFlowStats)(pg_id=stream.pg_id))


def compile_astf(entries):
    from trex.astf.api import (ASTFProgram, ASTFProfile, ASTFIPGen, ASTFIPGenDist,
        ASTFIPGenGlobal, ASTFTemplate, ASTFTCPClientTemplate,
        ASTFTCPServerTemplate, ASTFAssociationRule)
    templates = []
    for stream in entries:
        request = b'GET /bench HTTP/1.1\r\nHost: lab\r\n\r\n'
        response = b'x' * stream.response_bytes
        client, server = ASTFProgram(), ASTFProgram()
        client.send(request); client.recv(len(response))
        server.recv(len(request)); server.send(response)
        end = str(ipaddress.IPv4Address(int(ipaddress.IPv4Address(stream.src_ip)) + stream.flows - 1))
        gen = ASTFIPGen(glob=ASTFIPGenGlobal(ip_offset='1.0.0.0'),
            dist_client=ASTFIPGenDist(ip_range=[stream.src_ip, end], distribution='seq'),
            dist_server=ASTFIPGenDist(ip_range=[stream.dst_ip, stream.dst_ip], distribution='seq'))
        templates.append(ASTFTemplate(
            client_template=ASTFTCPClientTemplate(program=client, ip_gen=gen, cps=stream.cps, port=stream.dst_port),
            server_template=ASTFTCPServerTemplate(program=server, assoc=ASTFAssociationRule(port=stream.dst_port)),
            tg_name=f'stream-{stream.id}'))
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
    return row | {key: pg_total(flow, source) for key, source in (
        ('tx_packets', 'tx_pkts'), ('rx_packets', 'rx_pkts'),
        ('tx_pps', 'tx_pps'), ('rx_pps', 'rx_pps'),
        ('tx_bps', 'tx_bps_l1'), ('rx_bps', 'rx_bps_l1'))} | {
        'latency_us': latency.get('latency', {}).get('average') if pg_total(flow, 'rx_pkts') else None,
        'jitter_us': latency.get('latency', {}).get('jitter') if pg_total(flow, 'rx_pkts') else None,
        'latency_errors': latency.get('err_cntrs', {}),
        'rx_by_port': flow.get('rx_pkts', {}), 'active_flows': None,
        'available': bool(flow), 'raw': {'flow': flow, 'latency': latency}}


def port_counter(port, raw):
    stats = value(raw, port['id'])
    return {'port': port['id'], 'link': port['link'], 'state': port['state'],
        **{dest: stats.get(source) for dest, source in (
            ('tx_pps', 'tx_pps'), ('rx_pps', 'rx_pps'), ('tx_packets', 'opackets'),
            ('rx_packets', 'ipackets'), ('tx_bps', 'tx_bps_L1'), ('rx_bps', 'rx_bps_L1'),
            ('tx_errors', 'oerrors'), ('rx_errors', 'ierrors'))}}
