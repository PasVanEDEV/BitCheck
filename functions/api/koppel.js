/**
 * Link code: a device that is already connected creates a 6-digit code.
 * A new device uses that code to fetch the connection details once.
 *
 * - A code is valid for 5 minutes and is deleted after it has been fetched once.
 * - Limited number of attempts per IP address (against guessing).
 * - Only requests from the dashboard itself (Origin check).
 * - Contains the new device's own key (not the main key) plus the device number
 *   that key belongs to; the script only gives such a key to the main device.
 */
const CODE_TTL = 300; // seconds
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
  if (!origin || origin !== new URL(request.url).origin) return json({ error: 'Not allowed.' }, 403);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }

  if (body.actie === 'maak') {
    if (!(await binnenLimiet(env, 'maak:' + ip, 10, 900))) return json({ error: 'Too many codes requested. Please try again in 15 minutes.' }, 429);
    const url = String(body.url || '').trim();
    const token = String(body.token || '').trim();
    const apparaat = String(body.apparaat || '');
    if (!geldigeApi(url) || token.length < 8 || token.length > 300) return json({ error: 'Invalid connection details.' }, 400);
    if (apparaat && !/^[a-z0-9]{16}$/.test(apparaat)) return json({ error: 'Invalid connection details.' }, 400);
    let code = '';
    for (let i = 0; i < 5; i++) {
      const c = nieuweCode();
      if (!(await env.KOPPEL.get('code:' + c))) { code = c; break; }
    }
    if (!code) return json({ error: 'Please try again.' }, 503);
    await env.KOPPEL.put('code:' + code, JSON.stringify(apparaat ? { url, token, apparaat } : { url, token }), { expirationTtl: CODE_TTL });
    return json({ code, geldig: CODE_TTL });
  }

  if (body.actie === 'haal') {
    if (!(await binnenLimiet(env, 'haal:' + ip, 8, 900))) return json({ error: 'Too many attempts. Wait 15 minutes and try again.' }, 429);
    const code = String(body.code || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(code)) return json({ error: 'A link code has 6 digits.' }, 400);
    const waarde = await env.KOPPEL.get('code:' + code);
    if (!waarde) return json({ error: 'This code is unknown or has expired. Ask for a new code.' }, 404);
    await env.KOPPEL.delete('code:' + code);
    return json(JSON.parse(waarde));
  }

  return json({ error: 'Unknown action.' }, 400);
}

export const onRequestGet = () => json({ error: 'Method not allowed.' }, 405);
