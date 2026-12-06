/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Radar, 
  TrendingUp, 
  TrendingDown, 
  Activity, 
  Target,
  AlertTriangle, 
  Zap, 
  BarChart3, 
  Clock, 
  ChevronRight,
  RefreshCw,
  Search,
  Filter,
  SlidersHorizontal,
  List
} from 'lucide-react';
import { Signal, Ticker, ShortCandidate, AnalyticsSummaryV3, WeeklyPerformance } from './types';
import { formatDistanceToNow } from 'date-fns';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { LiveChart } from './components/LiveChart';
import { PnLDashboard } from './components/PnLDashboard';
import { FundingDiagnosticsPanel } from './components/FundingDiagnosticsPanel';
import { useAuth } from './contexts/AuthContext';
import { fetchApiJson } from './lib/apiFetch';
import { getRiskDisplaySummary } from './lib/risk/risk_display';

const safeFormatDistance = (timestamp?: number, addSuffix: boolean = true) => {
  if (!timestamp || !Number.isFinite(timestamp)) return '—';
  try {
    return formatDistanceToNow(timestamp, { addSuffix });
  } catch {
    return '—';
  }
};

const getSignalAge = (timestamp?: number) => {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return { label: '—', color: '#71717a' };
  }
  const hoursOld = (Date.now() - timestamp) / (1000 * 60 * 60);
  if (hoursOld >= 24) return { label: '24h+', color: '#ef4444' };   // red — stale
  if (hoursOld >= 6)  return { label: `${Math.floor(hoursOld)}h`, color: '#f59e0b' }; // amber — aging
  return { label: safeFormatDistance(timestamp, false), color: '#22c55e' }; // green — fresh
};
function IndicatorRow({ label, value, status }: { label: string, value: string | number, status: 'prime' | 'neutral' }) {
  return (
    <div className="flex items-center justify-between py-1 border-b border-white/5 last:border-0">
      <span className="text-[11px] text-zinc-500 font-medium uppercase tracking-wider">{label}</span>
      <span className={`data-value ${status === 'prime' ? 'text-green-400 font-bold' : 'text-zinc-300'}`}>{value}</span>
    </div>
  );
}

interface AdvancedFilters {
  rsiMin: string;
  rsiMax: string;
  bbPosMin: string;
  bbPosMax: string;
  pnlMin: string;
  newsBias: string;
}

export default function App() {
  const { user, loading: authLoading, isSigningIn, authError, signInWithGoogle, logout, getToken } = useAuth();
  const [signals, setSignals] = useState<Signal[]>([]);
  const [history, setHistory] = useState<Signal[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummaryV3 | null>(null);
  const [market, setMarket] = useState<Ticker[]>([]);
  const [status, setStatus] = useState<any>(null); // New state
  const [viewMode, setViewMode] = useState<'LIVE' | 'HISTORY' | 'ANALYTICS' | 'PNL' | 'SCAN_CONFIG'>('LIVE');
  const [analyticsMode, setAnalyticsMode] = useState<'ALL' | 'LIVE' | 'PAPER'>('ALL');
  const [shortCandidates, setShortCandidates] = useState<ShortCandidate[]>([]);
  const [weeklyPerformance, setWeeklyPerformance] = useState<WeeklyPerformance | null>(null);
  const [loadingWeekly, setLoadingWeekly] = useState(false);
  const [lastScan, setLastScan] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('ALL');
  const [strategyFilter, setStrategyFilter] = useState<string>('ALL');
  const [selectedSignal, setSelectedSignal] = useState<Signal | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number>(Date.now());
  const [refreshText, setRefreshText] = useState<string>('just now');
  
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [advFilters, setAdvFilters] = useState<AdvancedFilters>({
    rsiMin: '', rsiMax: '', bbPosMin: '', bbPosMax: '', pnlMin: '', newsBias: 'ALL'
  });

  const [dashFilters, setDashFilters] = useState({
    session: 'ALL',
    outcome: 'ALL',
    vciMin: '',
    coin: ''
  });

  const [chartData, setChartData] = useState<any[]>([]);
  const [loadingChart, setLoadingChart] = useState(false);
  const bootRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (bootRetryTimerRef.current) clearTimeout(bootRetryTimerRef.current);
    };
  }, []);

  const selectedSignalId = selectedSignal?.id ?? '';
  const selectedSignalSymbol = selectedSignal?.symbol ?? '';

  useEffect(() => {
    if (!selectedSignalSymbol || !user) {
      setChartData([]);
      setLoadingChart(false);
      return;
    }

    const controller = new AbortController();
    setLoadingChart(true);
    getToken()
      .then((token) =>
        fetchApiJson<any[]>(
          `/api/chart/${encodeURIComponent(selectedSignalSymbol)}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} },
          { signal: controller.signal, maxRetries: 2, baseDelayMs: 1000 }
        )
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          setChartData(res.ok && Array.isArray(res.data) ? res.data : []);
          setLoadingChart(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setChartData([]);
          setLoadingChart(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [selectedSignalSymbol, selectedSignalId, user, getToken]);

  const fetchData = useCallback(async (force: boolean = false) => {
    if (!user) return;
    if (bootRetryTimerRef.current) {
      clearTimeout(bootRetryTimerRef.current);
      bootRetryTimerRef.current = null;
    }

    try {
      const token = await getToken();
      if (!token) return;
      const params = new URLSearchParams();
      if (analyticsMode !== 'ALL') params.set('analyticsMode', analyticsMode);
      if (force) params.set('force', '1');
      const queryParams = params.toString() ? `?${params.toString()}` : '';

      const result = await fetchApiJson<any>(
        `/api/dashboard-refresh${queryParams}`,
        { headers: { Authorization: `Bearer ${token}` } },
        { maxRetries: 4, baseDelayMs: 1500 }
      );

      if (!result.ok) {
        if (result.transientBoot) {
          // Server is restarting / warming up — schedule quiet retry without spamming console errors
          bootRetryTimerRef.current = setTimeout(() => {
            void fetchData(force);
          }, 3000);
          return;
        }
        console.warn('[API] Dashboard refresh skipped:', result.error);
        setLoading(false);
        return;
      }

      const data = result.data;
      const nextSignals: Signal[] = data.signals || [];
      const nextOpenTrades: Signal[] = data.openTrades || [];
      const nextHistory: Signal[] = data.history || [];
      setSignals(nextSignals);
      setHistory(nextHistory);
      setAnalytics(data.analytics);
      setStatus(data.status);
      setLastScan(data.lastScanTime);
      setMarket(data.market || []);
      setShortCandidates(data.shorts || []);
      setSelectedSignal((prev) => {
        if (!prev) return prev;
        const match =
          nextSignals.find(
            (s) =>
              s.id === prev.id ||
              (prev.sourceSignalId && s.id === prev.sourceSignalId) ||
              (prev.paperTradeKey && s.paperTradeKey === prev.paperTradeKey)
          ) ||
          nextOpenTrades.find(
            (s) =>
              s.id === prev.id ||
              s.sourceSignalId === prev.id ||
              (prev.paperTradeKey && s.paperTradeKey === prev.paperTradeKey)
          ) ||
          nextHistory.find(
            (s) =>
              s.id === prev.id ||
              s.sourceSignalId === prev.id ||
              (prev.paperTradeKey && s.paperTradeKey === prev.paperTradeKey)
          );
        return match ?? prev;
      });
      setLoading(false);
      setLastRefresh(Date.now());
    } catch (error: any) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[API] Failed to fetch data:', msg);
      setLoading(false);
    }
  }, [user, getToken, analyticsMode]);

  const fetchWeeklyPerformance = useCallback(async () => {
    if (!user) return;
    try {
      setLoadingWeekly(true);
      const token = await getToken();
      if (!token) return;
      const res = await fetchApiJson<WeeklyPerformance>(
        '/api/performance/weekly',
        { headers: { Authorization: `Bearer ${token}` } },
        { maxRetries: 3, baseDelayMs: 1500 }
      );
      if (res.ok && res.data) {
        setWeeklyPerformance(res.data);
      }
    } catch {
      // Non-critical widget; ignore transient startup error
    } finally {
      setLoadingWeekly(false);
    }
  }, [user, getToken]);

  useEffect(() => {
    if (!user) return;
    void fetchData(false);
    void fetchWeeklyPerformance();
  }, [analyticsMode, user, fetchData, fetchWeeklyPerformance]);

  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => void fetchData(false), 15000);
    return () => clearInterval(interval);
  }, [fetchData, user]);

  useEffect(() => {
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - lastRefresh) / 1000);
      setRefreshText(`${seconds}s ago`);
    }, 1000);
    return () => clearInterval(timer);
  }, [lastRefresh]);

  const isAlphaMean = (_signal: Signal) => false;

  const filteredSignals = signals.filter(s => {
    // 🛡️ Partition: Hide Alpha Mean from main dashboards
    if (viewMode !== 'SCAN_CONFIG' && isAlphaMean(s)) return false;
    if (viewMode === 'SCAN_CONFIG' && !isAlphaMean(s)) return false;

    // Basic filter
    if (filter !== 'ALL' && s.type !== filter && (s.phase || '').toUpperCase() !== filter) return false;

    // Strategy filter
    if (strategyFilter !== 'ALL') {
      const stratKey = `${s.strategy || ''} ${s.strategy_name || ''}`.toLowerCase();
      if (strategyFilter === 'V7' && !stratKey.includes('v7')) return false;
      if (strategyFilter === 'SQUEEZE' && !stratKey.includes('squeeze-breakout')) return false;
      if (strategyFilter === 'MEAN' && !stratKey.includes('alpha mean')) return false;
      if (strategyFilter === 'FUNDING' && !stratKey.includes('funding')) return false;
    }

    // Dash Filter (Coin)
    if (dashFilters.coin && !s.symbol.toUpperCase().includes(dashFilters.coin.toUpperCase())) return false;

    // Advanced filters
    if (s.strategy !== 'funding-squeeze-v1') {
      if (advFilters.rsiMin !== '' && (s.indicators?.rsi ?? 0) < Number(advFilters.rsiMin)) return false;
      if (advFilters.rsiMax !== '' && (s.indicators?.rsi ?? 0) > Number(advFilters.rsiMax)) return false;
    }
    if (advFilters.bbPosMin !== '' && (s.indicators?.bb_pos ?? 0) < Number(advFilters.bbPosMin)) return false;
    if (advFilters.bbPosMax !== '' && (s.indicators?.bb_pos ?? 0) > Number(advFilters.bbPosMax)) return false;
    if (advFilters.pnlMin !== '' && (s.pnl === undefined || s.pnl < Number(advFilters.pnlMin))) return false;
    
    if (advFilters.newsBias !== 'ALL') {
      const news = s.news_signal || 'NEUTRAL';
      if (news !== advFilters.newsBias) return false;
    }

    return true;
  });

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#0a0a0b] text-white flex items-center justify-center font-mono text-sm">
        <RefreshCw className="w-5 h-5 mr-3 animate-spin text-green-500" />
        Initializing Alpha Radar...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0a0a0b] text-white flex items-center justify-center p-6 font-sans relative">
        <div className="fixed inset-0 technical-grid pointer-events-none opacity-20" />
        <div className="relative z-10 w-full max-w-md bg-zinc-900/80 border border-zinc-800 rounded-xl p-8 space-y-6 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 bg-green-500/10 border border-green-500/30 rounded flex items-center justify-center">
              <Radar className="w-6 h-6 text-green-500" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight uppercase">
                ALPHA RADAR <span className="text-[10px] bg-white/10 px-1 rounded align-top ml-1">V7.0</span>
              </h1>
              <p className="label-micro opacity-60">Scanner &amp; Paper Trade Intelligence</p>
            </div>
          </div>

          <p className="text-sm text-zinc-400 leading-relaxed">
            Sign in with your Google account to access real-time scanner signals, paper trading PnL, and saved watchlists.
          </p>

          {authError && (
            <div className="p-3 rounded border border-red-500/30 bg-red-500/10 text-xs text-red-400 font-mono">
              {authError}
            </div>
          )}

          <button
            onClick={signInWithGoogle}
            disabled={isSigningIn}
            className="w-full py-3 px-4 bg-green-500 hover:bg-green-400 disabled:opacity-60 disabled:cursor-not-allowed text-black font-bold text-xs uppercase tracking-widest rounded transition-colors cursor-pointer"
          >
            {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0a0a0b] text-white flex flex-col font-sans selection:bg-green-500/30">
      {/* Technical Grid Overlay */}
      <div className="fixed inset-0 technical-grid pointer-events-none opacity-20" />

      {/* Header */}
      <header className="border-b border-[#222224] bg-[#0a0a0b]/80 backdrop-blur-md sticky top-0 z-50 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-green-500/10 border border-green-500/30 rounded flex items-center justify-center">
            <Radar className="w-6 h-6 text-green-500" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight uppercase">ALPHA RADAR <span className="text-[10px] bg-white/10 px-1 rounded align-top ml-1">V7.0</span></h1>
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${status?.scanning && status?.status !== 'HALTED' ? 'bg-green-500 pulse-green' : 'bg-rose-500'}`} />
              <p className="label-micro opacity-60">V7.0 Scanner Only • {market.length} USDT Perpetuals</p>
              {status?.lastMarketRefresh > 0 && (
                <span className={`text-[10px] px-2 py-0.5 rounded border font-mono ml-2 ${
                  Date.now() - status.lastMarketRefresh > 120000 ? 'bg-red-500/10 text-red-400 border-red-500/20' : 'bg-green-500/10 text-green-400 border-green-500/20'
                }`}>
                  Exchange Sync: {safeFormatDistance(status.lastMarketRefresh, true)}
                </span>
              )}
              {status?.mode && (
                <span className="text-[10px] bg-green-500/10 text-green-400 px-2 py-0.5 rounded border border-green-500/20 font-bold ml-2">
                  {status.mode} · NO ORDER EXECUTION
                </span>
              )}
              {lastRefresh && (
                <span className="text-[10px] opacity-30 font-mono ml-2 border-l border-white/10 pl-2">
                  UI Sync: {refreshText}
                </span>
              )}
              {status?.newsStatus && status.newsStatus !== 'OK' && (
                <span style={{ color: '#f59e0b', fontSize: '11px', marginLeft: '8px' }}>
                  ⚠ NEWS DEGRADED
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-6">
          <div className="hidden md:flex flex-col items-end">
             <p className="label-micro">Last Scan</p>
             <p className="data-value">{lastScan ? safeFormatDistance(lastScan, true) : 'Never'}</p>
          </div>
          <div className="hidden md:flex flex-col items-end text-green-500/80">
             <p className="label-micro">Market Feed</p>
             <p className="data-value text-[11px]">
               {status?.lastMarketRefresh ? (Date.now() - status.lastMarketRefresh > 60000 ? 'Delayed' : 'Real-time') : 'Offline'}
             </p>
          </div>
          <span className="hidden lg:inline text-[10px] font-bold tracking-widest px-3 py-2 rounded border border-green-500/20 bg-green-500/5 text-green-400">
            SCANNER ONLY · NO ORDERS
          </span>
          <div className="hidden sm:flex items-center gap-2 border-l border-white/10 pl-4">
            <span className="text-[11px] font-mono text-zinc-400">{user.email}</span>
            <button
              onClick={logout}
              className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded border border-zinc-700 hover:border-zinc-500 text-zinc-300 hover:text-white transition-colors"
            >
              Sign out
            </button>
          </div>
          <button 
            onClick={() => { setLoading(true); void fetchData(true); void fetchWeeklyPerformance(); }}
            aria-label="Force refresh dashboard data"
            className="p-2 hover:bg-white/5 rounded transition-colors group"
          >
            <RefreshCw className={`w-5 h-5 opacity-60 group-hover:opacity-100 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col lg:flex-row gap-0 overflow-hidden">
        {/* Left Sidebar - Market Overview & Watchlist */}
        <section className="w-full lg:w-80 border-r border-[#222224] flex flex-col bg-[#0a0a0b]/50">
          <div className="p-4 border-b border-[#222224] flex items-center justify-between">
            <span className="label-micro">Active USDT Perpetuals</span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] bg-green-500/10 text-green-500 px-2 py-1 rounded uppercase font-bold tracking-widest">Auto-discovered</span>

              <BarChart3 className="w-4 h-4 opacity-40 ml-2" />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-2 py-2 divide-y divide-white/5 thin-scrollbar">
            {[...market].sort((a,b) => b.priceChangePercent - a.priceChangePercent).map((symbol, idx) => (
              <div key={`${symbol.symbol}-${idx}`} className="flex items-center justify-between p-3 hover:bg-white/5 rounded-md transition-all group">
                <div className="flex flex-col">
                  <span className="data-value font-bold">{symbol.symbol.split('USDT')[0]}</span>
                  <span className="text-[10px] opacity-40 font-mono tracking-wider">USDT PERP</span>
                </div>
                <div className="text-right flex items-center gap-3">
                  <div>
                    <p className="data-value">${(symbol.price ?? 0).toLocaleString(undefined, { minimumFractionDigits: 4 })}</p>
                    <p className={`text-[11px] font-mono ${(symbol.priceChangePercent ?? 0) >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                      {(symbol.priceChangePercent ?? 0) > 0 ? '+' : ''}{(symbol.priceChangePercent ?? 0).toFixed(2)}%
                    </p>
                  </div>

                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Main Content - Signal Feed */}
        <section className="flex-1 flex flex-col min-h-0 bg-[#0c0c0d]">
          <div className="flex flex-col border-b border-[#222224]">
            <div className="p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1 p-1 bg-black/40 border border-white/5 rounded-lg text-nowrap">
                  <button 
                    onClick={() => setViewMode('LIVE')}
                    className={`px-3 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${viewMode === 'LIVE' ? 'bg-yellow-500 text-black shadow-lg shadow-yellow-500/20' : 'text-zinc-500 hover:text-white'}`}
                  >
                    ALPHA RADAR
                  </button>
                  <button 
                    onClick={() => setViewMode('HISTORY')}
                    className={`px-3 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${viewMode === 'HISTORY' ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20' : 'text-zinc-500 hover:text-white'}`}
                  >
                    HISTORY
                  </button>
                  <button 
                    onClick={() => setViewMode('ANALYTICS')}
                    className={`px-3 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${viewMode === 'ANALYTICS' ? 'bg-green-600 text-white shadow-lg shadow-green-600/20' : 'text-zinc-500 hover:text-white'}`}
                  >
                    DASHBOARD
                  </button>
                  <button 
                    onClick={() => setViewMode('PNL')}
                    className={`px-3 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${viewMode === 'PNL' ? 'bg-purple-600 text-white shadow-lg shadow-purple-600/20' : 'text-zinc-500 hover:text-white'}`}
                  >
                    PNL
                  </button>
                  <button 
                    onClick={() => setViewMode('SCAN_CONFIG')}
                    className={`px-3 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${viewMode === 'SCAN_CONFIG' ? 'bg-orange-500 text-white shadow-lg shadow-orange-500/20 shadow-orange-500/30 ring-1 ring-orange-500/50' : 'text-zinc-500 hover:text-white'}`}
                  >
                    V7.0 CONFIG
                  </button>
                </div>
              </div>
              
              <div className="flex items-center gap-4">
                {viewMode === 'LIVE' && (
                  <div className="flex items-center gap-2">
                    <div className="relative group">
                      <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500 group-focus-within:text-yellow-500 transition-colors" />
                      <input 
                        type="text" 
                        placeholder="Search Coin..." 
                        value={dashFilters.coin}
                        onChange={(e) => setDashFilters({ ...dashFilters, coin: e.target.value.toUpperCase() })}
                        className="bg-zinc-900 border border-zinc-800 rounded pl-8 pr-3 py-1.5 text-[10px] font-bold text-white focus:outline-none focus:border-yellow-500/50 w-32 transition-all focus:w-48"
                      />
                    </div>
                    <div className="flex flex-wrap items-center bg-zinc-900 border border-zinc-800 rounded p-1">
                      {['ALL', 'LONG', 'SHORT'].map(f => (
                        <button
                          key={f}
                          onClick={() => setFilter(f)}
                          className={`px-3 py-1.5 rounded text-[10px] font-bold transition-all ${filter === f ? 'bg-zinc-800 text-white shadow-lg' : 'text-zinc-500 hover:text-zinc-300'}`}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                    <select
                      value={strategyFilter}
                      onChange={(e) => setStrategyFilter(e.target.value)}
                      aria-label="Filter by entry strategy"
                      className="bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1.5 text-[10px] font-bold text-zinc-300 focus:outline-none focus:border-yellow-500/50"
                    >
                      <option value="ALL">ALL STRATEGIES</option>
                      <option value="V7">V7.0 ADAPTIVE</option>
                      <option value="SQUEEZE">SQUEEZE BREAKOUT</option>
                      <option value="MEAN">ALPHA MEAN</option>
                      <option value="FUNDING">FUNDING SQUEEZE</option>
                    </select>
                  </div>
                )}
                <button
                  onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
                  className={`p-2 rounded border transition-colors flex items-center gap-2 ${showAdvancedFilters ? 'bg-zinc-800 border-zinc-700 text-white' : 'bg-transparent border-zinc-800 text-zinc-500 hover:text-white'}`}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                  <span className="text-[10px] font-bold uppercase tracking-wider hidden sm:block">Advanced</span>
                </button>
              </div>
            </div>
            
            {/* Advanced Filters Panel */}
            <AnimatePresence>
              {showAdvancedFilters && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="px-6 pb-6 overflow-hidden"
                >
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-4 bg-zinc-900 border border-zinc-800 rounded-lg">
                    {/* RSI Range */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">RSI Range</label>
                      <div className="flex items-center gap-2">
                        <input 
                          type="number" 
                          placeholder="Min" 
                          value={advFilters.rsiMin}
                          onChange={e => setAdvFilters(prev => ({...prev, rsiMin: e.target.value}))}
                          className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500" 
                        />
                        <span className="text-zinc-600">-</span>
                        <input 
                          type="number" 
                          placeholder="Max" 
                          value={advFilters.rsiMax}
                          onChange={e => setAdvFilters(prev => ({...prev, rsiMax: e.target.value}))}
                          className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500" 
                        />
                      </div>
                    </div>

                    {/* BB Position */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">BB Position</label>
                      <div className="flex items-center gap-2">
                        <input 
                          type="number" 
                          step="0.1"
                          placeholder="Min" 
                          value={advFilters.bbPosMin}
                          onChange={e => setAdvFilters(prev => ({...prev, bbPosMin: e.target.value}))}
                          className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500" 
                        />
                        <span className="text-zinc-600">-</span>
                        <input 
                          type="number" 
                          step="0.1"
                          placeholder="Max" 
                          value={advFilters.bbPosMax}
                          onChange={e => setAdvFilters(prev => ({...prev, bbPosMax: e.target.value}))}
                          className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500" 
                        />
                      </div>
                    </div>

                    {/* Minimum PNL */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">Min PNL (%)</label>
                      <input 
                        type="number" 
                        placeholder="e.g. 0.0" 
                        value={advFilters.pnlMin}
                        onChange={e => setAdvFilters(prev => ({...prev, pnlMin: e.target.value}))}
                        className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500" 
                      />
                    </div>

                    {/* News Bias */}
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">News Bias</label>
                      <select 
                        value={advFilters.newsBias}
                        onChange={e => setAdvFilters(prev => ({...prev, newsBias: e.target.value}))}
                        className="w-full bg-black border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-green-500"
                      >
                        <option value="ALL">Any Bias</option>
                        <option value="LONG">Bullish Market Bias</option>
                        <option value="SHORT">Bearish Market Bias</option>
                        <option value="NEUTRAL">Neutral / No Bias</option>
                      </select>
                    </div>
                    
                    {/* Clear Button */}
                    <div className="col-span-2 md:col-span-4 flex justify-end">
                      <button 
                        onClick={() => setAdvFilters({ rsiMin: '', rsiMax: '', bbPosMin: '', bbPosMax: '', pnlMin: '', newsBias: 'ALL' })}
                        className="text-[10px] text-zinc-500 hover:text-white uppercase tracking-widest font-bold transition-colors"
                      >
                        Clear Advanced Filters
                      </button>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <div className="flex-1 overflow-y-auto p-6 space-y-4 thin-scrollbar pb-24 relative">
            {viewMode === 'LIVE' ? (
              <AnimatePresence mode="popLayout">
                {filteredSignals.length === 0 ? (
                  <div className="h-40 flex flex-col items-center justify-center opacity-20 border border-dashed border-zinc-700 rounded-lg">
                    <Activity className="w-10 h-10 mb-2" />
                    <p className="label-micro">No qualifying V7.0 signals in the latest scan</p>
                  </div>
                ) : (
                  filteredSignals.map(signal => (
                    <motion.div
                      key={signal.id}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.95 }}
                      onClick={() => setSelectedSignal(signal)}
                      className={`group relative overflow-hidden bg-zinc-900/50 border border-zinc-800 rounded-lg p-5 transition-all hover:bg-zinc-900 hover:border-zinc-700 cursor-pointer`}
                    >
                    {/* Signal Indicator Line */}
                    <div className={`absolute left-0 top-0 bottom-0 w-1 ${signal.type === 'LONG' ? 'bg-green-500' : 'bg-red-500'}`} />
                    
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-center gap-4">
                        <div className={`w-12 h-12 rounded flex items-center justify-center ${signal.type === 'LONG' ? 'bg-green-500/10 text-green-500' : 'bg-red-500/10 text-red-500'}`}>
                          {signal.type === 'LONG' ? <TrendingUp className="w-7 h-7" /> : <TrendingDown className="w-7 h-7" />}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                             <h3 className="text-xl font-mono font-black tracking-tighter uppercase">{signal.symbol}</h3>
                             <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${signal.type === 'LONG' ? 'bg-green-500/20 text-green-500' : 'bg-red-500/20 text-red-500'}`}>
                               {signal.type} TRIGGER
                             </span>
                             {signal.strategy_name && (
                               <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-zinc-700 bg-zinc-800/70 text-zinc-300">
                                 {signal.strategy_name}
                               </span>
                             )}
                          </div>
                          <div className="flex items-center gap-2">
                             <p className="text-[11px] font-mono opacity-60 uppercase">Phase: <span className="text-zinc-200">{signal.phase}</span> • Score: {signal.score}/100</p>
                             {signal.news_signal && (
                               <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 ${signal.news_signal === 'LONG' ? 'bg-green-500/20 text-green-500' : 'bg-red-500/20 text-red-500'}`}>
                                 📰 {signal.news_signal}
                               </span>
                             )}
                             {signal.vci !== undefined && (
                               <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${signal.vci >= 80 ? 'bg-green-500/20 text-green-400' : signal.vci >= 60 ? 'bg-yellow-500/20 text-yellow-300' : 'bg-zinc-800'}`}>
                                 VCI SCORE: {signal.vci.toFixed(1)}/100
                               </span>
                             )}
                             {signal.trap_confirmed && (
                               <span className="text-[10px] bg-purple-500/20 text-purple-400 font-bold px-1.5 py-0.5 rounded border border-purple-500/30">
                                 🪤 TRAP CONFIRMED
                               </span>
                             )}
                             {signal.lifecycle?.status && signal.lifecycle.status !== 'OPEN' && (
                               <span className="text-[10px] bg-yellow-500/20 text-yellow-500 font-bold px-1.5 py-0.5 rounded border border-yellow-500/30">
                                 {signal.lifecycle.status} HIT
                               </span>
                             )}
                             {signal.aiAudit && (
                               <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border flex items-center gap-1 ${
                                 signal.aiAudit.decision === 'PROCEED' ? 'bg-green-500/10 text-green-400 border-green-500/20' : 
                                 signal.aiAudit.decision === 'CAUTION' ? 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20' : 
                                 'bg-red-500/10 text-red-500 border-red-500/20'
                               }`}>
                                 🤖 AI {signal.aiAudit.decision}: {signal.aiAudit.reasoning}
                               </span>
                             )}
                             {signal.mode === 'LIVE' && signal.exchangeOrders && signal.exchangeOrders.length > 0 && (
                               <span className="text-[10px] bg-blue-500/20 text-blue-400 font-bold px-1.5 py-0.5 rounded border border-blue-500/30 flex items-center gap-1">
                                 <RefreshCw className="w-2.5 h-2.5 animate-spin" /> {signal.exchangeOrders.length} LIVE ORDERS
                               </span>
                             )}
                          </div>
                        </div>
                      </div>

                      <div className="text-right flex flex-col items-end">
                        <p className="data-value text-lg">
                          ${signal.price.toLocaleString(undefined, { minimumFractionDigits: signal.price < 1 ? 4 : 2 })}
                          {signal.currentPrice && (
                            <span className="text-[10px] ml-1.5 opacity-60 font-mono italic">
                              Live: ${signal.currentPrice.toLocaleString(undefined, { minimumFractionDigits: signal.currentPrice < 1 ? 4 : 2 })}
                            </span>
                          )}
                        </p>
                        {!!signal.slippage && (
                          <p className="text-[9px] text-zinc-500 mb-0.5">Slippage: {signal.slippage.toFixed(3)}%</p>
                        )}
                        {signal.pnl !== undefined && (
                          <div className={`flex items-center gap-1 font-mono font-bold text-sm px-2 py-0.5 rounded mt-1 ${signal.pnl >= 0 ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                            <span className="text-[10px] bg-black/30 px-1 rounded mr-1 text-white/70">[{signal.mode || 'PAPER'}]</span>
                            {signal.pnl >= 0 ? '+' : ''}{signal.pnl.toFixed(2)}% PNL
                          </div>
                        )}
                        <p className="text-[10px] opacity-40 font-mono tracking-widest uppercase mt-1">
                          {(() => {
                            const age = getSignalAge(signal.timestamp);
                            return (
                              <span style={{ color: age.color, fontWeight: 600, fontSize: '11px' }}>
                                ⏱ {age.label} ago
                              </span>
                            );
                          })()}
                        </p>
                      </div>
                    </div>

                    <div className="mt-5 grid grid-cols-2 md:grid-cols-4 gap-4 p-3 bg-black/40 rounded border border-white/5">
                      <div>
                        <p className="label-micro mb-0.5">
                          {signal.strategy === 'funding-squeeze-v1' ? 'Funding (8h)' : 'RSI (14)'}
                        </p>
                        <p className={`data-value ${
                          signal.strategy === 'funding-squeeze-v1'
                            ? (signal.indicators?.funding_rate ?? 0) <= 0 ? 'text-green-400' : 'text-red-400'
                            : (signal.indicators?.rsi ?? 50) < 35 ? 'text-green-400' : (signal.indicators?.rsi ?? 50) > 65 ? 'text-red-400' : ''
                        }`}>
                          {signal.strategy === 'funding-squeeze-v1'
                            ? `${signal.indicators?.funding_rate !== undefined ? (((signal.indicators.funding_rate >= 0 ? '+' : '') + (signal.indicators.funding_rate * 100).toFixed(4) + '%')) : '—'}`
                            : signal.indicators?.rsi !== undefined ? signal.indicators.rsi.toFixed(1) : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="label-micro mb-0.5">ATR (14) · 15m</p>
                        <p className="data-value">
                          {signal.indicators?.atr ? signal.indicators.atr.toLocaleString(undefined, { maximumFractionDigits: 6 }) : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="label-micro mb-0.5">15m EMA20/50</p>
                        <p className="data-value">
                          {(signal as any).entryEmaTrend || '—'}
                        </p>
                      </div>
                      <div>
                        <p className="label-micro mb-0.5">VWAP Dist</p>
                        <p className="data-value">
                          {signal.indicators?.vwap_dist !== undefined ? `${signal.indicators.vwap_dist.toFixed(2)}%` : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="label-micro mb-0.5">Vol Intensity</p>
                        <p className="data-value">
                          {signal.indicators?.vol_mult !== undefined ? `${signal.indicators.vol_mult.toFixed(2)}x` : '—'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between">
                       <div className="flex items-center gap-2">
                         <AlertTriangle className="w-3.5 h-3.5 text-zinc-500" />
                         <span className="text-[11px] italic font-medium text-zinc-400">{signal.reason}</span>
                       </div>
                       <button 
                         onClick={(e) => { e.stopPropagation(); setSelectedSignal(signal); }}
                         className="text-[10px] font-bold tracking-widest text-green-500 hover:text-green-400 uppercase flex items-center gap-1 group/btn"
                       >
                         {signal.mode === 'LIVE' && signal.exchangeOrders && signal.exchangeOrders.length > 0 ? 'View Order Depth' : 'Signal Details'} <ChevronRight className="w-3 h-3 group-hover/btn:translate-x-1 transition-transform" />
                       </button>
                    </div>
                  </motion.div>
                ))
              )}
            </AnimatePresence>
          ) : viewMode === 'HISTORY' ? (
            <div className="space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                <div>
                  <h3 className="label-micro text-zinc-500 uppercase tracking-[0.2em] border-b border-zinc-900 pb-2">Legacy Trade History (pre-scanner records)</h3>
                  <p className="text-[10px] text-zinc-600 font-mono mt-1">{history.length} legacy records · not current scan executions</p>
                </div>
                <div className="flex items-center gap-2">
                   <select 
                    value={dashFilters.session}
                    onChange={(e) => setDashFilters({...dashFilters, session: e.target.value})}
                    className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-[10px] font-bold text-zinc-400"
                  >
                    <option value="ALL">All Sessions</option>
                    <option value="ASIA">Asia Session</option>
                    <option value="LONDON">London Session</option>
                    <option value="US">US Session</option>
                  </select>
                  <select 
                    value={dashFilters.outcome}
                    onChange={(e) => setDashFilters({...dashFilters, outcome: e.target.value})}
                    className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-[10px] font-bold text-zinc-400"
                  >
                    <option value="ALL">All Outcomes</option>
                    <option value="TP">Wins (TP)</option>
                    <option value="SL">Losses (SL)</option>
                    <option value="EXPIRED">Expired</option>
                  </select>
                  <input 
                    type="text"
                    placeholder="Symbol"
                    value={dashFilters.coin}
                    onChange={(e) => setDashFilters({...dashFilters, coin: e.target.value.toUpperCase()})}
                    className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-[10px] font-bold text-zinc-400 w-24 focus:outline-none focus:border-zinc-600"
                  />
                  <div className="pl-3 border-l border-zinc-800 text-[10px] text-zinc-500 font-mono flex items-center gap-1">
                    <Search className="w-3 h-3" /> Search
                  </div>
                </div>
              </div>
              
              <div className="grid grid-cols-1 gap-3">
                {history.length === 0 ? (
                  <div className="h-40 flex flex-col items-center justify-center opacity-20 border border-dashed border-zinc-700 rounded-lg">
                    <Activity className="w-10 h-10 mb-2" />
                    <p className="label-micro">No historical trades archived yet</p>
                  </div>
                ) : (
                  [...history]
                    .filter(entry => {
                      if (isAlphaMean(entry)) return false;
                      if (dashFilters.coin && !entry.symbol.includes(dashFilters.coin)) return false;
                      if (dashFilters.outcome !== 'ALL' && entry.outcome !== dashFilters.outcome) return false;
                      if (dashFilters.session !== 'ALL') {
                        const hour = new Date(entry.timestamp || 0).getUTCHours();
                        let s = 'ASIA';
                        if (hour >= 8 && hour < 16) s = 'LONDON';
                        else if (hour >= 16) s = 'US';
                        if (s !== dashFilters.session) return false;
                      }
                      return true;
                    })
                    .sort((a, b) => (b.closed_at || b.timestamp || 0) - (a.closed_at || a.timestamp || 0))
                    .map((entry: any) => {
                      const finalPnl = typeof entry.final_pnl === 'number' && Number.isFinite(entry.final_pnl) ? entry.final_pnl : 0;
                      return (
                      <div 
                        key={entry.id || entry.symbol + entry.timestamp}
                        onClick={() => setSelectedSignal(entry)}
                        className="bg-black/30 border border-zinc-900 rounded-lg p-5 cursor-pointer hover:bg-zinc-800/40 transition-all flex items-center justify-between group"
                      >
                        <div className="flex items-center gap-6">
                           <div className={`w-2 h-10 rounded-full ${entry.outcome === 'TP' ? 'bg-green-500' : entry.outcome === 'SL' ? 'bg-red-500' : 'bg-zinc-700'}`} />
                           <div className="flex flex-col">
                             <div className="flex items-center gap-3">
                               <span className="data-value text-lg font-black tracking-tighter uppercase font-mono">{entry.symbol}</span>
                               <span className={`text-[9px] font-black px-1.5 py-0.5 rounded ${entry.outcome === 'TP' ? 'bg-green-500/10 text-green-500' : entry.outcome === 'SL' ? 'bg-red-500/10 text-red-500' : 'bg-zinc-800 text-zinc-500'}`}>
                                 {entry.outcome}
                               </span>
                             </div>
                             <span className="text-[10px] text-zinc-600 font-bold uppercase mt-1 flex items-center gap-2">
                               <span className="bg-black/40 px-1 rounded text-zinc-500">[{entry.mode || 'PAPER'}]</span>
                               {entry.type} • {safeFormatDistance(entry.timestamp, true)}
                               {entry.trap_confirmed && <span className="text-purple-400">🪤 TRAP</span>}
                             </span>
                           </div>
                        </div>

                        <div className="text-right">
                           <div className="label-micro text-zinc-600 mb-1">Empirical Score: <span className="text-zinc-300">{entry.score ?? 0}/100</span></div>
                           <span className={`data-value text-xl font-mono font-black ${finalPnl >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                             {finalPnl > 0 ? '+' : ''}{finalPnl.toFixed(2)}%
                           </span>
                        </div>
                      </div>
                    );})
                )}
              </div>
            </div>
           ) : viewMode === 'SCAN_CONFIG' ? (
            <div className="p-6 space-y-6">
              <div className="bg-green-500/5 border border-green-500/20 p-6 rounded-xl">
                <h2 className="text-2xl font-black text-green-400 mb-2 uppercase tracking-tight">V7.0 Adaptive Momentum Engine</h2>
                <p className="text-sm text-zinc-400 leading-relaxed">Scanner-only research output. It produces LONG/SHORT candidates and risk levels; it does not create simulated fills or submit/manage exchange orders.</p>
              </div>
              <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><p className="label-micro text-zinc-500">Scan cadence</p><p className="text-2xl font-black text-white mt-2">60 seconds</p></div>
                <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><p className="label-micro text-zinc-500">Candles per timeframe</p><p className="text-2xl font-black text-white mt-2">200 minimum</p></div>
                <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><p className="label-micro text-zinc-500">Active USDT perpetuals</p><p className="text-2xl font-black text-white mt-2">{market.length}</p></div>
                <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><p className="label-micro text-zinc-500">Latest signals</p><p className="text-2xl font-black text-white mt-2">{signals.length}</p></div>
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                <div className="bg-zinc-900/70 border border-zinc-800 p-5 rounded-lg space-y-4">
                  <h3 className="label-micro text-green-400 uppercase tracking-widest">Timeframe hierarchy</h3>
                  <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-3"><span className="font-bold text-white">15-minute</span><span className="text-sm text-zinc-400 text-right">Entry: RSI, ATR, RVOL20, session VWAP, EMA20/50, swings, breakout, VCI and score</span></div>
                  <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-3"><span className="font-bold text-white">1-hour</span><span className="text-sm text-zinc-400 text-right">EMA trend, momentum and swing-structure confirmation only</span></div>
                  <div className="flex items-start justify-between gap-4"><span className="font-bold text-white">4-hour</span><span className="text-sm text-zinc-400 text-right">Macro EMA20/EMA50 direction</span></div>
                </div>
                <div className="bg-zinc-900/70 border border-zinc-800 p-5 rounded-lg space-y-4">
                  <h3 className="label-micro text-yellow-300 uppercase tracking-widest">Configured signal gates</h3>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div><p className="text-zinc-500">RVOL20</p><p className="font-bold text-white">≥ 1.8x</p></div>
                    <div><p className="text-zinc-500">ATR expansion</p><p className="font-bold text-white">≥ 1.10x</p></div>
                    <div><p className="text-zinc-500">VWAP distance</p><p className="font-bold text-white">2–35%</p></div>
                    <div><p className="text-zinc-500">VCI / total score</p><p className="font-bold text-white">≥ 60 / ≥ 65</p></div>
                    <div><p className="text-zinc-500">LONG RSI (15m)</p><p className="font-bold text-white">22–48</p></div>
                    <div><p className="text-zinc-500">SHORT RSI (15m)</p><p className="font-bold text-white">52–82</p></div>
                    <div><p className="text-zinc-500">Stop loss</p><p className="font-bold text-white">2 × ATR / Swing</p></div>
                    <div><p className="text-zinc-500">Take profits</p><p className="font-bold text-white">2.5 / 4 / 6 × ATR (≥1.25R)</p></div>
                  </div>
                </div>
              </div>
              <div className="bg-cyan-500/5 border border-cyan-500/20 p-5 rounded-xl space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h3 className="text-lg font-black text-cyan-300 uppercase tracking-tight">Squeeze Breakout Entry Strategy</h3>
                  <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded border border-cyan-500/30 text-cyan-300">squeeze-breakout-v1</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Detects Bollinger Band compression on 15m (width ≤ 0.90× 80-bar median) followed by a directional expansion close outside the 20-bar band and 16-bar swing level with 1h/4h EMA alignment.
                </p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div><p className="text-zinc-500">Squeeze ratio</p><p className="font-bold text-white">≤ 0.90×</p></div>
                  <div><p className="text-zinc-500">Breakout RVOL20</p><p className="font-bold text-white">≥ 1.50×</p></div>
                  <div><p className="text-zinc-500">RSI (L / S)</p><p className="font-bold text-white">52–74 / 26–48</p></div>
                  <div><p className="text-zinc-500">SL / TPs</p><p className="font-bold text-white">1.8× / 2.2·3.8·5.5× ATR</p></div>
                </div>
              </div>
              <FundingDiagnosticsPanel />
              <p className="text-xs text-zinc-500 leading-relaxed">USD 5M 24-hour quote volume is a liquidity gate. The 24-hour price-change percentage is contextual metadata only, never a discovery filter. The scanner makes no execution or profitability claim.</p>
            </div>
          ) : viewMode === 'ANALYTICS' ? (
            <div className="p-6">
              <div className="flex items-center gap-2 mb-6 bg-black/40 border border-white/5 p-1 rounded-lg w-fit">
                {['ALL', 'LIVE', 'PAPER'].map(m => (
                  <button
                    key={m}
                    onClick={() => setAnalyticsMode(m as any)}
                    className={`px-4 py-1.5 rounded text-[10px] font-black tracking-widest transition-all ${analyticsMode === m ? 'bg-zinc-700 text-white shadow-lg' : 'text-zinc-500 hover:text-white'}`}
                  >
                    {m} STATS
                  </button>
                ))}
              </div>
              <AnalyticsDashboard analytics={analytics} />
            </div>
          ) : (
            <PnLDashboard />
          )}
        </div>
        </section>

        {/* Right Sidebar - V7.0 Short Signals */}
        <section className="w-full lg:w-96 border-l border-[#222224] flex flex-col bg-[#0a0a0b]/50">
          <div className="p-4 border-b border-[#222224] flex items-center justify-between bg-red-500/5">
            <div className="flex items-center gap-2">
              <TrendingDown className="w-4 h-4 text-red-500" />
              <span className="label-micro font-bold text-red-500/80 uppercase">V7.0 Short Signals</span>
            </div>
            <Clock className="w-4 h-4 opacity-40 text-red-500/50" />
          </div>
          
          <div className="p-4 bg-red-500/5 border-b border-red-500/10">
            <p className="text-[10px] text-zinc-400 leading-relaxed uppercase tracking-tight font-medium">
              Short signals must pass the 15m entry rules, 1h trend/momentum/structure confirmation and 4h macro trend. The 24h price change is context only.
            </p>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-4 space-y-3 thin-scrollbar bg-[#0c0c0d]/30">
            {shortCandidates.length === 0 ? (
              <div className="h-40 flex flex-col items-center justify-center opacity-20 border border-dashed border-zinc-700 rounded-lg m-2">
                <p className="label-micro px-4 text-center">No qualifying V7.0 SHORT signals</p>
              </div>
            ) : (
              [...shortCandidates].sort((a,b) => b.pump_pct - a.pump_pct).map((cand, idx) => (
                <div 
                  key={`${cand.symbol}-${cand.pump_timestamp ?? 0}-${idx}`} 
                  onClick={() => {
                    setDashFilters(prev => ({ ...prev, coin: cand.symbol.replace('USDT', '') }));
                    setViewMode('LIVE');
                  }}
                  className="bg-zinc-900/40 border border-white/5 rounded-lg p-3 hover:bg-zinc-800/50 transition-all group relative overflow-hidden cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="data-value font-black text-lg tracking-tighter uppercase">{cand.symbol.split('USDT')[0]}</span>
                      {cand.vci_status === 'kill-zone' && (
                        <span className="px-1.5 py-0.5 bg-red-500 text-white text-[8px] font-black rounded flex items-center gap-1 animate-pulse shadow-[0_0_15px_rgba(239,68,68,0.6)]">
                          <Zap className="w-2.5 h-2.5 fill-current" /> HIGH VCI
                        </span>
                      )}
                      {cand.pump_pct >= 83 && cand.vci_status !== 'kill-zone' && (
                        <span className="px-1.5 py-0.5 bg-orange-500/20 text-orange-500 text-[8px] font-black rounded flex items-center gap-1">
                          STRONG SIGNAL
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-zinc-500 bg-white/5 px-1.5 py-0.5 rounded">SHORT SIGNAL</span>
                  </div>

                  <div className="grid grid-cols-2 gap-4 mt-3">
                    <div className="flex flex-col">
                      <span className="label-micro text-zinc-500">Signal Score</span>
                      <span className="data-value text-green-500 font-bold block">{(cand.pump_pct ?? 0).toFixed(0)}/100</span>
                    </div>
                    <div className="flex flex-col text-right">
                      <span className="label-micro text-zinc-500">24h change (context)</span>
                      <span className={`data-value font-bold ${(cand.current_change ?? 0) >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                        {(cand.current_change ?? 0) > 0 ? '+' : ''}{(cand.current_change ?? 0).toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 pt-3 border-t border-white/5 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <div className={`w-1.5 h-1.5 rounded-full ${cand.vci_status === 'kill-zone' ? 'bg-red-500 shadow-[0_0_5px_rgba(239,68,68,0.5)]' : 'bg-yellow-500'}`} />
                      <span className="text-[10px] font-bold text-zinc-300 uppercase italic">VCI SCORE: {(cand.vci ?? 0).toFixed(1)}/100</span>
                    </div>
                    <span className="data-value text-[11px] opacity-60 font-mono">${(cand.last_price ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Weekly Performance Widget */}
          <div className="border-t border-[#222224] flex flex-col bg-[#0a0a0b]/20">
             <div className="p-4 border-b border-[#222224] flex items-center justify-between bg-blue-500/5">
                <div className="flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-blue-500" />
                  <span className="label-micro font-bold text-blue-500/80 uppercase">7D Performance Radar</span>
                </div>
                {weeklyPerformance && (
                   <span className="text-[9px] opacity-40 font-mono">Updated {safeFormatDistance(weeklyPerformance.lastUpdate, true)}</span>
                )}
             </div>

             <div className="p-3 space-y-4">
                {!weeklyPerformance || loadingWeekly ? (
                   <div className="h-40 flex flex-col items-center justify-center opacity-30 border border-dashed border-zinc-700 rounded-lg">
                      <RefreshCw className="w-4 h-4 mb-2 animate-spin text-blue-500" />
                      <p className="text-[10px] uppercase font-bold tracking-tighter">Syncing Market Velocity...</p>
                   </div>
                ) : (
                  <>
                    {/* Gainers */}
                    <div>
                      <h4 className="text-[9px] font-black text-green-500/60 uppercase tracking-widest mb-2 flex items-center gap-2">
                        <TrendingUp className="w-3 h-3" /> Top 7D Gainers
                      </h4>
                      <div className="space-y-1.5">
                        {weeklyPerformance.gainers.length === 0 ? (
                           <p className="text-[9px] text-zinc-600 italic">No gainers identified</p>
                        ) : weeklyPerformance.gainers.map((p, idx) => (
                          <div 
                            key={`${p.symbol}-${idx}`} 
                            onClick={() => {
                              setDashFilters(prev => ({ ...prev, coin: p.symbol.replace('USDT', '') }));
                              setViewMode('LIVE');
                            }}
                            className="flex items-center justify-between bg-green-500/5 border border-green-500/10 rounded px-2 py-1.5 hover:bg-green-500/10 cursor-pointer transition-colors group"
                          >
                            <div className="flex flex-col">
                              <span className="text-[11px] font-mono font-bold text-zinc-200 group-hover:text-green-400 transition-colors">{p.symbol.replace('USDT', '')}</span>
                              <span className={`text-[8px] font-bold ${p.change3h >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                {p.change3h >= 0 ? '↑' : '↓'} 3H: {p.change3h >= 0 ? '+' : ''}{p.change3h.toFixed(2)}%
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-[12px] font-black text-green-500">+{p.change7d.toFixed(1)}%</span>
                              {/* Mini sparkline placeholder or price */}
                              <p className="text-[8px] opacity-40 font-mono">${p.currentPrice.toLocaleString(undefined, { minimumFractionDigits: p.currentPrice < 1 ? 4 : 2 })}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Losers */}
                    <div>
                      <h4 className="text-[9px] font-black text-red-500/60 uppercase tracking-widest mb-2 flex items-center gap-2">
                        <TrendingDown className="w-3 h-3" /> Top 7D Losers
                      </h4>
                      <div className="space-y-1.5">
                        {weeklyPerformance.losers.length === 0 ? (
                           <p className="text-[9px] text-zinc-600 italic">No losers identified</p>
                        ) : weeklyPerformance.losers.map((p, idx) => (
                          <div 
                            key={`${p.symbol}-${idx}`} 
                            onClick={() => {
                              setDashFilters(prev => ({ ...prev, coin: p.symbol.replace('USDT', '') }));
                              setViewMode('LIVE');
                            }}
                            className="flex items-center justify-between bg-red-500/5 border border-red-500/10 rounded px-2 py-1.5 hover:bg-red-500/10 cursor-pointer transition-colors group"
                          >
                            <div className="flex flex-col">
                              <span className="text-[11px] font-mono font-bold text-zinc-200 group-hover:text-red-400 transition-colors">{p.symbol.replace('USDT', '')}</span>
                              <span className={`text-[8px] font-bold ${p.change3h >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                {p.change3h >= 0 ? '↑' : '↓'} 3H: {p.change3h >= 0 ? '+' : ''}{p.change3h.toFixed(2)}%
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-[12px] font-black text-red-500">{p.change7d.toFixed(1)}%</span>
                              <p className="text-[8px] opacity-40 font-mono">${p.currentPrice.toLocaleString(undefined, { minimumFractionDigits: p.currentPrice < 1 ? 4 : 2 })}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
             </div>
          </div>
        </section>
      </main>

      {/* Signal Detail Modal */}
      <AnimatePresence>
        {selectedSignal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedSignal(null)}
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-2xl bg-[#0e0e0f] border border-zinc-800 rounded-xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              {/* Modal Header */}
              <div className={`p-6 flex items-center justify-between border-b border-[#222224] ${selectedSignal.type === 'LONG' ? 'bg-green-500/5' : 'bg-red-500/5'}`}>
                <div className="flex items-center gap-4">
                  <div className={`w-12 h-12 rounded-lg flex items-center justify-center ${selectedSignal.type === 'LONG' ? 'bg-green-500/10 text-green-500' : 'bg-red-500/10 text-red-500'}`}>
                    {selectedSignal.type === 'LONG' ? <TrendingUp className="w-8 h-8" /> : <TrendingDown className="w-8 h-8" />}
                  </div>
                  <div>
                    <h2 className="text-2xl font-black tracking-tighter uppercase font-mono">{selectedSignal.symbol}</h2>
                    <p className="label-micro opacity-60 italic">{selectedSignal.reason}</p>
                  </div>
                </div>
                <div className="text-right">
                  <span className={`text-xs font-bold px-2 py-1 rounded ${selectedSignal.type === 'LONG' ? 'bg-green-500/20 text-green-500' : 'bg-red-500/20 text-red-500'}`}>
                    {selectedSignal.type} CONFIGURATION
                  </span>
                  <p className="data-value text-xl mt-1 tracking-tight">
                    ${selectedSignal.price.toLocaleString(undefined, { minimumFractionDigits: selectedSignal.price < 1 ? 4 : 2, maximumFractionDigits: 6 })}
                  </p>
                  {selectedSignal.currentPrice !== undefined && selectedSignal.currentPrice > 0 && (
                    <p className="text-[11px] font-mono text-zinc-400">
                      Live: ${selectedSignal.currentPrice.toLocaleString(undefined, { minimumFractionDigits: selectedSignal.currentPrice < 1 ? 4 : 2, maximumFractionDigits: 6 })}
                      {selectedSignal.pnl !== undefined && (
                        <span className={`ml-1.5 font-bold ${selectedSignal.pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          ({selectedSignal.pnl >= 0 ? '+' : ''}{selectedSignal.pnl.toFixed(2)}%)
                        </span>
                      )}
                    </p>
                  )}
                </div>
              </div>

              {/* Exchange Real-time Orders Depth */}
              {selectedSignal.mode === 'LIVE' && selectedSignal.exchangeOrders && selectedSignal.exchangeOrders.length > 0 && (
                <div className="px-8 pb-4">
                  <div className="p-4 bg-blue-500/5 border border-blue-500/20 rounded-xl">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2">
                        <List className="w-4 h-4 text-blue-400" />
                        <span className="label-micro text-blue-400 font-bold uppercase tracking-widest">Exchange Level Depth (Active Orders)</span>
                      </div>
                      <span className="text-[9px] text-blue-500/60 font-mono animate-pulse uppercase">Synced Real-time via Binance API</span>
                    </div>

                    <div className="space-y-2">
                      {selectedSignal.exchangeOrders.map((order: any, idx: number) => (
                        <div key={order.orderId || idx} className="grid grid-cols-4 items-center gap-2 p-3 bg-black/40 border border-white/5 rounded-lg overflow-hidden relative">
                          <div className={`absolute left-0 top-0 bottom-0 w-1 ${order.type.includes('STOP') ? 'bg-orange-500' : 'bg-blue-500'}`} />
                          
                          <div className="flex flex-col">
                            <span className="text-[8px] text-zinc-500 uppercase font-black">Type</span>
                            <span className="text-[10px] font-mono text-zinc-300 truncate tracking-tighter uppercase">{order.type.replace('_', ' ')}</span>
                          </div>

                          <div className="flex flex-col">
                            <span className="text-[8px] text-zinc-500 uppercase font-black">Order Price</span>
                            <span className="text-[10px] font-bold font-mono text-zinc-100 italic">
                              ${parseFloat(order.price) > 0 ? parseFloat(order.price).toLocaleString() : parseFloat(order.stopPrice).toLocaleString()}
                            </span>
                          </div>

                          <div className="flex flex-col">
                            <span className="text-[8px] text-zinc-500 uppercase font-black">Amount</span>
                            <span className="text-[10px] font-mono text-zinc-300">{order.origQty} {selectedSignal.symbol.split('USDT')[0]}</span>
                          </div>

                          <div className="flex flex-col items-end text-right">
                             <span className={`text-[9px] font-black px-1.5 py-0.5 rounded ${order.status === 'NEW' ? 'bg-zinc-800 text-zinc-400' : 'bg-green-500/20 text-green-500'}`}>
                               {order.status}
                             </span>
                             <span className="text-[8px] text-zinc-500 mt-1 uppercase font-mono tracking-tighter">ID: {order.orderId}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {selectedSignal.mode === 'LIVE' && (!selectedSignal.exchangeOrders || selectedSignal.exchangeOrders.length === 0) && !selectedSignal.outcome && (
                <div className="px-8 pb-4">
                  <div className="p-4 bg-orange-500/5 border border-orange-500/20 rounded-xl flex items-center justify-between">
                    <div className="flex items-center gap-2">
                       <AlertTriangle className="w-4 h-4 text-orange-500" />
                       <span className="label-micro text-orange-500 font-bold uppercase tracking-widest">No Active Protection Orders</span>
                    </div>
                    <span className="text-[9px] text-orange-500/60 font-mono italic">Orders may have been filled or are pending sync</span>
                  </div>
                </div>
              )}

                <div className="flex-1 overflow-y-auto p-8 space-y-8 thin-scrollbar">
                  
                  {/* Phase 1: Real-time Live Chart Integration */}
                  <div className="border border-white/5 rounded-xl bg-black/40 overflow-hidden relative min-h-[300px]">
                     {loadingChart ? (
                       <div className="absolute inset-0 flex flex-col items-center justify-center opacity-40">
                         <RefreshCw className="w-8 h-8 mb-4 animate-spin" />
                         <span className="label-micro text-zinc-500">Injecting Chart Data...</span>
                       </div>
                     ) : chartData.length > 0 ? (
                       <LiveChart symbol={selectedSignal.symbol} signal={selectedSignal} data={chartData} />
                     ) : (
                       <div className="absolute inset-0 flex items-center justify-center">
                         <span className="label-micro text-zinc-500">Chart Unavailable</span>
                       </div>
                     )}
                  </div>

                  {/* Score Breakdown */}
                  <div className="flex flex-col gap-6">
                  {selectedSignal.outcome && (
                    <div className={`p-4 rounded-lg flex items-center justify-between border ${selectedSignal.outcome === 'TP' ? 'bg-green-500/10 border-green-500/30' : selectedSignal.outcome === 'SL' ? 'bg-red-500/10 border-red-500/30' : 'bg-zinc-800 border-zinc-700'}`}>
                      <div>
                        <span className="label-micro opacity-60 block uppercase mb-1">Trade Outcome</span>
                        <span className={`text-xl font-black font-mono tracking-widest ${selectedSignal.outcome === 'TP' ? 'text-green-500' : selectedSignal.outcome === 'SL' ? 'text-red-500' : 'text-zinc-400'}`}>
                          {selectedSignal.outcome === 'TP' ? 'TARGET ACHIEVED' : selectedSignal.outcome === 'SL' ? 'STOP LOSS HIT' : 'EXPIRED / CLOSED'}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="label-micro opacity-60 block uppercase mb-1">Final Performance</span>
                        <span className={`text-2xl font-black font-mono ${(selectedSignal.final_pnl ?? 0) >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                          {(selectedSignal.final_pnl ?? 0) > 0 ? '+' : ''}{(selectedSignal.final_pnl ?? 0).toFixed(2)}%
                        </span>
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="label-micro">{selectedSignal.outcome ? 'Entry Confluence' : 'Intelligence Confluence Score'}</span>
                      <span className="data-value">{selectedSignal.score ?? 0}/100</span>
                    </div>
                    <div className="h-2 bg-zinc-900 rounded-full overflow-hidden border border-white/5">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${selectedSignal.score ?? 0}%` }}
                        transition={{ duration: 1, ease: 'easeOut' }}
                        className={`h-full ${(selectedSignal.score ?? 0) > 70 ? 'bg-green-500' : (selectedSignal.score ?? 0) > 40 ? 'bg-yellow-500' : 'bg-zinc-500'}`}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  {/* Indicators Detail */}
                  <div className="space-y-4">
                    <h4 className="label-micro text-zinc-400 border-l border-green-500 pl-3">
                      {selectedSignal.strategy === 'funding-squeeze-v1' ? 'Funding Squeeze Metrics' : 'Technical Convergence'}
                    </h4>
                    <div className="space-y-3">
                      {selectedSignal.strategy === 'funding-squeeze-v1' ? (
                        <>
                          <IndicatorRow
                            label="8h Funding Rate"
                            value={`${(selectedSignal.indicators?.funding_rate ?? 0) >= 0 ? '+' : ''}${(((selectedSignal.indicators?.funding_rate ?? 0) * 100)).toFixed(4)}%`}
                            status="prime"
                          />
                          <IndicatorRow
                            label="Mark-Index Basis"
                            value={`${(selectedSignal.indicators?.basis_pct ?? 0) >= 0 ? '+' : ''}${(selectedSignal.indicators?.basis_pct ?? 0).toFixed(3)}%`}
                            status="prime"
                          />
                          <IndicatorRow
                            label="4h OI Velocity"
                            value={`${(selectedSignal.indicators?.oi_velocity ?? 0) >= 0 ? '+' : ''}${(((selectedSignal.indicators?.oi_velocity ?? 0) * 100)).toFixed(2)}%`}
                            status={(selectedSignal.indicators?.oi_velocity ?? 0) > 0.02 ? 'prime' : 'neutral'}
                          />
                          <IndicatorRow
                            label="Settlement Window"
                            value={selectedSignal.indicators?.settlement_mins ? `${Math.round(selectedSignal.indicators.settlement_mins)}m` : '—'}
                            status="neutral"
                          />
                        </>
                      ) : (
                        <>
                          <IndicatorRow label="RSI Average" value={(selectedSignal.indicators?.rsi ?? 0).toFixed(2)} status={(selectedSignal.indicators?.rsi ?? 50) < 35 || (selectedSignal.indicators?.rsi ?? 50) > 65 ? 'prime' : 'neutral'} />
                          <IndicatorRow label="Stochastic RSI" value={(selectedSignal.indicators?.stoch_rsi ?? 0).toFixed(2)} status={(selectedSignal.indicators?.stoch_rsi ?? 50) < 20 || (selectedSignal.indicators?.stoch_rsi ?? 50) > 80 ? 'prime' : 'neutral'} />
                          <IndicatorRow label="Bollinger Dev" value={(selectedSignal.indicators?.bb_pos ?? 0).toFixed(3)} status={(selectedSignal.indicators?.bb_pos ?? 0.5) < 0.1 || (selectedSignal.indicators?.bb_pos ?? 0.5) > 0.9 ? 'prime' : 'neutral'} />
                          <IndicatorRow label="VWAP Anomaly" value={`${(selectedSignal.indicators?.vwap_dist ?? 0).toFixed(2)}%`} status={Math.abs(selectedSignal.indicators?.vwap_dist ?? 0) > 0.05 ? 'prime' : 'neutral'} />
                        </>
                      )}
                    </div>
                  </div>

                  {/* Context Detail */}
                  <div className="space-y-4">
                    <h4 className="label-micro text-zinc-400 border-l border-yellow-500 pl-3">Contextual Evidence</h4>
                    <div className="space-y-3">
                      <IndicatorRow label="Market Phase" value={(selectedSignal.phase || 'UNKNOWN').toUpperCase()} status="neutral" />
                      <IndicatorRow label="Volume Mult" value={`${(selectedSignal.indicators?.vol_mult ?? 0).toFixed(1)}x`} status={(selectedSignal.indicators?.vol_mult ?? 0) > 5 ? 'prime' : 'neutral'} />
                      <IndicatorRow label="News Bias" value={selectedSignal.news_signal || 'NEUTRAL'} status={selectedSignal.news_signal ? 'prime' : 'neutral'} />
                      <IndicatorRow label="Rotation Index" value={selectedSignal.rotation_days !== undefined ? `${selectedSignal.rotation_days.toFixed(1)}d` : 'FRESH'} status={selectedSignal.rotation_days !== undefined && selectedSignal.rotation_days < 2 ? 'prime' : 'neutral'} />
                    </div>
                  </div>
                </div>

                {/* Internal Reasoning/Strategy */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 bg-zinc-900 border border-zinc-800 rounded-lg">
                    <div className="flex items-center gap-2 mb-3">
                      <Zap className="w-4 h-4 text-yellow-500" />
                      <span className="label-micro text-zinc-300">Execution Strategy</span>
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed font-mono">
                      {selectedSignal.strategy === 'funding-squeeze-v1'
                        ? `Funding squeeze setup on ${selectedSignal.symbol}. 8h funding rate at ${((selectedSignal.indicators?.funding_rate ?? 0) * 100).toFixed(4)}% with crowded open interest positioning confirms institutional carry exhaustion and squeeze potential.`
                        : selectedSignal.type === 'LONG' 
                          ? `Mean reversion trigger on ${selectedSignal.symbol}. RSI at ${(selectedSignal.indicators?.rsi ?? 0).toFixed(1)} indicates significant oversold conditions at structural support.`
                          : `Distribution identified. ${selectedSignal.trap_confirmed ? 'Bull Trap price rejection confirmed at highs.' : ''} VCI of ${selectedSignal.vci?.toFixed(2) || 'N/A'} confirms decay phase.`
                      }
                    </p>
                  </div>

                  <div className="p-4 bg-red-500/5 border border-red-500/20 rounded-lg">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-red-500" />
                        <span className="label-micro text-red-400">Optimized SL &amp; TP Ladder</span>
                      </div>
                      {selectedSignal.risk?.sl_source && (
                        <span className="text-[10px] font-mono text-zinc-400">
                          {selectedSignal.risk.sl_source === 'STRUCTURE_SWING'
                            ? 'Structure Swing'
                            : selectedSignal.risk.sl_source === 'GUARDRAIL_CLAMPED'
                              ? 'Volatility Guardrail'
                              : 'ATR Adaptive'}
                        </span>
                      )}
                    </div>
                    {selectedSignal.risk && (() => {
                      const riskSummary = getRiskDisplaySummary(selectedSignal);
                      const initialSl = riskSummary?.initialStopLoss ?? selectedSignal.risk.stop_loss ?? 0;
                      const initialPct = riskSummary?.initialRiskPct ?? selectedSignal.risk.risk_pct ?? 0;
                      const trailingActive = Boolean(riskSummary?.hasTrailed);
                      const lockedPct = riskSummary?.activeStopPnlPct ?? 0;
                      const lockedR = riskSummary?.activeStopRMultiple;
                      return (
                        <div className="space-y-2">
                          <div className="flex justify-between items-center text-[11px]">
                            <span className="text-zinc-500 font-mono">
                              {trailingActive ? 'INITIAL SL' : 'STOP LOSS'}
                              {initialPct > 0 ? ` (-${initialPct.toFixed(2)}%)` : ''}
                            </span>
                            <span className="text-red-400 font-bold font-mono">
                              ${initialSl.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })}
                            </span>
                          </div>
                          {trailingActive && riskSummary && riskSummary.activeStopLoss > 0 && (
                            <div className="flex justify-between items-center text-[11px]">
                              <span className="text-amber-300/90 font-mono">
                                {riskSummary.activeStopMode === 'BREAKEVEN' ? 'BREAKEVEN SL' : 'TRAILING SL'}{' '}
                                ({lockedPct >= 0 ? `+${lockedPct.toFixed(2)}% locked` : `${lockedPct.toFixed(2)}%`}
                                {lockedR !== null ? ` • ${lockedR >= 0 ? '+' : ''}${lockedR}R` : ''})
                              </span>
                              <span className="text-amber-300 font-bold font-mono">
                                ${riskSummary.activeStopLoss.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between items-center text-[11px]">
                            <span className="text-zinc-500 font-mono">
                              TARGET 1{selectedSignal.risk.rr1 ? ` (${selectedSignal.risk.rr1}R)` : ''}
                            </span>
                            <span className="text-zinc-200 font-bold font-mono">
                              ${(selectedSignal.risk.tp1 ?? 0).toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })}
                            </span>
                          </div>
                          <div className="flex justify-between items-center text-[11px]">
                            <span className="text-zinc-500 font-mono">
                              TARGET 2{selectedSignal.risk.rr2 ? ` (${selectedSignal.risk.rr2}R)` : ''}
                            </span>
                            <span className="text-green-400 font-bold font-mono">
                              ${(selectedSignal.risk.tp2 ?? 0).toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })}
                            </span>
                          </div>
                          {selectedSignal.risk.tp3 !== undefined && (
                            <div className="flex justify-between items-center text-[11px]">
                              <span className="text-zinc-500 font-mono">
                                TARGET 3{selectedSignal.risk.rr3 ? ` (${selectedSignal.risk.rr3}R)` : ''}
                              </span>
                              <span className="text-emerald-300 font-bold font-mono">
                                ${selectedSignal.risk.tp3.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 6 })}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Performance History (PNL) */}
                {selectedSignal.pnlHistory && selectedSignal.pnlHistory.length > 0 && (
                  <div className="p-4 bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-blue-500" />
                        <span className="label-micro">Performance Trajectory</span>
                      </div>
                      <span className={`text-[10px] font-mono font-bold ${selectedSignal.pnl && selectedSignal.pnl >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                        Current: {selectedSignal.pnl ? `${selectedSignal.pnl > 0 ? '+' : ''}${selectedSignal.pnl.toFixed(2)}%` : '0.00%'}
                      </span>
                    </div>
                    <div className="h-48 w-full -ml-4">
                      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                        <LineChart data={selectedSignal.pnlHistory}>
                          <XAxis 
                            dataKey="timestamp" 
                            type="number"
                            domain={['dataMin', 'dataMax']}
                            tickFormatter={(unixTime) => new Date(unixTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            stroke="#52525b" 
                            fontSize={10}
                            tickLine={false}
                            axisLine={false}
                          />
                          <YAxis 
                            dataKey="pnl" 
                            domain={['dataMin', 'dataMax']}
                            tickFormatter={(val) => `${val > 0 ? '+' : ''}${Number(val).toFixed(2)}%`}
                            stroke="#52525b" 
                            fontSize={10}
                            tickLine={false}
                            axisLine={false}
                            orientation="right"
                          />
                          <Tooltip 
                            contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', borderRadius: '8px', fontSize: '12px' }}
                            itemStyle={{ color: '#fff', fontWeight: 'bold' }}
                            labelFormatter={(label) => new Date(label).toLocaleTimeString()}
                            formatter={(val: any) => {
                              const num = Number(val ?? 0);
                              return [`${num > 0 ? '+' : ''}${num.toFixed(2)}%`, 'PNL'];
                            }}
                          />
                          <Line 
                            type="monotone" 
                            dataKey="pnl" 
                            stroke={selectedSignal.pnl && selectedSignal.pnl >= 0 ? '#22c55e' : '#ef4444'} 
                            strokeWidth={2} 
                            dot={false}
                            isAnimationActive={false}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="p-6 border-t border-[#222224] flex items-center justify-between bg-black/40">
                <div className="flex items-center gap-4">
                  <div>
                    <p className="label-micro">Identifier</p>
                    <p className="data-value text-[10px] opacity-40 uppercase">{selectedSignal.id}</p>
                  </div>
                  {selectedSignal.pnl !== undefined && (
                    <div>
                      <p className="label-micro">Performance</p>
                      <p className={`data-value font-bold ${selectedSignal.pnl >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                        {selectedSignal.pnl >= 0 ? '+' : ''}{selectedSignal.pnl.toFixed(2)}%
                      </p>
                    </div>
                  )}
                </div>
                
                <div className="flex items-center gap-3">
                  <span className="px-3 py-2 text-[10px] font-bold tracking-widest uppercase rounded border border-green-500/20 bg-green-500/5 text-green-400">Scanner output · no execution</span>
                  <button 
                    onClick={() => setSelectedSignal(null)}
                    className="px-6 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded text-xs font-bold transition-all uppercase tracking-widest"
                  >
                    Close Radar View
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Ticker Tape */}
      <div className="bg-[#0a0a0b] border-t border-[#222224] py-2 px-6 overflow-hidden">
        <div className="flex animate-marquee whitespace-nowrap gap-8">
          {market.concat(market).map((t, i) => (
            <div key={`${t.symbol}-${i}`} className="flex items-center gap-2 group cursor-pointer hover:bg-white/5 px-2 rounded">
              <span className="data-value text-[11px]">{t.symbol}</span>
              <span className={`data-value text-[11px] ${t.priceChangePercent >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                {t.priceChangePercent >= 0 ? '▲' : '▼'} {Math.abs(t.priceChangePercent).toFixed(2)}%
              </span>
            </div>
          ))}
        </div>
      </div>
      
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes marquee {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .animate-marquee {
          animation: marquee 40s linear infinite;
        }
        .animate-marquee:hover {
          animation-play-state: paused;
        }
        .thin-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .thin-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .thin-scrollbar::-webkit-scrollbar-thumb {
          background: #222224;
          border-radius: 10px;
        }
      `}} />
    </div>
  );
}
