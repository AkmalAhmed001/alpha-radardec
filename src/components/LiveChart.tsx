import React, { useEffect, useRef } from 'react';
import { createChart, ColorType, IChartApi, CandlestickSeries } from 'lightweight-charts';
import { Signal, Kline } from '../types';

interface Props {
  symbol: string;
  signal: Signal;
  data: Kline[];
}

export function LiveChart({ symbol, signal, data }: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#A1A1AA', // zinc-400
      },
      grid: {
        vertLines: { color: '#27272a' }, // zinc-800
        horzLines: { color: '#27272a' },
      },
      width: Math.max(container.clientWidth, 100),
      height: 300,
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
      },
      rightPriceScale: {
        borderColor: '#27272a',
      }
    });

    chartRef.current = chart;

    const handleResize = () => {
      if (chartRef.current && chartContainerRef.current && chartContainerRef.current.clientWidth > 0) {
        chartRef.current.applyOptions({ width: chartContainerRef.current.clientWidth });
      }
    };

    const candlestickSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });

    // Deduplicate and sort strictly ascending by Unix timestamp (seconds)
    const byTime = new Map<number, { time: any; open: number; high: number; low: number; close: number }>();
    for (const k of data) {
      const t = Math.floor((k.time || 0) / 1000);
      if (
        Number.isFinite(t) &&
        t > 0 &&
        Number.isFinite(k.open) &&
        Number.isFinite(k.high) &&
        Number.isFinite(k.low) &&
        Number.isFinite(k.close)
      ) {
        byTime.set(t, {
          time: t as any,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
        });
      }
    }
    const chartData = Array.from(byTime.values()).sort((a, b) => Number(a.time) - Number(b.time));

    if (chartData.length > 0) {
      candlestickSeries.setData(chartData);
      chart.timeScale().fitContent();
    }

    if (Number.isFinite(signal.price) && signal.price > 0) {
      candlestickSeries.createPriceLine({
        price: signal.price,
        color: '#3b82f6',
        lineWidth: 2,
        lineStyle: 0,
        axisLabelVisible: true,
        title: 'ENTRY',
      });
    }

    if (signal.risk?.stop_loss && Number.isFinite(signal.risk.stop_loss)) {
      candlestickSeries.createPriceLine({
        price: signal.risk.stop_loss,
        color: '#ef4444',
        lineWidth: 2,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'SL',
      });
    }

    if (signal.risk?.tp1 && Number.isFinite(signal.risk.tp1)) {
      candlestickSeries.createPriceLine({
        price: signal.risk.tp1,
        color: '#86efac',
        lineWidth: 1,
        lineStyle: 3,
        axisLabelVisible: true,
        title: 'TP1',
      });
    }

    if (signal.risk?.tp2 && Number.isFinite(signal.risk.tp2)) {
      candlestickSeries.createPriceLine({
        price: signal.risk.tp2,
        color: '#4ade80',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'TP2',
      });
    }

    if (signal.risk?.tp3 && Number.isFinite(signal.risk.tp3)) {
      candlestickSeries.createPriceLine({
        price: signal.risk.tp3,
        color: '#22c55e',
        lineWidth: 2,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'TP3',
      });
    }

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(container);
    window.addEventListener('resize', handleResize);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleResize);
      chart.remove();
      chartRef.current = null;
    };
  }, [data, signal]);

  return <div ref={chartContainerRef} className="w-full h-[300px]" />;
}
