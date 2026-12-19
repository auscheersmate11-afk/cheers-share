// Batch version (cheaper, separate quota). Uses the same voices/prompts as roleplay_tts.js.
// usage: node roleplay_tts_batch.js submit <clips.json> <job.txt>
//        node roleplay_tts_batch.js collect <clips.json> <job.txt> <audio dir> <manifest.json>
// clips.json comes from: DUMP=clips.json node roleplay_tts.js <page.html> x y --dry
const fs = require('fs'), crypto = require('crypto'), path = require('path'), { execFileSync } = require('child_process');
const [mode, clipsPath, jobPath, outDir, manifestPath] = process.argv.slice(2);
const KEY = process.env.GEMINI_API_KEY; if (!KEY) { throw new Error('no GEMINI_API_KEY'); }
const MODEL = process.env.TTS_MODEL || 'gemini-2.5-pro-preview-tts';
const API = 'https://generativelanguage.googleapis.com/v1beta/';
const VOICE = { 'o-f': 'Kore', 'o-m': 'Charon', 'c-f': 'Aoede', 'c-m': 'Puck' };
const ACCENT = { us: 'with a natural American English accent', uk: 'with a natural British English accent' };
const STYLE = { o: a => 'You are a friendly matcha supplier on a video call with a cafe owner. Say this warmly and naturally ' + a + ', at a calm, clear pace:',
                c: a => 'You are a relaxed, friendly cafe owner on a video call with a matcha supplier. Say this naturally and casually ' + a + ':' };
const clips = new Map(JSON.parse(fs.readFileSync(clipsPath, 'utf8')));
const req = (u, o) => fetch(API + u, { ...o, headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY } }).then(async r => { const j = await r.json(); if (!r.ok) { throw new Error(JSON.stringify(j).slice(0, 1200)); } return j; });
(async () => {
  if (mode === 'submit') {
    const have = new Set(manifestPath && fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : []);
    const requests = [];
    for (const [h, c] of clips) {
      if (have.has(h)) { continue; }
      if (requests.length >= +(process.env.LIMIT || 250)) { break; }
      const [acc, g] = c.vk.split('-');
      requests.push({ metadata: { key: h }, request: { contents: [{ parts: [{ text: (c.style ? c.style.replace('{ACCENT}', ACCENT[acc]) : STYLE[c.who](ACCENT[acc])) + '\n' + c.text }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE[c.who + '-' + g] } } } } } });
    }
    const j = await req(`models/${MODEL}:batchGenerateContent`, { method: 'POST', body: JSON.stringify({ batch: { display_name: 'roleplay-tts', input_config: { requests: { requests } } } }) });
    fs.writeFileSync(jobPath, j.name); console.log('submitted', j.name, requests.length);
    return;
  }
  const name = fs.readFileSync(jobPath, 'utf8').trim();
  const j = await req(name);
  const st = j.metadata?.state || j.state; console.log(st, JSON.stringify(j.metadata?.batchStats || {}));
  if (mode !== 'collect' || !/SUCCEEDED/.test(st)) { return; }
  const responses = j.response?.inlinedResponses?.inlinedResponses || j.metadata?.output?.inlinedResponses?.inlinedResponses || [];
  const pageKey = crypto.createHash('sha256').update('cm-share:' + (process.env.FOLDER || 'matcha-roleplay') + ':' + process.env.PAGE_KEY).digest();
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
  const have = new Set(manifest); let ok = 0, bad = [];
  for (const r of responses) {
    const h = r.metadata?.key; const part = r.response?.candidates?.[0]?.content?.parts?.find(p => p.inlineData);
    if (!h || !part) { bad.push(h); continue; }
    const tmp = path.join(require('os').tmpdir(), h);
    fs.writeFileSync(tmp + '.pcm', Buffer.from(part.inlineData.data, 'base64'));
    const mt = part.inlineData.mimeType || '', rate = (mt.match(/rate=(\d+)/) || [0, '24000'])[1];
    const inArgs = /wav/i.test(mt) ? ['-i', tmp + '.pcm'] : ['-f', 's16le', '-ar', rate, '-ac', '1', '-i', tmp + '.pcm'];
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inArgs, '-ac', '1', '-b:a', '64k', tmp + '.mp3']);
    const iv = crypto.randomBytes(12), ci = crypto.createCipheriv('aes-256-gcm', pageKey, iv);
    const ct = Buffer.concat([ci.update(fs.readFileSync(tmp + '.mp3')), ci.final(), ci.getAuthTag()]);
    fs.writeFileSync(path.join(outDir, h + '.bin'), Buffer.concat([iv, ct]));
    if (!have.has(h)) { manifest.push(h); have.add(h); } ok++;
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  console.log('saved', ok, 'failed', bad.length, bad.slice(0, 20).join(' '), 'manifest', manifest.length, 'of', clips.size);
})().catch(e => { console.error(e.message); process.exit(1); });
