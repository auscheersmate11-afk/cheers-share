// Builds clips.json (for roleplay_tts_batch.js) from a decrypted takashi-english-2027 style page that has `const S=[{id,t,L:[[speaker,english,japanese],...]}]`.
// usage: node page_clips.js <decrypted page.html> <out clips.json>
// Speaker "Q" is voiced as who "c" (asker); every other line as who "o". Hash = sha256(variant|who|text)[:24], same as the roleplay page.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto');
const [src, out] = process.argv.slice(2);
const h = fs.readFileSync(src, 'utf8');
const a = h.indexOf('const S=['), b = h.indexOf('\nconst esc=', a);
const ctx = {}; vm.createContext(ctx); vm.runInContext(h.slice(a, b).replace('const S=', 'this.S='), ctx);
const STYLE = { o: 'Say this clearly and naturally, like a professional speaking English {ACCENT}, at a calm, easy-to-follow pace:',
                c: 'Say this politely and naturally, like a colleague or an interviewer speaking English {ACCENT}:' };
const clips = new Map();
for (const vk of ['us-f', 'us-m', 'uk-f', 'uk-m']) ctx.S.forEach(s => s.L.forEach(l => {
  const who = l[0] === 'Q' ? 'c' : 'o';
  const text = l[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  clips.set(crypto.createHash('sha256').update(vk + '|' + who + '|' + text).digest('hex').slice(0, 24), { who, text, vk, style: STYLE[who] });
}));
fs.writeFileSync(out, JSON.stringify([...clips]));
console.log('clips', clips.size);
