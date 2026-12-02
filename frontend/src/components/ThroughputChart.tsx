import { useState } from 'react';
import { Pause, Play, Waves } from 'lucide-react';
import type { HistoryPoint, Snapshot } from '../types';
import { formatClock, formatNumber } from '../api';

interface ThroughputChartProps {
  state: Snapshot;
}

const CHART_W = 760;
const CHART_H = 232;
const PAD_LEFT = 56;
const PAD_RIGHT = 18;
const PAD_TOP = 26;
const PAD_BOTTOM = 30;
const PLOT_W = CHART_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

export default function ThroughputChart({ state }: ThroughputChartProps) {
  const [paused, setPaused] = useState(false);
  const [frozenPoints, setFrozenPoints] = useState<HistoryPoint[] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points = paused && frozenPoints ? frozenPoints : state.history;

  const togglePause = () => {
    if (!paused) {
      setFrozenPoints(state.history.slice());
      setPaused(true);
    } else {
      setFrozenPoints(null);
      setPaused(false);
    }
  };

  const maxBps = Math.max(1e5, ...points.flatMap((p) => [p.tx, p.rx]));
  const maxMbps = (maxBps / 1e6) * 1.18;

  const xFor = (index: number) =>
    PAD_LEFT + (points.length <= 1 ? 0 : (index / (points.length - 1)) * PLOT_W);
  const yFor = (bps: number) => PAD_TOP + PLOT_H - (bps / 1e6 / maxMbps) * PLOT_H;

  const buildPolyline = (key: 'tx' | 'rx') =>
    points.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p[key]).toFixed(1)}`).join(' ');

  const buildArea = (key: 'tx' | 'rx') => {
    if (points.length < 2) return '';
    const line = buildPolyline(key);
    const baselineY = (PAD_TOP + PLOT_H).toFixed(1);
    return `${xFor(0).toFixed(1)},${baselineY} ${line} ${xFor(points.length - 1).toFixed(1)},${baselineY}`;
  };

  const latest = points.at(-1);
  const peakTx = points.length ? Math.max(...points.map((p) => p.tx)) / 1e6 : null;
  const peakRx = points.length ? Math.max(...points.map((p) => p.rx)) / 1e6 : null;
  const activePoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * CHART_W;
    const clamped = Math.max(PAD_LEFT, Math.min(PAD_LEFT + PLOT_W, relX));
    const ratio = (clamped - PAD_LEFT) / PLOT_W;
    const idx = Math.round(ratio * (points.length - 1));
    setHoverIdx(Math.max(0, Math.min(points.length - 1, idx)));
  };

  const yTicks = [0, 1, 2, 3];

  return (
    <section className="panel chart-panel" aria-label="L1 throughput history">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">PERFORMANCE TELEMETRY</span>
          <h3>L1 throughput</h3>
        </div>

        <div className="chart-toolbar">
          <div className="legend">
            <span className="legend-item tx">
              <span className="legend-line solid" aria-hidden="true" />
              Tx {latest ? `${formatNumber(latest.tx, 1e6, 2)} Mbps` : '—'}
            </span>
            <span className="legend-item rx">
              <span className="legend-line dashed" aria-hidden="true" />
              Rx {latest ? `${formatNumber(latest.rx, 1e6, 2)} Mbps` : '—'}
            </span>
          </div>
          {state.history.length >= 2 && (
            <button
              type="button"
              className={`button tiny ${paused ? 'primary' : 'ghost'}`}
              aria-pressed={paused}
              onClick={togglePause}
              title={paused ? 'Resume live chart updates' : 'Pause chart to inspect samples'}
            >
              {paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="chart-body">
        {points.length < 2 ? (
          <div className="chart-empty">
            <Waves size={28} aria-hidden="true" />
            <strong>Awaiting telemetry samples</strong>
            <p>Connect an engine to stream 2 s counter snapshots. No traffic starts automatically.</p>
          </div>
        ) : (
          <div className="chart-canvas">
            <svg
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              role="img"
              aria-label={`Transmit and receive L1 throughput in Mbps over ${points.length} samples. Latest Tx ${formatNumber(latest?.tx, 1e6, 2)} Mbps, Rx ${formatNumber(latest?.rx, 1e6, 2)} Mbps.`}
              onMouseMove={handlePointerMove}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                <linearGradient id="trex-tx-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--tx)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--tx)" stopOpacity="0.01" />
                </linearGradient>
                <linearGradient id="trex-rx-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--rx)" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="var(--rx)" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {yTicks.map((tick) => {
                const y = PAD_TOP + PLOT_H - (tick / 3) * PLOT_H;
                const val = (maxMbps * tick) / 3;
                return (
                  <g key={tick}>
                    <line
                      x1={PAD_LEFT}
                      x2={CHART_W - PAD_RIGHT}
                      y1={y}
                      y2={y}
                      stroke="var(--line)"
                      strokeDasharray={tick === 0 ? undefined : '3 4'}
                    />
                    <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className="axis">
                      {val < 1 ? val.toFixed(2) : val < 10 ? val.toFixed(1) : val.toFixed(0)}
                    </text>
                  </g>
                );
              })}

              <text x={PAD_LEFT - 8} y={13} textAnchor="end" className="axis">
                Mbps
              </text>

              <polygon points={buildArea('rx')} fill="url(#trex-rx-fill)" />
              <polygon points={buildArea('tx')} fill="url(#trex-tx-fill)" />

              <polyline
                points={buildPolyline('rx')}
                fill="none"
                stroke="var(--rx)"
                strokeWidth="2"
                strokeDasharray="5 3"
                strokeLinejoin="round"
              />
              <polyline
                points={buildPolyline('tx')}
                fill="none"
                stroke="var(--tx)"
                strokeWidth="2.4"
                strokeLinejoin="round"
              />

              {activePoint && hoverIdx !== null && (
                <g>
                  <line
                    x1={xFor(hoverIdx)}
                    x2={xFor(hoverIdx)}
                    y1={PAD_TOP}
                    y2={PAD_TOP + PLOT_H}
                    stroke="var(--muted)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={xFor(hoverIdx)}
                    cy={yFor(activePoint.rx)}
                    r="4"
                    fill="var(--panel)"
                    stroke="var(--rx)"
                    strokeWidth="2"
                  />
                  <circle
                    cx={xFor(hoverIdx)}
                    cy={yFor(activePoint.tx)}
                    r="4.5"
                    fill="var(--panel)"
                    stroke="var(--tx)"
                    strokeWidth="2.2"
                  />
                </g>
              )}

              {[0, Math.floor((points.length - 1) / 2), points.length - 1].map((idx, pos) => (
                <text
                  key={pos}
                  x={xFor(idx)}
                  y={CHART_H - 8}
                  textAnchor={pos === 0 ? 'start' : pos === 2 ? 'end' : 'middle'}
                  className="axis"
                >
                  {formatClock(points[idx].time)}
                </text>
              ))}
            </svg>

            {activePoint && (
              <div className="chart-tooltip mono" role="status">
                <strong>{formatClock(activePoint.time)}</strong>
                <span className="tx">Tx {formatNumber(activePoint.tx, 1e6, 2)} Mbps</span>
                <span className="rx">Rx {formatNumber(activePoint.rx, 1e6, 2)} Mbps</span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="section-foot">
        <span>
          {state.driver === 'demo'
            ? 'Synthetic demo · not hardware measurements'
            : 'Source: live TRex SDK counters'}
          {paused ? ' · chart paused' : ''}
        </span>
        <span className="mono">
          Peak Tx {peakTx != null ? `${formatNumber(peakTx, 1, 2)}` : '—'} / Rx{' '}
          {peakRx != null ? `${formatNumber(peakRx, 1, 2)}` : '—'} Mbps
        </span>
      </div>
    </section>
  );
}
