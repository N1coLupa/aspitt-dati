const fold = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’`]/g, "'")
    .toLowerCase();

const plain = (value) =>
  fold(value)
    .replace(/\bp\.?\s?zza\b/g, 'piazza')
    .replace(/\bv\.?\s?le\b/g, 'viale')
    .replace(/\bc\.?\s?so\b/g, 'corso')
    .replace(/\bfr\.\s/g, 'fronte ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const STREET_PREFIX =
  /^(via|viale|v\.le|piazza|p\.zza|p\.za|piazzetta|corso|c\.so|largo|l\.go|vico|vicolo|contrada|c\.da|strada|s\.p\.|sp|s\.s\.|ss)\s+/;
const NEGATION = /\bnon\b|soppress|sospes|chius|interdett|vietat|esclus/;
const ONLY =
  /\bgarantit\w*\s+(?:solo|soltanto|unicamente)\b|\b(?:solo|soltanto|unicamente)\s+(?:le\s+)?(?:seguenti\s+)?fermate\b|\beffettuer\w*\s+solo\b|\bunic\w*\s+fermat\w*/;
const DETOUR_BEFORE =
  /\b(per|lungo|attraverso)\s+(\S+\s+)?$|\b(percorrendo|transitando|proseguendo|deviando|provvisori\w*|sostitutiv\w*|istituit\w*|sostituzione)\b[^,]*$/;
const RANGE_START = /\b(?:da|dalla|dal|dalle)\s*$/;
const RANGE_GAP = /^\s*(?:a|al|alla|fino\s+a|fino\s+al|fino\s+alla|sino\s+a|sino\s+al)\s*$/;

const hhmm = (hours, minutes) => {
  const h = Number(hours);
  const m = Number(minutes ?? 0);
  if (h > 24 || m > 59 || (h === 24 && m)) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

const TIME_FROM = /\b(?:dalle|a partire dalle)\s+(?:ore\s+)?(\d{1,2})(?:[:.,](\d{2}))?(?![\d/-]|\.\d)/g;
const TIME_TO = /^\s*(?:e\s+)?(?:fino\s+)?alle\s+(?:ore\s+)?(\d{1,2})(?:[:.,](\d{2}))?(?![\d/-]|\.\d)/;

// "dalle 22:00 alle 05:00" passa la mezzanotte; "dalle ore 8.31 alle ore 8.16" invece e' un orario di
// partenza spostato (bus sostitutivo FAL anticipato di 15 minuti), non una fascia dell'avviso.
const overnight = (start, end) => start >= '18:00' && end <= '08:00';

function timeRanges(text) {
  const ranges = [];
  const source = fold(text);
  for (const from of source.matchAll(TIME_FROM)) {
    const rest = source.slice(from.index + from[0].length, from.index + from[0].length + 40);
    const to = TIME_TO.exec(rest);
    const start = hhmm(from[1], from[2]);
    const end = to ? hhmm(to[1], to[2]) : null;
    if (!start) continue;
    ranges.push({ start, end, inverted: !!end && end <= start && !overnight(start, end) });
  }
  return ranges;
}

/** Il testo ha un "dalle ... alle ..." che finisce prima di cominciare (non e' una fascia oraria)? */
export const hasInvertedTimes = (text) => timeRanges(text).some((range) => range.inverted);

export function noticeTimes(text) {
  const [first] = noticeWindows(text);
  return first ? { from: first.start, to: first.end } : { from: null, to: null };
}

// Tutte le fasce orarie ("dalle 09:00 alle 13:00 e dalle 14:30 alle 17:30"). L'app vecchia legge solo
// noticeStart/noticeEnd (la prima fascia); quella nuova legge noticeWindows quando ce n'e' piu' d'una.
// Gli intervalli rovesciati si scartano interi (anche l'inizio).
export function noticeWindows(text) {
  const windows = [];
  for (const { start, end, inverted } of timeRanges(text)) {
    if (inverted) continue;
    if (!windows.some((w) => w.start === start && w.end === end)) windows.push({ start, end });
  }
  return windows;
}

export function streetOf(stopName) {
  const base = fold(stopName)
    .replace(/\(.*?\)/g, ' ')
    .replace(/\s+(n\.?\s*)?\d+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const core = base.replace(STREET_PREFIX, '').trim();
  return core.length >= 4 ? core : null;
}

// "Linea Melfi" nel testo e' "LINEA MELFI": il nome si cerca senza la parola "linea" davanti.
const bareName = (name) => plain(name).replace(/^linea\s+/, '');

/** Il testo dell'avviso cita la linea ("LINEA OSPEDALE 2", "NAVETTE HUB", "linea Melfi")? */
export function mentionsLine(text, lineName) {
  const name = bareName(lineName);
  if (!name) return false;
  // "Linea Ovest" va cercata come "linea ovest", per non scambiarla con la parola "ovest";
  // "Ospedale 2" o "Navette HUB" bastano da sole.
  const wanted = plain(lineName).startsWith('linea ') ? `linea ${name}` : name;
  return new RegExp(`(?<![a-z0-9])${escape(wanted)}(?![a-z0-9])`).test(plain(text));
}

export function lineSection(text, lineName, lineNames = []) {
  const source = plain(text);
  const known = [...new Set([lineName, ...lineNames].map(bareName).filter(Boolean))].flatMap((name) =>
    [...source.matchAll(new RegExp(`\\blinea\\s+${name}(?![a-z0-9])`, 'g'))].map((m) => ({ name, at: m.index }))
  );
  // Anche una linea che Aspitt non conosce ("linea xyz") chiude la sezione della linea precedente.
  const others = [...source.matchAll(/\blinea\s+[a-z0-9]+/g)]
    .filter((m) => !known.some((mark) => mark.at === m.index))
    .map((m) => ({ name: m[0], at: m.index }));
  const marks = [...known, ...others].sort((a, b) => a.at - b.at);
  const own = bareName(lineName);
  const mine = marks.filter((mark) => mark.name === own);
  if (!mine.length) return source;
  return mine
    .map((mark) => {
      let last = mark;
      for (const other of marks.filter((item) => item.at > mark.at && item.name !== own)) {
        const between = source.slice(last.at, other.at).replace(/^linea\s+/, '').replace(bareName(last.name), '').trim();
        if (between && between !== 'e') return source.slice(mark.at, other.at);
        last = other;
      }
      return source.slice(mark.at);
    })
    .join(' ');
}

// Dopo il nome del posto spesso c'e' l'indirizzo: "presso il Bar Casablanca, in Corso Di Vittorio 230".
const PLACE_TAIL =
  /\s*,.*$|\s+(?:in|di|su|sito\s+in|situato\s+in|ubicat\w\s+in)\s+(?:via|viale|v\.le|piazza|p\.zza|piazzale|piazzetta|corso|c\.so|largo|vico|vicolo|contrada|c\.da|strada|località|localita)\b.*$|\s+\(.*$/i;

/** "verrà effettuata un'unica fermata presso il BAR CASABLANCA, in Corso..." -> "Bar Casablanca". */
export function noticeOnlyAt(text) {
  const match =
    /\bunic[ao]\s+fermat[ae]\s+(?:presso|in|a|al|alla|allo|davanti\s+al(?:la)?)\s+(?:(?:il|lo|la|i|gli|le)\s+|l['’]\s*)?([^.;:\n]{3,80}?)\s*(?:[.;:\n]|\s-\s|$)/i.exec(
      String(text ?? '')
    );
  if (!match) return null;
  const place = match[1].replace(PLACE_TAIL, '').trim();
  if (place.length < 3) return null;
  return place === place.toUpperCase()
    ? place.toLowerCase().replace(/(^|[\s'’(-])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase())
    : place;
}

/**
 * Il luogo noto (chiave = nome in minuscolo) per il nome letto nell'avviso. Tollera quello che segue il
 * nome: "Bar Casablanca, in Corso Di Vittorio 230" e "Bar Casablanca Corso Di Vittorio" sono "bar casablanca".
 */
export function knownPlace(places, name) {
  if (!name || !places) return null;
  const wanted = plain(name);
  if (!wanted) return null;
  const exact = places[String(name).toLowerCase()];
  if (exact) return exact;
  let best = null;
  for (const [key, place] of Object.entries(places)) {
    const known = plain(key);
    if (known.length < 3 || !(wanted === known || wanted.startsWith(`${known} `))) continue;
    if (!best || known.length > best.length) best = { length: known.length, place };
  }
  return best?.place ?? null;
}

/** Fermate della linea in un altro comune, dal nome ("GRAVINA | Via Bari", "GRAVINA - Piazza Scacchi"). */
export function stopsInTown(stops, town) {
  const wanted = plain(town);
  if (!wanted) return [];
  return [...new Set(stops.filter((stop) => plain(stop.name).startsWith(`${wanted} `)).map((stop) => stop.stopId))];
}

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// La fermata sostitutiva o provvisoria indicata nell'avviso non e' soppressa: il suo tratto di testo
// non conta ("*verra' effettuata una fermata sostitutiva in Viale Padre Pio c/o Istituto Tecnico").
const SUBSTITUTE = /\bfermat[ae]\s+(?:sostitutiv|provvisori|temporane)\w*(?:\s+(?!soppress|sospes|chius|fermat|linea|dal\b|dalle\b)\S+){0,8}/g;

// Come l'avviso puo' chiamare una fermata: "Via Parisi 192 (fronte Polivalente)" e' "via parisi 192",
// "Via Parisi (fronte 192 - Polivalente)" e "Via Parisi fronte civivo 192 (Polivalente)" sono "via parisi
// fronte 192". Le varianti senza il nome intero valgono solo se finiscono col numero civico, per restare precise.
function aliasesOf(name) {
  const raw = String(name).replace(/\*+$/, '');
  const full = plain(raw);
  const civic = (value) => plain(value).replace(/\b(?:civico|civivo|civ|n)\b\s*(?=\d)/g, '').replace(/\s+/g, ' ').trim();
  const out = new Set([full, civic(raw)]);
  const outside = raw.replace(/\(.*?\)/g, ' ');
  const inside = raw.replace(/\(\s*([^)]*?\d+)[^)]*\)/g, ' $1 ').replace(/\(.*?\)/g, ' ');
  for (const variant of [outside, inside].map(civic)) if (/\d$/.test(variant)) out.add(variant);
  return [...out].filter(Boolean);
}

export function noticeStops(text, stops, lineName = '', lineNames = []) {
  const section = (lineName ? lineSection(text, lineName, lineNames) : plain(text))?.replace(SUBSTITUTE, ' ');
  if (!section) return [];
  const ordered = [];
  const seen = new Set();
  for (const stop of [...stops].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    if (!stop.stopId || seen.has(stop.stopId)) continue;
    seen.add(stop.stopId);
    ordered.push({ stopId: stop.stopId, name: plain(String(stop.name).replace(/\*+$/, '')), raw: stop.name, aliases: aliasesOf(stop.name) });
  }

  const mentions = [];
  ordered.forEach((stop, position) => {
    for (const name of stop.aliases) {
      if (name.length < 6) continue;
      for (const match of section.matchAll(new RegExp(`(?<![a-z0-9])${escape(name)}(?![a-z0-9])`, 'g'))) {
        if (!/\d\s*$/.test(name) && /^\s*(?:fronte\s+)?\d/.test(section.slice(match.index + name.length))) continue;
        mentions.push({ position, start: match.index, end: match.index + name.length });
      }
    }
  });
  mentions.sort((a, b) => a.start - b.start || b.end - a.end);
  // Una menzione dentro una piu' lunga non conta ("via parisi 66" dentro "via parisi fronte 66" no, ma
  // "via gravina" dentro "via gravina 79" si'); due fermate con lo stesso nome nel testo contano entrambe.
  const kept = mentions.filter(
    (mention, index) =>
      !mentions
        .slice(0, index)
        .some((other) => other.start <= mention.start && other.end >= mention.end && (other.start < mention.start || other.end > mention.end))
  );

  const chosen = new Set();
  for (let i = 0; i < kept.length; i += 1) {
    const mention = kept[i];
    const next = kept[i + 1];
    const before = section.slice(Math.max(0, mention.start - 12), mention.start);
    if (next && RANGE_START.test(before) && RANGE_GAP.test(section.slice(mention.end, next.start))) {
      const [low, high] = mention.position <= next.position ? [mention.position, next.position] : [next.position, mention.position];
      for (let p = low; p <= high; p += 1) chosen.add(p);
      i += 1;
      continue;
    }
    chosen.add(mention.position);
  }

  if (ONLY.test(section)) {
    return chosen.size ? ordered.filter((_, position) => !chosen.has(position)).map((stop) => stop.stopId) : [];
  }
  // "Soppresse" spesso sta nell'intestazione, prima di "LINEA ...": si guarda tutto il testo.
  if (!NEGATION.test(section) && !NEGATION.test(plain(text))) return [];
  const skipped = new Set(ordered.filter((_, position) => chosen.has(position)).map((stop) => stop.stopId));

  const covered = new Set(kept.map((mention) => streetOf(ordered[mention.position].raw)).filter(Boolean));
  for (const stop of stops) {
    if (!stop.stopId || skipped.has(stop.stopId)) continue;
    const street = streetOf(stop.name);
    if (!street || covered.has(street)) continue;
    const pattern = new RegExp(`(?<![a-z0-9])${escape(plain(street))}(?![a-z0-9])`, 'g');
    for (const match of section.matchAll(pattern)) {
      if (/^\s*(?:fronte\s+)?\d/.test(section.slice(match.index + match[0].length))) continue;
      const before = section.slice(Math.max(0, match.index - 60), match.index);
      if (DETOUR_BEFORE.test(before) && !/\bnon\b/.test(before.slice(-40))) continue;
      skipped.add(stop.stopId);
      break;
    }
  }
  return [...skipped];
}
