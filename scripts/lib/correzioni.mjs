import fs from 'node:fs';

const corrections = JSON.parse(fs.readFileSync(new URL('../data/correzioni.json', import.meta.url), 'utf8'));

const { fermate, cambi, aggiunte, tempi } = corrections;
const PLACES = fermate;
const ROADS = corrections.tratti;

function wrongStops(line) {
  const changes = new Map();
  line.stops.forEach((stop, i) => {
    const rule = cambi.find(
      ({ linea, prima, era, dopo }) =>
        linea === line.id && era === stop.stopId && prima === line.stops[i - 1]?.stopId && dopo === line.stops[i + 1]?.stopId
    );
    if (rule) changes.set(stop.index, rule.e);
  });
  return changes;
}

function addStop(line, { prima, dopo, orari }, stop) {
  const at = line.stops.findIndex((item, i) => item.stopId === prima && line.stops[i + 1]?.stopId === dopo);
  if (at < 0) return;
  const before = line.stops[at].index;
  const moved = (index) => (index > before ? index + 1 : index);
  for (const item of line.stops) item.index = moved(item.index);
  line.stops.splice(at + 1, 0, {
    stopId: stop.id,
    index: before + 1,
    name: stop.name,
    lat: stop.lat,
    lon: stop.lon,
    interpolated: false,
    position: 'exact',
  });
  for (const trip of line.trips) {
    const place = trip.stopTimes.findIndex((item) => item.index === before);
    for (const item of trip.stopTimes) item.index = moved(item.index);
    if (place < 0) continue;
    const [from, to] = [trip.stopTimes[place].time, trip.stopTimes[place + 1]?.time];
    const time = orari.find(([start, , end]) => start === from && end === to)?.[1] ?? null;
    trip.stopTimes.splice(place + 1, 0, { stopId: stop.id, index: before + 1, time, served: Boolean(time) });
  }
  if (line.hops)
    line.hops = Object.fromEntries(
      Object.entries(line.hops)
        .filter(([key]) => key !== `${before}-${before + 1}`)
        .map(([key, path]) => [key.split('-').map(Number).map(moved).join('-'), path])
    );
}

function fillTimes(line) {
  for (const { linea, fermata, prima, ora, dopo } of tempi) {
    if (linea !== line.id) continue;
    for (const { stopTimes } of line.trips)
      stopTimes.forEach((item, i) => {
        if (item.stopId !== fermata || item.served || stopTimes[i - 1]?.time !== prima || stopTimes[i + 1]?.time !== dopo) return;
        Object.assign(item, { time: ora, served: true });
      });
  }
}

function redraw(line, changed) {
  const stopAt = new Map(line.stops.map((stop) => [stop.index, stop.stopId]));
  const hops = Object.fromEntries(
    Object.entries(line.hops ?? {}).filter(([key]) => !key.split('-').some((index) => changed.has(Number(index))))
  );
  for (const trip of line.trips) {
    const served = trip.stopTimes.filter((item) => item.served);
    served.slice(1).forEach((item, i) => {
      const [from, to] = [served[i].index, item.index];
      if (!changed.has(from) && !changed.has(to)) return;
      const road = ROADS[`${stopAt.get(from)}>${stopAt.get(to)}`];
      if (road) hops[`${from}-${to}`] = road;
    });
  }
  if (line.hops || Object.keys(hops).length) line.hops = hops;
}

export function correctStops(transport) {
  const known = new Map(transport.stops.map((stop) => [stop.id, stop]));
  for (const [id, place] of Object.entries(PLACES)) if (place) known.set(id, { ...known.get(id), id, ...place });

  for (const line of transport.lines) {
    const changes = new Map([...wrongStops(line)].filter(([, id]) => known.has(id)));
    const touched = new Set(changes.keys());
    for (const stop of line.stops) {
      const id = changes.get(stop.index) ?? stop.stopId;
      if (id === stop.stopId && !PLACES[id]) continue;
      if (id === stop.stopId && stop.lat !== PLACES[id].lat) touched.add(stop.index);
      const { name, lat, lon } = known.get(id);
      Object.assign(stop, { stopId: id, name, lat, lon });
    }
    for (const trip of line.trips) for (const item of trip.stopTimes) item.stopId = changes.get(item.index) ?? item.stopId;
    for (const rule of aggiunte) {
      const stop = known.get(rule.fermata);
      if (rule.linea === line.id && stop) addStop(line, rule, stop);
    }
    fillTimes(line);
    if (touched.size) redraw(line, touched);
  }

  const served = new Map();
  for (const line of transport.lines)
    for (const id of new Set(line.stops.map((stop) => stop.stopId))) served.set(id, [...(served.get(id) ?? []), line.id]);
  transport.stops = [...known.values()].flatMap((stop) => {
    const lines = served.get(stop.id);
    return lines ? [{ ...stop, lines }] : [];
  });
}

const OLD_IDS = {
  'stop-via-martiri': 'Via Martiri',
  'stop-via-parisi-fronte-civivo-192-polivalente': 'Via Parisi fronte civivo 192 (Polivalente)',
  'stop-viale-padre-pio': 'Viale Padre Pio',
  'stop-viale-padre-pio-2': 'Viale Padre Pio',
};

// Le app gia' installate possono avere queste fermate tra i preferiti: restano nell'elenco, senza
// posizione e senza linee, cosi' non compaiono sulla mappa ne' nella ricerca.
export function keepOldStops(transport) {
  const known = new Set(transport.stops.map((stop) => stop.id));
  for (const [id, name] of Object.entries(OLD_IDS)) if (!known.has(id)) transport.stops.push({ id, name, lat: null, lon: null, lines: [] });
}

// Nomi che gli avvisi usano per una fermata che negli orari e' scritta in un altro modo.
const NOTICE_NAMES = { 'stop-via-treviso-27': /via treviso,? (?:\(|- )?fronte (?:civico )?50\b/i };

export function addNoticeNames(transport) {
  for (const line of transport.lines)
    for (const notice of [line, ...(line.moreNotices ?? [])]) {
      if (!notice.noticeStops?.length || !/soppress/i.test(notice.noticeText ?? '')) continue;
      for (const [id, pattern] of Object.entries(NOTICE_NAMES))
        if (pattern.test(notice.noticeText) && line.stops.some((stop) => stop.stopId === id) && !notice.noticeStops.includes(id))
          notice.noticeStops.push(id);
    }
}
