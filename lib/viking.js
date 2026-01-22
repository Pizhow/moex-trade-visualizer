function sign(side){ return side==="BUY"?1:side==="SELL"?-1:0; }

export function slippageSignedPx(tr){
  const s = sign(tr.side);
  if (!s) return 0;
  if (tr.target_price == null) return 0;
  // positive = worse execution, negative = better
  return (Number(tr.price||0) - Number(tr.target_price||0)) * s;
}

export function slippageMoney(tr){
  const s = sign(tr.side);
  if (!s) return 0;
  if (tr.target_price == null) return 0;
  const q = Number(tr.qty||0);
  return (Number(tr.price||0) - Number(tr.target_price||0)) * s * q;
}

export function slippageAbsPx(tr){
  if (tr.target_price == null) return 0;
  return Math.abs(Number(tr.price||0) - Number(tr.target_price||0));
}

export function groupBy(arr, keyFn){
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

function cashflow(trades){
  // Money = Σ(SELL p*q) - Σ(BUY p*q)
  let cf = 0;
  for (const t of (trades||[])){
    const q = Number(t.qty||0);
    const p = Number(t.price||0);
    if (!q || !p) continue;
    if (t.side === "SELL") cf += p*q;
    else if (t.side === "BUY") cf -= p*q;
  }
  return cf;
}

function usedFundsApprox(trades){
  // crude "involved funds": sum of |price*qty| for BUY trades (cash outflow),
  // fallback to total gross notional if no BUY
  let u=0, g=0;
  for (const t of (trades||[])){
    const q = Math.abs(Number(t.qty||0));
    const p = Math.abs(Number(t.price||0));
    const n = p*q;
    g += n;
    if (t.side==="BUY") u += n;
  }
  return u || g;
}

function legSummary(code, trades){
  const sorted = trades.slice().sort((a,b)=>(a.ts_ms||a.ts*1000)-(b.ts_ms||b.ts*1000));
  const entry = sorted[0];
  const exit = sorted[sorted.length-1];

  const entryPrice = vwap(sorted, "price");
  const exitPrice = Number(exit.price||0);

  const targetVwap = vwap(sorted.filter(t=>t.target_price!=null), "target_price");
  const targetPrice = (sorted.some(t=>t.target_price!=null)) ? targetVwap : null;

  const cf = cashflow(sorted);
  const used = usedFundsApprox(sorted);

  const slipPxSum = sorted.reduce((a,t)=>a+slippageSignedPx(t),0);
  const slipMoneySum = sorted.reduce((a,t)=>a+slippageMoney(t),0);
  const slipAbsPxSum = sorted.reduce((a,t)=>a+slippageAbsPx(t),0);

  return {
    code,
    entrySide: entry.side,
    entry_ts: entry.ts,
    exit_ts: exit.ts,
    entry_ts_ms: entry.ts_ms,
    exit_ts_ms: exit.ts_ms,
    qty: sorted.reduce((a,t)=>a+Number(t.qty||0),0),
    trades: sorted.length,
    entryPrice,
    exitPrice,
    targetPrice,
    pnl: cf,
    used,
    slippage_px_sum: slipPxSum,
    slippage_money_sum: slipMoneySum,
    slippage_abs_px_sum: slipAbsPxSum,
  };
}

export function buildVikingOperations(vtrades, { portfolio = null, gapSec = 2 } = {}){
  // Prefer curpos boundaries (позиция по паре): start when 0->!=0, end when !=0->0
  const xs0 = (vtrades || []).filter(t => !portfolio || (t.portfolio||"—") === portfolio);
  const byP = groupBy(xs0, t => t.portfolio || "—");

  const ops = [];

  for (const [p, arr] of byP.entries()){
    const xs = arr.slice().sort((a,b)=>(a.ts_ms||a.ts*1000)-(b.ts_ms||b.ts*1000));

    // If curpos is missing for most rows, fallback to gap clustering.
    const curposCount = xs.filter(t => t.curpos != null && Number.isFinite(Number(t.curpos))).length;
    const useCurpos = curposCount >= Math.max(3, Math.floor(xs.length*0.3));

    if (!useCurpos){
      const gapMs = Math.max(0, Number(gapSec||0))*1000;
      let cur=null;
      function finalize(){
        if (!cur || !cur.trades.length) return;
        ops.push(buildOpFromTrades(p, cur.trades));
      }
      for (const t of xs){
        const tms = t.ts_ms || t.ts*1000;
        if (!cur){
          cur = { trades:[t], last_ms:tms };
          continue;
        }
        if (gapMs>0 && (tms-cur.last_ms)>gapMs){
          finalize();
          cur = { trades:[t], last_ms:tms };
        } else {
          cur.trades.push(t);
          cur.last_ms=tms;
        }
      }
      finalize();
      continue;
    }

    let curTrades = [];
    let inPos = false;
    let prevPos = 0;

    for (const t of xs){
      const pos = Number(t.curpos ?? 0) || 0;

      // detect start: prev 0, now !=0
      if (!inPos && prevPos === 0 && pos !== 0){
        inPos = true;
        curTrades = [t];
      } else if (inPos){
        curTrades.push(t);
        // detect end: now 0
        if (pos === 0){
          ops.push(buildOpFromTrades(p, curTrades));
          inPos = false;
          curTrades = [];
        }
      }

      prevPos = pos;
    }

    // If we ended inside position, still finalize (partial)
    if (inPos && curTrades.length){
      ops.push(buildOpFromTrades(p, curTrades));
    }
  }

  // sort ops overall
  ops.sort((a,b)=>(a.start_ts_ms||a.start_ts*1000)-(b.start_ts_ms||b.start_ts*1000));
  return ops;
}

function buildOpFromTrades(portfolio, trades){
  const sorted = trades.slice().sort((a,b)=>(a.ts_ms||a.ts*1000)-(b.ts_ms||b.ts*1000));
  const start = sorted[0];
  const end = sorted[sorted.length-1];

  const byCode = groupBy(sorted, t => t.code);
  const legs = [];
  for (const [code, xs] of byCode.entries()){
    legs.push(legSummary(code, xs));
  }

  const pnlTotal = legs.reduce((a,l)=>a+Number(l.pnl||0),0);
  const usedTotal = legs.reduce((a,l)=>a+Number(l.used||0),0);
  const roi = usedTotal ? (pnlTotal/usedTotal)*100 : 0;

  const slipMoneyTotal = legs.reduce((a,l)=>a+Number(l.slippage_money_sum||0),0);
  const slipSharePct = pnlTotal ? (slipMoneyTotal / pnlTotal) * 100 : 0;

  const dealIds = Array.from(new Set(sorted.map(t=>t.deal_id).filter(Boolean))).sort();

  return {
    portfolio,
    start_ts: start.ts,
    end_ts: end.ts,
    start_ts_ms: start.ts_ms,
    end_ts_ms: end.ts_ms,
    trades: sorted.length,
    legs,
    pnl: pnlTotal,
    used: usedTotal,
    roi,
    slippage_money_sum: slipMoneyTotal,
    slippage_share_pct: slipSharePct,
    curposStart: start.curpos ?? null,
    curposEnd: end.curpos ?? null,
    deal_ids: dealIds,
  };
}

export function vikingPortfolioStats(vtrades){
  const byP = groupBy(vtrades, t => t.portfolio || "—");
  const out = [];
  for (const [p, xs] of byP.entries()){
    const n = xs.length;
    const slipMoney = xs.reduce((a,t)=>a+slippageMoney(t),0);
    const slipPx = xs.reduce((a,t)=>a+slippageSignedPx(t),0);
    const avgMoney = n ? slipMoney/n : 0;
    const avgPx = n ? slipPx/n : 0;
    const worse = xs.filter(t => slippageMoney(t) > 0).length;
    const better = xs.filter(t => slippageMoney(t) < 0).length;
    out.push({ portfolio: p, trades: n, slip_money_sum: slipMoney, slip_px_sum: slipPx, slip_money_avg: avgMoney, slip_px_avg: avgPx, worse, better });
  }
  out.sort((x,y)=> y.trades - x.trades);
  return out;
}

export function vikingOpsSummary(ops){
  const arr = (ops || []).map(o => Number(o.pnl||0));
  const total = arr.reduce((a,b)=>a+b,0);
  const wins = arr.filter(x=>x>0).length;
  const losses = arr.filter(x=>x<0).length;
  const flat = arr.filter(x=>x===0).length;
  const avg = arr.length ? total/arr.length : 0;
  const roiAvg = (ops||[]).length ? (ops||[]).reduce((a,o)=>a+Number(o.roi||0),0)/(ops||[]).length : 0;
  const slipMoney = (ops||[]).reduce((a,o)=>a+Number(o.slippage_money_sum||0),0);
  return { count: arr.length, total, avg, wins, losses, flat, roiAvg, slipMoney };
}


export function pointsForLeg(ops, code){
  const entries = [];
  const exits = [];
  for (const op of (ops||[])){
    const leg = (op.legs||[]).find(l=>l.code===code);
    if (!leg) continue;

    entries.push({
      time: leg.entry_ts,
      value: leg.entryPrice || 0,
      text: `Вход ${leg.entrySide==="BUY"?"Покупка":"Продажа"}\nЦена: ${leg.entryPrice?.toFixed(6)}\nTarget: ${leg.targetPrice==null?"—":leg.targetPrice.toFixed(6)}\nКол-во: ${leg.qty}`,
    });

    exits.push({
      time: leg.exit_ts,
      value: leg.exitPrice || 0,
      text: `Выход\nЦена: ${leg.exitPrice?.toFixed(6)}\nPnL ноги: ${leg.pnl>=0?"+":""}${leg.pnl.toFixed(2)}\nPnL пары: ${op.pnl>=0?"+":""}${op.pnl.toFixed(2)}`,
      pnl: op.pnl,
    });
  }
  return { entries, exits };
}
