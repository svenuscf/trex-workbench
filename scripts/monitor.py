#!/usr/bin/env python3
"""Read-only TUI for Workbench counters; no engine or control requests."""
import argparse
import curses
import json
import time
from urllib.request import urlopen


def number(value):
    if value is None:
        return '—'
    return f'{value:,.1f}' if isinstance(value, float) else f'{value:,}'


def frame(state):
    source = 'SYNTHETIC DEMO — NO HARDWARE MEASUREMENTS' if state['driver'] == 'demo' else 'LIVE TRex SDK'
    lines = [f"TRex Workbench 0.2 | {state['mode']} | {source}",
             f"{'RUNNING' if state['running'] else 'IDLE'} | {state['last_result']} | q: quit | refresh: 2s", '',
             'PORT       Tx pps        Rx pps        Tx packets        Rx packets      Tx/Rx errors']
    for p in state.get('port_stats', []):
        lines.append(f"P{p['port']:<3} {number(p.get('tx_pps')):>13} {number(p.get('rx_pps')):>13} {number(p.get('tx_packets')):>17} {number(p.get('rx_packets')):>17}    {number(p.get('tx_errors'))}/{number(p.get('rx_errors'))}")
    lines += ['', 'TRAFFIC ITEM               Tx port  PG ID / stream ID (STL)   Tx packets     Rx packets   Mean µs']
    for row in state.get('stream_stats', []):
        identity = f"{row['pg_id']} / {row['stream_id']}" if state['mode'] == 'STL' else row['tg_name']
        lines.append(f"{row['name'][:26]:26} {str(row.get('port') if row.get('port') is not None else 'pairs'):>7}  {identity:24} {number(row.get('tx_packets')):>12} {number(row.get('rx_packets')):>14} {number(row.get('latency_us')):>9}")
    lines += ['', '— = unavailable; counter difference alone is not a loss verdict.',
              'ASTF: per-template counters are client-side TCP. PG IDs apply to STL.']
    return lines


def fetch(url):
    with urlopen(url + '/api/state', timeout=5) as response:
        return json.load(response)


def screen(window, url):
    curses.curs_set(0)
    window.timeout(200)
    updated = 0
    lines = []
    while True:
        if time.monotonic() - updated >= 2:
            try:
                lines = frame(fetch(url))
            except Exception as error:
                lines = ['TRex Workbench — connection unavailable', str(error), 'q: quit; retrying every 2 seconds']
            updated = time.monotonic()
        window.erase()
        height, width = window.getmaxyx()
        for index, line in enumerate(lines[:height-1]):
            window.addnstr(index, 0, line, max(0, width-1), curses.A_BOLD if index == 0 else curses.A_NORMAL)
        window.refresh()
        if window.getch() in (ord('q'), 27):
            break


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:8765')
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    if args.once:
        print('\n'.join(frame(fetch(args.url))))
    else:
        curses.wrapper(screen, args.url)
