// The Parts & Diagrams Workshop — AI helper
// Modes: diagram (draw a new item), part (details for one part), more (4 more items), ask (questions)
// Needs ANTHROPIC_API_KEY in this Vercel project's Environment Variables.

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];

const MODEL = process.env.WORKSHOP_MODEL || 'claude-sonnet-5-5';        // draws the diagrams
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
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error('AI error ' + r.status + ': ' + t.slice(0, 300));
  }
  const data = await r.json();
  return (data.content || []).map(c => c.text || '').join('');
}

function parseJSON(text) {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error('No JSON in reply');
  return JSON.parse(text.slice(a, b + 1));
}

function clip(s, n) { return String(s || '').slice(0, n); }

// Ask for JSON, and if the reply isn't clean JSON, ask once more with stricter wording
async function callJSON(model, system, user, maxTokens) {
  const strict = '\n\nIMPORTANT: Your whole reply must be ONE valid JSON object, starting with { and ending with }. No words before or after it. Inside text values, use single quotes instead of double quotes.';
  let text = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    text = await callClaude(model, system + (attempt ? strict : ''), user + (attempt ? strict : ''), maxTokens);
    try { return parseJSON(text); } catch (e) { /* try again */ }
  }
  throw new Error('Reply was not JSON: ' + text.slice(0, 200));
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
- 1 view, or 2 only if a second angle (top, front, cutaway, close-up) shows parts the first cannot.
- Each svg: viewBox="0 0 400 400", no width or height attributes, xmlns="http://www.w3.org/2000/svg". Flat fill colors that look like the real object (metal grays, skin and tissue tones for bodies, greens for plants), thin dark outlines (stroke-width 1 to 2). A pale background shape is fine. Clean, simple, recognizable schematic shapes, like a good textbook cutaway. At most about 150 elements. NO <text> elements, NO scripts, NO images, NO gradients, NO filters.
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

const FACTS_SYSTEM = `You write quick "Did you know?" facts for a learning tool, shown one at a time while a diagram loads. Reply with ONLY a JSON object, starting with { : {"facts":["...", ...]}. Never reply in plain sentences, even if the search results are thin; just use well-established facts. Give exactly 10 surprising, true, well-established facts about the object: its history, inventors, how it works, record-breakers, numbers, and everyday surprises. Each fact is ONE sentence of 8 to 18 words, readable in 3 seconds, fun for ages 10 to adult. No made-up numbers; if unsure, leave it out. US spelling, temperatures in °F and °C. For body parts and medical devices: education only, nothing scary or graphic.`;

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
      return res.status(200).json(await callJSON(MODEL, DIAGRAM_SYSTEM, `Draw: ${item}.${where}`, 12000));
    }

    if (mode === 'part') {
      const user = `Object: ${clip(body.item, 80)}
All parts: ${clip((body.parts || []).join(', '), 600)}
Chain order: ${clip((body.chain || []).join(' -> '), 400)}
Part to explain: ${clip(body.part, 80)}
Part before it in the chain: ${clip(body.prev || 'none (it starts the chain or works alongside it)', 80)}
Part after it in the chain: ${clip(body.next || 'none', 80)}`;
      return res.status(200).json(await callJSON(FAST_MODEL, PART_SYSTEM, user, 3000));
    }

    if (mode === 'more') {
      const user = `Room: ${clip(body.room, 60)}
Subtopic: ${clip(body.sub, 60)}
Existing items: ${clip((body.existing || []).join(', '), 1200)}`;
      return res.status(200).json(await callJSON(FAST_MODEL, MORE_SYSTEM, user, 400));
    }

    if (mode === 'facts') {
      const item = clip(body.item, 80);
      if (!item.trim()) return res.status(400).json({ error: 'Pick an item first.' });
      // Ground the facts in a quick Google search (Serper) when the key is set
      let sources = '';
      if (process.env.SERPER_API_KEY) {
        try {
          const s = await fetch('https://google.serper.dev/search', {
            method: 'POST',
            headers: { 'X-API-KEY': process.env.SERPER_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ q: `${item} interesting facts history how it works`, num: 10, gl: 'us', hl: 'en' })
          });
          if (s.ok) {
            const sj = await s.json();
            const bits = [];
            if (sj.knowledgeGraph && sj.knowledgeGraph.description) bits.push(sj.knowledgeGraph.description);
            (sj.organic || []).forEach(o => { if (o.snippet) bits.push(`${o.snippet} (${(o.link || '').replace(/^https?:\/\//, '').split('/')[0]})`); });
            sources = bits.slice(0, 10).join('\n');
          }
        } catch (e) { /* facts still work without search */ }
      }
      const user = sources
        ? `Object: ${item}\n\nSearch results to base the facts on (use facts supported here, or that are very well established; skip anything doubtful):\n${clip(sources, 4000)}`
        : `Object: ${item}`;
      return res.status(200).json(await callJSON(FAST_MODEL, FACTS_SYSTEM, user, 900));
    }

    if (mode === 'ask') {
      const q = clip(body.question, 600);
      if (!q.trim()) return res.status(400).json({ error: 'Type a question first.' });
      const user = `Object: ${clip(body.item, 80)}
Its parts: ${clip((body.parts || []).join(', '), 600)}
Part the learner is looking at: ${clip(body.part || 'none', 80)}
Question: ${q}`;
      return res.status(200).json(await callJSON(FAST_MODEL, ASK_SYSTEM, user, 900));
    }

    return res.status(400).json({ error: 'Unknown mode' });
  } catch (e) {
    return res.status(500).json({ error: 'Something went wrong. Please try again.', detail: String(e.message || e).slice(0, 300) });
  }
};
