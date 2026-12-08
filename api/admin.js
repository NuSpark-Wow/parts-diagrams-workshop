// The Parts & Diagrams Workshop — review saved drawings (for Paul only)
// Needs ADMIN_KEY (any password you choose) and the Upstash database connected to this project.

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const PFX = 'pdw:v1:';
const norm = s => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

async function kv(cmd) {
  const r = await fetch(KV_URL, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  if (!r.ok) throw new Error('Database error ' + r.status);
  return (await r.json()).result;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.ADMIN_KEY) return res.status(500).json({ error: 'Add ADMIN_KEY in Vercel first.' });
  if (!KV_URL || !KV_TOKEN) return res.status(500).json({ error: 'Connect the Upstash database to this project first.' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (body.key !== process.env.ADMIN_KEY) return res.status(401).json({ error: 'Wrong admin key.' });

  try {
    if (body.action === 'list') {
      const ids = (await kv(['SMEMBERS', PFX + 'index'])) || [];
      if (!ids.length) return res.status(200).json({ items: [] });
      const metas = await kv(['MGET', ...ids.map(id => PFX + 'meta:' + id)]);
      const items = ids.map((id, i) => {
        let m = {}; try { m = JSON.parse(metas[i] || '{}'); } catch (e) {}
        return { id, item: m.item || id, approved: !!m.approved, created: m.created || 0 };
      }).sort((a, b) => b.created - a.created);
      return res.status(200).json({ items });
    }

    const id = norm(body.id);
    if (!id) return res.status(400).json({ error: 'Missing item.' });

    if (body.action === 'approve' || body.action === 'unapprove') {
      const raw = await kv(['GET', PFX + 'meta:' + id]);
      let m = {}; try { m = JSON.parse(raw || '{}'); } catch (e) {}
      m.approved = body.action === 'approve';
      await kv(['SET', PFX + 'meta:' + id, JSON.stringify(m)]);
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'delete') {
      // remove the drawing, its facts, its part write-ups and its review entry, so it gets redrawn next time
      let cursor = '0'; const partKeys = [];
      do {
        const out = await kv(['SCAN', cursor, 'MATCH', PFX + 'part:' + id + ':*', 'COUNT', '200']);
        cursor = String(out[0]); partKeys.push(...(out[1] || []));
      } while (cursor !== '0');
      await kv(['DEL', PFX + 'diagram:' + id, PFX + 'meta:' + id, PFX + 'facts:' + id, PFX + 'quiz:' + id, PFX + 'photo:' + id, ...partKeys]);
      await kv(['SREM', PFX + 'index', id]);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e).slice(0, 200) });
  }
};
