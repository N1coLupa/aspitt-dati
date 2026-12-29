import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { noticeStops } from '../lib/avvisi.mjs';
import { addNoticeNames, correctStops, keepOldStops } from '../lib/correzioni.mjs';

const read = () => JSON.parse(fs.readFileSync(new URL('../../dati/transport.json', import.meta.url), 'utf8'));

test('un avviso con piu linee una dopo l altra vale per tutte', () => {
  const { lines } = read();
  const names = lines.map((line) => line.name);
  const text = 'su LINEA OSPEDALE 1 LINEA JESCE LINEA LA MARTELLA saranno SOPPRESSE - Via Treviso 50 - Via Matera 118';
  const stops = (id) => {
    const line = lines.find((item) => item.id === id);
    return noticeStops(text, line.stops, line.name, names);
  };
  assert.ok(stops('ospedale-1').includes('stop-via-treviso-50'));
  assert.ok(stops('linea-jesce').includes('stop-via-matera-118'));
  assert.deepEqual(stops('ospedale-2'), []);
});

test('le correzioni delle fermate si possono ripetere, senza perdere id', () => {
  const data = read();
  const before = data.stops.map((stop) => stop.id);
  const fix = () => {
    correctStops(data);
    keepOldStops(data);
    return JSON.stringify(data);
  };
  assert.equal(fix(), fix());
  const after = new Set(data.stops.map((stop) => stop.id));
  assert.deepEqual(
    before.filter((id) => !after.has(id)),
    []
  );
  for (const line of data.lines) for (const stop of line.stops) assert.ok(stop.lat != null, `${line.id} ${stop.name}`);
});

test('Via Treviso fronte 50 negli avvisi e la fermata Via Treviso 27', () => {
  const line = {
    stops: [{ stopId: 'stop-via-treviso-50' }, { stopId: 'stop-via-treviso-27' }],
    noticeStops: ['stop-via-treviso-50'],
    noticeText: 'saranno SOPPRESSE - Via Treviso 50 - Via Treviso fronte 50',
  };
  addNoticeNames({ lines: [line] });
  assert.deepEqual(line.noticeStops, ['stop-via-treviso-50', 'stop-via-treviso-27']);
});
