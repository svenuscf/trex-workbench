import { useState } from 'react';
import { Pause, Play, Waves } from 'lucide-react';
import type { HistoryPoint, Snapshot } from '../types';
import { formatClock, formatNumber } from '../api';

interface ThroughputChartProps {
  state: Snapshot;
}

type ChartMode = 'overlay' | 'mirror' | 'split';

const CHART_W = 760;
const CHART_H = 252;
const PAD_LEFT = 58;
const PAD_RIGHT = 18;
const PAD_TOP = 34;
const PAD_BOTTOM = 28;
const PLOT_W = CHART_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

function formatTick(val: number): string {
  if (val === 0) return '0';
  if (val < 1) return val.toFixed(2);
  if (val < 10) return val.toFixed(1);
  if (val >= 1000) return `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k`;
  return val.toFixed(0);
}

export default function ThroughputChart({ state }: ThroughputChartProps) {
  const [paused, setPaused] = useState(false);
  const [frozenPoints, setFrozenPoints] = useState<HistoryPoint[] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<ChartMode>('overlay');
  const [showTx, setShowTx] = useState(true);
  const [showRx, setShowRx] = useState(true);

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

  const toggleSeries = (series: 'tx' | 'rx') => {
    if (series === 'tx') {
      if (showTx && !showRx) return; // keep at least one visible
      setShowTx((v) => !v);
    } else {
      if (showRx && !showTx) return;
      setShowRx((v) => !v);
    }
  };

  const visibleValues = points.flatMap((p) => [
    ...(showTx ? [p.tx] : []),
    ...(showRx ? [p.rx] : []),
  ]);
  const maxBps = Math.max(1e5, ...visibleValues);
  const maxMbps = (maxBps / 1e6) * 1.18;

  const maxTxMbps = Math.max(0.1, ...points.map((p) => p.tx / 1e6)) * 1.18;
  const maxRxMbps = Math.max(0.1, ...points.map((p) => p.rx / 1e6)) * 1.18;

  const xFor = (index: number) =>
    PAD_LEFT + (points.length <= 1 ? 0 : (index / (points.length - 1)) * PLOT_W);

  const latest = points.at(-1);
  const peakTx = points.length ? Math.max(...points.map((p) => p.tx)) / 1e6 : null;
  const peakRx = points.length ? Math.max(...points.map((p) => p.rx)) / 1e6 : null;
  const activePoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const activeDeltaMbps = activePoint ? (activePoint.tx - activePoint.rx) / 1e6 : null;

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * CHART_W;
    const clamped = Math.max(PAD_LEFT, Math.min(PAD_LEFT + PLOT_W, relX));
    const ratio = (clamped - PAD_LEFT) / PLOT_W;
    const idx = Math.round(ratio * (points.length - 1));
    setHoverIdx(Math.max(0, Math.min(points.length - 1, idx)));
  };

  const timeTicks =
    points.length >= 2
      ? [0, Math.floor((points.length - 1) / 2), points.length - 1]
      : [];

  const renderOverlay = () => {
    const yFor = (bps: number) => PAD_TOP + PLOT_H - (bps / 1e6 / maxMbps) * PLOT_H;
    const line = (key: 'tx' | 'rx') =>
      points.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p[key]).toFixed(1)}`).join(' ');
    const area = (key: 'tx' | 'rx') => {
      const baselineY = (PAD_TOP + PLOT_H).toFixed(1);
      return `${xFor(0).toFixed(1)},${baselineY} ${line(key)} ${xFor(points.length - 1).toFixed(1)},${baselineY}`;
    };

    return (
      <>
        {[0, 1, 2, 3].map((tick) => {
          const y = PAD_TOP + PLOT_H - (tick / 3) * PLOT_H;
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
                {formatTick((maxMbps * tick) / 3)}
              </text>
            </g>
          );
        })}

        <text x={PAD_LEFT - 8} y={13} textAnchor="end" className="axis">
          Mbps
        </text>

        {/* Draw Tx solid first, then Rx dashed ON TOP so Tx === Rx alternates cyan/violet visibly */}
        {showTx && <polygon points={area('tx')} fill="url(#trex-tx-fill)" />}
        {showRx && <polygon points={area('rx')} fill="url(#trex-rx-fill)" />}

        {showTx && (
          <polyline
            points={line('tx')}
            fill="none"
            stroke="var(--tx)"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        )}
        {showRx && (
          <polyline
            points={line('rx')}
            fill="none"
            stroke="var(--rx)"
            strokeWidth="2.3"
            strokeDasharray={showTx ? '7 6' : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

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
            {showTx && (
              <circle
                cx={xFor(hoverIdx)}
                cy={yFor(activePoint.tx)}
                r="5.5"
                fill="var(--panel)"
                stroke="var(--tx)"
                strokeWidth="2.2"
              />
            )}
            {showRx && (
              <circle
                cx={xFor(hoverIdx)}
                cy={yFor(activePoint.rx)}
                r="3.2"
                fill="var(--rx)"
                stroke="var(--panel)"
                strokeWidth="1.2"
              />
            )}
          </g>
        )}
      </>
    );
  };

  const renderMirror = () => {
    const midY = PAD_TOP + PLOT_H / 2;
    const halfH = PLOT_H / 2;
    const yTx = (bps: number) => midY - (bps / 1e6 / maxMbps) * halfH;
    const yRx = (bps: number) => midY + (bps / 1e6 / maxMbps) * halfH;

    const txLine = points.map((p, i) => `${xFor(i).toFixed(1)},${yTx(p.tx).toFixed(1)}`).join(' ');
    const rxLine = points.map((p, i) => `${xFor(i).toFixed(1)},${yRx(p.rx).toFixed(1)}`).join(' ');
    const txArea = `${xFor(0).toFixed(1)},${midY.toFixed(1)} ${txLine} ${xFor(points.length - 1).toFixed(1)},${midY.toFixed(1)}`;
    const rxArea = `${xFor(0).toFixed(1)},${midY.toFixed(1)} ${rxLine} ${xFor(points.length - 1).toFixed(1)},${midY.toFixed(1)}`;

    return (
      <>
        {[1, 0.5, 0, -0.5, -1].map((frac) => {
          const y = midY - frac * halfH;
          const isZero = frac === 0;
          return (
            <g key={frac}>
              <line
                x1={PAD_LEFT}
                x2={CHART_W - PAD_RIGHT}
                y1={y}
                y2={y}
                stroke={isZero ? 'var(--line-strong)' : 'var(--line)'}
                strokeWidth={isZero ? 1.2 : 1}
                strokeDasharray={isZero ? undefined : '3 4'}
              />
              <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className="axis">
                {formatTick(Math.abs(frac) * maxMbps)}
              </text>
            </g>
          );
        })}

        <text x={PAD_LEFT - 8} y={13} textAnchor="end" className="axis">
          Mbps
        </text>
        <text x={PAD_LEFT + 6} y={PAD_TOP + 11} className="axis axis-tx">
          ▲ Tx
        </text>
        <text x={PAD_LEFT + 6} y={PAD_TOP + PLOT_H - 4} className="axis axis-rx">
          ▼ Rx
        </text>

        {showTx && (
          <>
            <polygon points={txArea} fill="url(#trex-tx-fill)" />
            <polyline points={txLine} fill="none" stroke="var(--tx)" strokeWidth="2.3" strokeLinejoin="round" />
          </>
        )}
        {showRx && (
          <>
            <polygon points={rxArea} fill="url(#trex-rx-fill-mirror)" />
            <polyline points={rxLine} fill="none" stroke="var(--rx)" strokeWidth="2.3" strokeLinejoin="round" />
          </>
        )}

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
            {showTx && (
              <circle
                cx={xFor(hoverIdx)}
                cy={yTx(activePoint.tx)}
                r="4.2"
                fill="var(--panel)"
                stroke="var(--tx)"
                strokeWidth="2.2"
              />
            )}
            {showRx && (
              <circle
                cx={xFor(hoverIdx)}
                cy={yRx(activePoint.rx)}
                r="4.2"
                fill="var(--panel)"
                stroke="var(--rx)"
                strokeWidth="2.2"
              />
            )}
          </g>
        )}
      </>
    );
  };

  const renderSplit = () => {
    const gap = 22;
    const trackH = (PLOT_H - gap) / 2;
    const topY0 = PAD_TOP;
    const botY0 = PAD_TOP + trackH + gap;

    const yTx = (bps: number) => topY0 + trackH - (bps / 1e6 / maxTxMbps) * trackH;
    const yRx = (bps: number) => botY0 + trackH - (bps / 1e6 / maxRxMbps) * trackH;

    const txLine = points.map((p, i) => `${xFor(i).toFixed(1)},${yTx(p.tx).toFixed(1)}`).join(' ');
    const rxLine = points.map((p, i) => `${xFor(i).toFixed(1)},${yRx(p.rx).toFixed(1)}`).join(' ');
    const txArea = `${xFor(0).toFixed(1)},${(topY0 + trackH).toFixed(1)} ${txLine} ${xFor(points.length - 1).toFixed(1)},${(topY0 + trackH).toFixed(1)}`;
    const rxArea = `${xFor(0).toFixed(1)},${(botY0 + trackH).toFixed(1)} ${rxLine} ${xFor(points.length - 1).toFixed(1)},${(botY0 + trackH).toFixed(1)}`;

    return (
      <>
        <text x={PAD_LEFT - 8} y={13} textAnchor="end" className="axis">
          Mbps
        </text>
        <text x={PAD_LEFT + 6} y={topY0 + 10} className="axis axis-tx">
          Tx L1
        </text>
        <text x={PAD_LEFT + 6} y={botY0 + 10} className="axis axis-rx">
          Rx L1
        </text>

        {[0, 0.5, 1].map((frac) => {
          const ty = topY0 + trackH - frac * trackH;
          const by = botY0 + trackH - frac * trackH;
          return (
            <g key={frac}>
              <line
                x1={PAD_LEFT}
                x2={CHART_W - PAD_RIGHT}
                y1={ty}
                y2={ty}
                stroke="var(--line)"
                strokeDasharray={frac === 0 ? undefined : '3 4'}
              />
              <text x={PAD_LEFT - 8} y={ty + 4} textAnchor="end" className="axis">
                {formatTick(frac * maxTxMbps)}
              </text>

              <line
                x1={PAD_LEFT}
                x2={CHART_W - PAD_RIGHT}
                y1={by}
                y2={by}
                stroke="var(--line)"
                strokeDasharray={frac === 0 ? undefined : '3 4'}
              />
              <text x={PAD_LEFT - 8} y={by + 4} textAnchor="end" className="axis">
                {formatTick(frac * maxRxMbps)}
              </text>
            </g>
          );
        })}

        <polygon points={txArea} fill="url(#trex-tx-fill)" />
        <polyline points={txLine} fill="none" stroke="var(--tx)" strokeWidth="2.3" strokeLinejoin="round" />

        <polygon points={rxArea} fill="url(#trex-rx-fill)" />
        <polyline points={rxLine} fill="none" stroke="var(--rx)" strokeWidth="2.3" strokeLinejoin="round" />

        {activePoint && hoverIdx !== null && (
          <g>
            <line
              x1={xFor(hoverIdx)}
              x2={xFor(hoverIdx)}
              y1={topY0}
              y2={botY0 + trackH}
              stroke="var(--muted)"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <circle cx={xFor(hoverIdx)} cy={yTx(activePoint.tx)} r="4" fill="var(--panel)" stroke="var(--tx)" strokeWidth="2" />
            <circle cx={xFor(hoverIdx)} cy={yRx(activePoint.rx)} r="4" fill="var(--panel)" stroke="var(--rx)" strokeWidth="2" />
          </g>
        )}
      </>
    );
  };

  return (
    <section className="panel chart-panel" aria-label="L1 throughput history">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">PERFORMANCE TELEMETRY</span>
          <h3>L1 throughput</h3>
        </div>

        <div className="chart-toolbar">
          <div className="legend" role="group" aria-label="Toggle chart series">
            <button
              type="button"
              className={`legend-btn tx ${showTx ? '' : 'off'}`}
              aria-pressed={showTx}
              onClick={() => toggleSeries('tx')}
              title="Click to show/hide Tx line"
            >
              <span className="legend-line solid" aria-hidden="true" />
              Tx {latest ? `${formatNumber(latest.tx, 1e6, 2)} Mbps` : '—'}
            </button>
            <button
              type="button"
              className={`legend-btn rx ${showRx ? '' : 'off'}`}
              aria-pressed={showRx}
              onClick={() => toggleSeries('rx')}
              title="Click to show/hide Rx line"
            >
              <span className="legend-line dashed" aria-hidden="true" />
              Rx {latest ? `${formatNumber(latest.rx, 1e6, 2)} Mbps` : '—'}
            </button>
          </div>

          <div className="segmented chart-mode-seg" role="group" aria-label="Throughput chart layout">
            <button
              type="button"
              className={viewMode === 'overlay' ? 'active' : ''}
              aria-pressed={viewMode === 'overlay'}
              onClick={() => setViewMode('overlay')}
              title="Overlay Tx (solid) with Rx (dashed on top)"
            >
              Overlay
            </button>
            <button
              type="button"
              className={viewMode === 'mirror' ? 'active' : ''}
              aria-pressed={viewMode === 'mirror'}
              onClick={() => setViewMode('mirror')}
              title="Mirror Tx above axis and Rx below axis"
            >
              Mirror
            </button>
            <button
              type="button"
              className={viewMode === 'split' ? 'active' : ''}
              aria-pressed={viewMode === 'split'}
              onClick={() => setViewMode('split')}
              title="Separate synchronized Tx and Rx tracks"
            >
              Split
            </button>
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
              aria-label={`Transmit and receive L1 throughput in Mbps (${viewMode} view) over ${points.length} samples. Latest Tx ${formatNumber(latest?.tx, 1e6, 2)} Mbps, Rx ${formatNumber(latest?.rx, 1e6, 2)} Mbps.`}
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
                <linearGradient id="trex-rx-fill-mirror" x1="0" y1="1" x2="0" y2="0">
                  <stop offset="0%" stopColor="var(--rx)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--rx)" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {viewMode === 'overlay'
                ? renderOverlay()
                : viewMode === 'mirror'
                  ? renderMirror()
                  : renderSplit()}

              {timeTicks.map((idx, pos) => (
                <text
                  key={pos}
                  x={xFor(idx)}
                  y={CHART_H - 7}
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
                <span className="text-muted">
                  Δ {activeDeltaMbps != null ? `${activeDeltaMbps >= 0 ? '+' : ''}${activeDeltaMbps.toFixed(2)}` : '—'}
                </span>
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
