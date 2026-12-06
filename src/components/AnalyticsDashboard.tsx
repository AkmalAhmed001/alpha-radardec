import React from 'react';
import { AnalyticsSummaryV3, PerformanceStats } from '../types';
import { Activity, Target, Zap, Clock, ShieldAlert } from 'lucide-react';

interface Props {
  analytics: AnalyticsSummaryV3 | null;
}

export function AnalyticsDashboard({ analytics }: Props) {
  if (!analytics) {
    return (
      <div className="h-64 flex flex-col items-center justify-center opacity-40 italic">
        <Activity className="w-10 h-10 mb-2 animate-pulse" />
        <p className="label-micro">Calculating Edge Analytics...</p>
      </div>
    );
  }

  const unweighted = analytics.unweightedOverview ?? analytics.overview;
  const weighted = analytics.sizeWeightedOverview;
  const netAfterCosts = analytics.netAfterCostsOverview;

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex items-center justify-between border-b border-zinc-900 pb-4">
        <div>
          <h3 className="text-2xl font-black tracking-tighter uppercase">Mission Control <span className="text-green-500 ml-2">📊</span></h3>
          <p className="label-micro text-zinc-500 mt-1">Phase 1 Execution Realism &amp; Analytics Intelligence</p>
        </div>
      </div>

      {/* UTC Concentration Warning Banner */}
      {analytics.utcConcentrationWarning?.triggered && analytics.utcConcentrationWarning.message && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3 flex items-center gap-3 text-xs font-mono text-amber-200">
          <Clock className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{analytics.utcConcentrationWarning.message}</span>
        </div>
      )}

      {/* PANEL 1 - Unweighted Overview */}
      {unweighted && (
        <div className="space-y-4">
          <h4 className="label-micro text-zinc-400 border-l-2 border-white pl-2 uppercase">
            Panel 1 // Edge Overview (Unweighted 1x Price Return)
          </h4>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard title="Win Rate" value={`${(unweighted.winRate ?? 0).toFixed(1)}%`} highlight={(unweighted.winRate ?? 0) > 50} icon={<Target className="w-4 h-4" />} />
            <StatCard title="Profit Factor" value={(unweighted.profitFactor ?? 0).toFixed(2)} highlight={(unweighted.profitFactor ?? 0) > 1} icon={<Activity className="w-4 h-4" />} />
            <StatCard title="Avg PnL (Gross)" value={`${(unweighted.totalProfit ?? 0) > 0 ? '+' : ''}${((unweighted.totalProfit ?? 0) / (unweighted.total || 1)).toFixed(2)}%`} highlight={(unweighted.totalProfit ?? 0) > 0} icon={<Activity className="w-4 h-4" />} />
            <StatCard title="Total Trades" value={(unweighted.total ?? 0).toString()} highlight={true} icon={<Activity className="w-4 h-4" />} />
          </div>

          {/* Separated Size-Weighted & Net-After-Costs summaries */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {weighted && (
              <div className="bg-zinc-900/40 border border-white/5 p-4 rounded-xl">
                <p className="label-micro text-zinc-400 uppercase mb-2">Size-Weighted Performance (Applied Position Multiplier)</p>
                <div className="flex flex-wrap gap-6 text-xs font-mono">
                  <span>Weighted Total PnL: <strong className={weighted.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}>{weighted.totalProfit >= 0 ? '+' : ''}{weighted.totalProfit.toFixed(2)}%</strong></span>
                  <span>PF: <strong>{weighted.profitFactor.toFixed(2)}</strong></span>
                  <span>Weighted WR: <strong>{weighted.winRate.toFixed(1)}%</strong></span>
                </div>
              </div>
            )}

            {netAfterCosts && (
              <div className="bg-zinc-900/40 border border-white/5 p-4 rounded-xl space-y-2 tabular-nums">
                <p className="label-micro text-zinc-400">
                  Net-After-Costs Summary · Coverage {(netAfterCosts.coveragePct ?? 0).toFixed(1)}% ({netAfterCosts.coveredTrades}/{netAfterCosts.totalClosed ?? netAfterCosts.coveredTrades + netAfterCosts.incompleteFundingTrades} closed · Incomplete {netAfterCosts.incompleteFundingTrades})
                </p>
                {netAfterCosts.simulated && netAfterCosts.simulated.coveredTrades > 0 ? (
                  <div className="flex flex-wrap gap-5 text-xs font-mono">
                    <span className="text-zinc-400">SIMULATED (N={netAfterCosts.simulated.coveredTrades}):</span>
                    <span>Net PnL: <strong className={netAfterCosts.simulated.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}>{netAfterCosts.simulated.totalProfit >= 0 ? '+' : ''}{netAfterCosts.simulated.totalProfit.toFixed(2)}%</strong></span>
                    <span>PF: <strong>{netAfterCosts.simulated.profitFactor.toFixed(2)}</strong></span>
                    <span>WR: <strong>{netAfterCosts.simulated.winRate.toFixed(1)}%</strong></span>
                  </div>
                ) : (
                  <p className="text-xs font-mono text-zinc-500">
                    SIMULATED (N=0): Awaiting Phase 2 closed trades with simulated fees, slippage &amp; funding.
                  </p>
                )}
                {netAfterCosts.retroEstimate && netAfterCosts.retroEstimate.coveredTrades > 0 && (
                  <div className="flex flex-wrap gap-5 text-xs font-mono pt-1 border-t border-white/5 text-amber-200/90">
                    <span className="text-amber-400">RETRO_ESTIMATE Funding-Only (N={netAfterCosts.retroEstimate.coveredTrades}):</span>
                    <span>Net PnL: <strong className={netAfterCosts.retroEstimate.totalProfit >= 0 ? 'text-green-400' : 'text-red-400'}>{netAfterCosts.retroEstimate.totalProfit >= 0 ? '+' : ''}{netAfterCosts.retroEstimate.totalProfit.toFixed(2)}%</strong></span>
                    <span>PF: <strong>{netAfterCosts.retroEstimate.profitFactor.toFixed(2)}</strong></span>
                    <span>WR: <strong>{netAfterCosts.retroEstimate.winRate.toFixed(1)}%</strong></span>
                  </div>
                )}
                {netAfterCosts.unassigned && netAfterCosts.unassigned.coveredTrades > 0 && (
                  <div className="flex flex-wrap gap-5 text-xs font-mono pt-1 border-t border-white/5 text-zinc-400">
                    <span>Legacy / Unassigned (N={netAfterCosts.unassigned.coveredTrades}):</span>
                    <span>Net PnL: <strong>{netAfterCosts.unassigned.totalProfit >= 0 ? '+' : ''}{netAfterCosts.unassigned.totalProfit.toFixed(2)}%</strong></span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* PANEL 2 - Separated Composite VCI vs Raw RVOL */}
        <div className="space-y-4">
          <h4 className="label-micro text-zinc-400 border-l-2 border-orange-500 pl-2 uppercase">
            Panel 2 // Composite VCI (0-100) &amp; Raw RVOL
          </h4>
          <div className="space-y-3">
            <EdgeRow label="Composite VCI (80-100)" stats={analytics.vci?.high} />
            <EdgeRow label="Composite VCI (65-79)" stats={analytics.vci?.mid} />
            <EdgeRow label="Composite VCI (<65)" stats={analytics.vci?.low} />
          </div>
          {analytics.rvolBuckets && (
            <div className="space-y-2 pt-2 border-t border-white/5">
              <p className="text-[10px] font-mono text-zinc-500 uppercase">
                Raw RVOL Multiples (Covered N={analytics.rvolBuckets.coveredTrades})
              </p>
              <EdgeRow label="RVOL 2.5x - 4.0x" stats={analytics.rvolBuckets.high} />
              <EdgeRow label="RVOL >= 4.0x" stats={analytics.rvolBuckets.extreme} />
            </div>
          )}
        </div>

        {/* PANEL 3 - Session Performance */}
        <div className="space-y-4">
          <h4 className="label-micro text-zinc-400 border-l-2 border-blue-500 pl-2 uppercase">Panel 3 // Session Velocity</h4>
          <div className="space-y-3">
            <EdgeRow label="Asia Session (00-08 UTC)" stats={analytics.sessions?.Asia} />
            <EdgeRow label="EU Session (08-16 UTC)" stats={analytics.sessions?.EU} />
            <EdgeRow label="US Session (16-24 UTC)" stats={analytics.sessions?.US} />
          </div>
        </div>

        {/* PANEL 4 - Pattern Intelligence (Honest Not-Implemented Status) */}
        <div className="space-y-4">
          <h4 className="label-micro text-zinc-400 border-l-2 border-purple-500 pl-2 uppercase">
            Panel 4 // Trap Telemetry
          </h4>
          <div className="bg-zinc-900/50 border border-zinc-800 rounded p-3 flex items-center gap-2 text-xs font-mono text-zinc-400">
            <ShieldAlert className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>{analytics.patterns?.status || 'N/A — trap telemetry not implemented'}</span>
          </div>
          <div className="space-y-3 opacity-60">
            <EdgeRow label="Trap Detected (Legacy/N/A)" stats={analytics.patterns?.trap} />
            <EdgeRow label="No Trap Telemetry" stats={analytics.patterns?.noTrap} />
          </div>
        </div>
      </div>

      {analytics.drawdown?.note && (
        <p className="text-[11px] font-mono text-zinc-500 border-t border-zinc-900 pt-3">
          Drawdown Note: {analytics.drawdown.note} (Max DD: {(analytics.drawdown.maxDrawdown ?? 0).toFixed(2)}%, Max Loss Streak: {analytics.drawdown.maxConsecutiveLosses ?? 0})
        </p>
      )}

      {/* Top Setup Detector */}
      <TopSetupDetector topSetup={analytics.topSetup} />

    </div>
  );
}

const getConfidenceTier = (n: number) => {
  if (n < 10) return { label: "Low Confidence (Gathering Data)", color: "text-red-400 border-red-500/30", badgeBg: "bg-red-500/10" };
  if (n < 30) return { label: "Moderate Confidence", color: "text-yellow-400 border-yellow-500/30", badgeBg: "bg-yellow-500/10" };
  return { label: "High Statistical Edge", color: "text-green-400 border-green-500/30", badgeBg: "bg-green-500/10" };
};

export function TopSetupDetector({ topSetup }: { topSetup?: AnalyticsSummaryV3['topSetup'] }) {
  if (!topSetup) return null;
  const confidence = getConfidenceTier(topSetup.sampleSize);

  return (
    <div className="bg-slate-900 border border-blue-500/50 rounded-lg p-6 relative overflow-hidden shadow-[0_0_15px_rgba(59,130,246,0.15)] col-span-full mt-8">
      {/* Background glow effect */}
      <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/10 blur-3xl rounded-full pointer-events-none"></div>

      <div className="flex flex-col md:flex-row md:items-center justify-between mb-4 gap-4">
        <h3 className="text-xl font-bold text-white flex items-center gap-2">
          <span className="text-blue-400">🎯</span> Top Setup Detector
        </h3>
        
        {/* Confidence Badge */}
        <div className={`px-3 py-1 text-xs font-mono uppercase tracking-wider border rounded ${confidence.badgeBg} ${confidence.color}`}>
          {confidence.label} (N={topSetup.sampleSize})
        </div>
      </div>

      <div className="bg-slate-950 rounded border border-slate-800 p-4 font-mono z-10 relative">
        <div className="text-sm text-slate-400 mb-1">OPTIMAL CONFLUENCE DETECTED:</div>
        <div className="text-lg text-blue-300 font-semibold mb-4 leading-relaxed">
          {topSetup.conditions.replace(/\+/g, ' + ')}
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-slate-800 pt-4">
          <div>
            <div className="text-xs text-slate-500 mb-1">HISTORICAL WIN RATE</div>
            <div className="text-2xl text-green-400 font-bold">
              {(topSetup.winRate ?? 0).toFixed(1)}%
              <span style={{ opacity: 0.5, fontSize: '11px', marginLeft: '6px' }}>
                ({topSetup.sampleSize ?? 0}n · {topSetup.confidence} confidence)
              </span>
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 mb-1">PROFIT FACTOR</div>
            <div className="text-2xl text-white font-bold">{(topSetup.profitFactor ?? 0).toFixed(2)}x</div>
          </div>
        </div>
      </div>
      
      <div className="mt-4 text-xs text-slate-500 uppercase tracking-widest text-center">
        Action: Prioritize volume scaling on this setup
      </div>
    </div>
  );
}

function StatCard({ title, value, highlight, icon }: { title: string, value: string, highlight: boolean, icon: React.ReactNode }) {
  return (
    <div className="bg-zinc-900/40 border border-white/5 p-4 rounded-xl flex flex-col justify-between">
      <div className="flex items-center justify-between mb-2 opacity-60 text-zinc-400">
        <p className="label-micro uppercase tracking-widest">{title}</p>
        {icon}
      </div>
      <p className={`text-3xl font-black font-mono ${highlight ? 'text-green-500' : 'text-zinc-300'}`}>{value}</p>
    </div>
  );
}

function EdgeRow({ label, stats }: { label: string, stats?: PerformanceStats }) {
  if (!stats) return null;
  return (
     <div className="bg-black/40 border border-white/5 p-3 rounded flex flex-col gap-2">
        <div className="flex items-center justify-between">
           <p className="data-value font-bold text-xs tracking-widest">{label}</p>
           <p className="text-[10px] text-zinc-500 font-mono">{stats.total} Trades</p>
        </div>
        <div className="flex items-center justify-between text-right border-t border-white/5 pt-2 mt-1">
            <div className="text-left">
              <p className="label-micro text-zinc-600 mb-0.5">Win Rate</p>
              <p className={`text-sm font-black font-mono ${(stats.winRate ?? 0) > 50 ? 'text-green-500' : 'text-yellow-500'}`}>{(stats.winRate ?? 0).toFixed(1)}%</p>
            </div>
            <div>
              <p className="label-micro text-zinc-600 mb-0.5">Net PnL</p>
              <p className={`text-sm font-black font-mono ${(stats.totalProfit ?? 0) >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                {(stats.totalProfit ?? 0) > 0 ? '+' : ''}{(stats.totalProfit ?? 0).toFixed(1)}%
              </p>
            </div>
        </div>
     </div>
  );
}
