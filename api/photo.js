// The Parts & Diagrams Workshop — real photo of the item (Brave image search)
// Needs BRAVE_API_KEY in this Vercel project's Environment Variables.

const { overLimit } = require('./_limits');

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];
const PREFERRED = ['wikimedia.org', 'wikipedia.org', 'britannica.com', 'nasa.gov', 'nih.gov', 'si.edu', 'energy.gov', 'nationalgeographic.com', 'howstuffworks.com'];
const BLOCKED = ['pinterest.', 'facebook.', 'instagram.', 'tiktok.', 'x.com', 'twitter.', 'shutterstock.', 'istockphoto.', 'gettyimages.', 'alamy.', 'dreamstime.', '123rf.', 'adobe.com', 'depositphotos.'];

function originOk(req) {
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return false;
  let host = '';
  try { host = new URL(src).hostname; } catch (e) { return false; }
  const ownHost = (req.headers.host || '').split(':')[0];
  if (host === ownHost) return true;
  return ALLOWED_DOMAINS.some(d => host === d || host.endsWith('.' + d));
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on the Learn...Wow! site.' });
  if (!process.env.BRAVE_API_KEY) return res.status(500).json({ error: 'Missing BRAVE_API_KEY' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const item = String(body.item || '').slice(0, 80);
  const room = String(body.room || '').slice(0, 60);
  if (!item.trim()) return res.status(400).json({ error: 'Pick an item first.' });

  // Brave's terms don't allow storing photo results, so each visit searches fresh (nothing is saved)
  const lim = await overLimit(req, body, 'photo');
  if (lim) return res.status(429).json({ error: lim, limit: true });

  let q = item;
  if (/body/i.test(room)) q = `${item} human anatomy model`;
  else if (/tiny/i.test(room)) q = `${item} microscope image`;
  else if (/nature/i.test(room)) q = `${item} nature photo`;
  else q = `${item} photo`;

  try {
    const r = await braveImageFetch({
      method: 'POST',
      headers: { 'X-API-KEY': process.env.BRAVE_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, num: 20, gl: 'us', hl: 'en' })
    });
    if (!r.ok) return res.status(500).json({ error: 'No photo right now.' });
    const data = await r.json();
    let imgs = (data.images || [])
      .filter(i => i.imageUrl && /^https:\/\//.test(i.imageUrl))
      .filter(i => !BLOCKED.some(b => (i.domain || i.link || '').includes(b)))
      .filter(i => !/\.svg(\?|$)/i.test(i.imageUrl))
      .filter(i => !i.imageWidth || i.imageWidth >= 400);
    imgs.sort((a, b) => {
      const pa = PREFERRED.some(p => (a.domain || a.link || '').includes(p)) ? 0 : 1;
      const pb = PREFERRED.some(p => (b.domain || b.link || '').includes(p)) ? 0 : 1;
      return pa - pb;
    });
    const photos = imgs.slice(0, 6).map(i => ({
      url: i.imageUrl,
      title: String(i.title || '').slice(0, 120),
      source: String(i.domain || i.source || '').slice(0, 80),
      link: i.link || ''
    }));
    if (!photos.length) return res.status(404).json({ error: 'No photo found.' });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ photos });
  } catch (e) {
    return res.status(500).json({ error: 'No photo right now.' });
  }
};


// ---------- Brave image search ----------
// Web photos come from Brave Image Search (needs BRAVE_API_KEY in this Vercel project). The answer is put in the
// same shape the code above already reads (images: imageUrl, thumbnailUrl, title, link, domain, source, imageWidth).
// Brave's terms don't allow storing these results, so web photos are never saved or cached.
async function braveImageFetch(opts) {
  const fake = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data), clone() { return fake(status, data); } });
  let q = "", n = 20;
  try { const b = JSON.parse((opts && opts.body) || "{}"); q = String(b.q || ""); n = Math.min(Math.max(parseInt(b.num, 10) || 20, 1), 100); } catch (e) {}
  const key = String(process.env.BRAVE_API_KEY || "").trim();
  if (!key || !q) return fake(key ? 400 : 401, { images: [] });
  const r = await fetch("https://api.search.brave.com/res/v1/images/search?safesearch=strict&count=" + n + "&q=" + encodeURIComponent(q),
    { headers: { "Accept": "application/json", "X-Subscription-Token": key }, signal: (opts && opts.signal) || AbortSignal.timeout(8000) });
  if (!r.ok) return fake(r.status, { images: [] });
  const d = await r.json();
  const images = (d.results || []).map(x => {
    const p = x.properties || {}, t = x.thumbnail || {}; let domain = "";
    try { domain = new URL(x.url).hostname.replace(/^www\./, ""); } catch (e) {}
    return { imageUrl: p.url || "", thumbnailUrl: t.src || "", title: x.title || "", link: x.url || "", domain, source: x.source || domain,
      imageWidth: p.width || t.width || 0, imageHeight: p.height || t.height || 0 };
  });
  return fake(200, { images });
}
