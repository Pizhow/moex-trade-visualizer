export async function fetchCandles({ sec, from, till, interval = 1 }) {
  const endpoints = [
    `https://iss.moex.com/iss/engines/futures/markets/forts/boards/RFUD/securities/${encodeURIComponent(sec)}/candles.json`,
    `https://iss.moex.com/iss/engines/futures/markets/forts/securities/${encodeURIComponent(sec)}/candles.json`,
  ];

  let lastErr = null;

  for (const base of endpoints) {
    const url = new URL(base);
    url.searchParams.set("iss.meta", "off");
    url.searchParams.set("from", from);
    url.searchParams.set("till", till);
    url.searchParams.set("interval", String(interval));

    try {
      const res = await fetch(url.toString());
      if (!res.ok) throw new Error(`MOEX ISS error ${res.status} for ${url.toString()}`);
      const json = await res.json();

      const cols = json.candles?.columns || [];
      const rows = json.candles?.data || [];

      if (!cols.length || !rows.length) continue;

      const idx = (name) => cols.indexOf(name);
      const iOpen = idx("open");
      const iHigh = idx("high");
      const iLow = idx("low");
      const iClose = idx("close");
      const iBegin = idx("begin");

      return rows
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
    } catch (e) {
      lastErr = e;
    }
  }

  if (lastErr) throw lastErr;
  return [];
}
