// Ponte fra questo repository e il backend di aspitt.it (worker Cloudflare con database D1, vedi
// sito/BACKEND.md nel repository dell'app). Il worker trova ogni 5 minuti gli avvisi nuovi di MarinoBus,
// ma i PDF non li puo' leggere (pdfjs non entra nei 10 ms di CPU del piano gratuito): li legge qui,
// con lo stesso codice dello scraper (readNoticePages), e gli manda il testo. Manda anche le linee con
// le fermate, che il worker usa per capire quali fermate un avviso sopprime.
//
// Accesso: le API /api/v1/admin/* sono dietro Cloudflare Access. Qui si usa un service token di Access,
// salvato nei secret del repository: ASPITT_ACCESS_ID e ASPITT_ACCESS_SECRET. Senza secret non fa nulla.
// Solo per le prove in locale (worker in Miniflare, http://127.0.0.1): ASPITT_ACCESS_JWT manda un JWT gia' firmato.
import fs from 'node:fs/promises';
import path from 'node:path';
import { readNoticePages } from './scrapers/transport.mjs';

const API = (process.env.ASPITT_API || 'https://aspitt.it').replace(/\/+$/, '');
const DATA_DIR = process.env.ASPITT_DATA_DIR ?? 'dati';
const { ASPITT_ACCESS_ID: ID, ASPITT_ACCESS_SECRET: SECRET, ASPITT_ACCESS_JWT: JWT } = process.env;
const locale = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API);

if (!/^https:\/\//.test(API) && !locale) {
  console.error(`ASPITT_API deve essere https (o http://127.0.0.1 per le prove): ${API}`);
  process.exit(1);
}
const headers = { 'Content-Type': 'application/json', 'User-Agent': 'aspitt-dati (GitHub Action)' };
if (ID && SECRET) {
  headers['CF-Access-Client-Id'] = ID;
  headers['CF-Access-Client-Secret'] = SECRET;
} else if (JWT && locale) {
  headers['Cf-Access-Jwt-Assertion'] = JWT;
} else {
  console.log('Backend non configurato (mancano i secret ASPITT_ACCESS_ID e ASPITT_ACCESS_SECRET): niente da fare.');
  process.exit(0);
}

async function api(metodo, percorso, corpo) {
  const risposta = await fetch(`${API}/api/v1/admin/${percorso}`, {
    method: metodo,
    headers,
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  const testo = await risposta.text();
  let dati = null;
  try {
    dati = JSON.parse(testo);
  } catch {
    // Access risponde con una pagina HTML (login) se il service token non e' valido.
  }
  if (!risposta.ok || !dati) throw new Error(`${metodo} ${percorso}: HTTP ${risposta.status}${dati?.errore ? ` (${dati.errore})` : ''}`);
  return dati;
}

let errori = 0;

// 1. Linee e fermate, dal transport.json firmato in questo repository (il worker ignora un invio uguale al precedente).
const transport = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'transport.json'), 'utf8'));
const linee = (transport.lines ?? []).map((line) => ({
  id: line.id,
  nome: line.name,
  operatore: 'marino',
  fermate: (line.stops ?? []).map((stop) => ({ stopId: stop.stopId, name: stop.name, index: stop.index })),
}));
try {
  const esito = await api('PUT', 'linee', { linee });
  console.log(`Linee: ${esito.linee} ${esito.cambiate ? 'aggiornate' : 'invariate'}`);
} catch (errore) {
  errori += 1;
  console.error(`Linee non inviate: ${errore.message}`);
}

// 2. PDF trovati dal worker e non ancora letti.
let documenti = [];
try {
  documenti = (await api('GET', 'documenti/da-leggere')).documenti ?? [];
} catch (errore) {
  console.error(`Elenco dei PDF non disponibile: ${errore.message}`);
  process.exit(1);
}
console.log(`PDF da leggere: ${documenti.length}`);
for (const documento of documenti) {
  let corpo;
  try {
    const pagine = await readNoticePages(documento.url);
    corpo = { pagine: pagine.slice(0, 10).map((pagina) => String(pagina ?? '').slice(0, 20000)) };
    if (!corpo.pagine.some((pagina) => pagina.trim())) corpo = { errore: 'PDF senza testo (forse solo immagini)' };
  } catch (errore) {
    corpo = { errore: String(errore?.message ?? errore).slice(0, 500) };
  }
  try {
    const esito = await api('POST', `documenti/${documento.id}/testo`, corpo);
    const avvisi = (esito.avvisi ?? []).map((a) => `${a.linea ?? 'generale'}: ${a.stato}${a.dubbi?.length ? ` (${a.dubbi.join(', ')})` : ''}`);
    console.log(`  ${documento.url}\n    ${corpo.errore ? `non leggibile: ${corpo.errore}` : avvisi.join('; ') || 'nessun avviso'}`);
  } catch (errore) {
    errori += 1;
    console.error(`  ${documento.url}: invio non riuscito, ${errore.message}`);
  }
}
process.exit(errori ? 1 : 0);
