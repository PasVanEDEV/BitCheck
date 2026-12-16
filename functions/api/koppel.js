/**
 * Koppelcode: een apparaat dat al verbonden is, maakt een code van 6 cijfers.
 * Een nieuw apparaat haalt met die code eenmalig de verbindingsgegevens op.
 *
 * - Code is 5 minuten geldig en wordt na één keer ophalen gewist.
 * - Per IP-adres beperkt aantal pogingen (tegen raden).
 * - Alleen verzoeken vanaf het dashboard zelf (Origin-controle).
 * - Bevat de eigen sleutel van het nieuwe apparaat (niet de hoofdsleutel) plus het apparaatnummer
 *   waar die sleutel bij hoort; het script geeft zo'n sleutel alleen aan het hoofdapparaat.
 */
const CODE_TTL = 300; // seconden
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function binnenLimiet(env, sleutel, max, venster) {
  const k = 'rl:' + sleutel;
  const n = parseInt((await env.KOPPEL.get(k)) || '0', 10);
  if (n >= max) return false;
  await env.KOPPEL.put(k, String(n + 1), { expirationTtl: venster });
  return true;
}

function geldigeApi(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'script.google.com';
  } catch { return false; }
}

function nieuweCode() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return String(a[0] % 1000000).padStart(6, '0');
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) return json({ error: 'Niet toegestaan.' }, 403);
  const ip = request.headers.get('CF-Connecting-IP') || 'onbekend';

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Ongeldig verzoek.' }, 400); }

  if (body.actie === 'maak') {
    if (!(await binnenLimiet(env, 'maak:' + ip, 10, 900))) return json({ error: 'Te veel codes aangevraagd. Probeer het over een kwartier opnieuw.' }, 429);
    const url = String(body.url || '').trim();
    const token = String(body.token || '').trim();
    const apparaat = String(body.apparaat || '');
    if (!geldigeApi(url) || token.length < 8 || token.length > 300) return json({ error: 'Ongeldige verbindingsgegevens.' }, 400);
    if (apparaat && !/^[a-z0-9]{16}$/.test(apparaat)) return json({ error: 'Ongeldige verbindingsgegevens.' }, 400);
    let code = '';
    for (let i = 0; i < 5; i++) {
      const c = nieuweCode();
      if (!(await env.KOPPEL.get('code:' + c))) { code = c; break; }
    }
    if (!code) return json({ error: 'Probeer het opnieuw.' }, 503);
    await env.KOPPEL.put('code:' + code, JSON.stringify(apparaat ? { url, token, apparaat } : { url, token }), { expirationTtl: CODE_TTL });
    return json({ code, geldig: CODE_TTL });
  }

  if (body.actie === 'haal') {
    if (!(await binnenLimiet(env, 'haal:' + ip, 8, 900))) return json({ error: 'Te vaak geprobeerd. Wacht een kwartier en probeer het opnieuw.' }, 429);
    const code = String(body.code || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(code)) return json({ error: 'Een koppelcode bestaat uit 6 cijfers.' }, 400);
    const waarde = await env.KOPPEL.get('code:' + code);
    if (!waarde) return json({ error: 'Deze code is onbekend of verlopen. Vraag een nieuwe code aan.' }, 404);
    await env.KOPPEL.delete('code:' + code);
    return json(JSON.parse(waarde));
  }

  return json({ error: 'Onbekende actie.' }, 400);
}

export const onRequestGet = () => json({ error: 'Methode niet toegestaan.' }, 405);
