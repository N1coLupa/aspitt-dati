import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyManualNotices } from '../lib/avvisi-manuali.mjs';

const melfi = () => ({
  lines: [
    {
      id: 'linea-melfi',
      name: 'Linea Melfi',
      noticeUrl: null,
      stops: [
        { stopId: 'stop-altamura-via-centonze-antonia', name: 'ALTAMURA | Via Centonze Antonia', index: 1 },
        { stopId: 'stop-gravina-via-bari', name: 'GRAVINA | Via Bari', index: 2 },
        { stopId: 'stop-gravina-piazza-scacchi', name: 'GRAVINA | Piazza Scacchi', index: 3 },
        { stopId: 'stop-spinazzola-via-a-grandi', name: 'SPINAZZOLA | Via A. Grandi', index: 4 },
      ],
    },
  ],
});
const voce = {
  titolo: 'Unica fermata a Gravina il 18 dicembre',
  testo: 'Il 18.12.2026 dalle 13:00 alle 23:00, a Gravina in Puglia la Linea Melfi farà un’unica fermata presso il Bar Casablanca.',
  linea: 'linea-melfi',
  fino: '2026-12-18',
};
const luoghi = {
  'bar casablanca': { nome: 'Bar Casablanca', indirizzo: 'Corso Giuseppe Di Vittorio 230, Gravina in Puglia', comune: 'Gravina', lat: 40.8276, lon: 16.42213 },
};

test("l'unica fermata si cerca nel testo, non nel titolo", () => {
  const transport = melfi();
  applyManualNotices(transport, [voce], '2026-12-14');
  const [line] = transport.lines;
  assert.equal(line.noticeOnlyAt.name, 'Bar Casablanca');
  assert.notEqual(line.noticeOnlyAt.name, 'Gravina il 18 dicembre');
  assert.equal(line.noticeFrom, '2026-12-18');
  assert.equal(line.noticeStart, '13:00');
});

test('con il luogo noto: posizione e fermate del comune saltate', () => {
  const transport = melfi();
  applyManualNotices(transport, [voce], '2026-12-14', luoghi);
  const [line] = transport.lines;
  assert.deepEqual(line.noticeOnlyAt, { name: 'Bar Casablanca', address: luoghi['bar casablanca'].indirizzo, lat: 40.8276, lon: 16.42213 });
  assert.deepEqual(line.noticeStops, ['stop-gravina-via-bari', 'stop-gravina-piazza-scacchi']);
});

test("se l'unica fermata e' solo nel titolo, nessun luogo inventato", () => {
  const transport = melfi();
  applyManualNotices(transport, [{ ...voce, testo: 'Il 18.12.2026 la Linea Melfi cambia le fermate a Gravina.' }], '2026-12-14');
  assert.equal(transport.lines[0].noticeOnlyAt, null);
});

test("unica fermata con l'indirizzo dopo il nome: si riconosce il luogo noto", () => {
  const transport = melfi();
  const testo = voce.testo.replace('Bar Casablanca.', 'Bar Casablanca, in Corso Di Vittorio 230.');
  applyManualNotices(transport, [{ ...voce, testo }], '2026-12-14', luoghi);
  const [line] = transport.lines;
  assert.equal(line.noticeOnlyAt.name, 'Bar Casablanca');
  assert.equal(line.noticeOnlyAt.lat, 40.8276);
  assert.deepEqual(line.noticeStops, ['stop-gravina-via-bari', 'stop-gravina-piazza-scacchi']);
});
