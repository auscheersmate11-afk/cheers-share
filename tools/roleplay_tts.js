// usage: node gen.js <roleplay.html> <outdir(audio)> <manifest.json> [--dry]
const fs = require('fs'), crypto = require('crypto'), vm = require('vm'), { execFileSync } = require('child_process'), path = require('path');
const [src, outDir, manifestPath] = process.argv.slice(2);
const dry = process.argv.includes('--dry');
const html = fs.readFileSync(src, 'utf8');
const data = html.slice(html.indexOf('var SECTIONS = ['), html.indexOf('var AFTER = ['));
const ctx = {}; vm.createContext(ctx); vm.runInContext(data + ';this.SECTIONS=SECTIONS;this.PRESETS=PRESETS;', ctx);
const { SECTIONS, PRESETS } = ctx;
const turns = [];
SECTIONS.forEach(S => { (S.turns || []).forEach(t => turns.push(t)); (S.sets || []).forEach(st => { st.turns.forEach(t => turns.push(t)); if (st.eu) { st.eu.turns.forEach(t => turns.push(t)); } }); });
function textFor(en, P) {
  return en.replace(/\{\{(#?)([a-z0-9_]+)\|([^}]*)\}\}/g, (m, b, id, ex) => ' ' + ((P && P.v[id]) || ex) + ' ').replace(/\s+/g, ' ').trim();
}
// variant = accent-gender (us-f, us-m, uk-f, uk-m); the page hashes variant|who|text
const VARIANTS = (process.env.VARIANTS || 'us-f,us-m,uk-f,uk-m').split(',');
const clips = new Map();
VARIANTS.forEach(vk => [null, ...PRESETS].forEach(P => turns.forEach(t => {
  const text = textFor(t.en, P);
  const h = crypto.createHash('sha256').update(vk + '|' + t.who + '|' + text).digest('hex').slice(0, 24);
  clips.set(h, { who: t.who, text, vk });
})));
console.log('clips', clips.size);
if (process.env.DUMP) { fs.writeFileSync(process.env.DUMP, JSON.stringify([...clips])); }
if (dry) { process.exit(0); }
const KEY = process.env.GEMINI_API_KEY; if (!KEY) { throw new Error('no GEMINI_API_KEY'); }
const MODEL = process.env.TTS_MODEL || 'gemini-2.5-flash-preview-tts';
// one fixed voice per speaker and gender, so a side always sounds the same
const VOICE = { 'o-f': 'Kore', 'o-m': 'Charon', 'c-f': 'Aoede', 'c-m': 'Puck' };
const ACCENT = { us: 'with a natural American English accent', uk: 'with a natural British English accent' };
const STYLE = { o: a => 'You are a friendly matcha supplier on a video call with a cafe owner. Say this warmly and naturally ' + a + ', at a calm, clear pace:',
                c: a => 'You are a relaxed, friendly cafe owner on a video call with a matcha supplier. Say this naturally and casually ' + a + ':' };
const pageKey = crypto.createHash('sha256').update('cm-share:matcha-roleplay:' + process.env.PAGE_KEY).digest();
fs.mkdirSync(outDir, { recursive: true });
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
const have = new Set(manifest);
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  let n = 0;
  for (const [h, c] of clips) {
    if (have.has(h) && fs.existsSync(path.join(outDir, h + '.bin'))) { continue; }
    let res, tries = 0, part = null, bad = 0;
    while (true) {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
        body: JSON.stringify({ contents: [{ parts: [{ text: STYLE[c.who](ACCENT[c.vk.split('-')[0]]) + '\n' + c.text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE[c.who + '-' + c.vk.split('-')[1]] } } } } })
      });
      if (res.status === 429 || res.status >= 500) { if (++tries > 6) { break; } const w = 15000 * tries; console.log('retry', res.status, 'wait', w); await sleep(w); continue; }
      if (res.ok) { const j = await res.json(); part = j.candidates?.[0]?.content?.parts?.find(p => p.inlineData); if (part) { break; } console.log('NOAUDIO', JSON.stringify(j).slice(0, 200)); }
      else if (res.status === 400) { console.log('FAIL400', (await res.text()).slice(0, 200)); }
      else { break; }
      if (++bad > 3) { break; }
      await sleep(3000);
    }
    if (!part) { if (res.status === 429 || res.status >= 500 || res.status === 403 || res.status === 401) { console.log('STOP', res.status); break; } console.log('SKIP', h); continue; }
    const pcm = Buffer.from(part.inlineData.data, 'base64');
    const tmp = path.join(require('os').tmpdir(), h);
    fs.writeFileSync(tmp + '.pcm', pcm);
    const mt = part.inlineData.mimeType || '', rate = (mt.match(/rate=(\d+)/) || [0, '24000'])[1];
    const inArgs = /wav/i.test(mt) ? ['-i', tmp + '.pcm'] : ['-f', 's16le', '-ar', rate, '-ac', '1', '-i', tmp + '.pcm'];
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inArgs, '-ac', '1', '-b:a', '64k', tmp + '.mp3']);
    const mp3 = fs.readFileSync(tmp + '.mp3');
    const iv = crypto.randomBytes(12);
    const ci = crypto.createCipheriv('aes-256-gcm', pageKey, iv);
    const ct = Buffer.concat([ci.update(mp3), ci.final(), ci.getAuthTag()]);
    fs.writeFileSync(path.join(outDir, h + '.bin'), Buffer.concat([iv, ct]));
    manifest.push(h); have.add(h);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    console.log(++n, h, c.vk, c.who, c.text.slice(0, 50));
  }
  console.log('done, manifest', manifest.length, 'of', clips.size);
})();
