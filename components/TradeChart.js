import { useEffect, useRef } from "react";
import { createChart } from "lightweight-charts";

function normalizePoints(points) {
  // lightweight-charts требует: time строго по возрастанию и уникален
  const xs = (points || [])
    .filter(p => p && Number.isFinite(Number(p.time)) && Number.isFinite(Number(p.value)))
    .map(p => ({ ...p, time: Number(p.time), value: Number(p.value) }))
    .sort((a, b) => a.time - b.time);

  const out = [];
  let last = -Infinity;
  for (const p of xs) {
    let t = p.time;
    if (t <= last) t = last + 1; // сдвигаем на 1 секунду, чтобы был уникальный
    out.push({ ...p, time: t });
    last = t;
  }
  return out;
}

function normalizeMarkers(markers) {
  const xs = (markers || [])
    .filter(m => m && Number.isFinite(Number(m.time)))
    .map(m => ({ ...m, time: Number(m.time) }))
    .sort((a, b) => a.time - b.time);

  const out = [];
  let last = -Infinity;
  for (const m of xs) {
    let t = m.time;
    if (t <= last) t = last + 1;
    out.push({ ...m, time: t });
    last = t;
  }
  return out;
}

export default function TradeChart({ candles, entryPoints = [], exitPoints = [], height = 360 }) {
  const elRef = useRef(null);
  const chartRef = useRef(null);
  const candleRef = useRef(null);
  const entryRef = useRef(null);
  const exitRef = useRef(null);

  useEffect(() => {
    if (!elRef.current) return;

    const chart = createChart(elRef.current, {
      height,
      layout: { background: { type: "solid", color: "#0b1220" }, textColor: "#d1d5db" },
      grid: { vertLines: { color: "#1f2a3a" }, horzLines: { color: "#1f2a3a" } },
      rightPriceScale: { borderColor: "#263244" },
      timeScale: { borderColor: "#263244", timeVisible: true, secondsVisible: true },
      crosshair: { mode: 1 },
    });
    chartRef.current = chart;

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderUpColor: "#22c55e",
      borderDownColor: "#ef4444",
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });
    candleRef.current = candleSeries;

    const entrySeries = chart.addLineSeries({
      color: "#60a5fa",
      lineVisible: false,
      pointMarkersVisible: true,
      pointMarkersRadius: 4,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    entryRef.current = entrySeries;

    const exitSeries = chart.addLineSeries({
      color: "#eab308",
      lineVisible: false,
      pointMarkersVisible: true,
      pointMarkersRadius: 4,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    exitRef.current = exitSeries;

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: elRef.current.clientWidth });
    });
    ro.observe(elRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      entryRef.current = null;
      exitRef.current = null;
    };
  }, [height]);

  useEffect(() => {
    if (!chartRef.current || !candleRef.current) return;
    const data = (candles || [])
      .map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }))
      .sort((a,b)=>a.time-b.time);
    candleRef.current.setData(data);
    if (data.length) chartRef.current.timeScale().fitContent();
  }, [candles]);

  useEffect(() => {
    if (!entryRef.current || !exitRef.current || !candleRef.current) return;

    const eNorm = normalizePoints(entryPoints);
    const xNorm = normalizePoints(exitPoints);

    entryRef.current.setData(eNorm.map(p => ({ time: p.time, value: p.value })));
    exitRef.current.setData(xNorm.map(p => ({ time: p.time, value: p.value })));

    const markers = [];
    for (const p of eNorm) {
      markers.push({
        time: p.time,
        position: "belowBar",
        shape: "arrowUp",
        color: "#60a5fa",
        text: p.text || "Вход",
      });
    }
    for (const p of xNorm) {
      const pnl = Number(p.pnl || 0);
      const color = pnl > 0 ? "#22c55e" : pnl < 0 ? "#ef4444" : "#eab308";
      markers.push({
        time: p.time,
        position: "aboveBar",
        shape: "arrowDown",
        color,
        text: p.text || "Выход",
      });
    }

    candleRef.current.setMarkers(normalizeMarkers(markers));
  }, [entryPoints, exitPoints]);

  return <div ref={elRef} style={{ width: "100%" }} />;
}
