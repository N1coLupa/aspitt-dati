import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasInvertedTimes, knownPlace, noticeOnlyAt, noticeTimes, noticeWindows } from '../lib/avvisi.mjs';
import { listedDays } from '../lib/dates-it.mjs';

// Comunicazione FAL del 7/12/2026: "dalle ore 8.31 alle ore 8.16" e' l'orario del bus anticipato, non una fascia.
const FAL =
  'nelle giornate del 5, 12, 19 dicembre 2026 e 2 gennaio 2027, saranno apportate le modifiche ... Treno n. 14 Matera Sud – Altamura delle ore 8.31; ' +
  'BUS SOSTITUTIVO – TRENO N. 14 dalle ore 8.31 alle ore 8.16 Matera Sud partenza ore 8.16; BUS SOSTITUTIVO – TRENO N. 18 dalle ore 9.57 alle ore 9.42.';

test('intervalli orari rovesciati: non sono fasce', () => {
  assert.deepEqual(noticeWindows(FAL), []);
  assert.deepEqual(noticeTimes(FAL), { from: null, to: null });
  assert.equal(hasInvertedTimes(FAL), true);
  assert.deepEqual(noticeWindows('dalle 09:00 alle 13:00 e dalle 14:30 alle 17:30'), [
    { start: '09:00', end: '13:00' },
    { start: '14:30', end: '17:30' },
  ]);
  assert.deepEqual(noticeTimes('dalle 22:00 alle 05:00'), { from: '22:00', to: '05:00' });
  assert.equal(hasInvertedTimes('dalle 13:00 alle 23:00'), false);
});

test('giorni elencati con il nome del mese', () => {
  const ref = new Date('2026-12-07T12:00:00');
  assert.deepEqual(listedDays(FAL, ref), ['2026-12-05', '2026-12-12', '2026-12-19', '2027-01-02']);
  assert.deepEqual(listedDays('Soppressione treni giorni 5 – 12 – 19 dicembre e 2 gennaio 2027', ref), [
    '2026-12-05',
    '2026-12-12',
    '2026-12-19',
    '2027-01-02',
  ]);
  assert.deepEqual(listedDays('il 18 dicembre', ref), []);
  assert.deepEqual(listedDays('dal 5 al 12 dicembre', ref), []);
  assert.deepEqual(listedDays('il giorno 23.10.26 e il giorno 27.10.26', ref), ['2026-10-23', '2026-10-27']);
});

test("unica fermata: il nome senza l'indirizzo, e il luogo noto anche con l'indirizzo", () => {
  assert.equal(noticeOnlyAt('unica fermata presso il Bar Casablanca, in Corso Di Vittorio 230.'), 'Bar Casablanca');
  assert.equal(noticeOnlyAt('un’unica fermata presso il BAR CASABLANCA in Corso Di Vittorio 230'), 'Bar Casablanca');
  assert.equal(noticeOnlyAt("un'unica fermata presso il BAR CASABLANCA"), 'Bar Casablanca');
  const luoghi = { 'bar casablanca': { nome: 'Bar Casablanca' } };
  assert.equal(knownPlace(luoghi, 'Bar Casablanca, in Corso Di Vittorio 230')?.nome, 'Bar Casablanca');
  assert.equal(knownPlace(luoghi, 'Bar Casablanca Corso Di Vittorio 230')?.nome, 'Bar Casablanca');
  assert.equal(knownPlace(luoghi, 'Bar Casablancas'), null);
});
