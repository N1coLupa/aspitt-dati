// Avvisi, eventi e luoghi scritti nel gestionale di aspitt.it. Il server li da' gia' nel formato dell'app
// (GET /api/v1/contenuti); qui si uniscono ai dati prima della firma. Le voci non valide si saltano una per una,
// cosi' un errore di battitura non blocca l'aggiornamento. Se il server non risponde restano quelle di prima.
const CONTENUTI = 'https://aspitt.it/api/v1/contenuti';
const NOTICE_URL = /^https:\/\/aspitt\.it\/avvisi\/m-[a-z0-9-]{1,78}\/$/;
const ID = /^gestionale-(evento|luogo)-[0-9a-f]{8}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CATEGORIES = ['cultura', 'trekking', 'parchi', 'esperienze'];
const NOTICE_KEYS = ['noticeUrl', 'noticeFrom', 'noticeUntil', 'noticeStart', 'noticeEnd', 'noticeWindows', 'noticeStops', 'noticeOnlyAt', 'noticeText'];

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isHttps = (value) => typeof value === 'string' && /^https:\/\/\S+$/.test(value);
const isDay = (value) => DAY.test(value ?? '') && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
const orNull = (check) => (value) => value == null || check(value);
const list = (value) => (Array.isArray(value) ? value : []);
export const isPanelNotice = (url) => NOTICE_URL.test(url ?? '');
const isPanelItem = (item) => ID.test(item?.id ?? '');

const validNotice = (notice) =>
  isPanelNotice(notice?.noticeUrl) &&
  isText(notice.noticeText, 4000) &&
  isText(notice.title, 200) &&
  orNull(isDay)(notice.noticeFrom) &&
  orNull(isDay)(notice.noticeUntil) &&
  orNull((time) => TIME.test(time))(notice.noticeStart) &&
  orNull((time) => TIME.test(time))(notice.noticeEnd) &&
  list(notice.noticeStops).every((id) => /^[a-z0-9-]{1,120}$/.test(id));

const validEvent = (event) =>
  isPanelItem(event) &&
  isText(event.title, 160) &&
  isHttps(event.url) &&
  isDay(event.startDate) &&
  isDay(event.endDate) &&
  event.endDate >= event.startDate &&
  list(event.categories).length > 0 &&
  event.categories.every((category) => CATEGORIES.includes(category));

const validPlace = (place) =>
  isPanelItem(place) &&
  isText(place.name, 120) &&
  isText(place.description, 2000) &&
  Number.isFinite(place.lat) &&
  Number.isFinite(place.lon) &&
  place.lat >= 40.6 &&
  place.lat <= 41.1 &&
  place.lon >= 16.2 &&
  place.lon <= 16.9 &&
  list(place.categories).length > 0 &&
  place.categories.every((category) => CATEGORIES.includes(category));

export async function readPanel(request = fetch) {
  try {
    const response = await request(CONTENUTI, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (data?.versione !== 1) throw new Error('formato sconosciuto');
    return { avvisi: list(data.avvisi), nascosti: list(data.nascosti), eventi: list(data.eventi), luoghi: list(data.luoghi) };
  } catch (err) {
    console.log(`  gestionale: non letto (${err.message}), restano le voci di prima`);
    return null;
  }
}

const noticeOf = (source) => Object.fromEntries(NOTICE_KEYS.map((key) => [key, source[key] ?? (key === 'noticeStops' ? [] : null)]));
const noticesOf = (line) => [...(line.noticeUrl ? [noticeOf(line)] : []), ...list(line.moreNotices)];

function setNotices(line, notices) {
  const [first, ...rest] = notices;
  Object.assign(line, first ?? noticeOf({}));
  line.moreNotices = rest.length ? rest : null;
}

const current = (notice, today) => (notice.noticeUntil ?? today) >= today;
const withoutPage = (url) => String(url ?? '').replace(/#.*$/, '');

function hides(hidden, line, notice) {
  return hidden.some(
    (entry) =>
      entry?.lineId === line.id &&
      (entry.url === notice.noticeUrl || (!String(notice.noticeUrl).includes('#') && withoutPage(entry.url) === notice.noticeUrl))
  );
}

export function applyPanelNotices(transport, panel, previous, today) {
  const log = [];
  const valid = panel ? panel.avvisi.filter((notice) => validNotice(notice) || void log.push(`avviso ${notice?.id}: non valido, saltato`)) : null;
  for (const line of transport.lines) {
    const before = previous?.lines?.find((other) => other.id === line.id);
    const own = valid
      ? valid.filter((notice) => notice.lineId === line.id).map(noticeOf)
      : (before ? noticesOf(before) : []).filter((notice) => isPanelNotice(notice.noticeUrl));
    const others = noticesOf(line).filter((notice) => !isPanelNotice(notice.noticeUrl));
    const kept = others.filter((notice) => !hides(panel?.nascosti ?? [], line, notice));
    const fresh = own.filter((notice) => current(notice, today));
    if (!fresh.length && kept.length === others.length && noticesOf(line).length === others.length) continue;
    const active = kept.filter((notice) => current(notice, today));
    setNotices(line, [...active, ...fresh, ...kept.filter((notice) => !current(notice, today))]);
    if (fresh.length) log.push(`${line.id}: ${fresh.length} avvisi del gestionale`);
    if (kept.length < others.length) log.push(`${line.id}: ${others.length - kept.length} avvisi tolti dal gestionale`);
  }
  const general = valid
    ? valid
        .filter((notice) => !notice.lineId)
        .map(({ id, title, severity, ...notice }) => ({ id, title, severity: severity === 'warning' ? 'warning' : 'info', ...noticeOf(notice) }))
    : list(previous?.generalNotices);
  const shown = general.filter((notice) => current(notice, today));
  if (shown.length) transport.generalNotices = shown;
  else delete transport.generalNotices;
  return log;
}

export function applyPanelEvents(data, panel, previous, today) {
  const own = (panel ? panel.eventi.filter(validEvent) : list(previous?.events).filter(isPanelItem)).filter((event) => event.endDate >= today);
  data.events = [...own, ...data.events.filter((event) => !isPanelItem(event))];
}

const meters = (a, b) => {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  return Math.hypot(x, (b.lat - a.lat) * k) * 6371000;
};

export function applyPanelPlaces(data, panel, previous, stops) {
  const own = panel ? panel.luoghi.filter(validPlace) : list(previous?.places).filter(isPanelItem);
  const located = list(stops).filter((stop) => Number.isFinite(stop.lat));
  for (const place of own)
    place.nearbyStops = located
      .map((stop) => ({ stopId: stop.id, name: stop.name, lines: stop.lines, distance: Math.round(meters(place, stop)) }))
      .filter((stop) => stop.distance <= 1200)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 3);
  data.places = [...data.places.filter((place) => !isPanelItem(place)), ...own];
}
