'use strict';
/* Type-to-set for the Settings page: "fps 10", "trim off", "rejoin on", "delay 20", "texture lowest".
   Pure: given the typed text and the settings rows, it returns what would change. settings.js shows it and applies it on Enter. */
(function (root) {
  const ON = new Set(['on', 'yes', 'true', 'enable', 'enabled', '1']);
  const OFF = new Set(['off', 'no', 'false', 'disable', 'disabled', '0', 'none']);
  const KINDS = new Set(['toggle', 'num', 'togglenum', 'select', 'pills', 'text']);
  const clamp = (n, o = {}) => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, n));
  const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim().split(' ').filter(Boolean);

  /** Rows whose name, id or aliases contain every typed word (as word starts), best match first. */
  function findRows(name, rows) {
    const want = words(name);
    if (!want.length) return [];
    const out = [];
    for (const r of rows) {
      if (!r || !r.id || !(KINDS.has(r.c) || r.parse) || !(r.k || r.set)) continue;
      const hay = words([r.t, r.id, r.al || '', r.k || ''].join(' '));
      if (!want.every((w) => hay.some((h) => h.startsWith(w)))) continue;
      const title = words(r.t).join(' ');
      const joined = want.join(' ');
      const exactWord = want.every((w) => hay.includes(w)) ? 20 : 0; // "window" is a word of "window size", only a prefix of "windows"
      const score = (r.id === joined ? 100 : 0) + (title.startsWith(joined) ? 50 : 0) + (title === joined ? 50 : 0) + exactWord + (want.every((w) => title.split(' ').includes(w)) ? 10 : 0) - title.length / 100;
      out.push({ r, score });
    }
    return out.sort((a, b) => b.score - a.score).map((x) => x.r);
  }
  function findRow(name, rows) { return findRows(name, rows)[0] || null; }

  function convert(r, raw, name = '') {
    const v = String(raw).trim();
    const lv = v.toLowerCase();
    if (typeof r.parse === 'function') { const p = r.parse(lv, name.toLowerCase()); if (p) return p; } // a row can read its own values ("320x240")
    if (r.c === 'toggle') {
      // "graphics lowest": a word of the setting's own name means on
      if (ON.has(lv) || (!OFF.has(lv) && words(r.t).includes(lv) && !words(name).includes(lv))) return { value: true, show: 'on' };
      if (OFF.has(lv)) return { value: false, show: 'off' };
      return { error: `${r.t} is on or off` };
    }
    if (r.c === 'num' || r.c === 'togglenum') {
      if (r.c === 'togglenum' && OFF.has(lv)) return { value: 0, show: 'off' };
      if (r.c === 'togglenum' && ON.has(lv) && lv !== '1') return { value: r.on, show: `${r.on}${r.unit ? ' ' + r.unit : ''}` };
      const n = /^-?\d/.test(lv) ? Number(lv.replace(/[a-z%]+$/, '')) : NaN;
      if (!Number.isFinite(n)) return { error: `${r.t} needs a number` };
      const c = clamp(n, r.opts);
      return { value: c, show: `${c}${r.unit ? ' ' + r.unit : ''}${c !== n ? ' (limit)' : ''}` };
    }
    if (r.c === 'select' || r.c === 'pills') {
      const opts = r.opts || [];
      const off = OFF.has(lv) && opts.find(([o, t]) => /\boff\b|^none$/i.test(String(t)) || String(o).toLowerCase() === 'off');
      const hit = off || opts.find(([o]) => String(o).toLowerCase() === lv) || opts.find(([, t]) => String(t).toLowerCase() === lv) ||
        opts.find(([, t]) => String(t).toLowerCase().startsWith(lv)) || opts.find(([o]) => String(o).toLowerCase().startsWith(lv));
      if (!hit) return { error: `${r.t}: ${opts.map(([, t]) => t).join(', ')}` };
      return { value: hit[0], show: hit[1] };
    }
    if (r.c === 'text') return { value: v, show: v ? `"${v}"` : 'empty' };
    return { error: r.hint ? `${r.t}: ${r.hint}` : `${r.t} is on or off` };
  }

  /** text -> null (not a command) | { row, value, show, error } */
  function parseQuickSet(text, rows) {
    const t = String(text || '').trim().replace(/\s*[=:]\s*/, ' ');
    const parts = t.split(/\s+/);
    if (parts.length < 2) return null;
    // the longest leading words that name a setting win; what is left is the value
    for (let i = parts.length - 1; i >= 1; i--) {
      if (!parts.slice(0, i).every((w) => /^[a-z0-9]/i.test(w))) continue; // "--flag" is a value, never part of a name
      const rest = parts.slice(i);
      // of the rows that fit the name, the first that understands the value wins ("window 320x240" is a size, not Start with Windows)
      let first = null;
      for (const row of findRows(parts.slice(0, i).join(' '), rows)) {
        const name = parts.slice(0, i).join(' ');
        if (row.c !== 'text' && rest.length > 1) { // only a row's own reader takes a value of several words
          const p = row.parse && row.parse(rest.join(' ').toLowerCase(), name.toLowerCase());
          if (p) return { row, ...p };
          continue;
        }
        const res = { row, ...convert(row, rest.join(' '), name) };
        if (!res.error) return res;
        if (!first) first = res;
      }
      if (first) return first;
    }
    return null;
  }

  const api = { parseQuickSet, findRow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.QuickSet = api;
})(typeof window !== 'undefined' ? window : globalThis);
