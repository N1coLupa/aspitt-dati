import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPanelEvents, applyPanelNotices, applyPanelPlaces, readPanel } from '../lib/gestionale.mjs';

const today = '2026-12-29';
const marino = 'https://marinobusurbano.it/avviso.pdf';
const notice = (more = {}) => ({
  id: 'm-prova',
  lineId: 'linea-ovest',
  title: 'Deviazione',
  severity: 'info',
  noticeUrl: 'https://aspitt.it/avvisi/m-prova/',
  noticeFrom: today,
  noticeUntil: '2026-12-31',
  noticeStart: null,
  noticeEnd: null,
  noticeWindows: null,
  noticeStops: [],
  noticeOnlyAt: null,
  noticeText: 'Deviazione per lavori.',
  ...more,
});
const line = (more = {}) => ({ id: 'linea-ovest', noticeUrl: null, moreNotices: null, noticeStops: [], ...more });
const site = { noticeUrl: marino, noticeFrom: today, noticeUntil: today, noticeText: 'Dal sito' };
const panel = (more = {}) => ({ avvisi: [], nascosti: [], eventi: [], luoghi: [], ...more });
const event = (more = {}) => ({
  id: 'gestionale-evento-0a1b2c3d',
  title: 'Concerto',
  url: 'https://aspitt.it/',
  startDate: today,
  endDate: today,
  categories: ['cultura'],
  ...more,
});
const place = (more = {}) => ({
  id: 'gestionale-luogo-0a1b2c3d',
  name: 'Luogo',
  description: 'Una prova.',
  lat: 40.8271,
  lon: 16.5524,
  categories: ['cultura'],
  ...more,
});

test('avviso del gestionale: solo, insieme a quello del sito, tolto quando sparisce', () => {
  const alone = { lines: [line()] };
  applyPanelNotices(alone, panel({ avvisi: [notice()] }), null, today);
  assert.equal(alone.lines[0].noticeUrl, notice().noticeUrl);
  assert.equal(alone.lines[0].moreNotices, null);

  const both = { lines: [line(site)] };
  applyPanelNotices(both, panel({ avvisi: [notice()] }), null, today);
  assert.equal(both.lines[0].noticeUrl, marino);
  assert.equal(both.lines[0].moreNotices[0].noticeUrl, notice().noticeUrl);
  applyPanelNotices(both, panel({ avvisi: [notice()] }), null, today);
  assert.equal(both.lines[0].moreNotices.length, 1);
  applyPanelNotices(both, panel(), null, today);
  assert.equal(both.lines[0].moreNotices, null);
  assert.equal(both.lines[0].noticeUrl, marino);
});

test('server muto: restano le voci di prima, quelle scadute no', () => {
  const previous = { lines: [line({ ...notice(), id: 'linea-ovest' })], generalNotices: [notice({ lineId: null }), notice({ noticeUntil: '2026-12-01' })] };
  const next = { lines: [line()] };
  applyPanelNotices(next, null, previous, today);
  assert.equal(next.lines[0].noticeUrl, notice().noticeUrl);
  assert.equal(next.generalNotices.length, 1);
  const late = { lines: [line()] };
  applyPanelNotices(late, null, previous, '2027-02-01');
  assert.equal(late.lines[0].noticeUrl, null);
  assert.equal('generalNotices' in late, false);
  const events = { events: [event({ id: 'comune-1' })] };
  applyPanelEvents(events, null, { events: [event(), event({ id: 'comune-2' })] }, today);
  assert.deepEqual(events.events.map((e) => e.id), ['gestionale-evento-0a1b2c3d', 'comune-1']);
});

test('avviso scartato o concluso nel gestionale: esce dalla linea giusta', () => {
  const data = { lines: [line(site), line({ ...site, id: 'linea-jesce' })] };
  applyPanelNotices(data, panel({ nascosti: [{ lineId: 'linea-ovest', url: marino }] }), null, today);
  assert.equal(data.lines[0].noticeUrl, null);
  assert.deepEqual(data.lines[0].noticeStops, []);
  assert.equal(data.lines[1].noticeUrl, marino);
  const pages = { lines: [line({ ...site, noticeUrl: `${marino}#page=2` })] };
  applyPanelNotices(pages, panel({ nascosti: [{ lineId: 'linea-ovest', url: `${marino}#page=1` }] }), null, today);
  assert.equal(pages.lines[0].noticeUrl, `${marino}#page=2`);
});

test('voci non valide: saltate senza fermare le altre', () => {
  const data = { lines: [line()] };
  const wrong = [
    notice({ noticeUrl: 'https://altro.it/avvisi/m-prova/' }),
    notice({ noticeText: '' }),
    notice({ noticeUntil: '2026-13-40' }),
    notice({ noticeStart: '25:00' }),
    null,
  ];
  applyPanelNotices(data, panel({ avvisi: [...wrong, notice()] }), null, today);
  assert.equal(data.lines[0].moreNotices, null);
  assert.equal(data.lines[0].noticeUrl, notice().noticeUrl);
  const events = { events: [] };
  applyPanelEvents(events, panel({ eventi: [event({ url: 'http://x.it' }), event({ categories: [] }), event({ endDate: '2026-12-01', startDate: '2026-12-01' }), event()] }), null, today);
  assert.equal(events.events.length, 1);
  const places = { places: [] };
  applyPanelPlaces(places, panel({ luoghi: [place({ lat: 45 }), place({ description: null }), place()] }), null, [
    { id: 'stop-a', name: 'A', lines: ['linea-ovest'], lat: 40.8272, lon: 16.5524 },
    { id: 'stop-b', name: 'B', lines: [], lat: 40.9, lon: 16.5524 },
  ]);
  assert.equal(places.places.length, 1);
  assert.deepEqual(places.places[0].nearbyStops.map((s) => s.stopId), ['stop-a']);
});

test('lettura: errori e formati sconosciuti danno null', async () => {
  const answer = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 404, json: async () => body });
  assert.equal(await readPanel(answer({}, false)), null);
  assert.equal(await readPanel(answer({ versione: 2 })), null);
  assert.equal(
    await readPanel(async () => {
      throw new Error('rete');
    }),
    null
  );
  assert.deepEqual(await readPanel(answer({ versione: 1, eventi: 'no' })), panel());
});
