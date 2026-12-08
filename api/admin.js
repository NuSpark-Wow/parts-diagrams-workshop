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
        return { id, item: m.item || id, approved: !!m.approved, created: m.created || 0, checked: m.checked || null };
      }).sort((a, b) => b.created - a.created);
      return res.status(200).json({ items });
    }

    if (body.action === 'approveAll') {
      const ids = (await kv(['SMEMBERS', PFX + 'index'])) || [];
      for (const i of ids) {
        const raw = await kv(['GET', PFX + 'meta:' + i]);
        let m = {}; try { m = JSON.parse(raw || '{}'); } catch (e) {}
        if (!m.approved) { m.approved = true; await kv(['SET', PFX + 'meta:' + i, JSON.stringify(m)]); }
      }
      return res.status(200).json({ ok: true, count: ids.length });
    }

    const id = norm(body.id);
    if (!id) return res.status(400).json({ error: 'Missing item.' });

    if (body.action === 'get') {
      const raw = await kv(['GET', PFX + 'diagram:' + id]);
      let d = null; try { d = JSON.parse(raw || 'null'); } catch (e) {}
      if (!d || !d.data) return res.status(404).json({ error: 'Not found.' });
      return res.status(200).json({ data: d.data });
    }

    if (body.action === 'review') {
      // The review page sends a picture of the drawing; the AI checks it and we approve or flag it.
      const png = String(body.png || '').replace(/^data:image\/png;base64,/, '');
      if (!png) return res.status(400).json({ error: 'Missing picture.' });
      const parts = (body.parts || []).slice(0, 16).map((p, i) => `${i + 1}. ${String(p).slice(0, 60)}`).join('\n');
      const prompt = `This is an AI-drawn educational cutaway diagram of: ${String(body.item || '').slice(0, 80)}.
Numbered circles mark these parts:
${parts}

Each number has a thin dotted line pointing to its part. Check it like a fair teacher reviewing a clear textbook-style diagram (not a photo). Reply with ONLY a JSON object: {"score": 1-10, "pass": true or false, "issues": ["short issue", ...]}
Pass (score 6 or higher) when: the object is recognizable; the main parts look roughly like what they are and sit in sensible places; each number's dotted line points to the part it names, or close to it; nothing is badly broken, garbled, or blank; it is suitable for kids. A simple, flat style is fine. Fail only for real problems a learner would notice: wrong or missing main parts, lines pointing at the wrong part, an unrecognizable object, or a broken drawing. List at most 3 short issues.`;
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: process.env.WORKSHOP_MODEL || 'claude-sonnet-5-5', max_tokens: 2000, output_config: { effort: 'low' },
          messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }, { type: 'text', text: prompt }] }]
        })
      });
      if (!r.ok) return res.status(500).json({ error: 'Checker error ' + r.status });
      const data = await r.json();
      const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      let v = null; try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch (e) {}
      if (!v) return res.status(500).json({ error: 'Checker reply was unreadable.' });
      const pass = Number(v.score) >= 6;
      const raw = await kv(['GET', PFX + 'meta:' + id]);
      let m = {}; try { m = JSON.parse(raw || '{}'); } catch (e) {}
      m.approved = pass; m.checked = { score: Number(v.score) || 0, issues: (v.issues || []).slice(0, 3), at: Date.now() };
      await kv(['SET', PFX + 'meta:' + id, JSON.stringify(m)]);
      return res.status(200).json({ pass, score: m.checked.score, issues: m.checked.issues });
    }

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
