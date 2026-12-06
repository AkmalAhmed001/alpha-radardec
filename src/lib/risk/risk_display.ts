import { Signal } from '../../types';

export interface RiskDisplaySummary {
  entryPrice: number;
  initialStopLoss: number;
  activeStopLoss: number;
  hasTrailed: boolean;
  isInitialSlValid: boolean;
  initialRiskPct: number;
  activeStopPnlPct: number;
  activeStopRMultiple: number | null;
  activeStopMode: 'INITIAL' | 'BREAKEVEN' | 'TRAILING_PROFIT' | 'TRAILING';
}

export interface ChartPriceLineConfig {
  price: number;
  color: string;
  lineWidth: 1 | 2 | 3 | 4;
  lineStyle: 0 | 1 | 2 | 3 | 4;
  axisLabelVisible: boolean;
  title: string;
}

export function computeStopPnlPct(type: 'LONG' | 'SHORT', entryPrice: number, stopPrice: number): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(stopPrice) || stopPrice <= 0) {
    return 0;
  }
  return type === 'LONG'
    ? ((stopPrice - entryPrice) / entryPrice) * 100
    : ((entryPrice - stopPrice) / entryPrice) * 100;
}

export function getRiskDisplaySummary(signal: Signal): RiskDisplaySummary | null {
  const risk = signal.risk;
  if (!risk || !Number.isFinite(signal.price) || signal.price <= 0) {
    return null;
  }

  const entryPrice =
    signal.entry_price && Number.isFinite(signal.entry_price) && signal.entry_price > 0
      ? signal.entry_price
      : signal.price;
  const activeStopLoss = Number.isFinite(risk.stop_loss) && risk.stop_loss > 0 ? risk.stop_loss : 0;
  const rawInitial =
    typeof risk.initial_stop_loss === 'number' &&
    Number.isFinite(risk.initial_stop_loss) &&
    risk.initial_stop_loss > 0
      ? risk.initial_stop_loss
      : activeStopLoss;

  const initialStopLoss = rawInitial;
  const isLong = signal.type === 'LONG';
  const isInitialSlValid =
    initialStopLoss > 0 && (isLong ? initialStopLoss < entryPrice : initialStopLoss > entryPrice);

  const slDeltaRatio =
    initialStopLoss > 0 && activeStopLoss > 0
      ? Math.abs(activeStopLoss - initialStopLoss) / initialStopLoss
      : 0;

  const hasTrailed =
    slDeltaRatio > 1e-5 ||
    Boolean(risk.breakeven_set) ||
    signal.lifecycle?.status === 'TP1' ||
    signal.lifecycle?.status === 'TP2';

  const computedInitialRiskPct =
    initialStopLoss > 0 ? (Math.abs(entryPrice - initialStopLoss) / entryPrice) * 100 : 0;
  const initialRiskPct =
    isInitialSlValid && computedInitialRiskPct > 0
      ? computedInitialRiskPct
      : typeof risk.risk_pct === 'number' && Number.isFinite(risk.risk_pct) && risk.risk_pct > 0
        ? risk.risk_pct
        : computedInitialRiskPct;

  const activeStopPnlPct = computeStopPnlPct(signal.type, entryPrice, activeStopLoss);
  const activeStopRMultiple =
    initialRiskPct > 0 ? Number((activeStopPnlPct / initialRiskPct).toFixed(2)) : null;

  let activeStopMode: RiskDisplaySummary['activeStopMode'] = 'INITIAL';
  if (hasTrailed && activeStopLoss > 0) {
    if (activeStopPnlPct >= 0.5) {
      activeStopMode = 'TRAILING_PROFIT';
    } else if (activeStopPnlPct >= -0.05) {
      activeStopMode = 'BREAKEVEN';
    } else {
      activeStopMode = 'TRAILING';
    }
  }

  return {
    entryPrice,
    initialStopLoss,
    activeStopLoss,
    hasTrailed,
    isInitialSlValid,
    initialRiskPct,
    activeStopPnlPct,
    activeStopRMultiple,
    activeStopMode,
  };
}

export function buildChartPriceLines(signal: Signal): ChartPriceLineConfig[] {
  const lines: ChartPriceLineConfig[] = [];
  const summary = getRiskDisplaySummary(signal);

  if (Number.isFinite(signal.price) && signal.price > 0) {
    lines.push({
      price: signal.price,
      color: '#3b82f6',
      lineWidth: 2,
      lineStyle: 0,
      axisLabelVisible: true,
      title: 'ENTRY',
    });
  }

  if (summary && summary.initialStopLoss > 0) {
    lines.push({
      price: summary.initialStopLoss,
      color: '#ef4444',
      lineWidth: 2,
      lineStyle: 2,
      axisLabelVisible: true,
      title: summary.hasTrailed ? 'INIT SL' : 'SL',
    });

    if (summary.hasTrailed && summary.activeStopLoss > 0) {
      lines.push({
        price: summary.activeStopLoss,
        color: '#f59e0b',
        lineWidth: 2,
        lineStyle: 1,
        axisLabelVisible: true,
        title: summary.activeStopMode === 'BREAKEVEN' ? 'BE SL' : 'TRAIL SL',
      });
    }
  }

  if (signal.risk?.tp1 && Number.isFinite(signal.risk.tp1)) {
    lines.push({
      price: signal.risk.tp1,
      color: '#86efac',
      lineWidth: 1,
      lineStyle: 3,
      axisLabelVisible: true,
      title: 'TP1',
    });
  }

  if (signal.risk?.tp2 && Number.isFinite(signal.risk.tp2)) {
    lines.push({
      price: signal.risk.tp2,
      color: '#4ade80',
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'TP2',
    });
  }

  if (signal.risk?.tp3 && Number.isFinite(signal.risk.tp3)) {
    lines.push({
      price: signal.risk.tp3,
      color: '#22c55e',
      lineWidth: 2,
      lineStyle: 2,
      axisLabelVisible: true,
      title: 'TP3',
    });
  }

  return lines;
}

export function getPriceFormatForValue(price: number): { precision: number; minMove: number } {
  if (!Number.isFinite(price) || price <= 0) {
    return { precision: 4, minMove: 0.0001 };
  }
  if (price < 0.001) return { precision: 7, minMove: 0.0000001 };
  if (price < 0.05) return { precision: 5, minMove: 0.00001 };
  if (price < 1) return { precision: 4, minMove: 0.0001 };
  if (price < 20) return { precision: 3, minMove: 0.001 };
  return { precision: 2, minMove: 0.01 };
}
