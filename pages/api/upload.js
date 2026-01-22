import fs from "fs";
import path from "path";
import formidable from "formidable";
import * as cheerio from "cheerio";

export const config = { api: { bodyParser: false } };

function asNumber(x) {
  if (x == null) return null;
  const s = String(x).replace(/\s+/g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function norm(x) {
  return String(x || "").trim();
}

function sideFromToken(tok) {
  const s0 = String(tok || "").trim();
  const s = s0.toLowerCase();
  if (!s) return "UNK";

  const compact = s.replace(/\s+/g, "");
  if (compact === "b" || compact === "buy" || compact === "п" || compact === "пок" || compact === "покупка") return "BUY";
  if (compact === "s" || compact === "sell" || compact === "пр" || compact === "прод" || compact === "продажа") return "SELL";

  if (s.includes("покуп") || s.includes("buy") || s.includes("лонг") || s.includes("long")) return "BUY";
  if (s.includes("прод") || s.includes("sell") || s.includes("шорт") || s.includes("short")) return "SELL";

  if (s.includes("откр") && (s.includes("лонг") || s.includes("длин"))) return "BUY";
  if (s.includes("закр") && (s.includes("лонг") || s.includes("длин"))) return "SELL";
  if (s.includes("откр") && (s.includes("шорт") || s.includes("корот"))) return "SELL";
  if (s.includes("закр") && (s.includes("шорт") || s.includes("корот"))) return "BUY";

  return "UNK";
}

function parseDateTimeAny(dateStr, timeStr) {
  // Accept:
  // - dd.mm.yyyy + HH:MM:SS(.ms)
  // - yyyy-mm-dd + HH:MM:SS(.ms)
  // - ISO already
  const d = String(dateStr || "").trim();
  const t = String(timeStr || "").trim();

  // ISO already
  if (d.includes("T") && (d.endsWith("Z") || d.includes("+03") || d.includes("+00"))) {
    const ms = new Date(d).getTime();
    if (!Number.isNaN(ms)) return { iso: d, ts_ms: ms, ts: Math.floor(ms / 1000) };
  }

  // dd.mm.yyyy
  let m = d.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  let msPart = null;
  let tm = t.match(/(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (m && tm) {
    msPart = tm[4] ? tm[4].padEnd(3, "0") : null;
    const iso = `${m[3]}-${m[2]}-${m[1]}T${tm[1]}:${tm[2]}:${tm[3]}${msPart ? "." + msPart : ""}+03:00`;
    const ms = new Date(iso).getTime();
    if (!Number.isNaN(ms)) return { iso, ts_ms: ms, ts: Math.floor(ms / 1000) };
  }

  // yyyy-mm-dd
  m = d.match(/(\d{4})-(\d{2})-(\d{2})/);
  tm = t.match(/(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (m && tm) {
    msPart = tm[4] ? tm[4].padEnd(3, "0") : null;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${tm[1]}:${tm[2]}:${tm[3]}${msPart ? "." + msPart : ""}+03:00`;
    const ms = new Date(iso).getTime();
    if (!Number.isNaN(ms)) return { iso, ts_ms: ms, ts: Math.floor(ms / 1000) };
  }

  // fallback: try parse full string
  const guess = (d && t) ? `${d} ${t}` : (d || t);
  const ms = new Date(guess).getTime();
  if (!Number.isNaN(ms)) return { iso: new Date(ms).toISOString(), ts_ms: ms, ts: Math.floor(ms / 1000) };

  return null;
}

function guessTable($) {
  const tables = $("table").toArray();
  let best = null;
  let bestScore = -1;

  for (const t of tables) {
    const th = $(t).find("tr").first().find("td,th").toArray().map((x) => $(x).text().trim());
    const header = th.join("|").toLowerCase();

    let score = 0;
    if (header.includes("дата")) score += 1;
    if (header.includes("время")) score += 1;
    if (header.includes("цена")) score += 2;
    if (header.includes("колич")) score += 2;
    if (header.includes("код")) score += 2;
    if (header.includes("покуп") || header.includes("прод") || header.includes("операц") || header.includes("сторон") || header.includes("направ")) score += 1;
    if (header.includes("номер") || header.includes("№") || header.includes("trade") || header.includes("deal")) score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function parseBrokerFromHtml(html) {
  const $ = cheerio.load(html, { decodeEntities: false });
  const table = guessTable($);
  if (!table) throw new Error("Не нашёл таблицу со сделками в файле.");

  const rows = $(table).find("tr").toArray();
  if (rows.length < 2) throw new Error("Таблица слишком короткая.");

  const headers = $(rows[0]).find("td,th").toArray().map((x) => $(x).text().trim());
  const h = headers.map((x) => x.toLowerCase());

  const idx = (fn) => h.findIndex(fn);

  const iDate = idx((x) => x.includes("дата") || x.includes("date"));
  const iTime = idx((x) => x.includes("время") || x.includes("time"));
  const iCode = idx((x) => x.includes("код") || x.includes("инструм") || x.includes("ticker") || x.includes("sec"));
  const iQty = idx((x) => x.includes("колич") || x.includes("qty") || x.includes("quantity"));
  const iPrice = idx((x) => x.includes("цена") || x.includes("price"));

  const iSide = idx((x) => x.includes("сторон") || x.includes("направ") || x.includes("side") || x.includes("b/s"));
  const iOp = idx((x) => x.includes("операц") || x.includes("сделк") || x.includes("вид") || x.includes("action"));
  const iDeal = idx((x) => (x.includes("номер") || x.includes("№") || x.includes("trade") || x.includes("deal")) && (x.includes("сдел") || x.includes("id") || x.includes("no") || x.includes("num") || x.includes("trade")));

  if ([iDate, iTime, iCode, iQty, iPrice].some((i) => i < 0)) {
    throw new Error("Не смог сопоставить колонки (дата/время/код/количество/цена).");
  }

  const trades = [];

  for (let r = 1; r < rows.length; r++) {
    const cells = $(rows[r]).find("td,th").toArray().map((x) => norm($(x).text()));
    if (!cells.length) continue;

    const date = cells[iDate];
    const time = cells[iTime];
    const code = cells[iCode];
    const qty = asNumber(cells[iQty]);
    const price = asNumber(cells[iPrice]);

    if (!date || !time || !code || !qty || !price) continue;

    let side = "UNK";
    if (iSide >= 0) side = sideFromToken(cells[iSide]);
    if (side === "UNK" && iOp >= 0) side = sideFromToken(cells[iOp]);

    const dt = parseDateTimeAny(date, time);
    if (!dt) continue;

    const deal_id = (iDeal >= 0) ? norm(cells[iDeal]) : null;

    trades.push({
      id: r,
      deal_id: deal_id && deal_id !== "-" ? deal_id : null,
      datetime: dt.iso,
      ts: dt.ts,
      ts_ms: dt.ts_ms,
      code,
      side,
      qty: Number(qty),
      price: Number(price),
      source: "broker",
    });
  }

  if (!trades.length) throw new Error("Сделки не извлеклись. Либо файл пустой, либо формат нестандартный.");

  const instruments = Array.from(new Set(trades.map((t) => t.code))).sort();
  return { trades, instruments };
}

function parseDelimited(text) {
  // Detect delimiter: ; or , or tab
  const lines = String(text || "").split(/\r?\n/).filter((x) => x.trim().length);
  if (lines.length < 2) return { headers: [], rows: [] };
  const sample = lines[0];
  const delims = [";", ",", "\t"];
  let best = ";", bestCount = -1;
  for (const d of delims){
    const c = sample.split(d).length;
    if (c > bestCount){ bestCount = c; best = d; }
  }
  const headers = lines[0].split(best).map(h => h.trim());
  const rows = lines.slice(1).map(l => l.split(best).map(x => x.trim()));
  return { headers, rows };
}

function parseViking(text, filename) {
  const name = String(filename || "").toLowerCase();

  // Try JSON first
  if (name.endsWith(".json")) {
    const j = JSON.parse(text);
    const arr = Array.isArray(j) ? j : (j.trades || j.orders || j.fills || []);
    if (!Array.isArray(arr)) throw new Error("Viking JSON: не нашёл массив trades/fills.");
    return normalizeVikingRows(arr.map(x => x));
  }

  const { headers, rows } = parseDelimited(text);
  if (!headers.length) throw new Error("Viking: файл пустой или не CSV.");

  // Normalize header names (remove spaces/underscores and lower)
  const h0 = headers.map(x => String(x||"").trim());
  const h = h0.map(x => x.toLowerCase().replace(/\s+/g,"").replace(/_/g,""));
  const find = (pred) => h.findIndex(pred);

  // Deal history CSV (your sample)
  const iDT = find(x => x === "date/time" || x === "datetime" || x.includes("datetime"));
  const iONO = find(x => x === "ono" || x.includes("ono") || x.includes("order") || x.includes("orderno"));
  const iPortfolio = find(x => x === "portfolio" || x.includes("portfolio") || x.includes("портф"));
  const iSec = find(x => x === "security" || x.includes("security") || x.includes("secid") || x.includes("instrument") || x.includes("symbol") || x.includes("ticker"));
  const iTarget = find(x => x.includes("targetprice") || x.includes("target") || x.includes("таргет") || x.includes("цель"));
  const iPrice = find(x => (x === "price" || x.includes("price")) && !x.includes("target"));
  const iBS = find(x => x.includes("buy/sell") || x === "buysell" || x.includes("buysell") || x.includes("side") || x.includes("стор"));
  const iQty = find(x => x.includes("quantity") || x === "qty" || x.includes("qty") || x.includes("колич"));
  const iCurpos = find(x => x.includes("curpos") || x.includes("position") || x.includes("pos"));

  const trades = [];

  for (let r=0; r<rows.length; r++){
    const row = rows[r];

    const dtRaw = iDT>=0 ? norm(row[iDT]) : null;
    const portfolio = iPortfolio>=0 ? norm(row[iPortfolio]) : "—";
    const deal_id = iONO>=0 ? norm(row[iONO]) : null;
    const code = iSec>=0 ? norm(row[iSec]) : null;
    const side = iBS>=0 ? sideFromToken(row[iBS]) : "UNK";
    const qty = iQty>=0 ? asNumber(row[iQty]) : null;
    const target_price = iTarget>=0 ? asNumber(row[iTarget]) : null;
    const price = iPrice>=0 ? asNumber(row[iPrice]) : null;
    const curpos = iCurpos>=0 ? asNumber(row[iCurpos]) : null;

    if (!dtRaw || !code || !qty || !price) continue;

    // dtRaw examples: 2026/01/21 19:06:57
    let ms = new Date(dtRaw.replace(/\//g,"-").replace(" ", "T") + "+03:00").getTime();
    if (Number.isNaN(ms)){
      ms = new Date(dtRaw).getTime();
    }
    if (Number.isNaN(ms)) continue;

    trades.push({
      id: r+1,
      deal_id: deal_id && deal_id !== "-" ? deal_id : null,
      portfolio,
      leg: null, // not explicit in this report
      code,
      side,
      qty: Number(qty),
      target_price: target_price == null ? null : Number(target_price),
      price: Number(price),
      curpos: curpos == null ? null : Number(curpos),
      datetime: new Date(ms).toISOString(),
      ts: Math.floor(ms/1000),
      ts_ms: ms,
      source: "viking",
    });
  }

  if (!trades.length) {
    throw new Error("Viking: не удалось извлечь сделки. Ожидал колонки типа Date/time, Portfolio, Security, Price, Buy/Sell, Quantity.");
  }

  const instruments = Array.from(new Set(trades.map(t=>t.code))).sort();
  const portfolios = Array.from(new Set(trades.map(t=>t.portfolio||"—"))).sort();
  return { viking_trades: trades, instruments, portfolios, headers: h0 };
}

function normalizeVikingRows(arr){
  // best-effort normalization from arbitrary JSON objects
  const trades = [];
  for (let i=0; i<arr.length; i++){
    const x = arr[i] || {};
    const portfolio = x.portfolio || x.Portfolio || x.account || x.Account || "—";
    const deal_id = x.deal_id || x.dealId || x.trade_id || x.tradeId || x.order_group || x.group || null;
    const leg = x.leg || x.Leg || x.side_leg || x.sideLeg || null;
    const code = x.code || x.secid || x.symbol || x.ticker || x.instrument || null;
    const side = sideFromToken(x.side || x.Side || x.direction || x.dir || x.action);
    const qty = asNumber(x.qty ?? x.quantity ?? x.size ?? x.Qty);
    const target_price = asNumber(x.target_price ?? x.targetPrice ?? x.target ?? x.tarprice ?? x.TargetPrice);
    const price = asNumber(x.price ?? x.fill_price ?? x.exec_price ?? x.Price);
    const dtRaw = x.datetime || x.timestamp || x.time || x.Time || x.local_time || x.localTime;
    let dt = null;
    if (dtRaw != null){
      const n = Number(dtRaw);
      if (Number.isFinite(n) && String(dtRaw).length >= 11){
        const ms = n;
        dt = { iso: new Date(ms).toISOString(), ts_ms: ms, ts: Math.floor(ms/1000) };
      } else {
        const ms = new Date(String(dtRaw)).getTime();
        if (!Number.isNaN(ms)) dt = { iso: new Date(ms).toISOString(), ts_ms: ms, ts: Math.floor(ms/1000) };
      }
    }
    if (!code || !qty || !price || !dt) continue;
    trades.push({
      id: i+1,
      deal_id: deal_id ? String(deal_id) : null,
      portfolio,
      leg,
      code: String(code),
      side,
      qty: Number(qty),
      target_price: target_price == null ? null : Number(target_price),
      price: Number(price),
      datetime: dt.iso,
      ts: dt.ts,
      ts_ms: dt.ts_ms,
      source: "viking",
    });
  }
  if (!trades.length) throw new Error("Viking JSON: не удалось нормализовать сделки.");
  const instruments = Array.from(new Set(trades.map(t=>t.code))).sort();
  const portfolios = Array.from(new Set(trades.map(t=>t.portfolio||"—"))).sort();
  return { viking_trades: trades, instruments, portfolios };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");

  const form = formidable({ multiples: false, maxFileSize: 30 * 1024 * 1024 });

  form.parse(req, async (err, fields, files) => {
    try {
      if (err) throw err;

      const source = String(fields.source || req.query.source || "broker").toLowerCase();
      const raw = files.file;
      const f = Array.isArray(raw) ? raw[0] : raw;

      if (!f) return res.status(400).send("Файл не получен (поле file пустое).");

      const filePath = f.filepath || f.path;
      if (!filePath) return res.status(400).send("Файл пришёл, но путь к нему не определён (нет filepath/path).");

      const buf = fs.readFileSync(filePath);
      const filename = f.originalFilename || f.name || path.basename(filePath);

      if (source === "viking") {
        const text = buf.toString("utf-8");
        const parsed = parseViking(text, filename);
        return res.status(200).json(parsed);
      }

      // broker (HTML/XLS-as-HTML)
      const html = buf.toString("utf-8");
      const parsed = parseBrokerFromHtml(html);
      return res.status(200).json(parsed);
    } catch (e) {
      res.status(400).send(String(e.message || e));
    }
  });
}
