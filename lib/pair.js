function sign(side){ return side==="BUY"?1:side==="SELL"?-1:0; }

function hasMs(t){
  const s = String(t?.datetime || "");
  return /T\d{2}:\d{2}:\d{2}\.\d+/.test(s);
}

function ms(t){
  if (t.ts_ms) return t.ts_ms;
  if (t.datetime){
    const d = new Date(t.datetime);
    const v = d.getTime();
    if (!Number.isNaN(v)) return v;
  }
  return (t.ts || 0) * 1000;
}

function cashflow(tr){
  const s = sign(tr.side);
  if (!s) return 0;
  return -s * Number(tr.price || 0) * Number(tr.qty || 0);
}

function pairBySecond(trades, aCode, bCode, winMs){
  const A = (trades || []).filter(t => t.code === aCode).slice().sort((x,y)=> (x.ts-y.ts) || (x.id-y.id));
  const B = (trades || []).filter(t => t.code === bCode).slice().sort((x,y)=> (x.ts-y.ts) || (x.id-y.id));

  const winSec = Math.max(0, Math.ceil(Number(winMs || 0) / 1000));
  const bByTs = new Map();
  for (const b of B){
    const k = b.ts;
    if (!bByTs.has(k)) bByTs.set(k, []);
    bByTs.get(k).push(b);
  }

  const ev = [];
  let usedB = 0;

  for (const a of A){
    let matched = null;
    let matchedTs = null;

    for (let d=0; d<=winSec; d++){
      const candidates = [];
      const t0 = a.ts + d;
      const t1 = a.ts - d;
      if (bByTs.has(t0) && bByTs.get(t0).length) candidates.push(t0);
      if (d !== 0 && bByTs.has(t1) && bByTs.get(t1).length) candidates.push(t1);
      candidates.sort((u,v)=> Math.abs(u-a.ts)-Math.abs(v-a.ts));

      if (candidates.length){
        matchedTs = candidates[0];
        matched = bByTs.get(matchedTs).shift();
        break;
      }
    }

    if (matched){
      usedB += 1;
      ev.push({
        ts: Math.min(a.ts, matched.ts),
        ts_ms: Math.min(ms(a), ms(matched)),
        a,
        b: matched,
        cf: cashflow(a) + cashflow(matched),
        matchMode: "sec",
        matchDiffMs: Math.abs((a.ts - matched.ts) * 1000),
      });
    }
  }

  return {
    events: ev,
    diag: {
      mode: "sec",
      effectiveWindowMs: winSec * 1000,
      aCount: A.length,
      bCount: B.length,
      matched: ev.length,
      unmatchedA: A.length - ev.length,
      unmatchedB: B.length - usedB,
    }
  };
}

function pairByMs(trades, aCode, bCode, winMs){
  const A = (trades || []).filter(t => t.code === aCode).slice().sort((x,y)=> ms(x)-ms(y) || (x.id-y.id));
  const B0 = (trades || []).filter(t => t.code === bCode).slice().sort((x,y)=> ms(x)-ms(y) || (x.id-y.id));
  const B = B0.slice();
  const w = Math.max(0, Number(winMs || 0));

  const ev = [];
  let usedB = 0;

  for (let i=0; i<A.length; i++){
    const ta = A[i];
    const ma = ms(ta);

    let bestIdx = -1;
    let bestDiff = Infinity;

    for (let k=0; k<B.length; k++){
      const mb = ms(B[k]);
      const diff = Math.abs(mb - ma);
      if (diff <= w && diff < bestDiff){
        bestDiff = diff;
        bestIdx = k;
      }
    }

    if (bestIdx >= 0){
      const tb = B.splice(bestIdx, 1)[0];
      usedB += 1;
      ev.push({
        ts: Math.floor(Math.min(ma, ms(tb))/1000),
        ts_ms: Math.min(ma, ms(tb)),
        a: ta,
        b: tb,
        cf: cashflow(ta) + cashflow(tb),
        matchMode: "ms",
        matchDiffMs: bestDiff,
      });
    }
  }

  return {
    events: ev,
    diag: {
      mode: "ms",
      effectiveWindowMs: w,
      aCount: A.length,
      bCount: B0.length,
      matched: ev.length,
      unmatchedA: A.length - ev.length,
      unmatchedB: B0.length - usedB,
    }
  };
}

export function buildPairEvents(trades, aCode, bCode, winMs){
  const A = (trades || []).filter(t => t.code === aCode);
  const B = (trades || []).filter(t => t.code === bCode);
  const wantMs = A.some(hasMs) || B.some(hasMs);

  if (!wantMs){
    const eff = Math.max(Number(winMs || 0), 1000);
    return pairBySecond(trades, aCode, bCode, eff);
  }
  return pairByMs(trades, aCode, bCode, winMs);
}

function legPnlFromEntryExit(entrySide, entryPrice, exitPrice, qty){
  const s = sign(entrySide);
  if (!s) return 0;
  // BUY => (exit-entry)*qty ; SELL => (entry-exit)*qty
  return (exitPrice - entryPrice) * qty * s;
}

function notional(entryPrice, qty){
  return Math.abs(Number(entryPrice || 0) * Number(qty || 0));
}

/**
 * Operation = cluster of matched pairs. New op starts if time gap between consecutive matched pairs > gapSec.
 * Entry/Exit are taken from first/last matched pair in cluster.
 */
export function buildPairOperationsByGap(pairEvents, { gapSec = 2 } = {}){
  const ev = (pairEvents || []).slice().sort((x,y)=> x.ts_ms - y.ts_ms);
  const gapMs = Math.max(0, Number(gapSec || 0)) * 1000;

  const ops = [];
  let cur = null;

  function finalize(){
    if (!cur || !cur.events.length) return;
    const first = cur.events[0];
    const last = cur.events[cur.events.length - 1];

    const entryA = { side: first.a.side, price: Number(first.a.price), qty: cur.qtyA };
    const entryB = { side: first.b.side, price: Number(first.b.price), qty: cur.qtyB };
    const exitA = { price: Number(last.a.price) };
    const exitB = { price: Number(last.b.price) };

    const pnlA = legPnlFromEntryExit(entryA.side, entryA.price, exitA.price, entryA.qty);
    const pnlB = legPnlFromEntryExit(entryB.side, entryB.price, exitB.price, entryB.qty);
    const pnl = pnlA + pnlB;

    const used = notional(entryA.price, entryA.qty) + notional(entryB.price, entryB.qty);
    const roi = used ? (pnl / used) * 100 : 0;

    ops.push({
      entry_ts: first.ts,
      exit_ts: last.ts,
      entry_ts_ms: first.ts_ms,
      exit_ts_ms: last.ts_ms,
      entryA,
      entryB,
      exitA,
      exitB,
      qtyA: cur.qtyA,
      qtyB: cur.qtyB,
      pnlA,
      pnlB,
      pnl,
      used,
      roi,
      count: cur.events.length,
      events: cur.events,
    });
  }

  for (const e of ev){
    if (!cur){
      cur = { events: [e], last_ms: e.ts_ms, qtyA: Number(e.a.qty||0), qtyB: Number(e.b.qty||0) };
      continue;
    }
    const gap = e.ts_ms - cur.last_ms;
    if (gapMs > 0 && gap > gapMs){
      finalize();
      cur = { events: [e], last_ms: e.ts_ms, qtyA: Number(e.a.qty||0), qtyB: Number(e.b.qty||0) };
    } else {
      cur.events.push(e);
      cur.last_ms = e.ts_ms;
      cur.qtyA += Number(e.a.qty||0);
      cur.qtyB += Number(e.b.qty||0);
    }
  }
  finalize();

  return ops;
}

export function pairMarkersForLeg(ops, legKey, pnlKey){
  // legKey: "A" or "B"
  const markers = [];
  for (const op of (ops || [])){
    const entryTime = Math.floor(op.entry_ts / 60) * 60;
    const exitTime = Math.floor(op.exit_ts / 60) * 60;

    // Entry marker
    markers.push({
      time: entryTime,
      position: "belowBar",
      shape: "arrowUp",
      color: "#60a5fa",
      text: `ENTRY (${legKey})\nqty=${legKey==="A"?op.qtyA:op.qtyB}`,
    });

    // Exit marker colored by total pnl
    const pnl = Number(op[pnlKey] ?? op.pnl ?? 0);
    const color = pnl > 0 ? "#22c55e" : pnl < 0 ? "#ef4444" : "#eab308";
    const signTxt = pnl > 0 ? "+" : "";
    markers.push({
      time: exitTime,
      position: "aboveBar",
      shape: "arrowDown",
      color,
      text: `EXIT (${legKey})\nPnL ${signTxt}${Number(op.pnl).toFixed(2)}\nROI ${op.roi.toFixed(3)}%`,
    });
  }
  return markers;
}

export function summarizeOps(ops){
  const arr = (ops || []).map(o => Number(o.pnl || 0));
  const total = arr.reduce((a,b)=>a+b,0);
  const wins = arr.filter(x=>x>0).length;
  const losses = arr.filter(x=>x<0).length;
  const flat = arr.filter(x=>x===0).length;
  const avg = arr.length ? total / arr.length : 0;
  const roiAvg = (ops||[]).length ? (ops||[]).reduce((a,o)=>a+Number(o.roi||0),0)/(ops||[]).length : 0;
  return { count: arr.length, total, avg, wins, losses, flat, roiAvg };
}
