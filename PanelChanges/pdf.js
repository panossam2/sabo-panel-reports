'use strict';
// Reads the panels out of an order in PDF: code, name and technical order. Nothing is saved here and the file is not kept.
const zlib = require('zlib');
const MAX = 20 * 1024 * 1024; // of unpacked text, for one part of the file

function objects(buf) {
  const src = buf.toString('latin1'), all = new Map(), re = /(?:^|[\s>])(\d+)\s+\d+\s+obj\b/g;
  let m;
  while ((m = re.exec(src))) {
    const from = re.lastIndex, end = src.indexOf('endobj', from), s = /\bstream\r?\n/g;
    s.lastIndex = from; const at = s.exec(src);
    if (at && (end < 0 || at.index < end)) {
      const head = src.slice(from, at.index), start = s.lastIndex, n = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head);
      let stop = n ? start + Number(n[1]) : -1;
      if (stop < 0 || !/^\s*endstream/.test(src.slice(stop, stop + 20))) stop = src.indexOf('endstream', start);
      if (stop < 0) break;
      all.set(m[1], { head, raw: buf.subarray(start, stop) }); re.lastIndex = stop;
    } else { all.set(m[1], { head: src.slice(from, end < 0 ? undefined : end) }); if (end >= 0) re.lastIndex = end; }
  }
  for (const o of [...all.values()]) if (/\/Type\s*\/ObjStm\b/.test(o.head)) { // newer files keep small objects packed together
    const text = unpack(o), first = Number(/\/First\s+(\d+)/.exec(o.head)?.[1]), nums = text.slice(0, first).trim().split(/\s+/);
    for (let i = 0; i + 1 < nums.length; i += 2) if (!all.has(nums[i])) all.set(nums[i], { head: text.slice(first + Number(nums[i + 1]), nums[i + 3] === undefined ? undefined : first + Number(nums[i + 3])) });
  }
  return all;
}
function unpack(o) {
  if (!o?.raw) return '';
  if (!/\/Filter/.test(o.head)) return o.raw.toString('latin1');
  if (!/\/FlateDecode/.test(o.head)) return '';
  try { return zlib.inflateSync(o.raw, { maxOutputLength: MAX, finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1'); } catch { return ''; }
}
const u16 = hex => { let s = ''; for (let i = 0; i + 3 < hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)); return s; };
function charMap(text) { // the letters behind the numbers a font uses
  const map = new Map();
  for (const [, body] of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const [, a, b] of body.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) map.set(parseInt(a, 16), u16(b));
  for (const [, body] of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const [, a, b, one, many] of body.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
    const lo = parseInt(a, 16), hi = Math.min(parseInt(b, 16), lo + 65535), list = many?.match(/[0-9a-f]+/gi);
    for (let c = lo; c <= hi; c++) { const v = list ? list[c - lo] : one; if (v) map.set(c, list ? u16(v) : u16(v).slice(0, -1) + String.fromCharCode(u16(v).charCodeAt(u16(v).length - 1) + c - lo)); }
  }
  return map;
}
const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

// every piece of text with its place on the page
function pageTexts(buf) {
  const all = objects(buf), fonts = new Map(), pages = [], byRef = x => all.get(x);
  const inside = (head, key) => { // the dictionary under a key, written there or elsewhere
    const m = new RegExp('/' + key + '\\s*(?:(\\d+)\\s+\\d+\\s+R|<<)').exec(head);
    if (!m) return '';
    if (m[1]) return byRef(m[1])?.head || '';
    let depth = 1, i = m.index + m[0].length; const from = i;
    for (; i < head.length && depth; i++) { if (head.startsWith('<<', i)) { depth++; i++; } else if (head.startsWith('>>', i)) { depth--; i++; } }
    return head.slice(from, i - 2);
  };
  const fontOf = ref => {
    if (!fonts.has(ref)) { const f = byRef(ref)?.head || '', u = /\/ToUnicode\s+(\d+)/.exec(f); fonts.set(ref, { wide: /\/Type0\b/.test(f), map: u ? charMap(unpack(byRef(u[1]))) : new Map() }); }
    return fonts.get(ref);
  };
  const resources = head => { for (let h = head, i = 0; h && i < 10; i++) { const r = inside(h, 'Resources'); if (r) return r; h = byRef(/\/Parent\s+(\d+)/.exec(h)?.[1])?.head; } return ''; };
  const read = (code, res, ctm, out, depth) => {
    const named = key => new Map([...inside(res, key).matchAll(/\/([^\s\/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)].map(m => [m[1], m[2]])), font = named('Font'), forms = named('XObject');
    let stack = [], args = [], tm = [1, 0, 0, 1, 0, 0], line = tm, lead = 0, f = null, m;
    const say = v => {
      let s = '';
      for (const x of v) {
        if (typeof x === 'number') { if (x < -250) s += ' '; continue; } // a wide gap is a space
        for (let i = 0; i < x.b.length; i += f?.wide ? 2 : 1) { const c = f?.wide ? x.b[i] * 256 + (x.b[i + 1] || 0) : x.b[i]; s += f?.map.get(c) ?? (f?.wide ? '\uFFFD' : String.fromCharCode(c)); }
      }
      const at = mul(tm, ctm); if (s.trim()) out.push({ x: at[4], y: at[5], s });
    };
    const move = (x, y) => { line = mul([1, 0, 0, 1, x, y], line); tm = line; };
    const re = /<<|>>|<([0-9a-fA-F\s]*)>|\(|\[|\]|\/[^\s\/<>\[\]()]*|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"][A-Za-z0-9*]*|%[^\r\n]*/g;
    let list = null;
    while ((m = re.exec(code))) {
      const t = m[0], put = v => (list || args).push(v);
      if (m[1] !== undefined) { const h = m[1].replace(/\s/g, ''); put({ b: Buffer.from(h.length % 2 ? h + '0' : h, 'hex') }); }
      else if (t === '(') {
        const b = []; let d = 1, i = re.lastIndex;
        for (; i < code.length; i++) {
          let c = code[i];
          if (c === '\\') { c = code[++i]; const o = /^[0-7]{1,3}/.exec(code.slice(i, i + 3)); if (o) { b.push(parseInt(o[0], 8) & 255); i += o[0].length - 1; } else if (c === '\r') { if (code[i + 1] === '\n') i++; } else if (c !== '\n' && c) b.push(({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || c).charCodeAt(0)); continue; }
          if (c === '(') d++; else if (c === ')' && !--d) break;
          b.push(c.charCodeAt(0));
        }
        re.lastIndex = i + 1; put({ b });
      }
      else if (t === '[') list = [];
      else if (t === ']') { args.push(list || []); list = null; }
      else if (/^[-+.\d]/.test(t)) put(Number(t));
      else if (t[0] === '/') put(t.slice(1));
      else if (t[0] === '%' || t === '<<' || t === '>>') continue;
      else {
        const n = args.filter(v => typeof v === 'number'), last = args.at(-1);
        if (t === 'q') stack.push(ctm); else if (t === 'Q') ctm = stack.pop() || ctm;
        else if (t === 'cm' && n.length === 6) ctm = mul(n, ctm);
        else if (t === 'BT') tm = line = [1, 0, 0, 1, 0, 0];
        else if (t === 'Tf') f = font.has(args[0]) ? fontOf(font.get(args[0])) : null;
        else if (t === 'Td' && n.length === 2) move(...n);
        else if (t === 'TD' && n.length === 2) { lead = -n[1]; move(...n); }
        else if (t === 'Tm' && n.length === 6) tm = line = n;
        else if (t === 'TL') lead = n[0] || 0;
        else if (t === 'T*') move(0, -lead);
        else if (t === 'Tj' && last?.b) say([last]);
        else if ((t === "'" || t === '"') && last?.b) { move(0, -lead); say([last]); }
        else if (t === 'TJ' && Array.isArray(last)) say(last);
        else if (t === 'Do' && depth < 4) { const o = byRef(forms.get(args[0])); if (o && /\/Subtype\s*\/Form\b/.test(o.head)) { const k = /\/Matrix\s*\[([^\]]*)\]/.exec(o.head)?.[1].trim().split(/\s+/).map(Number); read(unpack(o), inside(o.head, 'Resources') || res, k?.length === 6 ? mul(k, ctm) : ctm, out, depth + 1); } }
        else if (t === 'BI') { const e = /\sEI\s/g; e.lastIndex = re.lastIndex; if (!e.exec(code)) break; re.lastIndex = e.lastIndex; }
        args = [];
      }
    }
  };
  for (const o of all.values()) if (/\/Type\s*\/Page\b/.test(o.head)) {
    const c = /\/Contents\s*(?:\[([^\]]*)\]|(\d+)\s+\d+\s+R)/.exec(o.head), out = [];
    let refs = !c ? [] : c[2] ? [c[2]] : [...c[1].matchAll(/(\d+)\s+\d+\s+R/g)].map(m => m[1]);
    if (c?.[2] && !byRef(c[2])?.raw) refs = [...(byRef(c[2])?.head || '').matchAll(/(\d+)\s+\d+\s+R/g)].map(m => m[1]);
    read(refs.map(r => unpack(byRef(r))).join('\n'), resources(o.head), [1, 0, 0, 1, 0, 0], out, 0);
    pages.push(out);
  }
  return pages;
}
// The lines of the order: a code (K05025-0001), beside it the technical order (5 digits) and what it is, "10BJH51 - HVAC Panel".
function panelsOf(buf) {
  const out = [];
  for (const items of pageTexts(buf)) {
    const texts = items.map(t => ({ ...t, s: t.s.replace(/\s+/g, ' ').trim() })), codes = texts.filter(t => /^[KΚ] ?\d{4,6}-\d{3,4}$/i.test(t.s)).sort((a, b) => b.y - a.y);
    codes.forEach((c, i) => {
      const row = texts.filter(t => t !== c && Math.abs(t.y - c.y) < 3 && t.x > c.x).sort((a, b) => a.x - b.x);
      const order = row.find(t => /^[TΤ]? ?\d{5}$/i.test(t.s)), what = row.find(t => t !== order && t.s.length > 3 && /\p{L}{2}/u.test(t.s));
      if (!order && !what) return; // the code is only mentioned there
      const below = !what ? [] : texts.filter(t => Math.abs(t.x - what.x) < 1 && t.y < c.y - 3 && t.y > Math.max(c.y - 40, (codes[i + 1]?.y ?? -Infinity) + 3)).sort((a, b) => b.y - a.y);
      const about = [what, ...below].filter(Boolean).map(t => t.s).join(' '), name = /^(\S{2,30}) ?[-–] /.exec(about);
      const code = 'K' + c.s.slice(1).trim(); // always the Latin K, so that the same panel is not written in two ways
      if (!out.some(x => x.code === code)) out.push({ code, title: (name ? name[1] : about).slice(0, 60).trim(), order: order ? 'Τ' + order.s.slice(-5) : '', about: about.slice(0, 200) });
    });
  }
  return out;
}
module.exports = { panelsOf };
