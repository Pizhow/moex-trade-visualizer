const MONTH_LETTER = {
  1: "F", 2: "G", 3: "H", 4: "J", 5: "K", 6: "M",
  7: "N", 8: "Q", 9: "U", 10: "V", 11: "X", 12: "Z",
};

const ROOT_OVERRIDES = {
  // broker root -> moex futures root
  MIX: "MX",
  IMOEX: "MX",
};

function shiftYmd(ymd, yearShift) {
  if (!yearShift) return ymd;
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const y = Number(m[1]) + Number(yearShift);
  return `${String(y).padStart(4, "0")}-${m[2]}-${m[3]}`;
}

function brokerCodeToMoexSecid(code) {
  // Pattern: PREFIX-<month>.<yy> e.g. NG-1.26, MIX-3.26
  const m = String(code).trim().match(/^([A-ZА-Я0-9]+)-(\d{1,2})\.(\d{2})$/i);
  if (!m) return null;

  const rawRoot = m[1].toUpperCase();
  const monthNum = Number(m[2]);
  const yy = Number(m[3]);

  const letter = MONTH_LETTER[monthNum];
  if (!letter) return null;

  const root = ROOT_OVERRIDES[rawRoot] || rawRoot;
  const yearDigit = String(yy % 10); // MOEX futures usually use 1 digit for year

  return `${root}${letter}${yearDigit}`;
}

function pickBestSecurity(securities) {
  const cols = securities?.columns || [];
  const rows = securities?.data || [];
  const idx = (name) => cols.indexOf(name);

  const iSecid = idx("secid");
  const iBoard = idx("primary_boardid");
  const iEngine = idx("engine");
  const iMarket = idx("market");

  const scored = rows
    .map((r) => {
      const secid = r[iSecid];
      const board = r[iBoard];
      const engine = r[iEngine];
      const market = r[iMarket];

      let score = 0;
      if (engine === "futures") score += 3;
      if (market === "forts") score += 3;
      if (String(board || "").toUpperCase() === "RFUD") score += 5;
      if (String(board || "").toUpperCase().startsWith("RFU")) score += 3;
      if (secid) score += 1;
      return { secid, board, engine, market, score };
    })
    .filter((x) => x.secid);

  scored.sort((a, b) => b.score - a.score);
  return scored[0] || null;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`MOEX ISS error ${res.status} for ${url}`);
  return await res.json();
}

function clamp(n, a, b){ return Math.max(a, Math.min(b, n)); }

function parseDate(s){
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const dt = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function aggregateTradesToSeconds(trades, sec){
  const out = new Map();
  for (const t of trades){
    const ts = t.ts;
    const price = Number(t.price);
    if (!Number.isFinite(ts) || !Number.isFinite(price)) continue;
    const bucket = Math.floor(ts / sec) * sec;
    const cur = out.get(bucket);
    if (!cur){
      out.set(bucket, { time: bucket, open: price, high: price, low: price, close: price });
    } else {
      cur.high = Math.max(cur.high, price);
      cur.low = Math.min(cur.low, price);
      cur.close = price;
    }
  }
  return Array.from(out.values()).sort((a,b)=>a.time-b.time);
}

async function loadTradesAggregated({ secid, from, till, secInterval, maxRows = 150000 }){
  // MOEX ISS paging via start. Try limit=5000.
  let start = 0;
  const limit = 5000;
  const all = [];
  let columns = null;

  while (true){
    const url = new URL(`https://iss.moex.com/iss/engines/futures/markets/forts/boards/RFUD/securities/${encodeURIComponent(secid)}/trades.json`);
    url.searchParams.set("from", from);
    url.searchParams.set("till", till);
    url.searchParams.set("iss.meta", "off");
    url.searchParams.set("iss.only", "trades");
    url.searchParams.set("start", String(start));
    url.searchParams.set("limit", String(limit));

    const j = await fetchJson(url.toString());
    const block = j.trades;
    if (!block) break;

    if (!columns) columns = block.columns || [];
    const data = block.data || [];
    if (!data.length) break;

    const idx = (name) => columns.indexOf(name);
    const iTime = idx("TRADETIME");  // HH:MM:SS
    const iPrice = idx("PRICE");
    const iDate = idx("TRADEDATE");  // YYYY-MM-DD may exist

    const baseDate = from;

    for (const row of data){
      const timeStr = iTime >= 0 ? row[iTime] : null;
      const price = iPrice >= 0 ? row[iPrice] : null;
      const dateStr = iDate >= 0 ? (row[iDate] || baseDate) : baseDate;
      if (!timeStr || !dateStr) continue;
      const iso = `${dateStr}T${timeStr}+03:00`;
      const ts = Math.floor(new Date(iso).getTime()/1000);
      all.push({ ts, price });
      if (all.length >= maxRows) break;
    }

    if (all.length >= maxRows) break;
    start += data.length;
    if (data.length < limit) break;
  }

  return { series: aggregateTradesToSeconds(all, secInterval), pulled: all.length };
}

export default async function handler(req, res) {
  try {
    const requestedCode = String(req.query.code || "").trim();
    const from0 = String(req.query.from || "").trim();
    const till0 = String(req.query.till || "").trim();
    const intervalRaw = String(req.query.interval || "10").trim();
    const yearShift = Number(req.query.yearShift || 0);

    if (!requestedCode || !from0 || !till0) return res.status(400).send("Missing code/from/till");

    const fromDt = parseDate(from0);
    const tillDt = parseDate(till0);
    if (!fromDt || !tillDt) return res.status(400).send("Bad from/till (expected YYYY-MM-DD)");

    const isSeconds = intervalRaw.endsWith("s");
    const secInterval = isSeconds ? clamp(Number(intervalRaw.slice(0,-1) || 1), 1, 60) : null;
    const intervalMin = !isSeconds ? clamp(Number(intervalRaw || 10), 1, 1440) : null;

    // hard limit for second TF
    if (isSeconds) {
      const days = Math.round((tillDt.getTime() - fromDt.getTime()) / (24*3600*1000));
      if (days > 2) {
        return res.status(400).send("Для секундных таймфреймов диапазон должен быть ≤ 2 дней (слишком много данных).");
      }
    }

    const tries = [];

    const candleEndpoints = (secid, from, till) => ([
      `https://iss.moex.com/iss/engines/futures/markets/forts/boards/RFUD/securities/${encodeURIComponent(secid)}/candles.json?iss.meta=off&from=${from}&till=${till}&interval=${intervalMin}`,
      `https://iss.moex.com/iss/engines/futures/markets/forts/boards/rfud/securities/${encodeURIComponent(secid)}/candles.json?iss.meta=off&from=${from}&till=${till}&interval=${intervalMin}`,
      `https://iss.moex.com/iss/engines/futures/markets/forts/securities/${encodeURIComponent(secid)}/candles.json?iss.meta=off&from=${from}&till=${till}&interval=${intervalMin}`,
    ]);

    async function tryCandlesFor(mode, secid, from, till) {
      if (isSeconds) {
        const { series, pulled } = await loadTradesAggregated({ secid, from, till, secInterval });
        tries.push({ mode: `${mode}:trades->${secInterval}s`, secid, from, till, count: series.length, pulled });
        return { candles: series };
      }

      for (const endpoint of candleEndpoints(secid, from, till)) {
        const json = await fetchJson(endpoint);
        const cols = json.candles?.columns || [];
        const rows = json.candles?.data || [];
        if (!cols.length || !rows.length) {
          tries.push({ mode, secid, from, till, endpoint, count: 0 });
          continue;
        }
        const idx = (name) => cols.indexOf(name);
        const iOpen = idx("open");
        const iHigh = idx("high");
        const iLow = idx("low");
        const iClose = idx("close");
        const iBegin = idx("begin");

        const candles = rows
          .filter((r) => r[iBegin])
          .map((r) => {
            const begin = new Date(r[iBegin]);
            return {
              time: Math.floor(begin.getTime() / 1000),
              open: Number(r[iOpen]),
              high: Number(r[iHigh]),
              low: Number(r[iLow]),
              close: Number(r[iClose]),
            };
          });

        tries.push({ mode, secid, from, till, endpoint, count: candles.length });
        if (candles.length) return { candles };
      }
      return { candles: [] };
    }

    async function attempt(mode, secid) {
      let out = await tryCandlesFor(mode, secid, from0, till0);
      if (out.candles.length) return out;

      if (yearShift) {
        const fromS = shiftYmd(from0, yearShift);
        const tillS = shiftYmd(till0, yearShift);
        out = await tryCandlesFor(mode + "+shift", secid, fromS, tillS);
      }
      return out;
    }

    let secid = requestedCode;
    let resolvedFrom = null;
    let mappedFrom = null;
    let mappedSecid = null;

    // 1) as-is
    let out = await attempt("as-is", secid);
    if (out.candles.length) {
      return res.status(200).json({ candles: out.candles, diag: { requestedCode, secid, resolvedFrom, mappedFrom, mappedSecid, tries } });
    }

    // 2) ISS search
    const searchUrl =
      `https://iss.moex.com/iss/securities.json?iss.meta=off&iss.json=extended&q=${encodeURIComponent(requestedCode)}` +
      `&securities.columns=secid,shortname,name,engine,market,primary_boardid,type,group`;
    const search = await fetchJson(searchUrl);
    const best = pickBestSecurity(search.securities);

    if (best?.secid) {
      resolvedFrom = requestedCode;
      secid = best.secid;
      out = await attempt("iss-search", secid);
      if (out.candles.length) {
        return res.status(200).json({ candles: out.candles, diag: { requestedCode, secid, resolvedFrom, mappedFrom, mappedSecid, best, tries } });
      }
    }

    // 3) broker code mapping
    const mapped = brokerCodeToMoexSecid(requestedCode);
    if (mapped) {
      mappedFrom = requestedCode;
      mappedSecid = mapped;
      secid = mapped;
      out = await attempt("broker-map", secid);
      return res.status(200).json({ candles: out.candles, diag: { requestedCode, secid, resolvedFrom, mappedFrom, mappedSecid, tries } });
    }

    return res.status(200).json({ candles: [], diag: { requestedCode, secid: requestedCode, resolvedFrom, mappedFrom, mappedSecid, tries } });
  } catch (e) {
    res.status(400).send(String(e.message || e));
  }
}
