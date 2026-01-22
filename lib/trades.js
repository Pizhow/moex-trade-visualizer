export function computeEntryExitMarkers(trades, { instrument }) {
  const t = (trades || [])
    .filter((x) => x.code === instrument)
    .slice()
    .sort((a, b) => (a.ts - b.ts) || (a.id - b.id));

  let pos = 0;
  const markers = [];

  for (const x of t) {
    const signedQty = x.side === "BUY" ? x.qty : x.side === "SELL" ? -x.qty : 0;
    const prev = pos;
    pos += signedQty;

    const time = Math.floor(x.ts / 60) * 60;

    const isEntry = prev === 0 && pos !== 0;
    const isExit = prev !== 0 && pos === 0;

    if (isEntry) {
      markers.push({
        time,
        position: signedQty > 0 ? "belowBar" : "aboveBar",
        color: signedQty > 0 ? "#22c55e" : "#ef4444",
        shape: signedQty > 0 ? "arrowUp" : "arrowDown",
        text: `ENTRY ${x.side} ${x.qty} @ ${x.price}`,
      });
    } else if (isExit) {
      markers.push({
        time,
        position: signedQty > 0 ? "belowBar" : "aboveBar",
        color: "#eab308",
        shape: "circle",
        text: `EXIT ${x.side} ${x.qty} @ ${x.price}`,
      });
    } else {
      markers.push({
        time,
        position: signedQty > 0 ? "belowBar" : "aboveBar",
        color: signedQty > 0 ? "#16a34a" : "#dc2626",
        shape: signedQty > 0 ? "arrowUp" : "arrowDown",
        text: `${x.side} ${x.qty} @ ${x.price}`,
      });
    }
  }
  return markers;
}

export function inferDateRange(trades) {
  if (!trades || !trades.length) return null;

  const minTs = Math.min(...trades.map((t) => t.ts));
  const maxTs = Math.max(...trades.map((t) => t.ts));

  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const toYMD = (ts) => fmt.format(new Date(ts * 1000));
  return { from: toYMD(minTs), till: toYMD(maxTs) };
}
