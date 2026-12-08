// Shared helpers: daily per-visitor limits and saving, using the Upstash database.
// Files starting with "_" in the api folder are helpers, not pages, so Vercel doesn't serve this one.
// Limits can be changed in Vercel Environment Variables (numbers per visitor per day):
//   LIMIT_DRAW (new drawings), LIMIT_QUIZ (new quizzes), LIMIT_PART (new part write-ups),
//   LIMIT_ASK (questions), LIMIT_MORE (Show 4 more), LIMIT_IMAGE (realistic AI images), LIMIT_PHOTO (new photo searches)

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const DEFAULTS = { draw: 5, quiz: 10, part: 40, ask: 15, more: 10, image: 5, photo: 40 };

async function kv(cmd) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const r = await fetch(KV_URL, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) return null;
    return (await r.json()).result;
  } catch (e) { return null; }
}
async function kvGet(key) { const v = await kv(['GET', key]); if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function kvSet(key, val, seconds) {
  if (seconds) await kv(['SET', key, JSON.stringify(val), 'EX', String(seconds)]);
  else await kv(['SET', key, JSON.stringify(val)]);
}

function visitor(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.headers['x-real-ip'] || 'unknown';
}

function isAdmin(body) {
  return !!(process.env.ADMIN_KEY && body && body.adminKey && body.adminKey === process.env.ADMIN_KEY);
}

const MESSAGES = {
  draw: "You've reached today's limit for brand-new drawings. Every item already drawn still opens instantly, so keep exploring, or come back tomorrow.",
  quiz: "Today's quiz limit is reached, but the diagram still works.",
  part: "You've reached today's limit for new part write-ups. Parts already written up still open, or come back tomorrow.",
  ask: "You've reached today's limit for questions. Come back tomorrow to ask more.",
  more: "You've reached today's limit for new suggestions. Come back tomorrow for more.",
  image: "You've reached today's limit for realistic AI images. Come back tomorrow for more.",
  photo: "Photo search limit reached for today."
};

// Returns null when allowed, or a friendly message when the visitor is over today's limit.
async function overLimit(req, body, bucket) {
  if (isAdmin(body)) return null;
  if (!KV_URL || !KV_TOKEN) return null; // no database connected: no limits
  const envName = 'LIMIT_' + bucket.toUpperCase();
  const max = parseInt(process.env[envName] || DEFAULTS[bucket], 10);
  if (!max || max < 0) return null;
  const day = new Date().toISOString().slice(0, 10);
  const key = `pdw:lim:${bucket}:${visitor(req)}:${day}`;
  const n = await kv(['INCR', key]);
  if (n === 1) await kv(['EXPIRE', key, '90000']);
  if (n !== null && n > max) return MESSAGES[bucket] || 'Daily limit reached. Please come back tomorrow.';
  return null;
}

module.exports = { kv, kvGet, kvSet, overLimit, isAdmin };
