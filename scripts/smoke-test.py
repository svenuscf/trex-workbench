#!/usr/bin/env python3
"""Exercise a built, loopback-only demo app. Never connect to a TRex engine."""
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen


def main():
    root = Path(__file__).resolve().parent.parent
    assert (root / 'frontend/dist/index.html').exists(), 'Build frontend first'
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    base = f'http://127.0.0.1:{port}'

    def get(path):
        with urlopen(base + path, timeout=5) as response:
            return response.read()

    def api(path, body=None):
        request = Request(base + '/api/' + path,
                          data=json.dumps(body).encode() if body is not None else None,
                          headers={'Content-Type': 'application/json', 'X-TRex-Workbench': '1'})
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    with tempfile.TemporaryDirectory(prefix='trex-demo-smoke-') as temporary:
        with open(Path(temporary) / 'server.log', 'w+') as log:
            env = os.environ | {'TREX_GUI_ALLOW_LIVE_TRAFFIC': '0',
                                'TREX_GUI_REPORTS': temporary,
                                'TREX_SDK': str(Path(temporary) / 'no-sdk')}
            server = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'backend.app:app',
                                       '--host', '127.0.0.1', '--port', str(port)],
                                      cwd=root, env=env, stdout=log, stderr=log)
            try:
                for _ in range(100):
                    try:
                        state = api('state')
                        break
                    except OSError:
                        if server.poll() is not None:
                            raise RuntimeError('Smoke server exited during startup')
                        time.sleep(.1)
                else:
                    raise RuntimeError('Smoke server did not become ready')
                assert not state['live_enabled'] and not state['connected']
                html = get('/').decode()
                assert 'TRex Workbench' in html
                assets = re.findall(r'(?:src|href)="(/assets/[^\"]+)"', html)
                assert assets, 'No built frontend assets linked'
                for asset in assets:
                    assert get(asset), f'Missing asset {asset}'
                state = api('connect', {'driver': 'demo', 'mode': 'STL'})
                assert state['driver'] == 'demo' and not state['running']
                api('acquire', {'ports': [0, 1]})
                profile = {'duration': 1, 'streams': [
                    {'id': 1, 'pg_id': 1001, 'port': 0, 'rate': 100},
                    {'id': 2, 'pg_id': 1002, 'port': 1, 'rate': 100,
                     'src_ip': '20.0.0.2', 'dst_ip': '10.0.0.2'}]}
                api('profile', profile)
                assert api('start', {'confirmation': 'START'})['running']
                time.sleep(1.1)
                state = api('state')
                assert not state['running'] and len(state['stream_stats']) == 2
                assert all(row['tx_packets'] > 0 for row in state['stream_stats'])
                api('profile', profile | {'continuous': True})
                api('start', {'confirmation': 'START'})
                time.sleep(1.1)
                assert api('state')['running'], 'Continuous stopped at timed duration'
                assert not api('stop', {})['running']
                api('arp', {'ports': [0, 1]})
                state = api('igmp/join', {'ports': [0], 'group': '239.1.1.1', 'duration': 5})
                assert len(state['memberships']) == 1
                assert not api('igmp/leave', {'ports': [0], 'group': '239.1.1.1'})['memberships']
                report = api('report', {})
                assert json.loads(get(report['url']))['driver'] == 'demo'
                assert not api('release', {})['owned']
                print('PASS: built assets, demo connect/acquire, multi-stream compile, timed/continuous, Stop, ARP/IGMP, report, release')
            except Exception:
                log.flush()
                log.seek(0)
                print(log.read(), file=sys.stderr)
                raise
            finally:
                server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=5)


if __name__ == '__main__':
    main()
