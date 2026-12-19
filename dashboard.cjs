'use strict';

const {readFileSync, writeFileSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {compareExits, amount, list} = require('./compare-exits.cjs');
const {assessRisk} = require('./risk.cjs');

const sizes = [1, 100, 1000];
const scale = 10n ** 18n;
const integer = new Intl.NumberFormat('ru-RU');
const noData = 'Недоступно';
const explorerBase = 'https://hyperevmscan.io';
const statusLabels = {
  ASSESSED: 'Оценка доступна',
  ASSESSMENT_UNAVAILABLE: 'Оценка недоступна',
  MATCH: 'Результаты RPC совпали',
  UNCONFIRMED: 'Совпадение RPC не подтверждено',
  BLOCKED: 'Чтение заблокировано',
  PROJECT_X_COMPLETE: 'Полный охват Project X',
  PARTIAL_COVERAGE: 'Частичный охват',
  SIMULATED: 'Симуляция сохранена',
  ABI_UNVERIFIED: 'ABI не подтверждён',
  SCAN_UNAVAILABLE: 'Нет доступного снимка RPC',
  QUOTES_UNAVAILABLE: 'Котировки отсутствуют в снимке',
  BLOCK_MISSING: 'Блок не зафиксирован',
  BLOCK_INVALID: 'Некорректные данные блока',
  BLOCK_UTC_STALE: 'Данные блока устарели',
  OBSERVED_UTC_STALE: 'Снимок устарел',
  VERIFICATION_NOT_MATCH: 'Нет подтверждённого совпадения RPC',
  MATCHING_ATTEMPTS_UNAVAILABLE: 'Нет двух совпавших проверок на разных RPC',
  ATTEMPTS_NOT_MATCHING: 'Проверка RPC не вошла в совпавшую группу',
  QUOTE_BLOCK_DISAGREES: 'Блок котировки не удалось подтвердить',
  COVERAGE_INCOMPLETE: 'Покрытие неполное',
  GROSS_WHYPE_UNAVAILABLE: 'Сумма до газа отсутствует',
  NET_HYPE_UNAVAILABLE: 'Сумма после газа отсутствует',
  ROUTE_PROOF_UNAVAILABLE: 'Доказательство пути отсутствует',
  QUOTE_NOT_SIMULATED: 'Симуляция отсутствует',
  NO_COMPARABLE_QUOTES: 'Нет сопоставимых котировок',
  HISTORY_UNAVAILABLE: 'История недоступна',
  HISTORICAL_ONLY: 'В выборке есть только прошлые события',
  EVENT_TIME_UNAVAILABLE: 'В выборке отсутствует дата заявки или выплаты',
  HISTORICAL_PAYMENT_UNAVAILABLE: 'Историческая сумма выплаты отсутствует'
};

function escape(value) {
  return String(value ?? '—').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function label(code) {
  return escape(Object.hasOwn(statusLabels, code) ? statusLabels[code] : code ?? noData);
}

function link(url, caption) {
  try {
    const target = new URL(url);
    if (target.origin === explorerBase && !target.username && !target.password)
      return `<a href="${escape(target.href)}" target="_blank" rel="noopener noreferrer">${escape(caption)} <span aria-hidden="true">↗</span></a>`;
  } catch {
    // Missing or malformed source.
  }
  return `<span class="muted">${escape(caption)} · источник недоступен</span>`;
}

function explorerLink(path, value, caption) {
  const pattern = path === 'block' ? /^0x[0-9a-f]+$/i : /^0x[0-9a-f]{40}$/i;
  const url = typeof value === 'string' && pattern.test(value) ?
    `${explorerBase}/${path}/${path === 'block' ? BigInt(value) : value}` : null;
  return link(url, caption);
}

function readJson(path, optional = false) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
}

function options(args) {
  const opts = {scan: join(__dirname, 'lv002.json'), asOf: '2026-12-18T18:01:00Z', maxAgeSeconds: 300};
  const flags = new Map([
    ['--scan', 'scan'], ['--as-of', 'asOf'], ['--max-age-seconds', 'maxAgeSeconds']
  ]);
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!flags.has(flag) || seen.has(flag) || !value || value.startsWith('--'))
      throw Error('Usage: node dashboard.cjs [--scan <json>] [--as-of <UTC>] [--max-age-seconds <N>]');
    seen.add(flag);
    if (flag === '--max-age-seconds' && !/^\d+$/.test(value))
      throw Error('Expected a nonnegative integer for --max-age-seconds');
    opts[flags.get(flag)] = flag === '--max-age-seconds' ? Number(value) : value;
  }
  if (seen.has('--scan')) opts.scan = resolve(opts.scan);
  return opts;
}

function hype(value) {
  if (amount(value) === null) return '—';
  const rounded = (BigInt(value) + 500000000000n) / 1000000000000n;
  if (rounded === 0n && BigInt(value) > 0n) return '<span>&lt; 0,000001</span>';
  return integer.format(rounded / 1000000n) + ',' + String(rounded % 1000000n).padStart(6, '0');
}

function exact(value) {
  return typeof value === 'string' && /^-?\d+$/.test(value) ?
    `<code>${escape(value)}</code> wei` : '—';
}

function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) ?
    `<time datetime="${escape(value)}">${escape(value.replace('T', ' ').replace('Z', '') )} UTC</time>` :
    'дата или время недоступны';
}

function reasons(values) {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length ? `<ul class="reasons">${distinct.map(value =>
    `<li>${label(value)}${Object.hasOwn(statusLabels, value) ? ` <code>${escape(value)}</code>` : ''}</li>`
  ).join('')}</ul>` : '';
}

function evidenceField(name, value) {
  return `<div><dt>${name}</dt><dd>${value}</dd></div>`;
}

function renderLeg(leg, index) {
  return `<div class="leg"><h4>Шаг ${index + 1} · ${index === 0 ? 'kmHYPE → kHYPE' : 'kHYPE → WHYPE'}</h4>
    <dl class="facts">
      ${evidenceField('Пул', explorerLink('address', leg?.pool, leg?.pool ?? 'Пул'))}
      ${evidenceField('Хеш пула', `<code>${escape(leg?.hash)}</code>`)}
      ${evidenceField('Токен на входе', explorerLink('address', leg?.from, leg?.from ?? 'Токен'))}
      ${evidenceField('Токен на выходе', explorerLink('address', leg?.to, leg?.to ?? 'Токен'))}
      ${evidenceField('Вход шага', exact(leg?.input))}
      ${evidenceField('Выход шага', exact(leg?.out))}
      ${evidenceField('Израсходовано', exact(leg?.simulation?.consumed))}
      ${evidenceField('Остаток', exact(leg?.simulation?.left))}
    </dl></div>`;
}

function renderQuote(quote, index, row, scan, comparison, assessment) {
  const attempt = comparison.scan.attempts[quote.attempt];
  const rawRow = list(scan?.attempts?.[quote.attempt]?.report?.rows).find(source =>
    amount(source?.input) !== null && BigInt(source.input) === BigInt(row.input));
  const previous = row.quotes.slice(0, index).filter(entry => entry.attempt === quote.attempt).length;
  const raw = list(rawRow?.routes)[previous];
  const assessed = assessment?.status === 'ASSESSED' ?
    assessment.routes.find(route => route.fees?.join('/') === quote.fees?.join('/')) : null;
  const fees = quote.fees?.map(fee => (fee / 10000).toLocaleString('ru-RU', {maximumFractionDigits: 4}) + ' %').join(' / ') ?? '—';
  const verified = quote.reasons.every(reason => comparison.freshSnapshot && reason === 'NET_HYPE_UNAVAILABLE') &&
    quote.routeProof;
  const legs = list(raw?.legs);
  return `<article class="route">
    <div class="route-head"><div><h3>Project X</h3><span class="muted">Комиссии пулов · ${fees}</span></div>
    <span class="pill ${verified ? 'positive' : 'warning'}">${verified ? 'Путь подтверждён' : 'Путь не подтверждён'}</span></div>
    <dl class="route-metrics">
      ${evidenceField('До газа, WHYPE', hype(quote.whype))}
      ${evidenceField('После газа, HYPE', hype(quote.netHype))}
      ${evidenceField('Газ, HYPE', assessed ? hype(assessed.gasCostWei) : '—')}
    </dl>
    <p class="source-date">Исторический снимок · ${timestamp(quote.observedUtc)}</p>
    <details><summary>Доказательства маршрута</summary>
      <dl class="facts">
        ${evidenceField('Статус', label(quote.status))}
        ${evidenceField('RPC', `<code>${comparison.freshSnapshot ? quote.attempt + 1 : escape(attempt.endpoint)}</code>`)}
        ${evidenceField('Блок', quote.block ? explorerLink('block', quote.block.number, quote.block.number) : 'Блок не зафиксирован')}
        ${evidenceField('Хеш блока', `<code>${escape(quote.block?.hash)}</code>`)}
        ${evidenceField('Время блока', timestamp(quote.block?.utc))}
        ${evidenceField('Вход', exact(row.input))}
        ${evidenceField('До газа', exact(quote.whype))}
        ${evidenceField('После газа', exact(quote.netHype))}
        ${evidenceField('Газ', exact(assessed?.gasCostWei))}
        ${evidenceField('Разница с лучшим результатом после газа', exact(assessed?.gapToBestWei))}
        ${evidenceField('Разница с расчётом контракта на этом же блоке', exact(quote.grossGapWei))}
      </dl>${reasons([...quote.reasons, quote.grossGapReason, quote.error, attempt.error,
        !quote.routeProof && 'ROUTE_PROOF_UNAVAILABLE'])}
      ${legs.map(renderLeg).join('')}
    </details>
  </article>`;
}

function referenceDate(explorer) {
  return typeof explorer.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(explorer.date) ?
    `<time datetime="${escape(explorer.date)}">${escape(explorer.date.split('-').reverse().join('.'))}</time>` : 'дата недоступна';
}

function renderVolume(size, explorer, scan, comparison, risk) {
  const input = BigInt(size) * scale;
  const matches = row => amount(row?.input) !== null && BigInt(row.input) === input;
  const row = comparison.rows.find(matches);
  const assessment = risk.rows.find(matches);
  const ref = list(explorer.EXLSTToHYPE).find(entry => entry?.kmHYPEraw === String(input));
  const date = referenceDate(explorer);
  const assessed = risk.status === 'ASSESSED' && assessment?.status === 'ASSESSED';
  const riskReasons = [...risk.reasons, ...list(assessment?.reasons), !assessment && 'QUOTES_UNAVAILABLE'];
  const attempts = list(comparison.scan?.attempts);
  const dnsFailed = attempts.length > 0 && attempts.every(attempt =>
    typeof attempt.error === 'string' && /\bENOTFOUND\b/.test(attempt.error));
  const riskExplanation = dnsFailed ?
    'При сборе снимка DNS не смог разрешить имена RPC-серверов. Блок и котировки отсутствуют.' :
    riskReasons.some(reason => typeof reason === 'string' && reason.endsWith('_STALE')) ?
      'Снимок устарел к заданному моменту оценки.' :
      'В сохранённых данных недостаточно подтверждений для оценки.';
  return `<section class="volume" id="volume-${size}" aria-label="${integer.format(size)} kmHYPE"${size === 1000 ? '' : ' hidden'}>
    <div class="overview">
      <article class="card reference">
        <p class="eyebrow">Историческое наблюдение · ${date}</p>
        <h2>Расчёт ExchangeManager</h2>
        <p class="hero-value">${hype(ref?.HYPEraw)} <span>HYPE</span></p>
        <p class="muted">${ref && amount(ref.HYPEraw) !== null ? `Контрактный эквивалент ${integer.format(size)} kmHYPE до сборов` : 'Для этого объёма нет суммы в отчёте ExchangeManager'}</p>
        <p class="source-date">Номер блока и время UTC не зафиксированы</p>
        <div class="reference-foot">${link(explorer.manager, 'EXLSTToHYPE в HyperEVMScan')}</div>
        <details><summary>Точные значения и ограничения</summary>
          <dl class="facts">${evidenceField('Вход', exact(ref?.kmHYPEraw))}
          ${evidenceField('Эквивалент', exact(ref?.HYPEraw))}
          ${evidenceField('Источник', `Историческое чтение · ${date}`)}</dl>
          <p>HyperEVMScan не показал номер блока и время UTC. Значение отражает расчёт контракта до сборов. Рыночная цена и срок выплаты неизвестны.</p>
        </details>
      </article>
      <article class="card">
        <p class="eyebrow">Project X · ${comparison.freshSnapshot ? 'сохранённый снимок RPC' : 'текущие данные'}</p>
        <h2>${comparison.freshSnapshot ? 'Симуляции подтверждены' : 'Котировка недоступна'}</h2>
        <p class="muted">${comparison.freshSnapshot ? 'Два RPC подтвердили симуляции на одном блоке.' : 'Офлайн-режим. Сравнение ниже использует сохранённый снимок RPC.'}</p>
        <dl class="facts">
          ${evidenceField('Исторический снимок', timestamp(comparison.scan?.observedUtc ?? scan?.observedUtc))}
          ${evidenceField('Подтверждение', label(comparison.scan?.verification ?? comparison.scanReason))}
          ${evidenceField('Момент оценки', timestamp(comparison.asOf))}
          ${evidenceField('Допустимый возраст', `${integer.format(comparison.maxAgeSeconds)} с`)}
        </dl>
      </article>
    </div>
    <section class="card risk">
      <div class="section-head"><div><p class="eyebrow">Проверка сохранённого снимка</p>
      <h2>Оценка риска</h2></div>
      <span class="pill ${assessed ? 'positive' : 'warning'}" data-status="${assessed ? 'ASSESSED' : 'ASSESSMENT_UNAVAILABLE'}">${label(assessed ? 'ASSESSED' : 'ASSESSMENT_UNAVAILABLE')}</span></div>
      ${assessed ? '<p class="muted">Газ и разница между результатами после газа указаны в доказательствах маршрутов.</p>'
        : `<p class="muted">${riskExplanation}</p>
        <details><summary>Подробности проверки</summary>${reasons(riskReasons)}</details>`}
    </section>
    <section class="routes" aria-label="Сравнение маршрутов">
      <div class="section-head"><div><p class="eyebrow">Исторический снимок · ${timestamp(comparison.scan?.observedUtc ?? scan?.observedUtc)}</p>
        <h2>Сравнение маршрутов</h2></div></div>
      <p class="muted">kmHYPE → kHYPE → WHYPE. Суммы округлены до шести знаков. Точные значения в wei доступны в доказательствах.</p>
      ${row?.ranking ? `<details class="card ranking"><summary>Ранжирование сохранённых котировок</summary>
        <p class="muted">${row.rankingScope === 'VERIFIED_QUOTES' ? 'Подтверждённое покрытие' : 'Частичное покрытие'}${row.tie ? ' · несколько одинаковых максимумов' : ''}</p>
        <ol>${row.ranking.map(route => `<li><code>${escape(route.fees.join(' / '))}</code> · ${hype(route.netHype)} HYPE после газа · отставание ${exact(route.gapToBestWei)}</li>`).join('')}</ol></details>`
        : `<p class="muted">${label(row?.rankingReason ?? comparison.scanReason ?? 'NO_COMPARABLE_QUOTES')}</p>`}
      <div class="route-grid">${row?.quotes.map((quote, index) => renderQuote(quote, index, row, scan, comparison, assessed ? assessment : null)).join('') || '<p class="muted">Маршруты для этого объёма отсутствуют в снимке.</p>'}</div>
      <details class="card nest"><summary>Nest · исторический снимок · ${timestamp(comparison.scan?.observedUtc ?? scan?.observedUtc)}</summary>
        ${row?.observations.map(entry => `<p>${label(entry.nest.status)} · ${exact(entry.nest.output)} · <code>${comparison.freshSnapshot ? 'RPC ' + (entry.attempt + 1) : escape(comparison.scan?.attempts[entry.attempt]?.endpoint)}</code></p>`).join('') ?? '<p>Чтение для этого объёма отсутствует.</p>'}
      </details>
    </section>
  </section>`;
}

function duration(seconds) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 86400)} д ${Math.floor(whole % 86400 / 3600)} ч ${Math.floor(whole % 3600 / 60)} мин`;
}

function renderHistory(comparison) {
  const observations = list(comparison.history?.observations);
  const max = Math.max(1, ...observations.map(entry => entry.elapsedSeconds ?? 0));
  return `<section class="card history" id="history">
    <div class="section-head"><div><p class="eyebrow">Историческая выборка · очередь</p><h2>Прошлые выплаты</h2></div>
      <span class="pill">${integer.format(observations.length)} записей</span></div>
    <p class="muted">Полосы показывают время от заявки до выплаты в выбранных транзакциях. Максимальная длительность в выборке занимает всю шкалу. Срок следующей выплаты неизвестен.</p>
    <div class="history-list">${observations.map(entry => {
      const elapsed = entry.elapsedSeconds;
      const measured = Number.isFinite(elapsed);
      const caption = measured ? duration(elapsed) : 'Длительность неизвестна';
      return `<article class="payment">
        <div class="payment-head"><h3>Заявка № ${escape(entry.id)}</h3><span>${caption}</span></div>
        ${measured ? `<meter min="0" max="${max}" value="${elapsed}" aria-label="Длительность от заявки до выплаты">${caption}</meter>`
          : '<p class="muted">В выборке нет даты заявки.</p>'}
        <dl class="payment-facts">
          ${evidenceField('Историческая заявка', entry.requested ? timestamp(entry.requested) : 'Дата отсутствует')}
          ${evidenceField('Историческая выплата', timestamp(entry.paid))}
          ${evidenceField('Выплачено, HYPE', hype(entry.netWei))}
        </dl>
        <details><summary>Сумма и транзакции</summary>
          <dl class="facts">
            ${evidenceField('Выплачено', exact(entry.netWei))}
            ${evidenceField('Длительность, с', measured ? escape(elapsed) : '—')}
            ${evidenceField('Заявка', link(entry.requestUrl, 'Транзакция заявки'))}
            ${evidenceField('Выплата', link(entry.paymentUrl, 'Транзакция выплаты'))}
            ${entry.possibleBatch ? evidenceField('Возможный батч', timestamp(entry.possibleBatch.utc) + ' · ' +
              link(`${explorerBase}/tx/${entry.possibleBatch.tx}`, 'Транзакция батча')) : ''}
          </dl>${reasons([entry.elapsedReason, entry.paymentReason, entry.requestUrlReason, entry.paymentUrlReason])}
        </details>
      </article>`;
    }).join('') || reasons([comparison.historyReason])}</div>
  </section>`;
}

function renderQueue(explorer) {
  const fields = [
    ['Доступно к выводу', 'availableWithdrawals'],
    ['Доли к обработке', 'processableShares'],
    ['Всего долей в очереди', 'totalBlockedQueue']
  ];
  return `<section class="card queue" id="queue">
    <div class="section-head"><div><p class="eyebrow">Исторические чтения · ${referenceDate(explorer)}</p><h2>Состояние очереди</h2></div>
    ${link(explorer.queue, 'Контракт очереди')}</div>
    <dl class="queue-grid">${fields.map(([name, key]) => evidenceField(name, `<span>${exact(explorer[key])}</span>`)).join('')}
      ${evidenceField('Последний обработанный индекс', `<code>${escape(explorer.lastProcessedBlockedWithdrawal)}</code>`)}</dl>
    <p class="muted">Состояние на момент отдельных чтений HyperEVMScan. Общий блок и время UTC не зафиксированы.</p>
  </section>`;
}

const styles = `
:root{color-scheme:dark;--bg:#111415;--surface:#191d1e;--line:#323b3b;--text:#eef3ed;--muted:#a9b5b0;--mint:#9aefbe;--amber:#f3cb8b;--mono:ui-monospace,Consolas,monospace;font:16px/1.5 system-ui,sans-serif}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:radial-gradient(ellipse at 82% 0%,#1d2a27 0,transparent 35rem),var(--bg);color:var(--text)}
[hidden]{display:none!important}
a{color:var(--mint);text-underline-offset:.2em}
a:hover{color:#d5ffe6}
:focus-visible{outline:2px solid var(--mint);outline-offset:4px}
.shell{width:min(calc(100% - 64px),1280px);margin-inline:auto}
.top{border-bottom:1px solid var(--line);background:#121616}
.top .shell,.brand,.top nav{display:flex;align-items:center;gap:22px}
.top .shell{justify-content:space-between;min-height:72px}
.brand{gap:12px;color:var(--text);font-size:.92rem;font-weight:750;letter-spacing:.13em;text-decoration:none}
.mark{width:37px;height:37px;color:var(--mint);flex:none}
.top nav a{font-size:.87rem;font-weight:550;color:var(--muted);text-decoration:none}
.top nav a:hover{color:var(--mint)}
main{padding:55px 0 42px}
.mast{display:flex;justify-content:space-between;align-items:flex-end;gap:22px;margin-bottom:28px}
h1,h2,h3,h4,p{margin:0}
h1{font-size:clamp(2rem,4.7vw,4.6rem);line-height:1.04;letter-spacing:-.06em;margin:.55rem 0 .65rem}
h2{font-size:clamp(1.23rem,2.4vw,1.7rem);line-height:1.2;letter-spacing:-.035em}
h3{font-size:1rem}
h4{font-size:.87rem}
.mast p:not(.eyebrow){color:var(--muted)}
.eyebrow,.source-date{font:600 .76rem/1.45 var(--mono);letter-spacing:.04em;color:var(--mint);margin-bottom:8px}
.source-date{margin:13px 0 0;color:var(--muted)}
.selector p{font-size:.82rem;margin-bottom:7px}
.controls{display:flex;gap:3px;background:#151919;border:1px solid var(--line);border-radius:8px;padding:4px}
.controls button{font:650 .91rem/1 var(--mono);padding:11px 15px;border:0;border-radius:4px;background:transparent;color:var(--muted);cursor:pointer;white-space:nowrap}
.controls button:hover{color:#fff}
.controls button[aria-pressed=true]{background:var(--mint);color:#15241d}
.overview,.route-grid,.queue-grid,.payment-facts,.facts{display:grid;gap:14px}
.overview{grid-template-columns:1.2fr 1fr}
.card,.route{min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:21px}
.reference{background:linear-gradient(125deg,#20322b,#1a2121 80%);border-color:#3a5849}
.hero-value{font-size:clamp(2.2rem,5vw,4.5rem);line-height:1.06;font-weight:700;letter-spacing:-.07em;margin:12px 0 4px;color:var(--mint);font-variant-numeric:tabular-nums}
.hero-value span{font-size:.38em;letter-spacing:0;font-weight:560}
.hero-value span:first-child:not(:last-child){font-size:inherit;font-weight:inherit;letter-spacing:inherit}
.reference-foot{margin:15px 0 9px}
.muted{color:var(--muted)}
h2+.muted,.section-head+.muted{margin-top:8px}
.section-head,.route-head,.payment-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.pill{display:inline-flex;align-items:center;border:1px solid #53635c;border-radius:6px;padding:4px 8px;color:#c0d0c8;font-size:.73rem;font-weight:600;flex:none}
.warning{border-color:#685339;color:var(--amber);background:#2b241a}
.positive{border-color:#456a55;color:var(--mint);background:#20332a}
.risk,.routes,.queue,.history{margin-top:18px}
.risk .reasons{display:grid;grid-template-columns:1fr 1fr;gap:4px 22px}
.reasons{margin:10px 0 0;padding-inline-start:20px;font-size:.82rem;color:#cbd2ce;overflow-wrap:anywhere}
.reasons code{font-size:.7rem;color:var(--muted)}
.routes>.muted{font-size:.91rem;margin:6px 0 9px}
.route-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
.route-head .muted{font-size:.8rem}
.route-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:12px 0 0}
.route-metrics dd{font-weight:650;font-variant-numeric:tabular-nums}
.queue-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
dt{font-size:.78rem;color:var(--muted)}
dd{margin:4px 0 0;overflow-wrap:anywhere;font-size:.91rem}
.facts{grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}
code,time{font-family:var(--mono);overflow-wrap:anywhere}
.facts time,.payment-facts time{font-size:.81rem}
details{border-top:1px solid var(--line);margin-top:11px;padding-top:9px}
details summary{cursor:pointer;color:var(--mint);font-size:.86rem;font-weight:600}
details p{margin:7px 0 0}
details.card{padding:13px 21px}
.ranking{margin-bottom:10px}
.ranking ol{margin-bottom:0}
.leg{border-left:2px solid var(--line);margin:14px 0 0;padding-left:9px}
.queue,.history{scroll-margin:20px}
.history-list{margin-top:14px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px}
.payment{padding:14px;border:1px solid var(--line);border-radius:8px;background:#151919}
.payment-head span{font:600 .84rem/1.45 var(--mono);color:var(--mint)}
.payment>p{margin-top:7px;font-size:.84rem}
.payment-facts{grid-template-columns:1fr 1fr 1fr;margin:10px 0 0}
meter{display:block;width:100%;height:8px;appearance:none;margin:11px 0;background:#303e37;border:0;border-radius:3px;overflow:hidden}
meter::-webkit-meter-bar{height:8px;border:0;border-radius:3px;background:#303e37}
meter::-webkit-meter-optimum-value{background:var(--mint)}
meter::-moz-meter-bar{background:var(--mint)}
footer{color:var(--muted);border-top:1px solid var(--line);padding:19px 0 26px;font-size:.81rem}
@media(max-width:1050px){.route-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:760px){.shell{width:calc(100% - 32px)}main{padding-top:32px}.mast{display:block;margin-bottom:18px}.selector{margin-top:19px}.controls{width:fit-content}.overview,.route-grid,.history-list{grid-template-columns:1fr}.queue-grid,.risk .reasons{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:420px){.top .shell,.top nav{gap:10px}.top .shell{min-height:60px}.brand{gap:7px;letter-spacing:.08em;font-size:.8rem}.top nav a{font-size:.75rem}.mark{width:30px;height:30px}.card,.route{padding:15px}.risk .reasons{grid-template-columns:1fr}.section-head{flex-wrap:wrap}.queue-grid,.payment-facts{gap:9px}.payment-facts{grid-template-columns:1fr 1fr}}
`;

function render(explorer, scan, comparison, risk) {
  return `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>LIQVERGE — выход из kmHYPE</title>
<style>${styles}</style></head>
<body><header class="top"><div class="shell">
  <a class="brand" href="#main"><svg class="mark" viewBox="0 0 40 40" aria-hidden="true">
    <rect x="1" y="1" width="38" height="38" rx="8" fill="#243b31" stroke="#426253"/>
    <path d="M10 10v19h10M17 10l8 19 8-19" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg> LIQVERGE</a>
  <nav aria-label="Разделы"><a href="#main">Маршруты</a><a href="#queue">Очередь</a><a href="#history">История</a></nav>
</div></header>
<main id="main" class="shell">
  <div class="mast"><div><p class="eyebrow">HyperEVM / ${comparison.freshSnapshot ? 'Сохранённый снимок' : 'Офлайн'}</p><h1>Выход из kmHYPE</h1>
    <p>Контрактный эквивалент, сохранённые маршруты и выплаты из очереди.</p></div>
    <div class="selector"><p id="volume-label">Объём, kmHYPE</p>
    <div class="controls" role="group" aria-labelledby="volume-label">
      ${sizes.map(size => `<button type="button" aria-controls="volume-${size}" aria-pressed="${size === 1000}">${integer.format(size)}</button>`).join('')}
    </div></div></div>
  ${sizes.map(size => renderVolume(size, explorer, scan, comparison, risk)).join('')}
  ${renderQueue(explorer)}
  ${renderHistory(comparison)}
</main>
<footer><div class="shell">LIQVERGE · HyperEVM · Источники открываются в HyperEVMScan при наличии сети.</div></footer>
<script>
  const buttons = [...document.querySelectorAll('.controls button')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const control of buttons) {
        const active = control === button;
        control.setAttribute('aria-pressed', String(active));
        document.getElementById(control.getAttribute('aria-controls')).hidden = !active;
      }
    });
  }
</script></body></html>
`;
}

function buildDashboard({explorer, scan, history, asOf, maxAgeSeconds, live = false}) {
  const opts = {asOf, maxAgeSeconds};
  const comparison = compareExits(scan, history, opts);
  comparison.freshSnapshot = live;
  const risk = assessRisk(comparison, opts);
  return render(explorer, scan, comparison, risk).replace(/[ \t]+$/gm, '');
}

function run(args) {
  const opts = options(args);
  const explorer = readJson(join(__dirname, 'explorer.json'));
  const scan = readJson(opts.scan, opts.scan === join(__dirname, 'lv002.json'));
  const history = readJson(join(__dirname, 'queue-sample.json'), true);
  const html = buildDashboard({...opts, explorer, scan, history});
  writeFileSync(join(__dirname, 'LIQVERGE.html'), html, 'utf8');
  console.log('LIQVERGE.html');
}

if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = {buildDashboard, readJson};
