// The Parts & Diagrams Workshop — AI helper
// Modes: diagram (draw a new item), part (details for one part), facts (Did you know?), more (4 more items), ask (questions)
// Needs ANTHROPIC_API_KEY in this Vercel project's Environment Variables.
// Saving (so each item is drawn only once): connect the learnwow-usage Upstash database to this project
// (it adds KV_REST_API_URL and KV_REST_API_TOKEN). Without it, the tool still works, it just redraws every time.

const { overLimit } = require('./_limits');

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];

const MODEL = process.env.WORKSHOP_MODEL || 'claude-sonnet-5-5';        // draws the diagrams (each item is drawn once, then saved). Set WORKSHOP_MODEL to try another model.
const FAST_MODEL = process.env.WORKSHOP_FAST_MODEL || 'claude-haiku-5-5'; // part details, 4 more, questions

function originOk(req) {
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return false;
  let host = '';
  try { host = new URL(src).hostname; } catch (e) { return false; }
  const ownHost = (req.headers.host || '').split(':')[0];
  if (host === ownHost) return true;
  return ALLOWED_DOMAINS.some(d => host === d || host.endsWith('.' + d));
}

const VOICE = `You write for The Parts & Diagrams Workshop, part of Learn...Wow!. Readers range from about age 10 to adults, so use ONE level: clear, warm, and complete. Use the real terms (compressor, refrigerant, ventricle) and explain each one in plain English the first time, with the key term wrapped in <b></b>. No baby talk, no jargon without a definition. Use US spelling. Give temperatures in both °F and °C. Never use the word "free". Only state facts that are well established; if something varies by model or type, say so.`;

async function callClaude(model, system, user, maxTokens) {
  const send = async (withEffort) => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify(Object.assign(
      { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] },
      // low effort keeps "thinking" short, so the reply budget goes to the actual answer
      withEffort ? { output_config: { effort: process.env.WORKSHOP_EFFORT || 'low' } } : {}
    ))
  });
  let r = await send(true);
  if (r.status === 400) {
    const t = await r.text();
    if (/effort|output_config/i.test(t)) r = await send(false); // model doesn't take the effort setting
    else throw new Error('AI error 400: ' + t.slice(0, 300));
  }
  if (!r.ok) {
    const t = await r.text();
    throw new Error('AI error ' + r.status + ': ' + t.slice(0, 300));
  }
  const data = await r.json();
  if (data.stop_reason === 'max_tokens') throw new Error('TOO_LONG: reply was cut off');
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
  if (!text.trim()) throw new Error('Empty reply (stop: ' + data.stop_reason + ', blocks: ' + (data.content || []).map(c => c.type).join(',') + ')');
  return text;
}

function parseJSON(text) {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error('No JSON in reply');
  return JSON.parse(text.slice(a, b + 1));
}


// ---------- Saved drawings (Upstash Redis via REST) ----------
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const PFX = 'pdw:v1:';
const norm = s => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
async function kv(cmd) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const r = await fetch(KV_URL, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) return null;
    const j = await r.json();
    return j.result;
  } catch (e) { return null; }
}
async function kvGet(key) { const v = await kv(['GET', key]); if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function kvSet(key, val) { await kv(['SET', key, JSON.stringify(val)]); }

function clip(s, n) { return String(s || '').slice(0, n); }

// Ask for JSON, and if the reply isn't clean JSON, ask once more with stricter wording
async function callJSON(model, system, user, maxTokens) {
  const strict = '\n\nIMPORTANT: Your whole reply must be ONE valid JSON object, starting with { and ending with }. No words before or after it. Inside text values, use single quotes instead of double quotes.';
  // attempt 1: chosen model; attempt 2: same model, stricter; attempt 3: backup to the drawing model
  const plan = [[model, false], [model, true]];
  if (model !== MODEL) plan.push([MODEL, true]);
  let last = '', skip = null;
  for (const [m, isStrict] of plan) {
    if (m === skip) continue;
    try {
      const text = await callClaude(m, system + (isStrict ? strict : ''), user + (isStrict ? strict : ''), maxTokens);
      try { return parseJSON(text); } catch (e) { last = 'Reply was not JSON: ' + text.slice(0, 150); }
    } catch (e) { last = String(e.message || e); if (last.startsWith('TOO_LONG')) skip = m; }
  }
  throw new Error(last);
}

const DIAGRAM_SYSTEM = `${VOICE}

You draw one interactive diagram of a single object that has several parts. Reply with ONLY a JSON object, no other text.

If the request is not a single physical object or living thing with parts you can point to (for example a whole city, a power plant, an idea), or it is a weapon, drug equipment, or anything unsafe or inappropriate for kids, reply with {"error":"one friendly sentence explaining why, and a suggestion of a similar object that would work"}.

JSON shape:
{
 "name": "Object name, Title Case",
 "bigIdea": "3-4 sentences: what this object is for and the one big idea of how its parts work together. Key terms in <b></b>.",
 "chain": ["p1","p2", ...],
 "steps": ["2-3 word label for each chain step, same order as chain"],
 "parts": [{"id":"p1","name":"Part name","short":"One sentence on what it does."}],
 "views": [{"name":"Side cutaway","svg":"<svg ...>...</svg>","badges":[{"id":"p1","x":120,"y":80}]}]
}

Rules:
- 6 to 10 parts, the ones that matter most for how it works.
- "chain" lists, in order, the parts that work one after another (what each needs before it can work, and what happens next because it worked). Keep the chain INSIDE the object: it starts where the object meets the outside world (a plug, a charged battery, light, food going in) and does not go further upstream. Parts that help but are not in the sequence (a case, a seal, a frame) are left out of "chain" but still listed in "parts". If the object has no real sequence, put the 3 to 6 parts that best show cause and effect in "chain".
- 1 view. Add a second view only if the object truly cannot be understood without it (rare).
- Each svg: viewBox="0 0 400 400", no width or height attributes, xmlns="http://www.w3.org/2000/svg".
- STYLE: a clear, attractive textbook cutaway, richer than an icon but quick to draw.
  * Fill most of the 400 x 400 space. Accurate proportions and real-world colors (metals in grays, copper in orange-brown, plastics in the object's real colors, natural tones for bodies and plants).
  * Show a CUTAWAY where the object has hidden insides: part of the shell cut open so the inside parts show in place, with the cut edge as a darker band.
  * Depth with 2 tones per main shape (base plus a darker shadow side or lighter highlight strip). Up to 4 <linearGradient> definitions inside <defs> for rounded or metal surfaces.
  * A few telling details (screws, wires, gear teeth, vents, coil windings, veins), not hundreds.
  * Thin outlines (stroke-width 1) in a darker shade of each part's color. One very light background shape.
  * About 90 to 150 elements total. Keep the SVG COMPACT: whole numbers only, no line breaks or indentation inside the svg string, short ids (g1, g2).
  * NO <text> elements, NO scripts, NO images, NO filters, NO masks, NO <use>.
- Wrap all the shapes of each part in <g id="p1">...</g> using the part id, so tapping and highlighting works. Every part in "parts" must have its own group in at least one view.
- badges: one per part shown in that view, at a spot next to the part (not covering it), inside x 16-384 and y 16-384, and at least 24 units apart from each other.
- For the human body: clean, non-graphic, textbook style. For medical devices: how it works only, never medical advice.`;

const PART_SYSTEM = `${VOICE}

Explain one part of an object for an interactive diagram. Reply with ONLY a JSON object:
{
 "bigPicture": "3-4 sentences: this part's role in the whole object and why it matters, so the reader never thinks 'who cares'.",
 "needs": "3-4 sentences: what this part needs before it can do its job (from the part before it in the chain, or from outside the object).",
 "does": {
   "standard": "3-4 sentences: what it does and how.",
   "simple": "1-2 short, plain sentences.",
   "detail": "5-6 sentences: the how and the science behind it, materials, how it has changed, and a surprising fact."
 },
 "then": "3-4 sentences: what happens next because this part worked.",
 "ifBroke": "3-4 sentences: what goes wrong if it fails, and the signs someone might notice."
}
Key terms in <b></b>. Stay inside the object; do not go far upstream (no power plants). For body parts and medical devices: education only, never medical advice, and keep "ifBroke" calm and general (mention seeing a doctor where it fits).`;

const MORE_SYSTEM = `You suggest objects for The Parts & Diagrams Workshop, a learning tool where each item is a single object with several parts you can point to (nothing as big as a building, no systems, no weapons). Reply with ONLY JSON: {"items":["Item","Item","Item","Item"]}. Exactly 4 new items that fit the subtopic, are not in the existing list, and are interesting for ages 10 to adult. Title Case, 1 to 4 words each.`;

const FACTS_SYSTEM = `You write a quick quiz for a learning tool, shown while a diagram loads: each question appears for a few seconds, then its answer. Reply with ONLY a JSON object, starting with { : {"qa":[{"q":"...?","a":"..."}, ...]}. Never reply in plain sentences, even if the search results are thin; just use well-established facts.
Give exactly 15 question-and-answer pairs about the object: history and inventors, how it works, surprising numbers and records, what it's made of, and everyday surprises. Mix easy and tricky ones, and make people want to guess.
- Each question: 6 to 14 words, ending with a question mark.
- Each answer: one sentence of 8 to 20 words that gives the answer plus a little "wow" detail.
- Only true, well-established facts. No made-up numbers; if unsure, leave it out. No two pairs about the same thing.
US spelling, temperatures in °F and °C. Fun for ages 10 to adult. For body parts and medical devices: education only, nothing scary or graphic.`;

const ASK_SYSTEM =`${VOICE}

You answer a learner's question about an object shown in an interactive parts diagram. Reply with ONLY JSON: {"answer":"..."}. Write 3-6 sentences in plain English with key terms in <b></b>. If the question is unclear, ask one short clarifying question instead. If it's unrelated to the object, answer briefly and kindly steer back. For body parts and medical devices: education only, never medical advice.`;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on the Learn...Wow! site.' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'Missing ANTHROPIC_API_KEY' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const mode = body.mode;

  try {
    if (mode === 'diagram') {
      const item = clip(body.item, 80);
      if (!item.trim()) return res.status(400).json({ error: 'Pick an item first.' });
      const where = body.room ? ` It belongs in the room "${clip(body.room, 60)}"${body.sub ? `, subtopic "${clip(body.sub, 60)}"` : ''}.` : '';
      const key = PFX + 'diagram:' + norm(item);
      const saved = await kvGet(key);
      if (saved && saved.data) {
        const meta = await kvGet(PFX + 'meta:' + norm(item));
        return res.status(200).json(Object.assign({}, saved.data, { _meta: { saved: true, approved: !!(meta && meta.approved) } }));
      }
      const lim = await overLimit(req, body, 'draw');
      if (lim) return res.status(429).json({ error: lim, limit: true });
      const d = await callJSON(MODEL, DIAGRAM_SYSTEM, `Draw: ${item}.${where}`, 16000);
      if (!d.error && Array.isArray(d.parts) && d.parts.length && Array.isArray(d.views) && d.views.length && d.views[0].svg) {
        await kvSet(key, { item, data: d });
        await kvSet(PFX + 'meta:' + norm(item), { item: d.name || item, approved: false, created: Date.now() });
        await kv(['SADD', PFX + 'index', norm(item)]);
      }
      return res.status(200).json(Object.assign({}, d, { _meta: { saved: false, approved: false } }));
    }

    if (mode === 'part') {
      const user = `Object: ${clip(body.item, 80)}
All parts: ${clip((body.parts || []).join(', '), 600)}
Chain order: ${clip((body.chain || []).join(' -> '), 400)}
Part to explain: ${clip(body.part, 80)}
Part before it in the chain: ${clip(body.prev || 'none (it starts the chain or works alongside it)', 80)}
Part after it in the chain: ${clip(body.next || 'none', 80)}`;
      const key = PFX + 'part:' + norm(body.item) + ':' + norm(body.part);
      const saved = await kvGet(key);
      if (saved) return res.status(200).json(saved);
      const limP = await overLimit(req, body, 'part');
      if (limP) return res.status(429).json({ error: limP, limit: true });
      const j = await callJSON(FAST_MODEL, PART_SYSTEM, user, 5000);
      if (j && j.bigPicture && j.does) await kvSet(key, j);
      return res.status(200).json(j);
    }

    if (mode === 'more') {
      const user = `Room: ${clip(body.room, 60)}
Subtopic: ${clip(body.sub, 60)}
Existing items: ${clip((body.existing || []).join(', '), 1200)}`;
      const limM = await overLimit(req, body, 'more');
      if (limM) return res.status(429).json({ error: limM, limit: true });
      return res.status(200).json(await callJSON(FAST_MODEL, MORE_SYSTEM, user, 1500));
    }

    if (mode === 'facts') {
      const item = clip(body.item, 80);
      if (!item.trim()) return res.status(400).json({ error: 'Pick an item first.' });
      const fkey = PFX + 'quiz:' + norm(item);
      const savedFacts = await kvGet(fkey);
      if (savedFacts && Array.isArray(savedFacts.qa) && savedFacts.qa.length) return res.status(200).json(savedFacts);
      const limQ = await overLimit(req, body, 'quiz');
      if (limQ) return res.status(429).json({ error: limQ, limit: true });
      // Ground the facts in a quick Brave web search when BRAVE_API_KEY is set (the search results themselves are not saved)
      let sources = '';
      if (process.env.BRAVE_API_KEY) {
        try {
          const s = await fetch('https://api.search.brave.com/res/v1/web/search?count=10&safesearch=strict&q=' + encodeURIComponent(`${item} interesting facts history how it works`), {
            headers: { 'Accept': 'application/json', 'X-Subscription-Token': String(process.env.BRAVE_API_KEY).trim() },
            signal: AbortSignal.timeout(8000)
          });
          if (s.ok) {
            const sj = await s.json();
            const bits = [];
            ((sj.web && sj.web.results) || []).forEach(o => { const d = String(o.description || '').replace(/<[^>]*>/g, ''); if (d) bits.push(`${d} (${(o.url || '').replace(/^https?:\/\//, '').split('/')[0]})`); });
            sources = bits.slice(0, 10).join('\n');
          }
        } catch (e) { /* facts still work without search */ }
      }
      const user = sources
        ? `Object: ${item}\n\nSearch results to base the quiz on (use facts supported here, or that are very well established; skip anything doubtful):\n${clip(sources, 4000)}`
        : `Object: ${item}`;
      const fj = await callJSON(FAST_MODEL, FACTS_SYSTEM, user, 4000);
      if (fj && Array.isArray(fj.qa)) fj.qa = fj.qa.filter(x => x && x.q && x.a).slice(0, 15);
      if (fj && Array.isArray(fj.qa) && fj.qa.length) await kvSet(fkey, fj);
      return res.status(200).json(fj);
    }

    if (mode === 'ask') {
      const q = clip(body.question, 600);
      if (!q.trim()) return res.status(400).json({ error: 'Type a question first.' });
      const user = `Object: ${clip(body.item, 80)}
Its parts: ${clip((body.parts || []).join(', '), 600)}
Part the learner is looking at: ${clip(body.part || 'none', 80)}
Question: ${q}`;
      const limA = await overLimit(req, body, 'ask');
      if (limA) return res.status(429).json({ error: limA, limit: true });
      return res.status(200).json(await callJSON(FAST_MODEL, ASK_SYSTEM, user, 2500));
    }

    return res.status(400).json({ error: 'Unknown mode' });
  } catch (e) {
    return res.status(500).json({ error: 'Something went wrong. Please try again.', detail: String(e.message || e).slice(0, 300) });
  }
};
