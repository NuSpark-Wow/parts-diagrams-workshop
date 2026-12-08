// The Parts & Diagrams Workshop — "See a Realistic AI Image"
// Needs GEMINI_API_KEY in this Vercel project's Environment Variables.
// Optional: GEMINI_IMAGE_MODEL to match the image model your other tools use.

const { overLimit } = require('./_limits');

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';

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
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ error: 'Missing GEMINI_API_KEY' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const item = String(body.item || '').slice(0, 80);
  const room = String(body.room || '').slice(0, 60);
  if (!item.trim()) return res.status(400).json({ error: 'Pick an item first.' });

  const lim = await overLimit(req, body, 'image');
  if (lim) return res.status(429).json({ error: lim, limit: true });

  let style = 'a photorealistic studio photograph';
  if (/body/i.test(room)) style = 'a clean, non-graphic, photorealistic 3D anatomical model in a textbook style';
  if (/tiny/i.test(room)) style = 'a photorealistic, scientifically accurate 3D render, like a high-quality microscope visualization';

  const prompt = `Create ${style} of a ${item} for a learning tool about how things work. Show the whole object clearly, and if it has important parts hidden inside, show a clean cutaway revealing them. Neutral light background, soft natural lighting, accurate proportions and colors. No text, no labels, no arrows, no logos, no watermarks, no people unless the item is a body part.`;

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
    });
    if (!r.ok) {
      const t = await r.text();
      return res.status(500).json({ error: 'The picture could not be made right now.', detail: t.slice(0, 300) });
    }
    const data = await r.json();
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const img = parts.find(p => p.inlineData || p.inline_data);
    if (!img) return res.status(500).json({ error: 'No picture came back. Please try again.' });
    const inline = img.inlineData || img.inline_data;
    const mime = inline.mimeType || inline.mime_type || 'image/png';
    return res.status(200).json({ image: `data:${mime};base64,${inline.data}` });
  } catch (e) {
    return res.status(500).json({ error: 'The picture could not be made right now.', detail: String(e.message || e).slice(0, 300) });
  }
};
