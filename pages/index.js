import { useEffect, useMemo, useState } from "react";
import TradeChart from "../components/TradeChart";
import { inferDateRange } from "../lib/trades";
import { summarizeOps, buildPairEvents, buildPairOperationsByGap } from "../lib/pair";
import { vikingPortfolioStats, buildVikingOperations, vikingOpsSummary, pointsForLeg } from "../lib/viking";
import { brokerPortfolioStats, compareByDealId } from "../lib/compare";

function fmt(n, d=2){ const x = Number(n||0); return Number.isFinite(x) ? x.toFixed(d) : "0"; }
function iso(ts){ return new Date(ts*1000).toISOString().replace("T"," ").replace(".000Z","Z"); }

export default function Home() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [brokerFile, setBrokerFile] = useState(null);
  const [brokerTrades, setBrokerTrades] = useState([]);

  const [vikingFile, setVikingFile] = useState(null);
  const [vikingTrades, setVikingTrades] = useState([]);
  const [vikingPortfolios, setVikingPortfolios] = useState([]);
  const [portfolio, setPortfolio] = useState("");

  const [legA, setLegA] = useState("");
  const [legB, setLegB] = useState("");

  const [gapSec, setGapSec] = useState(1);

  // candles controls
  const [interval, setInterval] = useState("1");
  const [from, setFrom] = useState("");
  const [till, setTill] = useState("");
  const [yearShift, setYearShift] = useState(-1);
  const [useYearShift, setUseYearShift] = useState(true);

  const [candlesA, setCandlesA] = useState([]);
  const [candlesB, setCandlesB] = useState([]);
  const [diagCandlesA, setDiagCandlesA] = useState(null);
  const [diagCandlesB, setDiagCandlesB] = useState(null);

  const allTrades = useMemo(() => [...brokerTrades, ...vikingTrades], [brokerTrades, vikingTrades]);

  const instruments = useMemo(() => {
    const s = new Set(allTrades.map((t) => t.code).filter(Boolean));
    return Array.from(s).sort();
  }, [allTrades]);

  const inferred = useMemo(() => inferDateRange(allTrades), [allTrades]);

  useEffect(() => {
    if (inferred?.from && inferred?.till) {
      setFrom(inferred.from);
      setTill(inferred.till);
    }
  }, [inferred?.from, inferred?.till]);

  useEffect(() => {
    if (!instruments.length) return;
    if (!legA) setLegA(instruments[0]);
    if (!legB) setLegB(instruments[1] || instruments[0]);
  }, [instruments]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!portfolio && vikingPortfolios.length) setPortfolio(vikingPortfolios[0]);
  }, [vikingPortfolios, portfolio]);

  // Viking ops and points
  const vOps = useMemo(
    () => buildVikingOperations(vikingTrades, { portfolio: portfolio || null, gapSec }),
    [vikingTrades, portfolio, gapSec]
  );
  const vSum = useMemo(() => vikingOpsSummary(vOps), [vOps]);

  const ptsA = useMemo(() => pointsForLeg(vOps, legA), [vOps, legA]);
  const ptsB = useMemo(() => pointsForLeg(vOps, legB), [vOps, legB]);

  const vStats = useMemo(() => vikingPortfolioStats(vikingTrades), [vikingTrades]);

  // Broker stats
  const bStats = useMemo(() => brokerPortfolioStats(brokerTrades), [brokerTrades]);

  // Deal matching Viking ↔ Broker by deal_id/oNo
  const compare = useMemo(() => compareByDealId(vikingTrades, brokerTrades), [vikingTrades, brokerTrades]);

  // Optional broker pair ops (legacy), not used for markers now
  const brokerPairBuild = useMemo(() => {
    if (!legA || !legB) return { events: [], diag: null };
    return buildPairEvents(brokerTrades, legA, legB, 3000);
  }, [brokerTrades, legA, legB]);
  const brokerOps = useMemo(() => buildPairOperationsByGap(brokerPairBuild.events || [], { gapSec }), [brokerPairBuild.events, gapSec]);
  const brokerSummary = useMemo(() => summarizeOps(brokerOps), [brokerOps]);

  async function uploadBroker() {
    setError("");
    if (!brokerFile) return;
    setLoading(true);
    try {
      const form = new FormData();
      form.append("file", brokerFile);
      form.append("source", "broker");
      const res = await fetch("/api/upload", { method: "POST", body: form });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      setBrokerTrades(json.trades || []);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }

  async function uploadViking() {
    setError("");
    if (!vikingFile) return;
    setLoading(true);
    try {
      const form = new FormData();
      form.append("file", vikingFile);
      form.append("source", "viking");
      const res = await fetch("/api/upload", { method: "POST", body: form });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      setVikingTrades(json.viking_trades || []);
      setVikingPortfolios(json.portfolios || []);
      if (json.portfolios?.length) setPortfolio(json.portfolios[0]);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }

  async function fetchCandles(code) {
    const url = new URL(window.location.origin + "/api/candles");
    url.searchParams.set("code", code);
    url.searchParams.set("from", from);
    url.searchParams.set("till", till);
    url.searchParams.set("interval", String(interval));
    if (useYearShift) url.searchParams.set("yearShift", String(yearShift));
    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(await res.text());
    return await res.json();
  }

  async function loadCandles() {
    setError("");
    setDiagCandlesA(null);
    setDiagCandlesB(null);
    if (!legA || !legB || !from || !till) return;
    setLoading(true);
    try {
      const [ja, jb] = await Promise.all([fetchCandles(legA), fetchCandles(legB)]);
      setCandlesA(ja.candles || []);
      setCandlesB(jb.candles || []);
      setDiagCandlesA(ja.diag || null);
      setDiagCandlesB(jb.diag || null);

      if (!ja.candles?.length || !jb.candles?.length) {
        setError("MOEX вернул 0 свечей по одной из ног. Проверь диапазон/инструменты (см. диагностику ниже).");
      }
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="container">
      <h1 style={{ margin: "6px 0 10px" }}>Viking + Брокер → 2 графика, PnL по ногам/паре и сверка сделок</h1>
      <div className="small">
        Маркеры рисуются по <b>фактическим ценам сделок</b> (точки на графике), а не “в свечку”. PnL пары = PnL ноги A + PnL ноги B (через cashflow: ΣSELL−ΣBUY).
        Доля проскальзывания = (Σ slippage_money) / PnL.
      </div>

      {error ? (
        <div className="card" style={{ borderColor: "#7f1d1d", marginTop: 12 }}>
          <div style={{ color: "#fecaca", fontWeight: 700, marginBottom: 6 }}>Ошибка</div>
          <div className="mono" style={{ whiteSpace: "pre-wrap" }}>{error}</div>
        </div>
      ) : null}

      <div className="row" style={{ marginTop: 14 }}>
        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 10 }}>1) Импорт</div>

          <label>Отчёт Viking (Deal History CSV)</label>
          <input type="file" accept=".csv,.txt,.json" onChange={(e) => setVikingFile(e.target.files?.[0] || null)} />
          <div style={{ height: 10 }} />
          <button onClick={uploadViking} disabled={!vikingFile || loading}>
            {loading ? "Работаю..." : "Загрузить Viking"}
          </button>

          <div style={{ height: 14 }} />

          <label>Отчёт брокера (xls/html, опционально но нужен для сверки)</label>
          <input type="file" accept=".xls,.html,.htm" onChange={(e) => setBrokerFile(e.target.files?.[0] || null)} />
          <div style={{ height: 10 }} />
          <button onClick={uploadBroker} disabled={!brokerFile || loading}>
            {loading ? "Работаю..." : "Загрузить брокера"}
          </button>

          <hr />

          <div style={{ fontWeight: 900, marginBottom: 10 }}>2) Портфель и пара</div>

          <label>Портфель (Viking)</label>
          <select value={portfolio} onChange={(e) => setPortfolio(e.target.value)} disabled={!vikingPortfolios.length}>
            <option value="" disabled>Выбери портфель</option>
            {vikingPortfolios.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>

          <div style={{ height: 10 }} />
          <label>Нога A (график)</label>
          <select value={legA} onChange={(e) => setLegA(e.target.value)} disabled={!instruments.length}>
            <option value="" disabled>Выбери ногу A</option>
            {instruments.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>

          <div style={{ height: 10 }} />
          <label>Нога B (график)</label>
          <select value={legB} onChange={(e) => setLegB(e.target.value)} disabled={!instruments.length}>
            <option value="" disabled>Выбери ногу B</option>
            {instruments.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>

          <div style={{ height: 10 }} />
          <label>Разрыв операции (сек) (fallback, если Curpos пуст)</label>
          <input type="number" min="0" max="600" value={gapSec} onChange={(e) => setGapSec(Number(e.target.value || 0))} />

          <hr />

          <div style={{ fontWeight: 900, marginBottom: 10 }}>3) Свечи</div>
          <div className="flex">
            <div>
              <label>Интервал</label>
              <select value={interval} onChange={(e) => setInterval(e.target.value)}>
                <option value="1s">1 сек</option>
                <option value="5s">5 сек</option>
                <option value="10s">10 сек</option>
                <option value="30s">30 сек</option>
                <option value="1">1 мин</option>
                <option value="10">10 мин</option>
                <option value="60">1 час</option>
                <option value="24">1 день</option>
              </select>
            </div>
            <div>
              <label>From</label>
              <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
          </div>

          <div style={{ height: 10 }} />
          <div className="flex">
            <div>
              <label>Till</label>
              <input value={till} onChange={(e) => setTill(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
            <div>
              <label>Подсказка</label>
              <div className="small mono" style={{ padding: "10px 12px", border: "1px solid #263244", borderRadius: 10, background: "#0f1621" }}>
                {inferred ? `${inferred.from} → ${inferred.till}` : "—"}
              </div>
            </div>
          </div>

          <div style={{ height: 10 }} />
          <div className="checkboxRow">
            <input id="ys" type="checkbox" checked={useYearShift} onChange={(e) => setUseYearShift(e.target.checked)} />
            <label htmlFor="ys" style={{ margin: 0, cursor: "pointer" }}>Сдвиг года</label>
            <select value={yearShift} onChange={(e) => setYearShift(Number(e.target.value))} style={{ width: 120 }}>
              <option value={-2}>-2</option>
              <option value={-1}>-1</option>
              <option value={0}>0</option>
              <option value={1}>+1</option>
            </select>
          </div>

          <div style={{ height: 10 }} />
          <button onClick={loadCandles} disabled={!legA || !legB || !from || !till || loading}>
            {loading ? "Тяну свечи..." : "Подгрузить свечи MOEX"}
          </button>

          <hr />

          <div style={{ fontWeight: 900, marginBottom: 8 }}>Сводка</div>
          <div className="small">Сделок Viking: <span className="mono">{vikingTrades.length}</span></div>
          <div className="small">Операций Viking: <span className="mono">{vSum.count}</span></div>
          <div className="small">PnL всего (Viking, cashflow): <span className="mono">{fmt(vSum.total)}</span></div>
          <div className="small">Средний ROI (Viking): <span className="mono">{fmt(vSum.roiAvg, 4)}%</span></div>
          <div className="small">Проскальзывание Σ (Viking, money): <span className="mono">{fmt(vSum.slipMoney)}</span></div>
          <div className="small">Сделок брокера: <span className="mono">{brokerTrades.length}</span></div>
          <div className="small">Операций брокера (пара, legacy): <span className="mono">{brokerSummary.count}</span></div>
        </div>

        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 8 }}>Нога A: {legA}</div>
          <TradeChart candles={candlesA} entryPoints={ptsA.entries} exitPoints={ptsA.exits} height={260} />
          <div style={{ height: 14 }} />
          <div style={{ fontWeight: 900, marginBottom: 8 }}>Нога B: {legB}</div>
          <TradeChart candles={candlesB} entryPoints={ptsB.entries} exitPoints={ptsB.exits} height={260} />
          <div className="smallHint" style={{ marginTop: 10 }}>
            Точки = точная цена сделки (вход/выход) по Viking. Текст в подсказке показывает цену, PnL и Target.
          </div>
        </div>
      </div>

      {(diagCandlesA || diagCandlesB) ? (
        <div className="row" style={{ marginTop: 14 }}>
          <div className="card">
            <div style={{ fontWeight: 900, marginBottom: 6 }}>Диагностика свечей (нога A)</div>
            <div className="small mono" style={{ whiteSpace: "pre-wrap" }}>
{diagCandlesA ? `code=${diagCandlesA.requestedCode}\nsecid=${diagCandlesA.secid}\nmappedSecid=${diagCandlesA.mappedSecid || "-"}\ntries:\n${(diagCandlesA.tries||[]).map(t=>`- ${t.mode} ${t.secid} ${t.from}..${t.till} candles=${t.count}${t.pulled?` pulled=${t.pulled}`:""}`).join("\n")}` : "—"}
            </div>
          </div>
          <div className="card">
            <div style={{ fontWeight: 900, marginBottom: 6 }}>Диагностика свечей (нога B)</div>
            <div className="small mono" style={{ whiteSpace: "pre-wrap" }}>
{diagCandlesB ? `code=${diagCandlesB.requestedCode}\nsecid=${diagCandlesB.secid}\nmappedSecid=${diagCandlesB.mappedSecid || "-"}\ntries:\n${(diagCandlesB.tries||[]).map(t=>`- ${t.mode} ${t.secid} ${t.from}..${t.till} candles=${t.count}${t.pulled?` pulled=${t.pulled}`:""}`).join("\n")}` : "—"}
            </div>
          </div>
        </div>
      ) : null}

      <div className="row" style={{ marginTop: 14 }}>
        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 10 }}>Viking: статистика по портфелям (проскальзывание)</div>
          <table className="table">
            <thead>
              <tr>
                <th>Портфель</th><th>Сделок</th><th>Проск. money (Σ)</th><th>Проск. money (ср.)</th><th>Хуже таргета</th><th>Лучше таргета</th>
              </tr>
            </thead>
            <tbody>
              {vStats.slice(0, 50).map((r, i) => (
                <tr key={i}>
                  <td className="mono">{r.portfolio}</td>
                  <td className="mono">{r.trades}</td>
                  <td className="mono">{fmt(r.slip_money_sum, 2)}</td>
                  <td className="mono">{fmt(r.slip_money_avg, 4)}</td>
                  <td className="mono">{r.worse}</td>
                  <td className="mono">{r.better}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="smallHint" style={{ marginTop: 8 }}>
            Проскальзывание money: (Цена факт − Цена таргет) × знак стороны (BUY=+1, SELL=−1) × Кол-во. Плюс = хуже исполнения.
          </div>
        </div>

        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 10 }}>Брокер: статистика по инструментам (для сравнения)</div>
          <table className="table">
            <thead>
              <tr>
                <th>Инструмент</th><th>Сделок</th><th>Объём</th><th>Средняя цена</th>
              </tr>
            </thead>
            <tbody>
              {bStats.slice(0, 50).map((r, i) => (
                <tr key={i}>
                  <td className="mono">{r.code}</td>
                  <td className="mono">{r.trades}</td>
                  <td className="mono">{fmt(r.qty, 0)}</td>
                  <td className="mono">{fmt(r.vwap, 6)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="smallHint" style={{ marginTop: 8 }}>
            Это агрегат “что было в отчёте брокера” по инструментам. Для точной сверки используем таблицу ниже (по номеру сделки).
          </div>
        </div>
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 10 }}>Операции Viking (PnL по ногам и по паре)</div>
          <table className="table">
            <thead>
              <tr>
                <th>Старт</th><th>Финиш</th><th>Портфель</th><th>Позиция</th><th>PnL A</th><th>PnL B</th><th>PnL пары</th><th>ROI%</th><th>Проск. money</th><th>Доля проск. от PnL</th>
              </tr>
            </thead>
            <tbody>
              {vOps.slice().reverse().slice(0, 200).map((o, i) => {
                const a = (o.legs||[]).find(l=>l.code===legA);
                const b = (o.legs||[]).find(l=>l.code===legB);
                const share = o.slippage_share_pct;
                return (
                  <tr key={i}>
                    <td className="mono">{iso(o.start_ts)}</td>
                    <td className="mono">{iso(o.end_ts)}</td>
                    <td className="mono">{o.portfolio}</td>
                    <td className="mono">{o.curposStart == null ? "-" : o.curposStart} → {o.curposEnd == null ? "-" : o.curposEnd}</td>
                    <td className="mono">{a ? fmt(a.pnl) : "—"}</td>
                    <td className="mono">{b ? fmt(b.pnl) : "—"}</td>
                    <td className="mono">{fmt(o.pnl)}</td>
                    <td className="mono">{fmt(o.roi,4)}</td>
                    <td className="mono">{fmt(o.slippage_money_sum,2)}</td>
                    <td className="mono">{Number.isFinite(share) ? fmt(share,2)+"%" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="smallHint" style={{ marginTop: 8 }}>
            PnL ноги считаем через cashflow: ΣSELL−ΣBUY (в денежных единицах отчёта). PnL пары = сумма двух ног. Доля проскальзывания = slippage_money / PnL.
          </div>
        </div>
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <div className="card">
          <div style={{ fontWeight: 900, marginBottom: 10 }}>Сверка Viking ↔ Брокер по номеру сделки (deal_id/oNo)</div>
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Инстр.</th>
                <th>Viking</th>
                <th>Брокер</th>
                <th>Δцена</th>
                <th>Δкол-во</th>
                <th>Слипп.</th>
                <th>Латентн.</th>
                <th>Ок?</th>
              </tr>
            </thead>
            <tbody>
              {compare.slice(0, 300).map((r, i) => (
                <tr key={i}>
                  <td className="mono">{r.deal_id}</td>
                  <td className="mono">{r.instrument}</td>
                  <td className="mono">
                    {r.v_side} q={fmt(r.v_qty_lots,0)} p={fmt(r.v_price,6)}{r.v_target_price!=null ? ` tgt=${fmt(r.v_target_price,6)}` : ""}
                  </td>
                  <td className="mono">{r.b_side} q={fmt(r.b_qty_lots,0)} p={fmt(r.b_price,6)}</td>
                  <td className="mono">
                    {fmt(r.dp_rub,6)} ₽
                    {r.dp_bp!=null ? ` (${fmt(r.dp_bp,2)} bp)` : ""}
                    {r.dp_ticks!=null ? ` (${fmt(r.dp_ticks,2)} ticks)` : ""}
                  </td>
                  <td className="mono">{fmt(r.dq_lots,0)} лот</td>
                  <td className="mono">
                    {r.slip_px!=null ? `${fmt(r.slip_px,6)} ₽` : "—"}
                    {r.slip_bp!=null ? ` (${fmt(r.slip_bp,2)} bp)` : ""}
                  </td>
                  <td className="mono">
                    {r.latency_first_ms!=null ? `${fmt(r.latency_first_ms,0)} ms` : "—"}
                  </td>
                  <td className="mono">{r.ok ? "✅" : "⚠️"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="smallHint" style={{ marginTop: 8 }}>
            Сверка делается по deal_id/oNo. Единицы: qty = лоты, Δцена = ₽ (и дополнительно bp/ticks), latency = ms.
            bp = (Δцена/цена)×10000. ticks считаем по минимальному шагу цены, который пытаемся оценить из брокерских цен по инструменту.
          </div>
        </div>
      </div>
    </div>
  );
}
