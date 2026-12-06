import { useCallback, useEffect, useMemo, useState } from 'react';
import { NetAfterCostsBucketStats, Signal } from '../types';
import { formatDistanceToNow } from 'date-fns';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import {
  RefreshCw,
  Download,
  XCircle,
  ShieldCheck,
  Clock,
  Search,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { fetchApiJson } from '../lib/apiFetch';
import { buildPaperTradesCsv } from '../lib/csv';

interface FrozenSymbolInfo {
  symbol: string;
  freezeUntil: number;
  openCount: number;
}

interface PaperRecordsSummary {
  openCount: number;
  closedCount: number;
  finalizedGrossCount?: number;
  provisionalCount?: number;
  wins: number;
  losses: number;
  expired: number;
  manual: number;
  winRate: number | null;
  realizedPnL: number;
  unrealizedPnL: number;
  combinedPnL: number;
  profitFactor: number;
  avgHoldMins: number;
  bestTradePnl: number;
  worstTradePnl: number;
  tp1ReachedCount: number;
  tp2ReachedCount: number;
  netAfterCosts?: NetAfterCostsBucketStats & {
    simulated?: NetAfterCostsBucketStats;
    retroEstimate?: NetAfterCostsBucketStats;
    unassigned?: NetAfterCostsBucketStats;
  };
}

const EXIT_REASON_LABELS: Record<string, string> = {
  TP1_TARGET: 'TP1 Target',
  TP2_TARGET: 'TP2 Target',
  TP3_TARGET: 'TP3 Target',
  TRAILING_TP: 'Trailing Stop TP',
  BREAKEVEN_SL: 'Breakeven Stop',
  STOP_LOSS: 'Stop Loss',
  TIME_STOP: 'Time Stop',
  MANUAL_CLOSE: 'Manual Close',
};

function formatDurationMins(mins?: number): string {
  if (typeof mins !== 'number' || !Number.isFinite(mins)) return '—';
  if (mins < 1) return '<1m';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatPrice(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '—';
  return `$${val.toLocaleString(undefined, {
    minimumFractionDigits: val < 1 ? 4 : 2,
    maximumFractionDigits: val < 1 ? 6 : 2,
  })}`;
}

export function PnLDashboard() {
  const { getToken, user } = useAuth();
  const [openTrades, setOpenTrades] = useState<Signal[]>([]);
  const [closedRecords, setClosedRecords] = useState<Signal[]>([]);
  const [totalClosedCount, setTotalClosedCount] = useState<number>(0);
  const [frozenSymbols, setFrozenSymbols] = useState<FrozenSymbolInfo[]>([]);
  const [summary, setSummary] = useState<PaperRecordsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Record filters
  const [symbolQuery, setSymbolQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'TP' | 'SL' | 'EXPIRED' | 'MANUAL'>('ALL');
  const [strategyFilter, setStrategyFilter] = useState<string>('ALL');

  const fetchData = useCallback(async (isManual = false) => {
    if (!user) return;
    if (isManual) setRefreshing(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetchApiJson<any>(
        '/api/paper-trades/records?limit=5000',
        { headers: { Authorization: `Bearer ${token}` } },
        { maxRetries: 3, baseDelayMs: 1200 }
      );
      if (!res.ok || !res.data) return;
      const data = res.data;
      if (Array.isArray(data.openTrades)) setOpenTrades(data.openTrades);
      if (Array.isArray(data.closedRecords)) setClosedRecords(data.closedRecords);
      if (typeof data.totalClosedCount === 'number') setTotalClosedCount(data.totalClosedCount);
      if (Array.isArray(data.frozenSymbols)) setFrozenSymbols(data.frozenSymbols);
      if (data.summary) setSummary(data.summary);
    } catch {
      // Transient error handled gracefully
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [getToken, user]);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    fetchData();
    const interval = setInterval(() => fetchData(false), 15_000);
    return () => clearInterval(interval);
  }, [user, fetchData]);

  const handleClosePaperTrade = async (tradeId: string, symbol: string) => {
    if (!user || closingId) return;
    setClosingId(tradeId);
    setActionMessage(null);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetchApiJson<any>(
        `/api/paper-trades/${encodeURIComponent(tradeId)}/close`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
        { maxRetries: 2, baseDelayMs: 1000 }
      );
      if (!res.ok) {
        setActionMessage({ type: 'err', text: res.error || `Failed to close ${symbol}` });
      } else {
        const pnl = res.data?.closedRecord?.final_pnl ?? 0;
        setActionMessage({
          type: 'ok',
          text: `Closed ${symbol} paper position (${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}%) and archived to records.`,
        });
        await fetchData(false);
      }
    } catch {
      setActionMessage({ type: 'err', text: `Network error while closing ${symbol}` });
    } finally {
      setClosingId(null);
    }
  };

  const strategies = useMemo(() => {
    const set = new Set<string>();
    for (const r of closedRecords) {
      const name = r.strategy_name || r.strategy;
      if (name) set.add(name);
    }
    return Array.from(set).sort();
  }, [closedRecords]);

  const filteredRecords = useMemo(() => {
    const q = symbolQuery.trim().toUpperCase();
    return [...closedRecords]
      .filter((r) => {
        if (q && !r.symbol.toUpperCase().includes(q)) return false;
        if (outcomeFilter !== 'ALL' && r.outcome !== outcomeFilter) return false;
        const strat = r.strategy_name || r.strategy || '';
        if (strategyFilter !== 'ALL' && strat !== strategyFilter) return false;
        return true;
      })
      .sort((a, b) => (b.closed_at || b.timestamp || 0) - (a.closed_at || a.timestamp || 0));
  }, [closedRecords, symbolQuery, outcomeFilter, strategyFilter]);

  const chronologicalClosed = useMemo(
    () =>
      [...closedRecords].sort(
        (a, b) => (a.closed_at || a.timestamp || 0) - (b.closed_at || b.timestamp || 0)
      ),
    [closedRecords]
  );

  const chartData = useMemo(() => {
    let running = 0;
    return chronologicalClosed
      .filter((t) => typeof t.final_pnl === 'number' && Number.isFinite(t.final_pnl))
      .map((t) => {
        const pnl = t.final_pnl!;
        running += pnl;
        const ts = t.closed_at || t.timestamp || 0;
        return {
          symbol: t.symbol,
          time: ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—',
          pnl: Number(pnl.toFixed(2)),
          cum: Number(running.toFixed(2)),
          reason: (t.exit_reason && EXIT_REASON_LABELS[t.exit_reason]) || t.outcome || 'CLOSED',
        };
      });
  }, [chronologicalClosed]);

  const handleExportCsv = () => {
    const csv = buildPaperTradesCsv(filteredRecords);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `paper-trade-records-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return <div className="p-6 text-zinc-400 font-mono text-sm">Loading Paper Trades &amp; Records...</div>;
  }

  const finalizedClosed = closedRecords.filter(
    (t) => typeof t.final_pnl === 'number' && Number.isFinite(t.final_pnl)
  );
  const unrealizedPnL =
    summary?.unrealizedPnL ??
    openTrades.reduce((acc, t) => acc + (typeof t.pnl === 'number' && Number.isFinite(t.pnl) ? t.pnl : 0), 0);
  const realizedPnL =
    summary?.realizedPnL ?? finalizedClosed.reduce((acc, curr) => acc + curr.final_pnl!, 0);
  const combinedPnL = realizedPnL + unrealizedPnL;
  const winRate =
    summary?.winRate ??
    (finalizedClosed.length > 0
      ? (finalizedClosed.filter((t) => t.outcome === 'TP').length / finalizedClosed.length) * 100
      : null);
  const netSummary = summary?.netAfterCosts;

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
        <div>
          <h2 className="text-xl font-black uppercase tracking-tight text-white">
            Dynamic Paper Trading &amp; Ledger
          </h2>
          <p className="text-[11px] font-mono text-zinc-500 mt-1">
            15s live lifecycle tracking (TP1 breakeven lock • ATR trailing SL • TP2/TP3 • 12h time-stop) &amp; persisted audit records
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded border border-purple-500/30 bg-purple-500/10 text-purple-300">
            {openTrades.length} Open • {totalClosedCount || closedRecords.length} Archived
          </span>
          <button
            onClick={() => fetchData(true)}
            disabled={refreshing}
            className="flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
            Sync
          </button>
        </div>
      </div>

      {actionMessage && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs font-mono flex items-center justify-between ${
            actionMessage.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-300'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button
            onClick={() => setActionMessage(null)}
            className="text-zinc-400 hover:text-white ml-4"
          >
            ✕
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-zinc-900/70 border border-zinc-800 rounded-lg">
          <p className="label-micro text-zinc-500">Open Paper Trades</p>
          <p className="text-2xl font-black font-mono text-white mt-1">{openTrades.length}</p>
          <p className={`text-xs font-mono mt-1 ${unrealizedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            Unrealized: {unrealizedPnL >= 0 ? '+' : ''}{unrealizedPnL.toFixed(2)}%
          </p>
        </div>

        <div className="p-4 bg-zinc-900/70 border border-zinc-800 rounded-lg tabular-nums">
          <p className="label-micro text-zinc-500">Realized Gross PnL ({finalizedClosed.length} Finalized / {closedRecords.length} Closed)</p>
          <p className={`text-2xl font-black font-mono mt-1 ${realizedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            {realizedPnL >= 0 ? '+' : ''}{realizedPnL.toFixed(2)}%
          </p>
          <p className="text-xs font-mono text-zinc-400 mt-1">
            Profit Factor: {summary ? (summary.profitFactor >= 999 ? '∞' : summary.profitFactor.toFixed(2)) : '—'}
          </p>
        </div>

        <div className="p-4 bg-zinc-900/70 border border-zinc-800 rounded-lg tabular-nums">
          <p className="label-micro text-zinc-500">Combined Gross PnL</p>
          <p className={`text-2xl font-black font-mono mt-1 ${combinedPnL >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            {combinedPnL >= 0 ? '+' : ''}{combinedPnL.toFixed(2)}%
          </p>
          <p className="text-xs font-mono text-zinc-400 mt-1">
            Best: +{(summary?.bestTradePnl ?? 0).toFixed(2)}% / Worst: {(summary?.worstTradePnl ?? 0).toFixed(2)}%
          </p>
        </div>

        <div className="p-4 bg-zinc-900/70 border border-zinc-800 rounded-lg tabular-nums">
          <p className="label-micro text-zinc-500">Closed Win Rate</p>
          <p className="text-2xl font-black font-mono text-white mt-1">
            {winRate !== null ? `${winRate.toFixed(1)}%` : '—'}
          </p>
          <p className="text-xs font-mono text-zinc-400 mt-1">
            Avg Hold: {formatDurationMins(summary?.avgHoldMins)} · TP1 Hits: {summary?.tp1ReachedCount ?? 0}
          </p>
        </div>
      </div>

      {/* Phase 2 Net-After-Costs & Accounting Coverage */}
      {netSummary && (
        <div className="px-4 py-3 bg-zinc-900/60 border border-zinc-800 rounded-lg flex flex-wrap items-center justify-between gap-4 text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-4 text-zinc-300">
            <span className="text-zinc-400 uppercase tracking-wider text-[10px]">
              Net After Costs
            </span>
            <span>
              Coverage {(netSummary.coveragePct ?? 0).toFixed(1)}% ({netSummary.coveredTrades}/{netSummary.totalClosed ?? closedRecords.length})
            </span>
            <span className="text-zinc-600" aria-hidden="true">·</span>
            <span>
              Overall Net:{' '}
              <strong className={netSummary.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}>
                {netSummary.totalProfit >= 0 ? '+' : ''}{netSummary.totalProfit.toFixed(2)}%
              </strong>
              {' '}(WR {netSummary.winRate.toFixed(1)}%, PF {netSummary.profitFactor >= 999 ? '∞' : netSummary.profitFactor.toFixed(2)})
            </span>
            {netSummary.simulated && netSummary.simulated.coveredTrades > 0 && (
              <>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span>
                  SIMULATED (N={netSummary.simulated.coveredTrades}):{' '}
                  <strong className={netSummary.simulated.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}>
                    {netSummary.simulated.totalProfit >= 0 ? '+' : ''}{netSummary.simulated.totalProfit.toFixed(2)}%
                  </strong>
                </span>
              </>
            )}
            {netSummary.retroEstimate && netSummary.retroEstimate.coveredTrades > 0 && (
              <>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                <span className="text-amber-300">
                  RETRO_ESTIMATE (N={netSummary.retroEstimate.coveredTrades}):{' '}
                  <strong>
                    {netSummary.retroEstimate.totalProfit >= 0 ? '+' : ''}{netSummary.retroEstimate.totalProfit.toFixed(2)}%
                  </strong>
                </span>
              </>
            )}
          </div>
          {(netSummary.incompleteFundingTrades > 0 || (summary?.provisionalCount ?? 0) > 0) && (
            <span className="text-amber-300">
              Provisional / Incomplete: {Math.max(netSummary.incompleteFundingTrades, summary?.provisionalCount ?? 0)} excluded from finalized net
            </span>
          )}
        </div>
      )}

      {/* Stop-Out Cooldown Banner */}
      {frozenSymbols.length > 0 && (
        <div className="bg-amber-500/5 border border-amber-500/25 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
              Stop-Out Cooldown Active ({frozenSymbols.length})
            </p>
            <p className="text-[10px] font-mono text-zinc-400">
              Symbols closing at a net loss, STOP_LOSS, or MANUAL_CLOSE enter a 2h (120m) cooldown from closure timestamp
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {frozenSymbols.map((item, idx) => {
              const minsLeft = Math.max(1, Math.ceil((item.freezeUntil - Date.now()) / 60_000));
              const hours = Math.floor(minsLeft / 60);
              const mins = minsLeft % 60;
              const remainingLabel = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
              return (
                <span
                  key={`${item.symbol}-${item.freezeUntil}-${idx}`}
                  className="text-[11px] font-mono px-2.5 py-1 rounded border border-amber-500/30 bg-zinc-900/80 text-amber-200"
                >
                  {item.symbol} • {remainingLabel} left
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Open Paper Positions */}
      <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="label-micro text-zinc-300 uppercase tracking-widest">
            Active Dynamic Paper Positions ({openTrades.length})
          </h3>
          <span className="text-[10px] font-mono text-zinc-500">
            Max 1 open/symbol (120m loss/SL/manual cooldown • 8 open / 3 dir / 4 strat cap) • Auto-promotes SL to BE at TP1 &amp; Trails at TP2
          </span>
        </div>

        {openTrades.length === 0 ? (
          <div className="p-8 text-center text-xs font-mono text-zinc-500">
            No open paper positions right now. New positions open automatically as qualifying scanner signals trigger.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/70">
            {[...openTrades]
              .sort((a, b) => (b.opened_at || b.timestamp || 0) - (a.opened_at || a.timestamp || 0))
              .map((trade) => {
                const pnl = trade.pnl ?? 0;
                const stage = trade.lifecycle?.status || 'OPEN';
                const beLocked = Boolean(trade.risk?.breakeven_set);
                const trailMoved =
                  trade.risk?.initial_stop_loss !== undefined &&
                  trade.risk?.stop_loss !== trade.risk?.initial_stop_loss;
                const openedAt = trade.opened_at || trade.timestamp;

                return (
                  <div
                    key={trade.id}
                    className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-4 hover:bg-white/[0.02]"
                  >
                    <div className="flex items-center gap-3 min-w-[230px]">
                      <span
                        className={`text-[10px] font-black px-2 py-0.5 rounded ${
                          trade.type === 'LONG'
                            ? 'bg-green-500/20 text-green-400'
                            : 'bg-red-500/20 text-red-400'
                        }`}
                      >
                        {trade.type}
                      </span>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-mono font-bold text-sm text-white">{trade.symbol}</p>
                          <span
                            className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                              stage === 'TP2'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : stage === 'TP1'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                            }`}
                          >
                            {stage === 'TP2'
                              ? 'TP2 • TRAILING'
                              : stage === 'TP1'
                                ? 'TP1 • BE TRAIL'
                                : 'OPEN'}
                          </span>
                          {beLocked && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-mono text-emerald-400">
                              <ShieldCheck className="w-3 h-3" /> BE
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] font-mono text-zinc-500 mt-0.5">
                          {trade.strategy_name || trade.strategy || 'PAPER'} •{' '}
                          {trade.positionSize ? `${trade.positionSize}x` : '1x'} •{' '}
                          {openedAt && Number.isFinite(openedAt)
                            ? formatDistanceToNow(openedAt, { addSuffix: true })
                            : 'just now'}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-4 text-xs font-mono items-center flex-1 min-w-[320px]">
                      <div>
                        <p className="text-[9px] text-zinc-500 uppercase">Entry</p>
                        <p className="text-zinc-200">{formatPrice(trade.price)}</p>
                      </div>
                      <div>
                        <p className="text-[9px] text-zinc-500 uppercase">Live</p>
                        <p className="text-zinc-200">{formatPrice(trade.currentPrice ?? trade.price)}</p>
                      </div>
                      <div>
                        <p className="text-[9px] text-zinc-500 uppercase">
                          {trailMoved ? 'Dynamic SL' : 'Stop Loss'}
                        </p>
                        <p className={trailMoved ? 'text-amber-300 font-semibold' : 'text-zinc-400'}>
                          {formatPrice(trade.risk?.stop_loss)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[9px] text-zinc-500 uppercase">
                          TP1 / TP2{trade.risk?.rr1 ? ` (${trade.risk.rr1}R)` : ''}
                        </p>
                        <p className="text-zinc-400">
                          {formatPrice(trade.risk?.tp1)} / {formatPrice(trade.risk?.tp2)}
                        </p>
                        {trade.risk?.tp3 && (
                          <p className="text-[10px] text-emerald-400/80">
                            TP3 {formatPrice(trade.risk.tp3)}
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-[9px] text-zinc-500 uppercase">Peak / DD</p>
                        <p className="text-zinc-300">
                          +{(trade.peak_pnl ?? Math.max(0, pnl)).toFixed(2)}% / {(trade.max_drawdown_pnl ?? Math.min(0, pnl)).toFixed(2)}%
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-[9px] text-zinc-500 uppercase">Unrealized</p>
                        <p className={`font-bold ${pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {pnl >= 0 ? '+' : ''}{pnl.toFixed(2)}%
                        </p>
                      </div>
                    </div>

                    <button
                      onClick={() => handleClosePaperTrade(trade.id, trade.symbol)}
                      disabled={closingId === trade.id}
                      className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                      title="Close simulated paper position at current price and log to records"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      {closingId === trade.id ? 'Closing...' : 'Close'}
                    </button>
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {/* Closed Cumulative PnL Chart */}
      <div className="p-5 bg-zinc-900/50 border border-zinc-800 rounded-xl">
        <h3 className="label-micro text-zinc-300 uppercase tracking-widest mb-4">
          Closed Paper Equity Curve ({chartData.length} Trades)
        </h3>
        {chartData.length === 0 ? (
          <div className="h-40 flex items-center justify-center text-xs font-mono text-zinc-500 border border-dashed border-zinc-800 rounded-lg">
            Waiting for first paper trade to close via TP, trailing SL, stop loss, time-stop, or manual close
          </div>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                <XAxis dataKey="time" stroke="#71717a" />
                <YAxis stroke="#71717a" unit="%" />
                <Tooltip
                  contentStyle={{ backgroundColor: '#18181b', borderColor: '#27272a', color: '#fff', fontSize: '12px' }}
                  formatter={(value: any, name: any) => [`${Number(value) >= 0 ? '+' : ''}${Number(value).toFixed(2)}%`, name === 'cum' ? 'Cumulative PnL' : 'Trade PnL']}
                />
                <Line type="monotone" dataKey="cum" stroke="#10B981" strokeWidth={2} dot={{ r: 2 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Maintained Trade Records Ledger */}
      <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="label-micro text-zinc-300 uppercase tracking-widest">
              Maintained Paper Trade Records ({filteredRecords.length} of {closedRecords.length})
            </h3>
            <p className="text-[10px] font-mono text-zinc-500 mt-0.5">
              Permanent trade ledger persisted in PostgreSQL with exit reason, peak excursion, and hold duration
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Symbol..."
                value={symbolQuery}
                onChange={(e) => setSymbolQuery(e.target.value)}
                className="bg-black/60 border border-zinc-800 rounded pl-8 pr-2.5 py-1 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-purple-500 w-32"
              />
            </div>

            <select
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value as any)}
              className="bg-black/60 border border-zinc-800 rounded px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-purple-500"
            >
              <option value="ALL">All Outcomes</option>
              <option value="TP">Take Profit (TP)</option>
              <option value="SL">Stop Loss (SL)</option>
              <option value="EXPIRED">Time Stop</option>
              <option value="MANUAL">Manual Close</option>
            </select>

            <select
              value={strategyFilter}
              onChange={(e) => setStrategyFilter(e.target.value)}
              className="bg-black/60 border border-zinc-800 rounded px-2 py-1 text-xs font-mono text-zinc-200 focus:outline-none focus:border-purple-500"
            >
              <option value="ALL">All Strategies</option>
              {strategies.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            <button
              onClick={handleExportCsv}
              disabled={filteredRecords.length === 0}
              className="inline-flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 transition-colors disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {filteredRecords.length === 0 ? (
          <div className="p-8 text-center text-xs font-mono text-zinc-500">
            No archived paper trade records match the current filters yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500 bg-black/30">
                  <th className="py-2.5 px-4">Symbol / Side</th>
                  <th className="py-2.5 px-3">Strategy</th>
                  <th className="py-2.5 px-3">Entry → Exit</th>
                  <th className="py-2.5 px-3">Outcome &amp; Exit</th>
                  <th className="py-2.5 px-3">Peak / DD</th>
                  <th className="py-2.5 px-3">Hold</th>
                  <th className="py-2.5 px-3">Closed</th>
                  <th className="py-2.5 px-3 text-right">Gross PnL</th>
                  <th className="py-2.5 px-4 text-right">Net PnL / Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {filteredRecords.slice(0, 150).map((rec) => {
                  const hasFinalPnl = typeof rec.final_pnl === 'number' && Number.isFinite(rec.final_pnl);
                  const hasNetPnl =
                    typeof rec.final_pnl_net_pct === 'number' &&
                    Number.isFinite(rec.final_pnl_net_pct) &&
                    rec.funding_accounting_status !== 'INCOMPLETE';
                  const isProvisional =
                    !hasFinalPnl ||
                    !hasNetPnl ||
                    rec.funding_accounting_status === 'INCOMPLETE';
                  const exitReasonLabel =
                    (rec.exit_reason && EXIT_REASON_LABELS[rec.exit_reason]) || rec.outcome || 'CLOSED';
                  const closedTs = rec.closed_at || rec.timestamp;
                  const sourceLabel = rec.cost_accounting_source || 'LEGACY';
                  return (
                    <tr key={rec.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className={rec.type === 'LONG' ? 'text-green-400 font-bold' : 'text-red-400 font-bold'}>
                            {rec.type}
                          </span>
                          <span className="font-bold text-white">{rec.symbol}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400">
                        <div>{rec.strategy_name || rec.strategy || 'PAPER'}</div>
                        <div className="text-[10px] text-zinc-600">Score {rec.score ?? '—'}</div>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-300">
                        {formatPrice(rec.entry_price ?? rec.price)} → {rec.exit_price !== undefined ? formatPrice(rec.exit_price) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-300">
                        {exitReasonLabel}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400">
                        {typeof rec.peak_pnl === 'number' && Number.isFinite(rec.peak_pnl) ? (
                          <span className="text-emerald-400">+{rec.peak_pnl.toFixed(2)}%</span>
                        ) : (
                          <span>—</span>
                        )}
                        {' / '}
                        {typeof rec.max_drawdown_pnl === 'number' && Number.isFinite(rec.max_drawdown_pnl) ? (
                          <span className="text-red-400">{rec.max_drawdown_pnl.toFixed(2)}%</span>
                        ) : (
                          <span>—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-zinc-600" />
                          {formatDurationMins(rec.duration_mins)}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-500 text-[11px]">
                        {closedTs && Number.isFinite(closedTs)
                          ? formatDistanceToNow(closedTs, { addSuffix: true })
                          : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-bold ${
                          !hasFinalPnl
                            ? 'text-amber-300'
                            : rec.final_pnl! >= 0
                              ? 'text-green-400'
                              : 'text-red-400'
                        }`}
                      >
                        {hasFinalPnl
                          ? `${rec.final_pnl! >= 0 ? '+' : ''}${rec.final_pnl!.toFixed(2)}%`
                          : 'NULL (Provisional)'}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {hasNetPnl ? (
                          <div className="flex flex-col items-end">
                            <span className={`font-bold ${rec.final_pnl_net_pct! >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                              {rec.final_pnl_net_pct! >= 0 ? '+' : ''}{rec.final_pnl_net_pct!.toFixed(2)}%
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              {sourceLabel}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col items-end">
                            <span className="text-amber-300 font-semibold">
                              Provisional
                            </span>
                            <span className="text-[10px] text-zinc-500">
                              {rec.funding_accounting_status || (isProvisional ? 'INCOMPLETE' : sourceLabel)}
                            </span>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
