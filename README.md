# MOEX Trade Visualizer (v0.1.8) — Dual charts + operations table

Что изменилось:
- Выбираешь **пару** (нога A и нога B)
- Строятся **2 графика**: свечи по A и по B
- На каждом графике отображаются **ENTRY/EXIT**, взятые из отчёта
- Ниже таблица операций со статистикой:
  - PnL = (exitA-entryA)*qtyA*sign(sideA_entry) + (exitB-entryB)*qtyB*sign(sideB_entry)
  - ROI% = PnL / (|entryA|*qtyA + |entryB|*qtyB) * 100
- Операция = кластер matched-пар, разделение по паузе > gapSec

Запуск:
```bash
npm i
npm run dev
```


## Секундные таймфреймы
- Добавлены 1s/5s/10s/30s.
- Для них мы грузим сделки (trades) из MOEX ISS и агрегируем в OHLC.
- Ограничение: диапазон дат для секундных ТФ ≤ 2 дней.


## Viking отчёт
- Загружается как CSV/JSON.
- Поля (лучше иметь): portfolio, deal_id, leg, code, side, qty, target_price, price, datetime.
- Проскальзывание: (price-target_price)*sign(side).
- Сравнение с брокером делается по deal_id, если он есть в обоих отчётах.


## Viking Deal History CSV (поддержано)
Ожидаемые колонки: Date/time, oNo, Portfolio, Security, Target price, Price, Buy/Sell, Quantity, Curpos.
Curpos трактуется как позиция по паре.
Операции определяются по portfolio + gapSec.


## Интерфейс (RU)
В таблице «Ноги» каждая нога показывается отдельным блоком: направление, объём, вход/выход, target, PnL ноги и проскальзывание.
