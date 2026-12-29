import '../lib/node-compat.mjs';

const TIME_RE = /^-?(\d{1,2})[:.](\d{2})$/;
const SKIP_RE = /^[-\u2013\u2014]$/;
const CORSA_RE = /CORSA\s*(\d+|UNICA|BIS)/gi;

const ROW_TOLERANCE = 4;
const COLUMN_TOLERANCE = 14;

function clusterValues(values, tolerance) {
  const sorted = [...values].sort((a, b) => a - b);
  const clusters = [];
  for (const value of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && value - last[last.length - 1] <= tolerance) last.push(value);
    else clusters.push([value]);
  }
  return clusters.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
}

function nearestIndex(centers, value, tolerance) {
  let best = -1;
  let bestDelta = Infinity;
  centers.forEach((center, index) => {
    const delta = Math.abs(center - value);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = index;
    }
  });
  return bestDelta <= tolerance ? best : -1;
}

function normaliseTime(raw) {
  const match = TIME_RE.exec(raw);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 27 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function parseServiceDays(label) {
  const text = (label || '').toLowerCase();
  if (!text) return null;
  const noSunday = /no\s+domenic|escluso.*domenic|feriale/.test(text);
  if (/domenic|festiv/.test(text) && !noSunday) return [7];
  if (/da\s+luned[iì]\s+a\s+sabato/.test(text)) return [1, 2, 3, 4, 5, 6];
  if (/da\s+luned[iì]\s+a\s+venerd[iì]/.test(text)) return [1, 2, 3, 4, 5];
  if (/scolastic/.test(text)) return [1, 2, 3, 4, 5, 6];
  if (/sabato/.test(text)) return [6];
  return null;
}

// "CORSA" e il numero a volte sono due testi separati sulla stessa riga: li riunisce.
function joinCorsaNumbers(items) {
  const used = new Set();
  const joined = items.map((item) => {
    if (!/^CORSA$/i.test(item.s)) return item;
    const number = items.find(
      (other) =>
        !used.has(other) &&
        /^(\d+|UNICA|BIS)$/i.test(other.s) &&
        Math.abs(other.y - item.y) <= 2 &&
        other.x >= item.x + item.w - 1 &&
        other.x <= item.x + item.w + 8
    );
    if (!number) return item;
    used.add(number);
    return { ...item, s: `CORSA ${number.s}`, w: number.x + number.w - item.x };
  });
  return joined.filter((item) => !used.has(item));
}

function expandCorsaLabels(item) {
  const labels = [...item.s.matchAll(CORSA_RE)].map((m) => m[1]);
  if (labels.length <= 1) return labels.map((label) => ({ label, x: item.x }));
  const step = item.w / labels.length;
  return labels.map((label, i) => ({ label, x: item.x + step * i }));
}

const repairLigatures = (text) => text.replace(/ּמ/g, 'tt');

async function readPageItems(page) {
  const content = await page.getTextContent();
  return content.items
    .filter((item) => item.str && item.str.trim())
    .map((item) => ({
      s: repairLigatures(item.str.trim()),
      x: item.transform[4],
      y: item.transform[5],
      w: item.width,
      size: Math.abs(item.transform[0]),
    }));
}

function parsePage(pageItems, pageNumber) {
  let items = pageItems;
  const cells = items
    .map((item) => {
      const time = normaliseTime(item.s);
      if (time) return { ...item, time };
      if (SKIP_RE.test(item.s)) return { ...item, time: null, skipped: true };
      return null;
    })
    .filter(Boolean);

  if (cells.length < 4) return null;

  const columns = clusterValues(
    cells.map((c) => c.x),
    COLUMN_TOLERANCE
  );
  const gridLeft = Math.min(...columns) - COLUMN_TOLERANCE;

  const headerTop = Math.max(...items.filter((item) => /CORSA/i.test(item.s)).map((item) => item.y), -Infinity);
  const belowHeader = (item) => !Number.isFinite(headerTop) || item.y < headerTop - ROW_TOLERANCE;

  const split = [];
  for (const item of items) {
    const merged = /^(\d{1,3})(?:\s+(?=\D)|(?=\p{Lu}\p{Ll}))(.+)$/u.exec(item.s);
    if (merged && item.x < gridLeft && belowHeader(item)) {
      const numberWidth = (item.w * merged[1].length) / item.s.length;
      split.push(
        { ...item, s: merged[1], w: numberWidth },
        { ...item, s: merged[2], x: item.x + numberWidth + 3, w: item.w - numberWidth - 3 }
      );
    } else split.push(item);
  }
  items = split;

  const numeric = items.filter((item) => /^\d{1,3}$/.test(item.s) && item.x < gridLeft && belowHeader(item));
  if (numeric.length < 2) return null;

  const anchorLeft = Math.min(...numeric.map((item) => item.x));
  const anchorColumn = numeric.filter((item) => item.x <= anchorLeft + 12);
  const nameLeft = Math.max(...anchorColumn.map((item) => item.x + item.w)) + 2;

  const byRow = new Map();
  for (const item of anchorColumn) {
    const key = Math.round(item.y / ROW_TOLERANCE);
    if (!byRow.has(key) || byRow.get(key).x > item.x) byRow.set(key, item);
  }

  const anchors = [...byRow.values()].map((item) => ({ index: Number(item.s), y: item.y, end: item.x + item.w })).sort((a, b) => b.y - a.y);

  if (anchors.length < 2) return null;

  const stops = anchors.map((anchor, position) => {
    const label = items
      .filter((item) => Math.abs(item.y - anchor.y) <= ROW_TOLERANCE && item.x >= Math.min(nameLeft, anchor.end + 1) && item.x < gridLeft)
      .sort((a, b) => a.x - b.x)
      .map((item) => item.s)
      .join(' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+([),])/g, '$1')
      .trim();
    const index = anchor.index === position + 1 ? anchor.index : position + 1;
    return { index, y: anchor.y, name: label };
  });

  const headerY = Math.max(...anchors.map((a) => a.y)) + 6;
  const corsaLabels = joinCorsaNumbers(items.filter((item) => item.y > headerY))
    .filter((item) => /CORSA/i.test(item.s))
    .flatMap(expandCorsaLabels);
  const corsaCenters = corsaLabels.map((c) => c.x);

  const serviceLabels = items
    .filter((item) => item.y > headerY && parseServiceDays(item.s))
    .map((item) => ({ label: item.s, days: parseServiceDays(item.s), x: item.x, w: item.w }));

  // Le etichette dei giorni stanno centrate sopra un gruppo di colonne, e ogni gruppo ricomincia
  // la numerazione delle corse: la prima colonna di un gruppo puo' trovarsi fuori dall'etichetta.
  const columnLabels = columns.map((columnX) => corsaLabels[nearestIndex(corsaCenters, columnX, 22)] ?? null);
  const groups = [];
  columns.forEach((columnX, index) => {
    const label = columnLabels[index]?.label;
    const number = Number(label);
    const last = groups[groups.length - 1];
    const restarts = last && label != null && (Number.isNaN(number) || (last.number != null && number <= last.number));
    if (!last || restarts) groups.push({ from: columnX, to: columnX, columns: [index], number: Number.isNaN(number) ? null : number });
    else {
      last.to = columnX;
      last.columns.push(index);
      if (!Number.isNaN(number)) last.number = number;
    }
  });
  const groupService = new Map();
  if (groups.length > 1 && serviceLabels.length > 1) {
    for (const group of groups) {
      const center = (group.from + group.to) / 2;
      const overlap = (s) => Math.max(0, Math.min(group.to + COLUMN_TOLERANCE, s.x + s.w) - Math.max(group.from - COLUMN_TOLERANCE, s.x));
      const best = [...serviceLabels].sort(
        (a, b) => overlap(b) - overlap(a) || Math.abs(a.x + a.w / 2 - center) - Math.abs(b.x + b.w / 2 - center)
      )[0];
      for (const index of group.columns) groupService.set(index, best);
    }
  }

  const trips = columns.map((columnX, columnIndex) => {
    const stopTimes = stops.map((stop) => {
      const cell = cells.find((c) => Math.abs(c.y - stop.y) <= ROW_TOLERANCE && Math.abs(c.x - columnX) <= COLUMN_TOLERANCE);
      return {
        stopIndex: stop.index,
        time: cell?.time ?? null,
        served: Boolean(cell?.time),
      };
    });

    const corsa = columnLabels[columnIndex];
    const service =
      groupService.get(columnIndex) ??
      serviceLabels.find((s) => columnX >= s.x - 12 && columnX <= s.x + s.w + 12) ??
      (serviceLabels.length === 1 ? serviceLabels[0] : null);

    return {
      code: corsa ? `Corsa ${corsa.label.toLowerCase()}` : `Corsa ${columnIndex + 1}`,
      order: Number(corsa?.label) || columnIndex + 1,
      page: pageNumber,
      serviceLabel: service?.label ?? null,
      days: service?.days ?? null,
      departure: stopTimes.find((s) => s.time)?.time ?? null,
      stopTimes,
    };
  });

  // Il nome della linea scritto in testa alla pagina ("Linea Melfi"): un PDF puo' contenere piu' linee.
  const titleRow = items.find((item) => /^linea$/i.test(item.s) && item.y > headerY);
  const title = titleRow
    ? items
        .filter((item) => Math.abs(item.y - titleRow.y) <= 3 && item.x > titleRow.x && !/^\(/.test(item.s))
        .sort((a, b) => a.x - b.x)
        .map((item) => item.s)
        .join(' ')
        .trim() || null
    : null;

  return {
    page: pageNumber,
    title,
    stops: stops.map(({ index, name }) => ({ index, name })),
    trips: trips.filter((t) => t.departure).sort((a, b) => a.departure.localeCompare(b.departure)),
  };
}

export async function parseTimetablePdf(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    verbosity: 0,
    isEvalSupported: false,
  });
  const doc = await task.promise;

  const tables = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const page = await doc.getPage(pageNumber);
    const parsed = parsePage(await readPageItems(page), pageNumber);
    if (parsed) tables.push(parsed);
  }
  await task.destroy();
  return tables;
}
