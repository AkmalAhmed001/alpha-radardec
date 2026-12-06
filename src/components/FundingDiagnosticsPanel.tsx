import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Clock } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { fetchApiJson } from '../lib/apiFetch';

type FundingPresetId = 'strict_sniper' | 'balanced' | 'pre_settlement';

interface FundingPresetConfig {
  id: FundingPresetId;
  label: string;
  description: string;
  minAbsFundingRate: number;
  minBasisAbsPct: number;
  maxMinutesToSettlement: number | null;
  minOiVelocity: number;
  requireMtfExhaustion: boolean;
  maxVwapDistPct: number;
  minVolumeMult: number;
  minConfidence: number;
  slAtrMult: number;
  tp1AtrMult: number;
  tp2AtrMult: number;
  tp3AtrMult: number;
}

interface FundingExtremeCandidate {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  fundingRate: number;
  basisPct: number;
  minutesToSettlement: number;
  oiVelocity: number | null;
  score?: number;
  gateStage: string;
  status: string;
  reason: string;
}

interface FundingDiagnosticsResponse {
  activePreset: FundingPresetId;
  presetConfig: FundingPresetConfig;
  presets: FundingPresetConfig[];
  diagnostics: {
    activePreset: FundingPresetId;
    evaluatedSymbols: number;
    extremeFundingCount: number;
    gateBreakdown: Record<string, number>;
    extremeCandidates: FundingExtremeCandidate[];
    lastUpdated: number;
  };
}

const GATE_STAGE_LABELS: Record<string, string> = {
  PENDING_SCAN: 'Pending Cycle',
  FUNDING_RATE: 'Funding Rate',
  SETTLEMENT_WINDOW: 'Settlement Window',
  BASIS_MISMATCH: 'Basis Spread',
  MTF_REGIME: '1h/4h Regime',
  OI_CROWDING: 'OI Velocity',
  CANDLE_TRIGGER: '15m Candle',
  VWAP_DIST: 'VWAP Dist',
  VOLUME: 'RVOL20',
  CONFIDENCE: 'Confidence',
  QUALIFIED: 'Qualified',
};

function formatCountdown(mins: number): string {
  if (!Number.isFinite(mins) || mins <= 0) return '—';
  const rounded = Math.round(mins);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function FundingDiagnosticsPanel() {
  const { user, getToken } = useAuth();
  const [data, setData] = useState<FundingDiagnosticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingPreset, setSavingPreset] = useState<FundingPresetId | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async (manual = false) => {
    if (!user) {
      setLoading(false);
      return;
    }
    if (manual) setRefreshing(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetchApiJson<FundingDiagnosticsResponse>(
        '/api/strategies/funding/diagnostics',
        { headers: { Authorization: `Bearer ${token}` } },
        { maxRetries: 3, baseDelayMs: 1200 }
      );
      if (!res.ok || !res.data) {
        if (!res.transientBoot) {
          setErrorMsg(res.error || 'Unable to load funding strategy diagnostics.');
        }
        return;
      }
      setData(res.data);
      setErrorMsg(null);
    } catch {
      setErrorMsg('Network error loading funding diagnostics.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user, getToken]);

  useEffect(() => {
    loadDiagnostics(false);
    const id = setInterval(() => loadDiagnostics(false), 30_000);
    return () => clearInterval(id);
  }, [loadDiagnostics]);

  const handleSelectPreset = async (presetId: FundingPresetId) => {
    if (!user || savingPreset || data?.activePreset === presetId) return;
    setSavingPreset(presetId);
    setErrorMsg(null);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetchApiJson<any>(
        '/api/strategies/funding/preset',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ presetId }),
        },
        { maxRetries: 2, baseDelayMs: 1000 }
      );
      if (!res.ok || !res.data) {
        setErrorMsg(res.error || 'Failed to update funding preset.');
      } else {
        const payload = res.data;
        setData((prev) =>
          prev
            ? {
                ...prev,
                activePreset: payload.activePreset,
                presetConfig: payload.presetConfig,
                presets: payload.presets || prev.presets,
              }
            : prev
        );
      }
    } catch {
      setErrorMsg('Network error saving funding preset.');
    } finally {
      setSavingPreset(null);
    }
  };

  if (loading) {
    return (
      <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-5 space-y-4">
        <div className="h-5 w-64 bg-zinc-800 rounded animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="h-10 bg-zinc-800/80 rounded animate-pulse" />
          <div className="h-10 bg-zinc-800/80 rounded animate-pulse" />
          <div className="h-10 bg-zinc-800/80 rounded animate-pulse" />
        </div>
        <div className="h-36 bg-zinc-800/60 rounded animate-pulse" />
      </div>
    );
  }

  const activeConfig = data?.presetConfig;
  const presets = data?.presets || [];
  const diagnostics = data?.diagnostics;
  const breakdown = diagnostics?.gateBreakdown || {};
  const candidates = diagnostics?.extremeCandidates || [];

  const funnelStages: Array<{ key: string; label: string; count: number }> = [
    { key: 'FUNDING_RATE', label: 'Funding Below Gate', count: breakdown.FUNDING_RATE ?? 0 },
    { key: 'SETTLEMENT_WINDOW', label: 'Settlement Window', count: breakdown.SETTLEMENT_WINDOW ?? 0 },
    { key: 'BASIS_MISMATCH', label: 'Basis Mismatch', count: breakdown.BASIS_MISMATCH ?? 0 },
    { key: 'MTF_REGIME', label: '1h/4h Trend Block', count: breakdown.MTF_REGIME ?? 0 },
    { key: 'OI_CROWDING', label: 'Low OI Velocity', count: breakdown.OI_CROWDING ?? 0 },
    {
      key: 'TECHNICALS',
      label: 'Candle / VWAP / Vol',
      count:
        (breakdown.CANDLE_TRIGGER ?? 0) +
        (breakdown.VWAP_DIST ?? 0) +
        (breakdown.VOLUME ?? 0) +
        (breakdown.CONFIDENCE ?? 0),
    },
    { key: 'QUALIFIED', label: 'Qualified Signals', count: breakdown.QUALIFIED ?? 0 },
  ];

  return (
    <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg overflow-hidden">
      {/* Header & Preset Segmented Switcher */}
      <div className="p-5 border-b border-zinc-800 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1 max-w-xl">
          <h3 className="text-lg font-bold tracking-tight text-white">
            Funding Squeeze Strategy &amp; Live Diagnostics
          </h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Multi-factor squeeze confirmation combining 8h funding extremity, Mark-Index basis spread, settlement countdown, selective 4h Open Interest velocity, and 1h/4h exhaustion checks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-black/50 border border-zinc-800 rounded-lg">
            {presets.map((preset) => {
              const isActive = data?.activePreset === preset.id;
              const isSaving = savingPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  onClick={() => handleSelectPreset(preset.id)}
                  disabled={Boolean(savingPreset)}
                  className={`px-3 py-1.5 rounded text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-amber-500 text-zinc-950'
                      : 'text-zinc-400 hover:text-white'
                  } disabled:opacity-60`}
                >
                  {isSaving ? 'Saving...' : preset.label}
                </button>
              );
            })}
          </div>

          <button
            onClick={() => loadDiagnostics(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-5 py-2.5 bg-red-500/10 border-b border-red-500/30 text-xs text-red-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="text-zinc-400 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* Active Preset Parameters */}
      {activeConfig && (
        <div className="p-5 border-b border-zinc-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
            <span>{activeConfig.description}</span>
            <span className="font-mono tabular-nums text-zinc-500">
              Evaluated: {diagnostics?.evaluatedSymbols ?? 0} · Extreme Funding: {diagnostics?.extremeFundingCount ?? 0}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-4 pt-1">
            <div>
              <p className="text-[11px] text-zinc-500">Min Funding</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                ±{(activeConfig.minAbsFundingRate * 100).toFixed(3)}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">Basis Spread</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                ±{activeConfig.minBasisAbsPct.toFixed(3)}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">4h OI Velocity</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                ≥ +{(activeConfig.minOiVelocity * 100).toFixed(1)}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">Settle Window</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                {activeConfig.maxMinutesToSettlement ? `≤ ${activeConfig.maxMinutesToSettlement}m` : 'Any 8h'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">Max VWAP Dist</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                ≤ {activeConfig.maxVwapDistPct.toFixed(1)}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">Min RVOL20</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                ≥ {activeConfig.minVolumeMult.toFixed(2)}x
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">Confidence</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-amber-300 mt-0.5">
                ≥ {activeConfig.minConfidence}%
              </p>
            </div>
            <div>
              <p className="text-[11px] text-zinc-500">SL / TPs</p>
              <p className="font-mono tabular-nums font-semibold text-sm text-white mt-0.5">
                {activeConfig.slAtrMult}× / {activeConfig.tp1AtrMult}·{activeConfig.tp2AtrMult}·{activeConfig.tp3AtrMult}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Last Cycle Gate Rejection Funnel */}
      <div className="px-5 py-3.5 border-b border-zinc-800 bg-black/25">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-medium text-zinc-400">Last Scan Funnel Breakdown</span>
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
            {funnelStages.map((stage) => (
              <span
                key={stage.key}
                className={stage.key === 'QUALIFIED' ? 'text-emerald-400 font-semibold' : 'text-zinc-400'}
              >
                {stage.label}: <span className="text-white">{stage.count}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Live Extreme Funding Leaderboard */}
      <div>
        <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
          <span className="text-xs font-medium text-zinc-300">
            Top Extreme Funding Perpetuals (Live Binance Premium Index)
          </span>
          <span className="text-[11px] font-mono tabular-nums text-zinc-500">
            {diagnostics?.lastUpdated
              ? `Updated ${new Date(diagnostics.lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
              : 'Waiting for first cycle'}
          </span>
        </div>

        {candidates.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            No live perpetual funding telemetry loaded yet. Click Refresh or wait for the next 60-second cycle.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-800 text-[11px] text-zinc-500 bg-black/20">
                  <th className="py-2.5 px-5 font-medium">Symbol</th>
                  <th className="py-2.5 px-3 font-medium">Bias</th>
                  <th className="py-2.5 px-3 font-medium text-right">Funding 8h</th>
                  <th className="py-2.5 px-3 font-medium text-right">Basis</th>
                  <th className="py-2.5 px-3 font-medium text-right">Settle</th>
                  <th className="py-2.5 px-3 font-medium text-right">4h OI Vel</th>
                  <th className="py-2.5 px-3 font-medium">Gate Status</th>
                  <th className="py-2.5 px-5 font-medium">Diagnostic Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {candidates.map((row, idx) => {
                  const isSignal = row.status === 'SIGNAL';
                  const stageLabel = GATE_STAGE_LABELS[row.gateStage] || row.gateStage;
                  return (
                    <tr key={`${row.symbol}-${idx}`} className="hover:bg-white/[0.02] h-10">
                      <td className="py-2 px-5 font-mono font-semibold text-white whitespace-nowrap">
                        {row.symbol}
                      </td>
                      <td className="py-2 px-3 font-mono whitespace-nowrap">
                        <span
                          className={
                            row.side === 'LONG'
                              ? 'text-emerald-400'
                              : row.side === 'SHORT'
                                ? 'text-red-400'
                                : 'text-zinc-500'
                          }
                        >
                          {row.side}
                        </span>
                      </td>
                      <td
                        className={`py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap ${
                          row.fundingRate <= -0.0005
                            ? 'text-emerald-400 font-semibold'
                            : row.fundingRate >= 0.0005
                              ? 'text-red-400 font-semibold'
                              : 'text-zinc-300'
                        }`}
                      >
                        {row.fundingRate >= 0 ? '+' : ''}{(row.fundingRate * 100).toFixed(4)}%
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right text-zinc-300 whitespace-nowrap">
                        {row.basisPct >= 0 ? '+' : ''}{row.basisPct.toFixed(3)}%
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right text-zinc-400 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 justify-end">
                          <Clock className="w-3 h-3 text-zinc-600" />
                          {formatCountdown(row.minutesToSettlement)}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap">
                        {row.oiVelocity === null || row.oiVelocity === undefined ? (
                          <span className="text-zinc-600">—</span>
                        ) : (
                          <span className={row.oiVelocity >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                            {row.oiVelocity >= 0 ? '+' : ''}{(row.oiVelocity * 100).toFixed(2)}%
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono whitespace-nowrap">
                        <span className={isSignal ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                          {isSignal ? `Qualified (${row.score ?? 0}%)` : `Blocked: ${stageLabel}`}
                        </span>
                      </td>
                      <td className="py-2 px-5 text-zinc-400 max-w-xs truncate" title={row.reason}>
                        {row.reason}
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
