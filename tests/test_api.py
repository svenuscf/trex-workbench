import importlib
import time

import pytest
from fastapi.testclient import TestClient

api = importlib.import_module('backend.app')
netpolicy = importlib.import_module('backend.netpolicy')


@pytest.fixture
def client(monkeypatch, tmp_path):
    netpolicy.reset_session_policy()
    monkeypatch.delenv('TREX_GUI_ALLOW_CIDRS', raising=False)
    monkeypatch.delenv('TREX_GUI_DENY_CIDRS', raising=False)
    monkeypatch.delenv('TREX_GUI_STRICT_ALLOW_CIDRS', raising=False)
    monkeypatch.setattr(api, 'bench', api.Bench())
    monkeypatch.setattr(api, 'REPORTS', tmp_path)
    monkeypatch.setattr(api, 'LIVE_ENABLED', False)
    with TestClient(api.app, headers={'X-TRex-Workbench': '1'}) as c:
        yield c
    netpolicy.reset_session_policy()


def connect(c, mode='STL'):
    response = c.post('/api/connect', json={'driver': 'demo', 'mode': mode})
    assert response.status_code == 200
    assert response.json()['owned'] == []
    assert not response.json()['running']


def prepare(c, mode='STL', **changes):
    connect(c, mode)
    assert c.post('/api/acquire', json={'ports': [0, 1]}).status_code == 200
    profile = {'duration': 1, **changes}
    if mode == 'ASTF':
        profile.update(protocol='TCP', latency=False)
    return c.post('/api/profile', json=profile)


@pytest.mark.parametrize('mode', ['STL', 'ASTF'])
def test_bounded_demo_run_and_report(client, mode):
    assert prepare(client, mode).status_code == 200
    assert client.post('/api/start', json={}).status_code == 422
    started = client.post('/api/start', json={'confirmation': 'START'}).json()
    assert started['running']
    assert client.post('/api/release').status_code == 409
    assert client.post('/api/connect', json={'mode': 'STL'}).status_code == 409
    api.bench.started -= 2
    api.bench.previous_tick -= 2
    finished = client.get('/api/state').json()
    assert not finished['running']
    assert finished['metrics']['tx_packets'] > 0
    assert 'synthetic' in finished['last_result']
    result = client.post('/api/report').json()
    report = client.get(result['url'])
    assert report.status_code == 200
    assert report.json()['driver'] == 'demo'
    assert 'Synthetic' in report.json()['raw']['source']
    assert client.get('/api/reports/not-a-report').status_code == 404


@pytest.mark.parametrize('profile', [
    {'src_ip': '127.0.0.1'}, {'src_ip': '169.254.1.10'}, {'dst_ip': '8.8.8.8'},
    {'rate': 15_000_000}, {'rate': 101, 'unit': 'percent'}, {'rate': 10001, 'unit': 'mbps'},
    {'duration': 301}, {'protocol': 'TCP', 'latency': True},
    {'ports': [0, 0]}, {'src_ip': '10.255.255.255', 'flows': 2},
])
def test_profile_limits(client, profile):
    connect(client)
    assert client.post('/api/profile', json=profile).status_code == 422


def test_full_10g_line_rate_and_env_cap_override(client, monkeypatch):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    # Full 100% line rate and 10,000 Mbps succeed by default on 10G ports
    assert client.post('/api/profile', json={'streams': [
        {'id': 1, 'port': 0, 'pg_id': 5001, 'rate': 100, 'unit': 'percent'},
        {'id': 2, 'port': 1, 'pg_id': 5002, 'rate': 10000, 'unit': 'mbps'},
    ]}).status_code == 200
    # 1 Mpps @ 1500B exceeds 10G L1 (121.6%) and must be rejected
    assert client.post('/api/profile', json={'streams': [
        {'id': 1, 'port': 0, 'pg_id': 5001, 'rate': 1_000_000, 'unit': 'pps', 'frame_size': 1500},
    ]}).status_code == 422
    # Deployment env override enforces a tighter cap
    monkeypatch.setenv('TREX_GUI_MAX_PERCENT', '1')
    assert client.post('/api/profile', json={'streams': [
        {'id': 1, 'port': 0, 'pg_id': 5001, 'rate': 2, 'unit': 'percent'},
    ]}).status_code == 422


def test_ownership_links_and_pairs(client):
    connect(client)
    assert client.post('/api/start', json={'confirmation': 'START'}).status_code == 409
    assert client.post('/api/profile', json={}).status_code == 409
    client.post('/api/acquire', json={'ports': [2]})
    assert client.post('/api/profile', json={'ports': [2]}).status_code == 409
    connect(client, 'ASTF')
    client.post('/api/acquire', json={'ports': [0, 1]})
    assert client.post('/api/profile', json={'ports': [0], 'protocol': 'TCP', 'latency': False}).status_code == 422


def test_local_control_guards_and_live_lock(client):
    assert client.post('/api/connect', json={}, headers={'Origin': 'https://untrusted.example'}).status_code == 403
    assert client.get('/api/state', headers={'Host': 'untrusted.example'}).status_code == 403
    with TestClient(api.app) as no_header:
        assert no_header.post('/api/connect', json={}).status_code == 403
    connect(client)
    api.bench.driver = 'live'
    assert client.post('/api/acquire', json={'ports': [0]}).status_code == 403


def test_do_not_adopt_other_operators_run(client):
    class OtherRun:
        def get_port_info(self): return [{'index': 0, 'link': 'UP', 'status': 'TRANSMITTING'}]
        def get_acquired_ports(self): return []
        def get_stats(self, ports):
            assert ports == [0]
            return {}
        def get_active_ports(self): return [0]
    api.bench.connected = True
    api.bench.driver = 'live'
    api.bench.client = OtherRun()
    state = client.get('/api/state').json()
    assert not state['running']
    assert state['ports'][0]['link']
    assert state['ports'][0]['state'] == 'TRANSMITTING'


def test_multi_stream_compile_and_counters(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [{'id': 11, 'port': 0, 'pg_id': 1011, 'rate': 1000},
               {'id': 12, 'port': 0, 'pg_id': 1012, 'rate': 2000},
               {'id': 13, 'port': 1, 'pg_id': 1013, 'rate': 4000, 'enabled': False}]
    result = client.post('/api/profile', json={'streams': streams}).json()
    assert result['profile']['ports'] == [0]  # No start on a port containing only disabled streams.
    assert [s['pg_id'] for s in result['stream_stats']] == [1011, 1012]
    assert [s['stream_id'] for s in result['stream_stats']] == [0, 1]
    client.post('/api/start', json={'confirmation': 'START'})
    api.bench.started -= 2
    api.bench.previous_tick -= 2
    result = client.get('/api/state').json()
    tx0, tx1 = result['stream_stats'][0]['tx_packets'], result['stream_stats'][1]['tx_packets']
    assert tx1 in (tx0 * 2, tx0 * 2 + 1)
    assert result['port_stats'][0]['tx_packets'] == sum(r['tx_packets'] for r in result['stream_stats'])
    assert result['port_stats'][1]['tx_packets'] == 0
    assert client.post('/api/stop').json()['running'] is False


@pytest.mark.parametrize('streams', [
    [{'id': 1, 'pg_id': 5}, {'id': 1, 'pg_id': 6}],
    [{'id': 1, 'pg_id': 5}, {'id': 2, 'pg_id': 5}],
    [{'id': 1, 'pg_id': 5, 'enabled': False}],
    [{'id': 1, 'pg_id': 5, 'rate': 60, 'unit': 'percent'}, {'id': 2, 'pg_id': 6, 'rate': 50, 'unit': 'percent'}],
    [{'id': 1, 'pg_id': 5, 'port': 2}],
])
def test_invalid_stream_configurations(client, streams):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    assert client.post('/api/profile', json={'streams': streams}).status_code == 422


def test_astf_multiple_templates_and_associations(client):
    connect(client, 'ASTF')
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [{'id': i, 'pg_id': 1000+i, 'protocol': 'TCP', 'latency': False, 'dst_port': 79+i} for i in (1, 2)]
    profile = {'protocol': 'TCP', 'latency': False, 'streams': streams}
    result = client.post('/api/profile', json=profile)
    assert result.status_code == 200
    assert [r['tg_name'] for r in result.json()['stream_stats']] == ['stream-1', 'stream-2']
    streams[1]['dst_port'] = 80
    assert client.post('/api/profile', json=profile).status_code == 422


def test_live_pg_counter_normalization():
    from backend.traffic import stl_counter
    raw = {'flow_stats': {1001: {'tx_pkts': {0: 100, 'total': 100}, 'rx_pkts': {1: 99, 'total': 99},
                                 'tx_pps': {'total': 100}, 'rx_pps': {'total': 98}}},
           'latency': {1001: {'latency': {'average': 12, 'jitter': .4, 'total_min': 8, 'total_max': 25},
                              'err_cntrs': {'dropped': 1, 'out_of_order': 0, 'dup': 0}}}}
    result = stl_counter({'pg_id': 1001, 'latency': True}, raw)
    assert result['tx_packets'] == 100 and result['rx_packets'] == 99
    assert result['drop_packets'] == 1
    assert result['loss_pct'] == pytest.approx(1.0)
    assert result['drop_rate_pps'] == 2.0
    assert result['seq_dropped'] == 1
    assert result['rx_by_port'][1] == 99
    assert result['latency_us'] == 12
    assert result['latency_min_us'] == 8 and result['latency_max_us'] == 25
    assert result['rx_bps'] is None
    assert not stl_counter({'pg_id': 1002, 'latency': False}, raw)['available']


def test_no_received_packets_has_no_latency_measurement():
    from backend.traffic import stl_counter
    result = stl_counter({'pg_id': 1001}, {
        'flow_stats': {1001: {'rx_pkts': {'total': 0}}},
        'latency': {1001: {'latency': {'average': 0, 'jitter': 0}}}})
    assert result['latency_us'] is None and result['jitter_us'] is None


@pytest.mark.parametrize('fail', [False, True])
def test_gateway_preflight_restores_normal_mode_on_failure(fail):
    from backend.traffic import resolve_gateways
    calls = []
    class SDK:
        def get_port_info(self):
            return [{'index': 0, 'layer_mode': 'IPv4'}, {'index': 1, 'layer_mode': 'Ethernet'},
                    {'index': 2, 'layer_mode': 'IPv4'}]
        def set_service_mode(self, **kwargs): calls.append(kwargs)
        def resolve(self, **kwargs):
            assert kwargs == {'ports': [0], 'retries': 2, 'verbose': False}
            if fail: raise RuntimeError('Gateway unreachable')
    if fail:
        with pytest.raises(RuntimeError, match='Gateway unreachable'):
            resolve_gateways(SDK(), [0, 1])
    else:
        resolve_gateways(SDK(), [0, 1])
    assert calls == [{'ports': [0], 'enabled': True}, {'ports': [0], 'enabled': False}]


def test_partial_compile_can_be_retried_without_stale_profile(client, monkeypatch):
    from backend import traffic
    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    monkeypatch.setattr(traffic, 'compile_stl', lambda entry: entry)

    class Live:
        fail = True
        added = 0
        removed = []
        attached = {}
        def get_port(self, port):
            class Port:
                def sync_streams(inner): return True
                def get_all_streams(inner):
                    return {i: type('Stream', (), {'get_pg_id': lambda self, pg=pg: pg})()
                            for i, pg in enumerate(self.attached.get(port, []))}
            return Port()
        def get_port_info(self): return [{'index': i, 'link': 'UP'} for i in (0, 1)]
        def get_acquired_ports(self): return [0, 1]
        def get_active_ports(self): return []
        def get_active_pgids(self): return {'flow_stats': [5001] if self.added else [], 'latency': []}
        def remove_all_streams(self, ports):
            self.removed.append(ports)
            for port in ports: self.attached[port] = []
        def add_streams(self, stream, ports):
            self.added += 1
            if self.fail and self.added == 2:
                raise RuntimeError('Simulated second-stream compilation failure')
            self.attached.setdefault(ports[0], []).append(stream.pg_id)
            return self.added - 1
        def get_stats(self, ports):
            assert ports == [0, 1]
            return {}
        def get_pgid_stats(self, ids): return {}

    live = Live()
    api.bench.connected, api.bench.driver, api.bench.client = True, 'live', live
    streams = [{'id': i, 'pg_id': 5000+i} for i in (1, 2)]
    assert client.post('/api/profile', json={'streams': streams}).status_code == 409
    assert api.bench.profile is None
    assert [r['pg_id'] for r in api.bench.stream_map] == [5001, 5002]
    assert api.bench.stream_map[0]['stream_id'] == 0
    assert client.post('/api/start', json={'confirmation': 'START'}).status_code == 409
    api.bench.stream_map = []  # Simulate a backend restart after the failed RPC.
    live.fail = False
    result = client.post('/api/profile', json={'streams': [
        {'id': 1, 'pg_id': 5001, 'port': 0}, {'id': 3, 'pg_id': 5003, 'port': 1}]})
    assert result.status_code == 200
    assert result.json()['profile']['ports'] == [0, 1]
    assert live.removed[-1] == [0, 1]


@pytest.mark.parametrize('response,expected', [(0, 0), (7, 7), ([0], 0), ([7], 7)])
def test_sdk_scalar_and_list_stream_id(response, expected):
    from backend.traffic import stream_id
    assert stream_id(response) == expected


@pytest.mark.parametrize('running,release', [(False, True), (True, False)])
def test_shutdown_releases_idle_ownership_without_stopping_traffic(running, release):
    class SDK:
        def disconnect(self, **kwargs):
            assert kwargs == {'stop_traffic': False, 'release_ports': release}
            self.called = True
    bench = api.Bench()
    sdk = SDK()
    bench.client, bench.running = sdk, running
    bench.close()
    assert sdk.called
    assert bench.client is None


@pytest.mark.parametrize('leave,dst,kind', [(False, '239.1.2.3', 0x16), (True, '224.0.0.2', 0x17)])
def test_igmp_wire_format(leave, dst, kind):
    import ipaddress
    from backend.protocols import igmp_frame, checksum
    wire = igmp_frame('02:00:00:00:00:01', '10.0.0.2', '239.1.2.3', leave)
    assert len(wire) == 60
    assert wire[:6] == bytes.fromhex('01005e000002' if leave else '01005e010203')
    assert wire[14] == 0x46 and wire[22:24] == bytes([1, 2])
    assert wire[30:34] == ipaddress.IPv4Address(dst).packed
    assert wire[34:38] == bytes.fromhex('94040000')
    assert wire[38] == kind and wire[39] == 0
    assert checksum(wire[14:38]) == 0 and checksum(wire[38:46]) == 0
    assert wire[42:46] == ipaddress.IPv4Address('239.1.2.3').packed


def test_igmp_controls_are_bounded_and_require_ownership(client):
    connect(client)
    body = {'ports': [0, 1], 'group': '239.1.1.1', 'duration': 5}
    assert client.post('/api/igmp/join', json=body).status_code == 409
    client.post('/api/acquire', json={'ports': [0, 1]})
    assert client.post('/api/arp', json={'ports': [0, 1]}).status_code == 200
    joined = client.post('/api/igmp/join', json=body).json()
    assert len(joined['memberships']) == 2
    assert all(m['reports'] == 1 for m in joined['memberships'])
    for row in api.bench.memberships.values(): row['next'] = 0
    api.bench.protocol_tick()
    assert all(m['reports'] == 2 for m in api.bench.memberships.values())
    for row in api.bench.memberships.values(): row['expires'] = 0
    api.bench.protocol_tick()
    assert not api.bench.memberships
    for changes in ({'group': '224.0.0.1'}, {'group': '1.2.3.4'}, {'interval': 0}, {'duration': 301}):
        assert client.post('/api/igmp/join', json=body | changes).status_code == 422
    client.post('/api/igmp/join', json=body)
    assert client.post('/api/igmp/leave', json=body).json()['memberships'] == []
    client.post('/api/igmp/join', json=body)
    assert client.post('/api/release', json={}).json()['memberships'] == []


@pytest.mark.parametrize('mode', ['STL', 'ASTF'])
def test_continuous_run_ignores_timed_duration_until_stop(client, mode):
    assert prepare(client, mode, continuous=True).status_code == 200
    assert client.post('/api/start', json={'confirmation': 'START'}).json()['running']
    api.bench.started -= 400
    api.bench.previous_tick -= 400
    state = client.get('/api/state').json()
    assert state['running'] and state['elapsed'] >= 400
    assert state['profile']['continuous']
    assert not client.post('/api/stop', json={}).json()['running']


def test_live_continuous_uses_sdk_unlimited_duration_and_shutdown_stops(monkeypatch):
    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    calls = []
    class SDK:
        def get_port_info(self): return [{'index': 0, 'link': 'UP'}]
        def get_acquired_ports(self): return [0]
        def get_active_ports(self): return []
        def start(self, **kwargs): calls.append(('start', kwargs))
        def stop(self, **kwargs): calls.append(('stop', kwargs))
        def disconnect(self, **kwargs): calls.append(('disconnect', kwargs))
    bench = api.Bench()
    bench.connected, bench.driver, bench.client = True, 'live', SDK()
    bench.profile = api.Profile(ports=[0], continuous=True)
    bench.start()
    assert calls == [('start', {'ports': [0], 'mult': '1', 'duration': -1, 'force': False})]
    bench.close()
    assert calls[1:] == [('stop', {'ports': [0]}), ('disconnect', {'stop_traffic': False, 'release_ports': True})]


def test_icmp_ipv6_and_multicast_validation_and_compile(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        {'id': 1, 'port': 0, 'pg_id': 2001, 'protocol': 'ICMP', 'icmp_type': 8, 'icmp_code': 0,
         'src_ip': '10.0.0.2', 'dst_ip': '20.0.0.2', 'flows': 4, 'latency': True},
        {'id': 2, 'port': 0, 'pg_id': 2002, 'protocol': 'UDP',
         'src_ip': '10.0.0.2', 'dst_ip': '239.1.1.1', 'latency': False},
        {'id': 3, 'port': 1, 'pg_id': 2003, 'ip_version': 6, 'protocol': 'UDP',
         'src_ip': 'fd00:10::2', 'dst_ip': 'fd00:20::2', 'frame_size': 128, 'flows': 8, 'latency': True},
        {'id': 4, 'port': 1, 'pg_id': 2004, 'ip_version': 6, 'protocol': 'ICMPv6',
         'icmp_type': 128, 'icmp_code': 0, 'src_ip': '2001:db8:1::2', 'dst_ip': '2001:db8:2::2',
         'frame_size': 128, 'flows': 1, 'latency': True},
    ]
    res = client.post('/api/profile', json={'streams': streams})
    assert res.status_code == 200
    assert len(res.json()['stream_stats']) == 4

    # Invalid pairings must be rejected
    for bad in [
        {'ip_version': 4, 'protocol': 'ICMPv6'},
        {'ip_version': 6, 'protocol': 'ICMP', 'src_ip': 'fd00::1', 'dst_ip': 'fd00::2', 'frame_size': 128},
        {'ip_version': 6, 'protocol': 'UDP', 'src_ip': '2606:4700::1', 'dst_ip': 'fd00::2', 'frame_size': 128},
        {'ip_version': 6, 'protocol': 'ICMPv6', 'src_ip': 'fd00::1', 'dst_ip': 'fd00::2', 'frame_size': 128, 'flows': 4},
        {'ip_version': 6, 'protocol': 'TCP', 'src_ip': 'fd00::1', 'dst_ip': 'fd00::2', 'frame_size': 64, 'latency': False},
        {'ip_version': 4, 'protocol': 'UDP', 'src_ip': '239.1.1.1', 'dst_ip': '10.0.0.2'},
    ]:
        assert client.post('/api/profile', json=bad).status_code == 422


def test_single_and_multi_burst_demo_completion(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        {'id': 1, 'port': 0, 'pg_id': 3001, 'rate': 1000, 'tx_mode': 'single_burst', 'total_pkts': 500},
        {'id': 2, 'port': 1, 'pg_id': 3002, 'rate': 1000, 'tx_mode': 'multi_burst',
         'burst_pkts': 100, 'burst_count': 3, 'ibg_us': 200000},
    ]
    assert client.post('/api/profile', json={'duration': 10, 'streams': streams}).status_code == 200
    assert client.post('/api/start', json={'confirmation': 'START'}).json()['running']
    # Advance elapsed by 2s: single_burst needs 0.5s; multi_burst needs 3*0.1 + 2*0.2 = 0.7s -> both finished
    api.bench.started -= 2.0
    api.bench.previous_tick -= 2.0
    state = client.get('/api/state').json()
    assert not state['running']
    assert 'finite burst' in state['last_result']
    assert state['stream_stats'][0]['tx_packets'] == 500
    assert state['stream_stats'][1]['tx_packets'] == 300


def test_garp_and_tagged_igmp_wire_format():
    import ipaddress
    from backend.protocols import arp_request_frame, garp_frame, igmp_frame
    req = arp_request_frame('02:00:00:00:00:01', '10.0.0.2', '10.0.0.1')
    assert len(req) == 60
    assert req[:6] == b'\xff\xff\xff\xff\xff\xff'
    assert req[12:14] == b'\x08\x06'
    assert req[20:22] == b'\x00\x01'  # ARP Request
    assert req[28:32] == ipaddress.IPv4Address('10.0.0.2').packed
    assert req[38:42] == ipaddress.IPv4Address('10.0.0.1').packed

    wire = garp_frame('02:00:00:00:00:01', '10.0.0.2')
    assert len(wire) == 60
    assert wire[:6] == b'\xff\xff\xff\xff\xff\xff'
    assert wire[6:12] == bytes.fromhex('020000000001')
    assert wire[12:14] == b'\x08\x06'
    assert wire[20:22] == b'\x00\x01'  # ARP Request
    assert wire[28:32] == ipaddress.IPv4Address('10.0.0.2').packed
    assert wire[38:42] == ipaddress.IPv4Address('10.0.0.2').packed

    tagged_garp = garp_frame('02:00:00:00:00:01', '10.0.0.2', vlan=100)
    assert tagged_garp[12:16] == b'\x81\x00\x00\x64'
    assert tagged_garp[16:18] == b'\x08\x06'

    tagged_igmp = igmp_frame('02:00:00:00:00:01', '10.0.0.2', '239.1.2.3', vlan=200)
    assert tagged_igmp[12:16] == b'\x81\x00\x00\xc8'
    assert tagged_igmp[16:18] == b'\x08\x00'


def test_periodic_arp_schedule_and_vlan_resolve(client):
    from backend.traffic import resolve_gateways
    calls = []
    class VlanSDK:
        def get_port_info(self):
            return [{'index': 0, 'layer_mode': 'IPv4'}]
        def set_service_mode(self, **kwargs): calls.append(('svc', kwargs))
        def resolve(self, **kwargs): calls.append(('resolve', kwargs))
    resolve_gateways(VlanSDK(), [0], vlans_by_port={0: {100, 200}})
    assert calls == [
        ('svc', {'ports': [0], 'enabled': True}),
        ('resolve', {'ports': [0], 'retries': 2, 'verbose': False}),
        ('resolve', {'ports': [0], 'retries': 2, 'verbose': False, 'vlan': 100}),
        ('resolve', {'ports': [0], 'retries': 2, 'verbose': False, 'vlan': 200}),
        ('svc', {'ports': [0], 'enabled': False}),
    ]

    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    client.post('/api/profile', json={'streams': [
        {'id': 1, 'port': 0, 'pg_id': 4001, 'src_ip': '10.0.0.5', 'dst_ip': '20.0.0.5', 'vlan': 100},
    ]})
    # Continuous keepalive (duration=None -> expires=None) sends GW-ARP + GARP per target
    sched = client.post('/api/arp/schedule', json={'ports': [0], 'interval': 15, 'duration': None, 'announce_streams': True})
    assert sched.status_code == 200
    assert len(sched.json()['arp_schedules']) == 1
    assert sched.json()['arp_schedules'][0]['expires'] is None
    assert sched.json()['arp_schedules'][0]['cycles'] == 1
    assert sched.json()['arp_schedules'][0]['garps_sent'] == 4  # 2 targets * (GW-ARP + GARP)
    api.bench.arp_schedules[0]['next'] = 0
    api.bench.protocol_tick()
    assert api.bench.arp_schedules[0]['cycles'] == 2
    assert client.post('/api/arp/stop', json={'ports': [0]}).json()['arp_schedules'] == []

    # Continuous STL run automatically starts & cleans up continuous ARP keepalive
    client.post('/api/profile', json={'continuous': True, 'arp_keepalive': True, 'streams': [
        {'id': 1, 'port': 0, 'pg_id': 4001, 'src_ip': '10.0.0.2', 'dst_ip': '20.0.0.2'},
    ]})
    started = client.post('/api/start', json={'confirmation': 'START'}).json()
    assert len(started['arp_schedules']) == 1 and started['arp_schedules'][0]['auto_run'] is True
    stopped = client.post('/api/stop', json={}).json()
    assert stopped['arp_schedules'] == []


def test_live_mode_mismatch_preserves_existing_session(client, monkeypatch, tmp_path):
    import sys, types
    monkeypatch.setattr(api, 'SDK', tmp_path)
    monkeypatch.setattr(api, 'LIVE_ENABLED', True)

    class LiveSTL:
        def get_port_info(self): return [{'index': 0, 'link': 'UP'}]
        def get_acquired_ports(self): return [0]
        def get_active_ports(self): return []
        def get_stats(self, ports): return {}
        def get_pgid_stats(self, ids): return {}
        def disconnect(self, **kw): pass

    class MismatchASTF:
        def __init__(self, **kw): pass
        def connect(self):
            raise RuntimeError("RPC configuration mismatch - server RPC configuration: 'STL', client RPC configuration: 'ASTF'")
        def disconnect(self, **kw): pass

    fake_astf_mod = types.ModuleType('trex.astf.api')
    fake_astf_mod.ASTFClient = MismatchASTF
    monkeypatch.setitem(sys.modules, 'trex', types.ModuleType('trex'))
    monkeypatch.setitem(sys.modules, 'trex.astf', types.ModuleType('trex.astf'))
    monkeypatch.setitem(sys.modules, 'trex.astf.api', fake_astf_mod)

    api.bench.connected, api.bench.driver, api.bench.mode = True, 'live', 'STL'
    api.bench.client, api.bench.owned = LiveSTL(), [0]
    res = client.post('/api/connect', json={'driver': 'live', 'mode': 'ASTF'})
    assert res.status_code == 409
    assert 'Engine mode mismatch' in res.json()['detail']
    assert 'running in STL mode, not ASTF' in res.json()['detail']
    # Existing live STL session and ownership must stay intact
    assert api.bench.connected is True
    assert api.bench.mode == 'STL'
    assert api.bench.owned == [0]


def test_engine_mode_switch_is_opt_in_and_uses_allowlisted_unit(client, monkeypatch):
    connect(client)
    api.bench.driver = 'live'
    # Locked by default
    assert client.post('/api/engine/mode', json={'mode': 'ASTF', 'confirmation': 'SWITCH'}).status_code == 403
    assert client.post('/api/engine/mode', json={'mode': 'ASTF'}).status_code == 422

    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    monkeypatch.setattr(api, 'ENGINE_CONTROL', True)
    calls = []

    class FakeProc:
        returncode = 0
        stdout = ''
        stderr = ''

    def fake_run(cmd, **kw):
        calls.append(cmd)
        return FakeProc()

    def fake_connect(conn):
        api.bench.connected = True
        api.bench.driver = conn.driver
        api.bench.mode = conn.mode
        api.bench.client = type('C', (), {
            'get_port_info': lambda self: [{'index': 0, 'link': 'UP'}, {'index': 1, 'link': 'UP'}],
            'get_acquired_ports': lambda self: [],
            'get_stats': lambda self, ports: {},
            'is_traffic_active': lambda self: False,
            'disconnect': lambda self, **kw: None,
        })()

    monkeypatch.setattr(api.subprocess, 'run', fake_run)
    monkeypatch.setattr(api.bench, 'connect', fake_connect)

    res = client.post('/api/engine/mode', json={'mode': 'ASTF', 'confirmation': 'SWITCH'})
    assert res.status_code == 200
    assert calls == [['sudo', '-n', '/usr/bin/systemctl', 'start', api.ASTF_UNIT]]
    assert res.json()['mode'] == 'ASTF'
    assert res.json()['engine_control'] is True


def test_engine_mode_switch_docker_backend(client, monkeypatch, tmp_path):
    (tmp_path / 'docker-compose.yml').write_text('services: {}\n')
    connect(client)
    api.bench.driver = 'live'
    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    monkeypatch.setattr(api, 'ENGINE_CONTROL', True)
    monkeypatch.setattr(api, 'ENGINE_BACKEND', 'docker')
    monkeypatch.setattr(api, 'COMPOSE_DIR', str(tmp_path))
    monkeypatch.setattr(api, 'DOCKER_SERVICE', 'trex')

    calls = []

    class FakeProc:
        returncode = 0
        stdout = ''
        stderr = ''

    def fake_run(cmd, **kw):
        calls.append((cmd, kw.get('cwd'), kw.get('env', {}).get('TREX_MODE')))
        return FakeProc()

    def fake_connect(conn):
        api.bench.connected = True
        api.bench.driver = conn.driver
        api.bench.mode = conn.mode
        api.bench.client = type('C', (), {
            'get_port_info': lambda self: [{'index': 0, 'link': 'UP'}, {'index': 1, 'link': 'UP'}],
            'get_acquired_ports': lambda self: [],
            'get_stats': lambda self, ports: {},
            'get_profiles_state': lambda self: {},
            'get_active_ports': lambda self, owned=True: [],
            'disconnect': lambda self, **kw: None,
        })()

    monkeypatch.setattr(api.subprocess, 'run', fake_run)
    monkeypatch.setattr(api.bench, 'connect', fake_connect)

    res = client.post('/api/engine/mode', json={'mode': 'ASTF', 'confirmation': 'SWITCH'})
    assert res.status_code == 200
    assert calls == [(['docker', 'compose', 'up', '-d', '--force-recreate', '--no-deps', 'trex'], str(tmp_path), 'astf')]
    assert res.json()['mode'] == 'ASTF'


def test_live_astf_unowned_snapshot_handles_explicit_ports_and_list_latency(client):
    class LiveASTFUnowned:
        def get_port_info(self):
            return [{'index': 0, 'link': 'UP', 'status': 'IDLE'}, {'index': 1, 'link': 'UP', 'status': 'IDLE'}]
        def get_acquired_ports(self):
            return []
        def get_stats(self, ports):
            assert ports == [0, 1]
            return {
                'global': {'cpu_util': 0.5, 'active_flows': 0},
                'total': {'tx_pps': 0, 'rx_pps': 0, 'opackets': 0, 'ipackets': 0},
                'traffic': {'client': {}, 'server': {}},
                'latency': [],  # Real TRex v3.08 ASTF returns a list, not a dict
                0: {'opackets': 0, 'ipackets': 0},
                1: {'opackets': 0, 'ipackets': 0},
            }
        def is_traffic_active(self, ports=None):
            if ports is None:
                raise RuntimeError('action requires at least one port')
            assert ports == [0, 1]
            return set()

    api.bench.connected, api.bench.driver, api.bench.mode = True, 'live', 'ASTF'
    api.bench.client = LiveASTFUnowned()
    res = client.get('/api/state')
    assert res.status_code == 200
    data = res.json()
    assert data['connected'] is True and data['mode'] == 'ASTF' and data['running'] is False
    assert len(data['ports']) == 2
    assert data['metrics']['latency_us'] is None


def test_live_astf_compile_syncs_tg_names_and_reports_cps_and_holding_sessions(client, monkeypatch):
    from backend import traffic
    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    monkeypatch.setattr(traffic, 'compile_astf', lambda entries: {'templates': len(entries)})

    class LiveASTF:
        started = False
        cleared = 0
        loaded = 0
        start_kwargs = None
        def get_port_info(self):
            return [{'index': 0, 'link': 'UP', 'status': 'IDLE'}, {'index': 1, 'link': 'UP', 'status': 'IDLE'}]
        def get_acquired_ports(self): return [0, 1]
        def is_traffic_active(self, ports=None): return {0, 1} if self.started else set()
        def clear_profile(self): self.cleared += 1
        def load_profile(self, profile): self.loaded += 1
        def start(self, **kw):
            self.start_kwargs = kw
            self.started = True
        def stop(self, **kw): self.started = False
        def get_tg_names(self): return ['stream-1'] if self.started else []
        def get_stats(self, ports):
            return {
                'global': {'cpu_util': 4.2, 'tx_cps': 125.5, 'active_flows': 48},
                'total': {'tx_pps': 500, 'rx_pps': 500, 'opackets': 1000, 'ipackets': 1000},
                'traffic': {'client': {'m_active_flows': 48, 'm_est_flows': 45, 'tcps_connects': 300, 'tcps_closed': 252, 'tcps_drops': 1, 'tcps_testdrops': 2}, 'server': {}},
                'latency': [],
                0: {'opackets': 500, 'ipackets': 500},
                1: {'opackets': 500, 'ipackets': 500},
            }
        def get_traffic_tg_stats(self, tg_names, skip_zero=False):
            assert tg_names == ['stream-1']
            return {'stream-1': {'client': {
                'm_active_flows': 48, 'm_est_flows': 45, 'm_traffic_duration': 2.0,
                'tcps_connattempt': 250, 'tcps_connects': 248, 'tcps_closed': 200,
                'tcps_drops': 1, 'tcps_testdrops': 2, 'tcps_rexmttimeo': 2, 'tcps_rexmttimeo_syn': 5,
                'tcps_sndpack': 500, 'tcps_rcvpack': 498,
                'm_tx_pps_r': 250.0, 'm_rx_pps_r': 249.0,
            }}}

    live = LiveASTF()
    api.bench.connected, api.bench.driver, api.bench.mode = True, 'live', 'ASTF'
    api.bench.client, api.bench.owned = live, [0, 1]

    # Compile before start: get_tg_names() is empty -> must NOT call clear_profile() or crash
    compiled = client.post('/api/profile', json={
        'protocol': 'TCP', 'latency': False, 'continuous': False,
        'streams': [{'id': 1, 'pg_id': 1001, 'protocol': 'TCP', 'latency': False, 'dst_port': 80, 'cps': 100, 'flows': 1}],
    })
    assert compiled.status_code == 200
    assert live.cleared == 0 and live.loaded == 1
    assert compiled.json()['stream_stats'][0]['available'] is False

    # Switching to Continuous on /api/start works without recompiling, and e_duration=0, t_duration=0
    started = client.post('/api/start', json={'confirmation': 'START', 'continuous': True})
    assert started.status_code == 200
    assert live.start_kwargs['duration'] == -1 and live.start_kwargs['e_duration'] == 0 and live.start_kwargs['t_duration'] == 0
    data = started.json()
    assert data['metrics']['cps'] == 125.5
    assert data['metrics']['active_flows'] == 48
    assert data['metrics']['established_flows'] == 45
    assert data['metrics']['sessions_opened'] == 300
    assert data['metrics']['session_drops'] == 3
    row = data['stream_stats'][0]
    assert row['available'] is True
    assert row['cps'] == pytest.approx(125.0)
    assert row['active_flows'] == 48
    assert row['established_flows'] == 45
    assert row['sessions_opened'] == 248
    assert row['sessions_closed'] == 200
    assert row['session_drops'] == 3
    assert row['retransmits'] == 7


def test_live_astf_running_uses_profile_state_when_is_traffic_active_returns_empty(client, monkeypatch):
    class LiveASTFProfileState:
        tx = True
        stopped = 0
        def get_port_info(self):
            return [{'index': 0, 'link': 'UP', 'status': 'IDLE'}, {'index': 1, 'link': 'UP', 'status': 'IDLE'}]
        def get_acquired_ports(self): return [0, 1]
        def is_traffic_active(self, ports=None): return set()  # Real v3.08 quirk: returns empty even in STATE_TX
        def get_profiles_state(self): return {'_': 'STATE_TX' if self.tx else 'STATE_ASTF_LOADED'}
        def get_active_ports(self, owned=True): return [0, 1] if (self.tx and not owned) else []
        def get_stats(self, ports):
            return {'global': {'cpu_util': 1.0, 'tx_cps': 100.0}, 'total': {'tx_pps': 700, 'rx_pps': 700},
                    'traffic': {'client': {'m_active_flows': 50}, 'server': {}}, 'latency': [], 0: {}, 1: {}}
        def stop(self):
            self.stopped += 1
            self.tx = False

    monkeypatch.setattr(api, 'LIVE_ENABLED', True)
    live = LiveASTFProfileState()
    api.bench.connected, api.bench.driver, api.bench.mode = True, 'live', 'ASTF'
    api.bench.client, api.bench.owned, api.bench.running = live, [0, 1], True

    state = client.get('/api/state').json()
    assert state['running'] is True
    assert all(p['state'] == 'TRANSMITTING' for p in state['ports'])

    stopped = client.post('/api/stop', json={}).json()
    assert live.stopped == 1
    assert stopped['running'] is False


def test_latency_histogram_buckets_and_percentiles():
    from backend.traffic import bucket_upper_us, summarize_latency_histogram

    assert bucket_upper_us(0) == 10
    assert bucket_upper_us(10) == 20
    assert bucket_upper_us(90) == 100
    assert bucket_upper_us(100) == 200
    assert bucket_upper_us(900) == 1000
    assert bucket_upper_us(1000) == 2000

    # Mixed int/str keys, zero and invalid entries filtered out
    summary = summarize_latency_histogram(
        {'0': 50, 10: 600, 20: 250, '30': 80, 100: 19, 200: 1, 90: 0, -5: 10},
        total_min=7.5,
        total_max=245.0,
    )
    assert summary['samples'] == 1000
    assert [b['start_us'] for b in summary['buckets']] == [0, 10, 20, 30, 100, 200]
    assert [b['end_us'] for b in summary['buckets']] == [10, 20, 30, 40, 200, 300]
    assert summary['buckets'][-1]['cum_pct'] == pytest.approx(100.0)
    assert 7.5 <= summary['p50'] <= summary['p95'] <= summary['p99'] <= summary['p999'] <= 245.0
    # 500th sample sits at 450/600 = 75% into [10, 20) -> 17.5 us
    assert summary['p50'] == pytest.approx(17.5)
    # 950th sample sits at 50/80 = 62.5% into [30, 40) -> 36.2 / 36.3 us
    assert 36.0 <= summary['p95'] <= 36.5
    # 990th sample sits at 10/19 into [100, 200) -> ~152.6 us
    assert 150.0 <= summary['p99'] <= 155.0
    # 999th sample sits at 19/19 -> 200.0 us
    assert summary['p999'] == pytest.approx(200.0)

    empty = summarize_latency_histogram({})
    assert empty['samples'] == 0 and empty['buckets'] == []
    assert empty['p50'] is None and empty['p99'] is None


def test_stl_counter_normalizes_trex_histogram_and_stat_not_available():
    from backend.traffic import stl_counter

    class FakeStatNotAvailable:
        pass

    row = {'id': 1, 'name': 'Latency PG', 'port': 0, 'pg_id': 1001, 'stream_id': 0, 'latency': True}
    # Zero Rx packets -> all latency stats unavailable (None), empty histogram
    zero_raw = {
        'flow_stats': {1001: {'tx_pkts': {'total': 100}, 'rx_pkts': {'total': 0}}},
        'latency': {1001: {
            'latency': {'average': FakeStatNotAvailable(), 'jitter': FakeStatNotAvailable(),
                        'total_min': FakeStatNotAvailable(), 'total_max': FakeStatNotAvailable(),
                        'last_max': FakeStatNotAvailable(), 'histogram': {}},
            'err_cntrs': {'dropped': 100, 'out_of_order': 0, 'dup': 0},
        }},
    }
    zero_out = stl_counter(row, zero_raw)
    assert zero_out['latency_us'] is None
    assert zero_out['latency_p99_us'] is None
    assert zero_out['latency_samples'] == 0
    assert zero_out['latency_histogram'] == []

    # Active Rx packets -> normalized buckets + percentiles + last_max
    live_raw = {
        'flow_stats': {1001: {'tx_pkts': {'total': 500}, 'rx_pkts': {'total': 500},
                              'tx_pps': {'total': 500.0}, 'rx_pps': {'total': 500.0}}},
        'latency': {1001: {
            'latency': {'average': 21.4, 'jitter': 2.3, 'total_min': 11.0, 'total_max': 135.0,
                        'last_max': 48.0, 'histogram': {10: 350, 20: 120, 30: 25, 100: 5}},
            'err_cntrs': {'dropped': 0, 'out_of_order': 0, 'dup': 0},
        }},
    }
    live_out = stl_counter(row, live_raw)
    assert live_out['latency_us'] == pytest.approx(21.4)
    assert live_out['latency_last_max_us'] == pytest.approx(48.0)
    assert live_out['latency_samples'] == 500
    assert len(live_out['latency_histogram']) == 4
    assert 11.0 <= live_out['latency_p50_us'] <= live_out['latency_p95_us'] <= live_out['latency_p99_us'] <= 135.0


def test_demo_run_emits_consistent_per_pg_latency_histogram(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        {'id': 1, 'port': 0, 'pg_id': 4001, 'rate': 2000, 'latency': True},
        {'id': 2, 'port': 1, 'pg_id': 4002, 'rate': 2000, 'latency': False},
    ]
    assert client.post('/api/profile', json={'duration': 5, 'streams': streams}).status_code == 200
    assert client.post('/api/start', json={'confirmation': 'START'}).json()['running']
    api.bench.started -= 1.0
    api.bench.previous_tick -= 1.0
    state = client.get('/api/state').json()
    s1, s2 = state['stream_stats']
    assert s1['latency_samples'] == s1['rx_packets'] > 0
    assert sum(b['count'] for b in s1['latency_histogram']) == s1['latency_samples']
    assert s1['latency_min_us'] <= s1['latency_p50_us'] <= s1['latency_p95_us'] <= s1['latency_p99_us'] <= s1['latency_p999_us'] <= s1['latency_max_us']
    assert s1['latency_last_max_us'] is not None
    # Latency disabled stream must have no histogram or percentiles
    assert s2['latency_samples'] == 0
    assert s2['latency_histogram'] == []
    assert s2['latency_p50_us'] is None and s2['latency_p99_us'] is None
    # Per-stream history ring buffer captures every stream on each snapshot tick
    latest_hist = state['history'][-1]
    assert 'streams' in latest_hist
    assert set(latest_hist['streams'].keys()) == {'1', '2'}
    assert latest_hist['streams']['1']['pg_id'] == 4001
    assert latest_hist['streams']['1']['tx_bps'] > 0 and latest_hist['streams']['1']['latency_us'] is not None
    assert latest_hist['streams']['2']['latency_us'] is None


def test_qos_qinq_vxlan_ttl_mac_validation_and_compile(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        # DSCP + ECN + TTL + MAC overrides
        {'id': 1, 'port': 0, 'pg_id': 5001, 'protocol': 'UDP',
         'dscp': 26, 'ecn': 2, 'ttl': 32,
         'src_mac': '02:AA:BB:CC:DD:01', 'dst_mac': '02:AA:BB:CC:DD:02'},
        # 802.1ad QinQ double-tagged
        {'id': 2, 'port': 0, 'pg_id': 5002, 'protocol': 'UDP',
         'outer_vlan': 100, 'vlan': 200, 'dscp': 46, 'ttl': 48, 'frame_size': 128},
        # VXLAN outer IPv4 + inner IPv4 UDP
        {'id': 3, 'port': 1, 'pg_id': 5003, 'protocol': 'UDP',
         'src_ip': '10.10.0.2', 'dst_ip': '10.20.0.2', 'flows': 4,
         'vxlan_enabled': True, 'vxlan_vni': 10100,
         'vxlan_src_ip': '20.0.0.2', 'vxlan_dst_ip': '10.0.0.2',
         'vxlan_dscp': 26, 'vxlan_ecn': 2, 'vxlan_ttl': 64,
         'vxlan_inner_src_mac': '02:00:10:00:00:02', 'vxlan_inner_dst_mac': '02:00:20:00:00:02',
         'frame_size': 192},
        # VXLAN outer IPv4 + inner IPv6 UDP
        {'id': 4, 'port': 1, 'pg_id': 5004, 'ip_version': 6, 'protocol': 'UDP',
         'src_ip': 'fd00:10::2', 'dst_ip': 'fd00:20::2', 'dscp': 34, 'ecn': 1, 'ttl': 128,
         'vxlan_enabled': True, 'vxlan_vni': 20200,
         'vxlan_src_ip': '20.0.0.2', 'vxlan_dst_ip': '10.0.0.2',
         'frame_size': 192},
    ]
    groups = [
        {'id': 1, 'name': 'Leaf-A', 'port': 0, 'ip_version': 4, 'base_ip': '10.10.0.2',
         'count': 4, 'vlan': 200, 'outer_vlan': 100, 'vtep_ip': '10.0.0.2', 'vni': 10100, 'igmp_group': '239.1.1.1'},
        {'id': 2, 'name': 'Leaf-B', 'port': 1, 'ip_version': 4, 'base_ip': '10.20.0.2',
         'count': 4, 'vtep_ip': '20.0.0.2', 'vni': 10100},
    ]
    res = client.post('/api/profile', json={'streams': streams, 'endpoint_groups': groups})
    assert res.status_code == 200
    prof = res.json()['profile']
    assert prof['streams'][0]['src_mac'] == '02:aa:bb:cc:dd:01'
    assert prof['streams'][1]['outer_vlan'] == 100 and prof['streams'][1]['vlan'] == 200
    assert prof['streams'][2]['vxlan_enabled'] is True and prof['streams'][2]['vxlan_vni'] == 10100
    assert len(prof['endpoint_groups']) == 2

    # Invalid QoS / QinQ / MAC / VXLAN / minimum frame combinations must be rejected (422)
    for bad in [
        {'dscp': 64},
        {'ecn': 4},
        {'ttl': 0},
        {'src_mac': 'not-a-mac'},
        {'outer_vlan': 100, 'vlan': None},  # QinQ requires inner VLAN
        {'vxlan_enabled': True},  # missing VTEP IPs
        {'vxlan_enabled': True, 'vxlan_src_ip': '8.8.8.8', 'vxlan_dst_ip': '20.0.0.2', 'frame_size': 192},
        {'vxlan_enabled': True, 'vxlan_src_ip': '127.0.0.1', 'vxlan_dst_ip': '20.0.0.2', 'frame_size': 192},
        {'vxlan_enabled': True, 'vxlan_src_ip': '10.0.0.2', 'vxlan_dst_ip': '20.0.0.2', 'frame_size': 64},  # < 96B min
        {'vxlan_enabled': True, 'vxlan_src_ip': '10.0.0.2', 'vxlan_dst_ip': '20.0.0.2', 'vxlan_vni': 0, 'frame_size': 192},
    ]:
        assert client.post('/api/profile', json=bad).status_code == 422


def test_vxlan_and_qinq_arp_context(client):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        # VXLAN wrapping IPv6 should announce outer IPv4 VTEP (10.0.0.2) for ARP/GARP
        {'id': 1, 'port': 0, 'pg_id': 5101, 'ip_version': 6, 'protocol': 'UDP',
         'src_ip': 'fd00:10::2', 'dst_ip': 'fd00:20::2',
         'vxlan_enabled': True, 'vxlan_src_ip': '10.0.0.2', 'vxlan_dst_ip': '20.0.0.2', 'frame_size': 192},
        # QinQ stream skips single-tag VLAN ARP resolution
        {'id': 2, 'port': 1, 'pg_id': 5102, 'protocol': 'UDP',
         'src_ip': '20.0.0.2', 'dst_ip': '10.0.0.2', 'outer_vlan': 100, 'vlan': 200, 'frame_size': 128},
    ]
    assert client.post('/api/profile', json={'streams': streams}).status_code == 200
    vlans_by_port, stream_ips = api.bench._stream_arp_context([0, 1], announce_streams=True)
    assert stream_ips[0] == [('10.0.0.2', None)]
    assert vlans_by_port[1] == set() and stream_ips[1] == []


def test_bgp_bird_config_and_validation():
    from backend.routing import BgpConfigRequest, BgpPeer, BgpRoutePool, build_bird_config, parse_bird_protocols

    req = BgpConfigRequest(
        peers=[
            BgpPeer(id=1, name='bgp_p0', port=0, local_ip='10.0.0.3', prefix_len=24, local_as=65000,
                    neighbor_ip='10.0.0.1', neighbor_as=65001, hold_time=15, next_hop_self=False),
            BgpPeer(id=2, name='bgp_v6', port=1, ip_version=6, local_ip='fd00:20::3', prefix_len=64,
                    local_as=65002, neighbor_ip='fd00:20::1', neighbor_as=65001),
        ],
        route_pools=[
            BgpRoutePool(id=1, name='v4-pool', peer_name='bgp_p0', ip_version=4,
                         start_prefix='10.200.0.0/24', count=4, next_hop='10.0.0.2',
                         as_path=[65100, 65200], local_pref=200, med=50, communities=['65000:100']),
            BgpRoutePool(id=2, name='v6-pool', peer_name='bgp_v6', ip_version=6,
                         start_prefix='fd00:200::/64', count=2, next_hop='fd00:20::2'),
        ],
    )
    built = build_bird_config(req.peers, req.route_pools, peer_interfaces={'bgp_p0': 'bird-0-1-L'})
    assert built['total_routes'] == 6
    assert built['routes_by_peer'] == {'bgp_p0': 4, 'bgp_v6': 2}
    cfg = built['config']
    assert 'protocol bgp bgp_p0' in cfg
    assert '    strict bind yes;' in cfg
    assert '    router id 10.0.0.3;' in cfg
    assert "    neighbor 10.0.0.1 % 'bird-0-1-L' as 65001;" in cfg
    assert '    router id 10.255.1.2;' in cfg
    assert 'route 10.200.0.0/24 via 10.0.0.2' in cfg
    assert 'route 10.200.3.0/24 via 10.0.0.2' in cfg
    assert 'bgp_path.prepend(65200); bgp_path.prepend(65100);' in cfg
    assert 'bgp_local_pref = 200;' in cfg and 'bgp_med = 50;' in cfg
    assert 'bgp_community.add((65000, 100));' in cfg
    assert 'route fd00:200:0:1::/64 via fd00:20::2;' in cfg
    assert 'next hop self off;' in cfg

    parsed = parse_bird_protocols(
        'Name       Proto      Table      State  Since         Info\n'
        'device1    Device     ---        up     06:05:21.567\n'
        'bgp_p0     BGP        ---        up     06:08:33.970  Established\n'
    )
    assert parsed['bgp_p0']['state'] == 'up' and parsed['bgp_p0']['info'] == 'Established'


def test_bgp_demo_preview_apply_and_clear(client):
    connect(client)
    payload = {
        'peers': [{'id': 1, 'name': 'bgp_p0', 'port': 0, 'local_ip': '10.0.0.3', 'prefix_len': 24,
                   'local_as': 65000, 'neighbor_ip': '10.0.0.1', 'neighbor_as': 65001}],
        'route_pools': [{'id': 1, 'name': 'Lab', 'peer_name': 'bgp_p0', 'start_prefix': '10.200.0.0/24',
                         'count': 5, 'next_hop': '10.0.0.2'}],
    }
    # Preview works before port acquisition
    prev = client.post('/api/bgp/preview', json=payload)
    assert prev.status_code == 200 and prev.json()['total_routes'] == 5
    # Apply requires port acquisition first
    assert client.post('/api/bgp/apply', json=payload).status_code == 409
    client.post('/api/acquire', json={'ports': [0, 1]})
    applied = client.post('/api/bgp/apply', json=payload)
    assert applied.status_code == 200
    bgp = applied.json()['bgp']
    assert bgp['active'] is True and bgp['total_routes'] == 5
    assert bgp['peers'][0]['info'] == 'Established' and bgp['peers'][0]['routes_advertised'] == 5
    # Reject injection attempts, RFC reserved, and unapproved public IPs
    for bad_peer in [
        {'name': 'bad;name', 'local_ip': '10.0.0.3', 'neighbor_ip': '10.0.0.1'},
        {'name': 'pub', 'local_ip': '8.8.8.8', 'neighbor_ip': '8.8.4.4'},
        {'name': 'loop', 'local_ip': '127.0.0.1', 'neighbor_ip': '10.0.0.1'},
    ]:
        bad = {'peers': [{'id': 1, 'port': 0, **bad_peer}], 'route_pools': []}
        assert client.post('/api/bgp/preview', json=bad).status_code == 422
    cleared = client.post('/api/bgp/clear', json={})
    assert cleared.status_code == 200 and cleared.json()['bgp']['active'] is False


def test_multifield_stlvm_400g_cap_and_flow_stats_off(client, monkeypatch):
    # Simulate a 400G CX-7 deployment where TRex clamps port speed to 200G (trex-core#1185)
    monkeypatch.setenv('TREX_GUI_MAX_MBPS', '400000')
    monkeypatch.setenv('TREX_GUI_MAX_PPS', '600000000')
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})
    streams = [
        # 350 Gbps bulk DSR stream using RFC 5737 VIP range, 65536 clients, 16384 src ports, random VM, cache=1024, flow_stats=off
        {'id': 1, 'port': 0, 'pg_id': 9001, 'protocol': 'UDP',
         'src_ip': '10.0.0.2', 'dst_ip': '203.0.113.10',
         'flows': 65536, 'dst_flows': 100, 'src_port': 1024, 'src_port_count': 16384,
         'dst_port': 80, 'dst_port_count': 4, 'vm_op': 'random', 'vm_cache_size': 1024,
         'frame_size': 1500, 'rate': 350000, 'unit': 'mbps', 'flow_stats': 'off', 'latency': False},
        # Parallel 1k pps EF latency probe stream (128 B, PG stats ON)
        {'id': 2, 'port': 0, 'pg_id': 9002, 'protocol': 'UDP',
         'src_ip': '10.0.0.2', 'dst_ip': '198.18.0.10', 'dst_flows': 10,
         'dscp': 46, 'frame_size': 128, 'rate': 1000, 'unit': 'pps', 'flow_stats': 'latency'},
    ]
    res = client.post('/api/profile', json={'streams': streams})
    assert res.status_code == 200
    data = res.json()
    assert data['stream_stats'][0]['pg_id'] is None and data['stream_stats'][0]['flow_stats'] == 'off'
    assert data['stream_stats'][1]['pg_id'] == 9002 and data['stream_stats'][1]['latency'] is True

    # Invalid sweeps must be rejected (422)
    for bad in [
        {'src_port': 60000, 'src_port_count': 10000},  # > 65535
        {'dst_port': 65500, 'dst_port_count': 100},    # > 65535
        {'dst_ip': '203.0.113.200', 'dst_flows': 100}, # leaves 203.0.113.0/24
        {'ip_version': 4, 'protocol': 'TCP', 'flow_stats': 'latency'},
    ]:
        assert client.post('/api/profile', json=bad).status_code == 422


def test_rfc_network_policy_defaults_and_session_public_override(client, monkeypatch):
    connect(client)
    client.post('/api/acquire', json={'ports': [0, 1]})

    # 1. Built-in RFC defaults: RFC 6598 (100.64/10), RFC 1918 (192.168/16), RFC 5180 / 9637 / 4193 IPv6
    for ok_stream in [
        {'id': 1, 'port': 0, 'pg_id': 9101, 'src_ip': '100.68.0.10', 'dst_ip': '100.68.0.20'},
        {'id': 1, 'port': 0, 'pg_id': 9102, 'src_ip': '192.168.10.2', 'dst_ip': '192.168.20.2'},
        {'id': 1, 'port': 0, 'pg_id': 9103, 'ip_version': 6, 'src_ip': 'fc00::1', 'dst_ip': '2001:2::10'},
        {'id': 1, 'port': 0, 'pg_id': 9104, 'ip_version': 6, 'src_ip': '3fff::1', 'dst_ip': '2001:db8::10'},
    ]:
        assert client.post('/api/profile', json={'streams': [ok_stream]}).status_code == 200

    # BGP peers & route pools also permit RFC 6598 (100.68.0.0/24) and RFC 1918 (192.168/16)
    bgp_ok = client.post('/api/bgp/preview', json={
        'peers': [{'id': 1, 'name': 'lb_p0', 'port': 0, 'local_ip': '100.68.0.11', 'neighbor_ip': '100.68.0.1'}],
        'route_pools': [{'id': 1, 'name': 'vips', 'start_prefix': '192.168.100.0/24', 'count': 4, 'next_hop': '100.68.0.11'}],
    })
    assert bgp_ok.status_code == 200

    # 2. Public IP blocked by default, then permitted via custom session CIDR
    assert client.post('/api/profile', json={'src_ip': '100.68.0.10', 'dst_ip': '93.184.216.34'}).status_code == 422
    pol = client.post('/api/network-policy', json={
        'session_allow_cidrs': ['93.184.216.0/24'],
        'allow_public': False,
    })
    assert pol.status_code == 200
    assert '93.184.216.0/24' in pol.json()['network_policy']['session_allow_v4']
    assert client.post('/api/profile', json={'src_ip': '100.68.0.10', 'dst_ip': '93.184.216.34'}).status_code == 200

    # Overly broad /4 custom CIDR is rejected; public override requires confirmation='ALLOW_PUBLIC'
    assert client.post('/api/network-policy', json={'session_allow_cidrs': ['0.0.0.0/0'], 'allow_public': False}).status_code == 422
    assert client.post('/api/network-policy', json={'session_allow_cidrs': [], 'allow_public': True}).status_code == 422
    pub = client.post('/api/network-policy', json={
        'session_allow_cidrs': [],
        'allow_public': True,
        'confirmation': 'ALLOW_PUBLIC',
    })
    assert pub.status_code == 200 and pub.json()['network_policy']['allow_public'] is True
    assert client.post('/api/profile', json={'src_ip': '100.68.0.10', 'dst_ip': '1.1.1.1'}).status_code == 200

    # Immutable RFC reserved ranges remain blocked EVEN when allow_public=True
    for reserved in [
        {'src_ip': '127.0.0.1', 'dst_ip': '10.0.0.2'},
        {'src_ip': '169.254.1.2', 'dst_ip': '10.0.0.2'},
        {'src_ip': '0.0.0.1', 'dst_ip': '10.0.0.2'},
        {'src_ip': '240.0.0.1', 'dst_ip': '10.0.0.2'},
        {'ip_version': 6, 'src_ip': 'fe80::1', 'dst_ip': 'fd00::2'},
        {'ip_version': 6, 'src_ip': '::1', 'dst_ip': 'fd00::2'},
    ]:
        assert client.post('/api/profile', json=reserved).status_code == 422

    # 3. Host TREX_GUI_DENY_CIDRS always wins over defaults, custom CIDRs, and allow_public
    monkeypatch.setenv('TREX_GUI_DENY_CIDRS', '192.168.50.0/24')
    assert client.post('/api/profile', json={'src_ip': '192.168.50.10', 'dst_ip': '10.0.0.2'}).status_code == 422
    assert client.post('/api/network-policy', json={
        'session_allow_cidrs': ['192.168.50.0/24'],
        'allow_public': False,
    }).status_code == 422

    # 4. Host TREX_GUI_STRICT_ALLOW_CIDRS=1 replaces defaults with TREX_GUI_ALLOW_CIDRS and locks UI overrides
    monkeypatch.delenv('TREX_GUI_DENY_CIDRS', raising=False)
    monkeypatch.setenv('TREX_GUI_ALLOW_CIDRS', '100.68.0.0/24')
    monkeypatch.setenv('TREX_GUI_STRICT_ALLOW_CIDRS', '1')
    assert client.post('/api/profile', json={'src_ip': '100.68.0.10', 'dst_ip': '100.68.0.20'}).status_code == 200
    assert client.post('/api/profile', json={'src_ip': '10.0.0.2', 'dst_ip': '20.0.0.2'}).status_code == 422
    assert client.post('/api/network-policy', json={'session_allow_cidrs': ['10.0.0.0/8'], 'allow_public': False}).status_code == 422






