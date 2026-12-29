import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEvents, validatePlaces, validateTransport } from '../check-data.mjs';
import { scrapeTransport } from './transport.mjs';
import { scrapeEvents } from './events.mjs';
import { scrapePlaces } from './places.mjs';
import { enrichTransport } from '../lib/arricchisci.mjs';
import { COPY_DIR, usage, writeMissingList } from '../lib/copia-locale.mjs';
import { applyManualNotices, manualAlerts, readManual } from '../lib/avvisi-manuali.mjs';
import { applyPanelEvents, applyPanelNotices, applyPanelPlaces, readPanel } from '../lib/gestionale.mjs';
import { applyRecurringSkips, readRecurring } from '../lib/soppressioni.mjs';
import { freshNotices, keepBrokenLines } from '../lib/linee-tenute.mjs';

const DATA_DIR = process.env.ASPITT_DATA_DIR ?? path.join('src', 'dati');
const SNAPSHOT_DIR = process.env.ASPITT_SNAPSHOT_DIR ?? path.join('data', 'snapshots');

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2));
}

function diffTransport(previous, next) {
  const alerts = [];
  const now = new Date().toISOString();

  if (!previous) {
    return [
      {
        id: 'primo-avvio',
        severity: 'info',
        title: 'Dati caricati per la prima volta',
        body: `Sono state importate ${next.lines.length} linee e ${next.stops.length} fermate.`,
        createdAt: now,
      },
    ];
  }

  const previousLines = new Map(previous.lines.map((l) => [l.id, l]));

  for (const line of next.lines) {
    const before = previousLines.get(line.id);

    if (!before) {
      alerts.push({
        id: `linea-nuova-${line.id}`,
        severity: 'info',
        lineId: line.id,
        title: `Nuova linea: ${line.name}`,
        body: line.route ?? 'Percorso disponibile nella scheda della linea.',
        createdAt: now,
      });
      continue;
    }

    if (before.timetableUrl !== line.timetableUrl || (line.validFrom && before.validFrom && before.validFrom !== line.validFrom)) {
      alerts.push({
        id: `orari-${line.id}-${now.slice(0, 10)}`,
        severity: 'warning',
        lineId: line.id,
        title: `Orari aggiornati: ${line.name}`,
        body: 'L’operatore ha pubblicato un nuovo quadro orario. Controlla le partenze prima di metterti in strada.',
        url: line.timetableUrl,
        createdAt: now,
      });
    }
  }

  return alerts;
}

function settleDate(previous, next) {
  const { generatedAt: before, ...oldBody } = previous ?? {};
  const { generatedAt: _after, ...newBody } = next;
  if (before && JSON.stringify(oldBody) === JSON.stringify(newBody)) next.generatedAt = before;
  else if (!next.generatedAt || (before && next.generatedAt <= before)) next.generatedAt = new Date().toISOString();
  return next;
}

// finish: ritocchi da rifare a ogni giro, anche quando si tengono i dati del giorno prima (avvisi manuali).
async function refresh(name, scrape, validate, enrich, finish) {
  const file = path.join(DATA_DIR, `${name}.json`);
  const previous = await readJson(file);
  let next = null;
  try {
    next = await scrape(previous);
    if (enrich) {
      const fixes = [];
      await enrich(next, fixes);
      for (const message of fixes) console.log(`  corretto: ${message}`);
    }
    finish?.(next);
    const { problems, notes } = validate(next);
    for (const message of notes) console.log(`  nota: ${message}`);
    if (problems.length) throw new Error(problems.join('; '));
    await writeJson(file, settleDate(previous, next));
    return { name, status: 'aggiornato', data: next, previous };
  } catch (err) {
    console.error(`  ${name}: tenuti i dati precedenti (${err.message})`);
    if (!previous) throw new Error(`${name}: nessun dato valido disponibile (${err.message})`);
    if (finish || (name === 'transport' && next)) {
      const data = structuredClone(previous);
      if (name === 'transport') freshNotices(data, next);
      finish?.(data);
      if (JSON.stringify(data) !== JSON.stringify(previous)) {
        await writeJson(file, settleDate(previous, data));
        return { name, status: 'invariato', error: err.message, data, previous };
      }
    }
    // I dati precedenti sono gia' elaborati: rielaborarli rifaceva centinaia di richieste al router
    // stradale e bloccava l'aggiornamento per 30 minuti. Si tengono cosi' come sono.
    return { name, status: 'invariato', error: err.message, data: previous, previous };
  }
}

async function fileInfo(name) {
  const content = await fs.readFile(path.join(DATA_DIR, `${name}.json`));
  const parsed = JSON.parse(content.toString('utf8'));
  return {
    generatedAt: parsed.generatedAt,
    bytes: content.length,
    sha256: crypto.createHash('sha256').update(content).digest('hex'),
  };
}

async function main() {
  const started = Date.now();
  console.log(`Aggiornamento dati Aspitt - ${new Date().toLocaleString('it-IT')}\n`);

  console.log('[1/4] Trasporti');
  // Gli avvisi manuali di una linea entrano anche in transport.json, perche' l'app li legge da li'.
  const manualEntries = await readManual();
  const recurringEntries = await readRecurring();
  const noticePlaces = (await readJson(fileURLToPath(new URL('../data/luoghi-avvisi.json', import.meta.url))))?.luoghi ?? {};
  const italianToday = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  const previousTransport = await readJson(path.join(DATA_DIR, 'transport.json'));
  const panel = await readPanel();
  const previousEvents = await readJson(path.join(DATA_DIR, 'events.json'));
  const previousPlaces = await readJson(path.join(DATA_DIR, 'places.json'));
  const withManual = (data) => {
    for (const message of keepBrokenLines(data, previousTransport)) console.log(`  ${message}`);
    for (const message of applyManualNotices(data, manualEntries, italianToday, noticePlaces)) console.log(`  avviso manuale ${message}`);
    for (const message of applyRecurringSkips(data, recurringEntries)) console.log(`  soppressione ricorrente ${message}`);
    for (const message of applyPanelNotices(data, panel, previousTransport, italianToday)) console.log(`  gestionale ${message}`);
  };
  const transportResult = await refresh('transport', scrapeTransport, validateTransport, enrichTransport, withManual);
  await writeMissingList().catch(() => {});
  if (usage.missing.size) console.log(`  cosa salvare a mano: ${path.join(COPY_DIR, 'DA-SALVARE.txt')}`);

  console.log('\n[2/4] Eventi');
  const eventsResult = await refresh('events', scrapeEvents, validateEvents, null, (data) =>
    applyPanelEvents(data, panel, previousEvents, italianToday)
  );

  console.log('\n[3/4] Luoghi');
  const placesResult = await refresh('places', scrapePlaces, validatePlaces, null, (data) =>
    applyPanelPlaces(data, panel, previousPlaces, transportResult.data.stops)
  );

  console.log('\n[4/4] Avvisi');
  const transport = transportResult.data;
  const alerts = transportResult.status === 'aggiornato' ? diffTransport(transportResult.previous, transport) : [];
  const previousAlerts = (await readJson(path.join(DATA_DIR, 'alerts.json')))?.alerts ?? [];

  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const known = new Set(alerts.map((a) => a.id));
  const today = new Date().toISOString().slice(0, 10);
  const automatic = [
    ...alerts,
    ...previousAlerts.filter(
      (a) => a.source !== 'manuale' && !known.has(a.id) && (a.validUntil ? a.validUntil >= today : a.createdAt >= cutoff)
    ),
  ];
  // Gli avvisi manuali si ricalcolano a ogni giro dal file: toglierli dal file li toglie anche dall'app.
  const manual = manualAlerts(manualEntries, automatic, transport, previousAlerts, italianToday);
  for (const message of manual.log) console.log(`  ${message}`);
  const merged = [...manual.added, ...automatic];

  const alertsFile = path.join(DATA_DIR, 'alerts.json');
  await writeJson(alertsFile, settleDate(await readJson(alertsFile), { generatedAt: new Date().toISOString(), alerts: merged }));

  if (transportResult.status === 'aggiornato' && transportResult.previous) {
    await writeJson(path.join(SNAPSHOT_DIR, `transport-${new Date().toISOString().slice(0, 10)}.json`), transportResult.previous);
  }

  const results = [transportResult, eventsResult, placesResult];
  const manifest = {
    schema: 2,
    checkedAt: new Date().toISOString(),
    files: {
      transport: await fileInfo('transport'),
      events: await fileInfo('events'),
      places: await fileInfo('places'),
      alerts: await fileInfo('alerts'),
    },
    sources: Object.fromEntries(results.map((result) => [result.name, { status: result.status, error: result.error ?? null }])),
  };
  await writeJson(path.join(DATA_DIR, 'manifest.json'), manifest);

  console.log(`\nFatto in ${Math.round((Date.now() - started) / 1000)}s`);
  for (const result of results) console.log(`  ${result.name}: ${result.status}`);
  console.log(`  linee ${transport.lines.length}  fermate ${transport.stops.length}`);
  console.log(`  avvisi attivi ${merged.length} (${alerts.length} nuovi oggi, ${manual.added.length} manuali)`);
}

main().catch((err) => {
  console.error('\nAggiornamento fallito:', err);
  process.exitCode = 1;
});
