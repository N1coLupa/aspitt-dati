// Linee con l'orario nuovo illeggibile e avvisi da far arrivare comunque (usato da scrapers/run-daily.mjs).
const NOTICE_KEYS = ['noticeUrl', 'noticeFrom', 'noticeUntil', 'noticeStart', 'noticeEnd', 'noticeWindows', 'noticeStops', 'noticeOnlyAt', 'noticeText'];
const isBroken = (line) =>
  line.trips.length > 0 && line.trips.filter((trip) => trip.stopTimes.filter((st) => st.served).length < line.stops.length * 0.4).length > line.trips.length / 2;

// Una linea il cui nuovo orario esce quasi vuoto (un PDF impaginato diversamente) tiene l'orario precedente,
// con gli avvisi appena letti: prima una sola linea rotta faceva scartare tutto l'aggiornamento,
// e gli avvisi nuovi non arrivavano piu' all'app (dal 2 dicembre 2026, PDF Jesce-Melfi-La Martella).
export function keepBrokenLines(next, previous) {
  const log = [];
  if (!previous?.lines) return log;
  const before = new Map(previous.lines.map((line) => [line.id, line]));
  next.lines = next.lines.map((line) => {
    const old = before.get(line.id);
    if (!isBroken(line) || !old || isBroken(old)) return line;
    log.push(`${line.name}: nuovo orario illeggibile (${line.timetableUrl ?? 'senza PDF'}), tenuto quello precedente`);
    const kept = structuredClone(old);
    for (const key of NOTICE_KEYS) kept[key] = line[key] ?? (key === 'noticeStops' ? [] : null);
    return kept;
  });
  // le fermate delle linee tenute devono esserci anche nell'elenco generale, con la linea tra le loro
  const stops = new Map(next.stops.map((stop) => [stop.id, stop]));
  const oldStops = new Map((previous.stops ?? []).map((stop) => [stop.id, stop]));
  for (const line of next.lines) {
    for (const { stopId } of line.stops) {
      let stop = stops.get(stopId);
      if (!stop && oldStops.has(stopId)) {
        stop = structuredClone(oldStops.get(stopId));
        stop.lines = [];
        next.stops.push(stop);
        stops.set(stopId, stop);
      }
      if (stop && !stop.lines.includes(line.id)) stop.lines.push(line.id);
    }
  }
  return log;
}

// Se l'aggiornamento degli orari viene comunque scartato, gli avvisi appena letti entrano lo stesso
// nei dati tenuti: sono la parte che deve arrivare subito.
export function freshNotices(kept, scraped) {
  if (!scraped?.lines) return;
  const fresh = new Map(scraped.lines.map((line) => [line.id, line]));
  for (const line of kept.lines) {
    const source = fresh.get(line.id);
    if (!source) continue;
    for (const key of NOTICE_KEYS) line[key] = source[key] ?? (key === 'noticeStops' ? [] : null);
  }
}
