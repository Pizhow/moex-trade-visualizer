function groupBy(arr, keyFn){
  const m = new Map();
  for (const x of (arr||[])){
    const k = keyFn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

function vwap(trades, field="price"){
  let v=0, pv=0;
  for (const t of (trades||[])){
    const q = Number(t.qty||0);
    const p = Number(t[field]||0);
    if (!q || !p) continue;
    v += q;
    pv += p*q;
  }
  return v ? pv/v : 0;
}

function tsMs(t){
  if (t == null) return null;
  const ms = (t.ts_ms != null) ? Number(t.ts_ms) : ((t.ts != null) ? Number(t.ts) * 1000 : null);
  return Number.isFinite(ms) ? ms : null;
}

function minTsMs(trades){
  let m = null;
  for (const t of (trades||[])){
    const x = tsMs(t);
    if (x == null) continue;
    if (m == null || x < m) m = x;
  }
  return m;
}

function maxTsMs(trades){
  let m = null;
  for (const t of (trades||[])){
    const x = tsMs(t);
    if (x == null) continue;
    if (m == null || x > m) m = x;
  }
  return m;
}

function estimateTickSizeFromPrices(prices){
  const xs = (prices||[]).map(Number).filter(x=>Number.isFinite(x) && x>0);
  if (xs.length < 3) return null;
  // unique & sort
  xs.sort((a,b)=>a-b);
  const uniq = [];
  for (const x of xs){
    const last = uniq.length ? uniq[uniq.length-1] : null;
    if (last==null || Math.abs(x-last) > 1e-12) uniq.push(x);
  }
  let best = null;
  for (let i=1;i<uniq.length;i++){
    const d = uniq[i]-uniq[i-1];
    if (d > 1e-12 && (best==null || d < best)) best = d;
  }
  // guard against nonsense (e.g. min diff = 0 due to rounding)
  if (best == null || !Number.isFinite(best)) return null;
  // round to something sane
  const pow = Math.pow(10, Math.min(10, Math.max(0, Math.ceil(-Math.log10(best)) + 2)));
  return Math.round(best * pow) / pow;
}

function tickSizeIndex(trades){
  const by = groupBy(trades||[], t => t.code || "—");
  const idx = new Map();
  for (const [code, xs] of by.entries()){
    const prices = xs.map(t=>t.price);
    const tick = estimateTickSizeFromPrices(prices);
    if (tick != null) idx.set(code, tick);
  }
  return idx;
}

export function brokerPortfolioStats(brokerTrades){
  const by = groupBy(brokerTrades||[], t => t.code || "—");
  const out = [];
  for (const [code, xs] of by.entries()){
    const qty = xs.reduce((a,t)=>a+Math.abs(Number(t.qty||0)),0);
    out.push({ code, trades: xs.length, qty, vwap: vwap(xs) });
  }
  out.sort((a,b)=>b.trades-a.trades);
  return out;
}

export function brokerDealsIndex(brokerTrades){
  const by = groupBy((brokerTrades||[]).filter(t=>t.deal_id), t => String(t.deal_id));
  const idx = new Map();
  for (const [id, xs] of by.entries()){
    const qty = xs.reduce((a,t)=>a+Number(t.qty||0),0);
    idx.set(id, {
      deal_id: id,
      side: xs[0]?.side || "UNK",
      qty,
      price: vwap(xs),
      first_ts_ms: minTsMs(xs),
      last_ts_ms: maxTsMs(xs),
      rows: xs.length,
      codes: Array.from(new Set(xs.map(t=>t.code))).join(","),
    });
  }
  return idx;
}

export function compareByDealId(vikingTrades, brokerTrades){
  // Sane reconciliation by deal_id/oNo with explicit units:
  // - qty in lots
  // - price deltas: RUB, bp, ticks (if tick inferred)
  // - time deltas: ms (best-effort, based on timestamps present in uploads)

  const brokerIndex = brokerDealsIndex(brokerTrades||[]);
  const tickIdx = tickSizeIndex(brokerTrades||[]);

  // Aggregate Viking by deal_id (oNo)
  const byV = groupBy((vikingTrades||[]).filter(t=>t.deal_id), t => String(t.deal_id));
  const out = [];

  for (const [id, xs] of byV.entries()){
    const v_qty = xs.reduce((a,t)=>a+Number(t.qty||0),0);
    const v_price = vwap(xs);
    const v_target = vwap(xs.filter(t=>t.target_price!=null), "target_price");
    const hasTarget = xs.some(t=>t.target_price!=null);
    const v_target_price = hasTarget ? v_target : null;
    const v_side = xs[0]?.side || "UNK";
    const v_codes = Array.from(new Set(xs.map(t=>t.code).filter(Boolean))).join(",");
    const v_first_ts_ms = minTsMs(xs);
    const v_last_ts_ms = maxTsMs(xs);

    const b = brokerIndex.get(id);
    const b_qty = b ? b.qty : 0;
    const b_price = b ? b.price : 0;
    const b_side = b ? b.side : "—";
    const b_codes = b ? (b.codes || "") : "";
    const b_first_ts_ms = b ? b.first_ts_ms : null;
    const b_last_ts_ms = b ? b.last_ts_ms : null;

    // Price delta: Viking minus Broker (RUB)
    const dp_rub = Number(v_price||0) - Number(b_price||0);
    // Qty delta: Viking minus Broker (lots)
    const dq_lots = Number(v_qty||0) - Number(b_qty||0);

    const base = Number(v_price||0) || null;
    const dp_bp = base ? (dp_rub / base) * 10000 : null;

    const tick = tickIdx.get((v_codes.split(",")[0]||"").trim()) || tickIdx.get((b_codes.split(",")[0]||"").trim()) || null;
    const dp_ticks = (tick && tick>0) ? (dp_rub / tick) : null;

    // Target slippage (only if Viking gave target_price)
    // Convention: positive = worse execution, negative = better (side-aware)
    const s = (v_side==="BUY") ? 1 : (v_side==="SELL") ? -1 : 0;
    const slip_px = (s && v_target_price!=null) ? (Number(v_price||0) - Number(v_target_price||0)) * s : null;
    const slip_bp = (slip_px!=null && v_target_price) ? (slip_px / Number(v_target_price)) * 10000 : null;

    // Latency (ms): broker trade time minus viking time (best-effort)
    const latency_first_ms = (v_first_ts_ms!=null && b_first_ts_ms!=null) ? (b_first_ts_ms - v_first_ts_ms) : null;
    const latency_last_ms = (v_last_ts_ms!=null && b_last_ts_ms!=null) ? (b_last_ts_ms - v_last_ts_ms) : null;

    // OK criteria: qty must match; price must match within half-tick (if tick known) else within 1e-6
    const priceTol = (tick && tick>0) ? (tick/2) : 1e-6;
    const ok = b ? (Math.abs(dp_rub) <= priceTol && Math.abs(dq_lots) < 1e-9) : false;

    out.push({
      deal_id: id,
      instrument: v_codes || b_codes || "—",
      tick_size: tick,

      v_side,
      v_qty_lots: v_qty,
      v_price,
      v_target_price,
      v_first_ts_ms,
      v_last_ts_ms,

      b_side,
      b_qty_lots: b_qty,
      b_price,
      b_first_ts_ms,
      b_last_ts_ms,

      dp_rub,
      dp_bp,
      dp_ticks,
      dq_lots,
      slip_px,
      slip_bp,
      latency_first_ms,
      latency_last_ms,
      ok,
    });
  }

  // Sort: mismatches first, then by absolute latency desc (if present), then by deal_id
  out.sort((a,b)=>{
    if (a.ok !== b.ok) return a.ok ? 1 : -1;
    const la = Math.abs(a.latency_first_ms ?? 0);
    const lb = Math.abs(b.latency_first_ms ?? 0);
    if (la !== lb) return lb - la;
    return String(a.deal_id).localeCompare(String(b.deal_id));
  });
  return out;
}
