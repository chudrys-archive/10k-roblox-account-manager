'use strict';
/* Settings, rebuilt in 9.0: one long page per area with sections, a title and a line of text on the left of every row and its
   control on the right. Every change is saved the moment it is made (no Save button). The page is built once and then only its
   values are refreshed, so typing, focus and scroll position survive the live updates. Loaded after app.js and uses its helpers. */

// ---------------------------------------------------------------- small helpers
const SET = { built: false, sig: '', pending: new Map(), mode: 'areas', goal: '', measure: null };
const gp = (k) => getPath(S.settings, k);
const nested = (k, v) => { const o = {}; setPath(o, k, v); return o; };
const pctOr = (v, d) => (Number(v) > 0 ? Number(v) : d);

/** Saves one change. Text and numbers wait until typing pauses; switches and choices go at once. */
function saveSetting(patch, { delay = 0, key = JSON.stringify(Object.keys(patch)) } = {}) {
  clearTimeout(SET.pending.get(key));
  const go = async () => {
    SET.pending.delete(key);
    try {
      await call('/ui/settings', patch);
      flashSaved();
    } catch (e) { toast('error', e.message); paintSettings(true); }
  };
  if (delay) SET.pending.set(key, setTimeout(go, delay)); else go();
}
let savedTimer = null;
function flashSaved() {
  const el = $('#set-saved');
  if (!el) return;
  el.classList.add('on');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => el.classList.remove('on'), 1400);
}

// ---------------------------------------------------------------- controls
const ctl = {
  toggle: (id, on) => `<label class="tg"><input type="checkbox" data-c="${id}" ${on ? 'checked' : ''}><i></i></label>`,
  pills: (id, opts, v) => `<div class="pills" data-c="${id}">${opts.map(([o, t]) => `<button type="button" data-v="${esc(o)}" class="${String(o) === String(v) ? 'on' : ''}">${esc(t)}</button>`).join('')}<i class="pill-ind"></i></div>`,
  select: (id, opts, v) => `<div class="sel"><select data-c="${id}">${opts.map(([o, t]) => `<option value="${esc(o)}" ${String(o) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>${icon('chevron')}</div>`,
  num: (id, v, unit, { min = 0, max = 99999, step = 1, w = 74 } = {}) => `<span class="numbox"><input type="number" data-c="${id}" value="${esc(v)}" min="${min}" max="${max}" step="${step}" style="width:${w}px">${unit ? `<em>${esc(unit)}</em>` : ''}</span>`,
  text: (id, v, ph = '', w = 260) => `<input type="text" class="tx" data-c="${id}" value="${esc(v)}" placeholder="${esc(ph)}" style="width:${w}px">`,
  hotkey: (id, v) => `<span class="hkbox"><input class="hkrec" data-c="${id}" readonly value="${esc(v || '')}" placeholder="Click to set"><button type="button" class="x" data-hk-x="${id}" title="Clear">${icon('x')}</button></span>`,
  btn: (label, attrs, cls = '') => `<button type="button" class="btn sm ${cls}" ${attrs}>${label}</button>`,
};

// ---------------------------------------------------------------- the rows
// A row: { id, t: title, d: line under it, more: text behind the chevron, goals: [...], c: control kind, ... }.
// get(st) gives the control's value, set(v) the patch to save. With k only, the setting at that path is read and written.
const GOALS = [
  ['more', 'gauge', 'Run more clients'],
  ['ingame', 'refresh', 'Stay in game'],
  ['memory', 'layers', 'Save memory'],
  ['safe', 'lock', 'Keep accounts safe'],
  ['look', 'contrast', 'Make it yours'],
];
const toggleNum = (k, on, unit, opts) => ({ c: 'togglenum', k, on, unit, opts });

// type-to-set for custom rows: pick a pill by its name, or flip a switch
function pickBy(cid, opts) {
  return {
    hint: opts.map(([, t]) => t).join(', '),
    parse: (v) => { const n = (x) => String(x).toLowerCase().replace(/\s+/g, ''); const h = opts.find(([o, t]) => n(o) === n(v) || n(t) === n(v)) || opts.find(([, t]) => n(t).startsWith(n(v))); return h ? { value: h[0], show: h[1] } : null; },
    set: (v) => { const b = $(`#settings-form [data-c="${cid}"] [data-v="${v}"]`); if (b) onPill(cid, v, b); return null; },
  };
}
function onOff(cid, patch) {
  return {
    parse: (v) => (/^(on|yes|true|enable|enabled)$/.test(v) ? { value: true, show: 'on' } : /^(off|no|false|disable|disabled)$/.test(v) ? { value: false, show: 'off' } : null),
    set: (v) => { const el = $(`#settings-form [data-c="${cid}"]`); if (el) el.checked = v; return patch(v); },
  };
}
const CORNERS = [['square', 'Square'], ['soft', 'Soft'], ['default', 'Default'], ['round', 'Round'], ['rounder', 'Rounder']];
const DENSITY = [['detailed', 'Detailed'], ['compact', 'Compact']];
const WATCH = [[0, 'Off'], [6, '6 h'], [12, '12 h'], [24, '24 h']];
const MOTION = [['on', 'On'], ['reduced', 'Reduced'], ['off', 'Off']];
const START_AS = [['normal', 'Normal'], ['tiny', 'Tiny'], ['hidden', 'Hidden']];
function startAsNow(st) { return st.minimizeOnLaunch ? 'hidden' : Number(st.windowWidth) > 0 ? 'tiny' : 'normal'; }

function rowsSchema() {
  const st = S.settings;
  const perAccCaps = S.accounts.filter((a) => a.perf && Number(a.perf.fpsCap) > 0).map((a) => `${nameOf(a)} (${a.perf.fpsCap})`);
  return [
    { area: 'Performance', icon: 'gauge', secs: [
      { id: 'presets', title: 'Presets', custom: presetsBlock },
      { id: 'graphics', title: 'Graphics', rows: [
        { id: 'fps', t: 'FPS cap', d: 'The most frames per second each client draws. Lower uses less of your PC.', goals: ['more'], ...toggleNum('fpsCap', 30, 'FPS', { min: 1, max: 240 }),
          note: perAccCaps.length ? `These accounts use their own cap instead, set on each account: ${perAccCaps.join(', ')}` : '' },
        // one switch for every graphics saving: quality 1, the lighter-rendering flags, no MSAA, lowest textures, gray sky, no grass...
        { id: 'lowgfx', t: 'Lowest graphics', al: 'graphics lighter rendering textures msaa grass sky lighting quality', d: 'Every graphics saving at once: lowest quality and textures, no anti-aliasing, no grass, gray sky. Saves a lot of GPU and memory.', goals: ['more', 'memory'], c: 'toggle',
          get: () => Number(st.graphicsLevel) === 1 && !!(st.gfx && st.gfx.lighter),
          set: (v) => ({ graphicsLevel: v ? 1 : 0, gfx: v ? { lighter: true, msaa: '1', texture: 'lowest', graySky: true, noGrass: true, lowestQuality: true, pauseLighting: true } : { lighter: false } }) },
      ] },
      { id: 'clients', title: 'Clients', rows: [
        // how each client starts: one choice instead of separate tiny / minimize / mute switches
        { id: 'startas', t: 'Start clients', al: 'tiny small window minimize minimized mute muted launch', d: 'Tiny and Hidden clients are also muted. Type "window 400x300" for another tiny size.', goals: ['more', 'memory'], c: 'custom',
          ...pickBy('startas', START_AS), now: () => startAsNow(S.settings), html: () => ctl.pills('startas', START_AS, startAsNow(st)),
          pick: (v) => (v === 'tiny' ? { windowWidth: Number(st.windowWidth) > 0 ? st.windowWidth : 320, windowHeight: Number(st.windowHeight) > 0 ? st.windowHeight : 240, minimizeOnLaunch: false, muteMode: 'all' }
            : v === 'hidden' ? { windowWidth: 0, windowHeight: 0, minimizeOnLaunch: true, muteMode: 'all' }
              : { windowWidth: 0, windowHeight: 0, minimizeOnLaunch: false, muteMode: 'none' }) },
        { id: 'tiny', t: 'Tiny window size', hidden: true, al: 'window size', c: 'toggle', get: () => Number(st.windowWidth) > 0,
          parse: (v) => { const m = /^(\d{2,4})\s*[x×*]\s*(\d{2,4})$/.exec(v); if (!m) return null; const w = Math.min(3840, Math.max(160, +m[1])); const h = Math.min(2160, Math.max(120, +m[2])); return { value: { w, h }, show: `${w} × ${h}` }; },
          set: (v) => (v && typeof v === 'object' ? { windowWidth: v.w, windowHeight: v.h, minimizeOnLaunch: false } : { windowWidth: v ? 320 : 0, windowHeight: v ? 240 : 0 }) },
        // memory: the schedule trim and the soft ceiling always go together
        { id: 'memlow', t: 'Keep memory low', al: 'trim memory throttle ram working set', d: 'Frees each client\'s idle memory every 5 minutes and keeps loaded clients near 1.5 GB.', goals: ['memory'], c: 'toggle',
          get: () => Number(st.trimMemoryMin) > 0 && Number(st.workingSetCapMB) > 0,
          set: (v) => (v ? { trimMemoryMin: 5, workingSetCapMB: 1536 } : { trimMemoryMin: 0, workingSetCapMB: 0 }) },
        { id: 'spread', t: 'Spread clients over CPU cores', al: 'cpu cores affinity', d: 'Each client gets its own pair of cores, so they stop fighting over the same ones.', goals: ['more'], c: 'toggle', k: 'spreadCores' },
      ] },
    ] },
    { area: 'Launching', icon: 'play', secs: [
      { id: 'starting', title: 'Starting and stopping', rows: [
        { id: 'multi', t: 'Multi-instance', hidden: true, c: 'toggle', k: 'multiInstance' },
        { id: 'signin', t: 'Protect each client\'s sign-in', hidden: true, c: 'toggle', k: 'protectSignIn' },
        { id: 'mainout', t: 'Keep MAIN out of select-all', hidden: true, c: 'toggle', k: 'mainOutOfSelectAll' },
        { id: 'delay', t: 'Gap between launches', al: 'launch delay', d: 'Each client finishes signing in first, then the next one waits this long. Stops error 773 and verification prompts.', c: 'num', k: 'launchDelaySec', unit: 's', opts: { min: 0, max: 120 } },
        { id: 'panic', t: 'Panic hotkey', d: 'Stops every client, from any app.', goals: ['safe'], c: 'hotkey', k: 'tray.hotkeyCloseAll' },
      ] },
      { id: 'recovery', title: 'Recovery', rows: [
        { id: 'reconnect', t: 'Auto reconnect', al: 'autoreconnect reconnect rejoin relaunch keepalive keep alive crash rest give up', d: 'When an account drops (kicked, disconnected, crashed, frozen or closed), it comes back into the same game. One that keeps dropping rests first, so Roblox does not ask it to verify.', more: 'Press Stop in the manager to close a client for good.', goals: ['ingame'], c: 'toggle',
          get: () => !!(st.watchdog.rejoin || st.watchdog.restartOnCrash), set: (v) => ({ watchdog: { rejoin: v, restartOnCrash: v } }),
          extra: () => `<div class="row-extra"><span class="mid">Rest after</span>${ctl.num('giveup.n', st.watchdog.breakerDisconnects, '', { min: 0, max: 50, w: 58 })}<span class="mid">drops in</span>${ctl.num('giveup.m', st.watchdog.breakerWindowMin, 'min', { min: 5, max: 1440, w: 64 })}</div>` },
        { id: 'afk', t: 'Anti-AFK', d: 'Keeps idle clients from being kicked after 20 minutes, by jumping now and then.', more: 'Waits until you pause your own typing, then nudges each client in turn.', goals: ['ingame'], c: 'toggle', k: 'antiAfk.enabled',
          // "afk 15" turns it on and sets the interval
          parse: (v) => { const m = /^(\d{1,2})\s*(m|min|mins|minutes)?$/.exec(v); if (!m) return null; const n = Math.min(16, Math.max(1, +m[1])); return { value: n, show: `on, every ${n} min${n !== +m[1] ? " (limit)" : ""}` }; },
          set: (v) => ({ antiAfk: typeof v === 'number' ? { enabled: true, intervalMin: v } : { enabled: !!v } }),
          extra: () => `<div class="row-extra"><span class="mid">every</span>${ctl.num('afk.every', st.antiAfk.intervalMin, 'min', { min: 1, max: 16, w: 58 })}</div>` },
      ] },
      { id: 'roblox', title: 'Roblox client', rows: [
        { id: 'robloxpath', t: 'Roblox', d: S.roblox && S.roblox.path ? S.roblox.path : 'Not found yet. Leave the box empty to find it by itself (Bloxstrap and Fishstrap work too).', mono: !!(S.roblox && S.roblox.path), c: 'text', k: 'robloxPath', ph: 'Find it by itself', w: 300 },
        { id: 'fflags', t: 'Custom FFlags', d: 'Your own FastFlags, written to Roblox as each client starts.', more: 'JSON, for example {"FIntDebugForceMSAASamples": 1}. They are merged over the graphics settings. Roblox ignores flags that are not on its allowlist.', c: 'custom',
          html: () => ctl.btn(`${icon('edit')}Edit`, 'data-act="fflags"') + (st.customFFlags ? '<span class="tag on">set</span>' : '') },
        { id: 'autoupdate', t: 'Update Roblox automatically', d: 'Off keeps the version you have: clients start directly and Roblox\'s updater is held back. Roblox may refuse old versions (error 280).', c: 'toggle', get: () => !st.neverUpdateRoblox, set: (v) => ({ neverUpdateRoblox: !v }) },
      ] },
      { id: 'executor', title: 'Executor watch', custom: executorBlock },
    ] },
    { area: 'Appearance', icon: 'contrast', secs: [
      { id: 'lookfeel', title: 'Look and feel', rows: [
        { id: 'theme', t: 'Theme', al: 'dark light mode', hint: 'Dark, Light, System', d: 'System follows Windows (dark or light).', goals: ['look'], c: 'custom',
          // "theme light", "dark mode"
          parse: (v, name) => { const m = (/^(dark|light|system)$/.exec(v) || (v === 'mode' && /^(dark|light)$/.exec(name))); return m ? { value: m[1], show: m[1][0].toUpperCase() + m[1].slice(1) } : null; },
          set: (v) => { setThemeMode(v); $$('#settings-form [data-c="look.theme"]').forEach((p) => pickPill(p, v)); return null; }, html: () => ctl.pills('look.theme', [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']], look.get('themeMode', store.get('theme', 'dark'))) },
        { id: 'themes', t: 'Themes', al: 'skin look', d: 'Ready-made colours to start from. Pick one, then change anything.', goals: ['look'], c: 'custom', wide: true, html: themesCtl,
          hint: THEMES.map((x) => x[1]).join(', '),
          parse: (v) => { const t = THEMES.find((x) => x[0] === v || x[1].toLowerCase() === v); return t ? { value: t[0], show: t[1] } : null; },
          set: (v) => { applyThemePreset(v); $$('#settings-form [data-theme-pick]').forEach((x) => x.classList.toggle('on', x.dataset.themePick === v)); return null; } },
        { id: 'accent', t: 'Accent colour', al: 'accent color colour primary secondary', hint: 'a colour name or #hex, like white, blue or #ff8800', d: 'Buttons, switches, the page bar and highlights. The background stays black. Pick one, or any colour with the last circle.', goals: ['look'], c: 'custom', wide: true, html: accentCtl,
          parse: (v) => parseColour(v), set: (v) => { setAccentHex(v); const i = $('#settings-form [data-c="accent.custom"]'); if (i) i.value = v; return null; } },
        { id: 'corners', t: 'Corners', d: 'How round panels, buttons and the navigation bar are.', goals: ['look'], c: 'custom', ...pickBy('look.corners', CORNERS), html: () => ctl.pills('look.corners', CORNERS, look.get('corners', 'default')) },
        { id: 'density', t: 'Density', d: 'Row height in the accounts list.', goals: ['look'], c: 'custom', ...pickBy('look.density', DENSITY), html: () => ctl.pills('look.density', DENSITY, store.get('compact', false) ? 'compact' : 'detailed') },
        { id: 'motion', t: 'Motion', d: 'How pages, menus and switches move. Kept on this PC.', goals: ['look'], c: 'custom', ...pickBy('look.motion', MOTION), html: () => ctl.pills('look.motion', MOTION, look.get('motion9', 'on')) },
      ] },
      { id: 'window', title: 'Window', rows: [
        { id: 'tray', t: 'Close to tray', d: 'The window hides; running clients and auto-rejoin keep working. Open it again from the tray icon.', c: 'toggle', get: () => !!st.tray.closeToTray, set: (v) => ({ tray: { closeToTray: v, ...(v ? { enabled: true } : {}) } }) },
        { id: 'winstart', t: 'Start with Windows', d: 'Starts hidden behind the tray icon when you sign in to Windows.', c: 'toggle', k: 'startWithWindows' },
      ] },
    ] },
    { area: 'Security', icon: 'shield', secs: [
      { id: 'vault', title: 'Vault', rows: [
        { id: 'enc', t: 'Cookie encryption', d: S.vaultMode === 'scrypt' ? 'Asked for at every start. Without it, nobody can read your cookies.' : 'Tied to your Windows account. Opens by itself when you sign in to Windows.', goals: ['safe'], c: 'custom',
          html: () => `<div class="pills" data-c="vault.mode"><button type="button" data-v="dpapi" class="${S.vaultMode !== 'scrypt' ? 'on' : ''}">Windows account</button><button type="button" data-v="scrypt" class="${S.vaultMode === 'scrypt' ? 'on' : ''}">Master password</button><i class="pill-ind"></i></div>` },
        ...(S.vaultMode === 'scrypt' ? [{ id: 'mpw', t: 'Master password', d: 'Changing it only re-wraps the key; cookies are not re-encrypted.', goals: ['safe'], c: 'custom', html: () => ctl.btn('Change\u2026', 'data-act="mp-change"') }] : []),
        { id: 'clip', t: 'Clear clipboard after copying a cookie', d: 'The cookie is wiped from the clipboard after this long.', goals: ['safe'], ...toggleNum('clearClipboardSec', 30, 's', { min: 5, max: 600 }) },
        { id: 'watchsi', t: 'Watch sign-ins', d: 'Checks every account\'s sign-in in the background, so a dead one is known before a launch finds it.', goals: ['safe'], c: 'custom', ...pickBy('watch.every', WATCH),
          html: () => ctl.pills('watch.every', WATCH, st.validateEveryHours) },
        { id: 'checkstart', t: 'Check sign-ins at start', d: 'Every account is checked once when the manager opens.', goals: ['safe'], c: 'toggle', k: 'autoValidateOnStart' },
      ] },
    ] },
    { area: 'Alerts', icon: 'bell', secs: [
      { id: 'discord', title: 'Discord alerts', custom: discordBlock },
    ] },
    { area: 'Data', icon: 'layers', secs: [
      { id: 'data', title: 'Data', rows: [
        { id: 'folder', t: 'Data folder', d: S.dataDir || '', mono: true, c: 'custom', html: () => ctl.btn('Open', 'data-act="open-data"') + ctl.btn('Open logs', 'data-act="open-logs"') },
        { id: 'backups', t: 'Backups', d: 'Copies of your vault (still encrypted), settings and run history. One is made each day; the newest 10 are kept.', c: 'custom', html: () => ctl.btn('Back up now', 'data-act="backup-now"'), extra: () => '<div id="backup-box" class="row-extra small"></div>' },
        { id: 'cleanlogs', t: 'Clean Roblox logs', d: 'Deletes Roblox\'s own log files older than a day, once an hour. They pile up to gigabytes with many clients.', goals: ['memory'], c: 'custom', ...onOff('cleanlogs', (v) => ({ cleanRobloxLogs: v })), html: () => ctl.btn('Clean now', 'data-act="clean-logs"') + ctl.toggle('cleanlogs', st.cleanRobloxLogs) },
        { id: 'diag', t: 'Diagnostics', d: 'A text file for bug reports. Cookies, passwords, webhooks, account names and your Windows user name are left out.', c: 'custom', html: () => ctl.btn('Export', 'data-act="diag"') },
      ] },
    ] },
    { area: 'About', icon: 'hex', secs: [
      { id: 'about', title: 'About', rows: [
        { id: 'updates', t: 'Check for updates', d: updateLine(), c: 'custom', ...onOff('updates', (v) => ({ checkUpdates: v })), html: () => ctl.btn('Check now', 'data-act="update-check"') + ctl.toggle('updates', st.checkUpdates !== false) },
        { id: 'version', t: `10k's Account Manager ${esc(S.update && S.update.current ? S.update.current : '')}`, d: 'Older versions are on the releases page too. They get no fixes and may not open data saved by this one.', c: 'custom', html: () => `<a class="btn sm" href="https://github.com/chudrys-archive/10k-roblox-account-manager/releases" target="_blank" rel="noopener">Open releases page ${icon('copy')}</a>` },
        { id: 'activity', t: 'Activity log', d: 'Everything the manager did, newest first.', c: 'custom', html: () => ctl.btn('Open', 'data-goto="logs"') },
        { id: 'shortcut', t: 'Desktop shortcut', d: 'Adds a shortcut that opens the manager.', c: 'custom', html: () => ctl.btn('Create', 'data-act="shortcut"') },
      ] },
    ] },
    { area: 'Shortcuts', icon: 'zap', secs: [
      { id: 'ownkeys', title: 'Own keys', custom: keysBlock },
      { id: 'globalkeys', title: 'Global keys', rows: [
        { id: 'hkopen', t: 'Show the manager', d: 'A key combination that works in any app, like Ctrl+Alt+R. Empty: none.', c: 'hotkey', k: 'tray.hotkeyOpen' },
        { id: 'hktile', t: 'Tile windows', d: 'A key combination that works in any app. Empty: none.', c: 'hotkey', k: 'tray.hotkeyTile' },
        { id: 'hkmin', t: 'Minimize all', d: 'A key combination that works in any app. Empty: none.', c: 'hotkey', k: 'tray.hotkeyMinimizeAll' },
      ] },
    ] },
  ];
}

function updateLine() {
  const u = S.update;
  if (!u) return 'Asks GitHub for a newer release now and then. It never downloads anything by itself.';
  if (u.available) return `Version ${u.latest} is out. You have ${u.current}.`;
  if (u.error) return `Last check failed: ${u.error}`;
  if (u.checkedAt) return `Up to date (${u.current}). Checked ${fmtAgo(u.checkedAt)}.`;
  return 'Asks GitHub for a newer release now and then. It never downloads anything by itself.';
}

// ---------------------------------------------------------------- custom blocks
function presetsBlock() {
  const pr = S.presets;
  if (!pr || !pr.list) return '';
  const ram = S.pc ? S.pc.ramGB * 1024 * 0.8 : 0;
  const roomOf = (p) => (ram && p.perClientMB ? Math.max(1, Math.floor(ram / p.perClientMB)) : 0);
  // recommend the preset that changes the least while still fitting the clients you plan to run
  const want = Math.max(Number(store.get('planN', 4)) || 4, (S.accounts || []).length);
  const fits = [...pr.list].reverse().find((p) => roomOf(p) >= want);
  const recId = ram ? (fits || pr.list[0]).id : (pr.list.find((p) => p.recommended) || {}).id;
  const cards = pr.list.map((p) => {
    const room = roomOf(p);
    const hl = p.highlights || [];
    return `<button type="button" class="pcard ${pr.current === p.id ? 'on' : ''}" data-preset="${esc(p.id)}">
      <span class="pc-top"><b>${esc(p.name)}</b>${p.id === recId ? `<span class="rec" title="Fits the ${want} clients you plan for">Recommended</span>` : ''}<span class="radio"></span></span>
      <span class="pc-blurb">${esc(p.blurb)}</span>
      ${room ? `<span class="pc-room">Room for about ${room}</span>` : ''}
      <span class="pc-hl">${hl.slice(0, 3).map((h) => `<span>${esc(h)}</span>`).join('')}${hl.length > 3 ? `<span class="muted">+${hl.length - 3}</span>` : ''}</span>
    </button>`;
  }).join('');
  return `<p class="set-lead">Pick one to start from. "Room for" is a rough count for this PC.</p>
    <div class="pcards">${cards}</div>
    <div class="set-fine" id="preset-preview"></div>`;
}

function measureBlock() {
  const m = SET.measure;
  let res = '';
  if (m && m.running) res = `<div class="measure-run"><i class="spin"></i>Watching ${m.n} client${m.n === 1 ? '' : 's'}\u2026 ${Math.max(0, Math.ceil((m.until - Date.now()) / 1000))} s left</div>`;
  else if (m && m.result) res = `<div class="measure-out">${m.result}</div>`;
  return `<div class="rows"><div class="row"><div class="row-t"><b>Plan for</b><p>Watches the clients already in a game for about 25 seconds, then suggests what to turn on. Nothing new is launched.</p></div>
    <div class="row-c">${ctl.num('plan.n', store.get('planN', 4), 'clients', { min: 1, max: 200, w: 64 })}${ctl.btn('Measure', 'data-act="measure"', 'primary')}</div></div>${res ? `<div class="row-extra pad">${res}</div>` : ''}</div>`;
}

function shareBlock() {
  return `<div class="rows"><div class="row"><div class="row-t"><b>Share code</b><p>Only performance settings travel: no accounts, passwords, launch arguments or hotkeys.</p></div>
    <div class="row-c wrap">${ctl.btn('Copy share code', 'data-act="share-copy"')}${ctl.btn('Paste share code\u2026', 'data-act="share-paste"')}${ctl.btn('Save to file\u2026', 'data-act="share-save"', 'ghost')}${ctl.btn('Load from file\u2026', 'data-act="share-load"', 'ghost')}</div></div></div>`;
}

function executorBlock() {
  const x = S.settings.executor;
  const rows = [
    // one switch: watch it, open it before clients launch, and open it again if it closes
    { id: 'exon', t: 'Keep the executor open', al: 'executor watch relaunch reopen before', d: 'Opens it before clients launch and again if it closes. It never touches a Roblox client.', c: 'toggle',
      get: () => !!(x && x.enabled), set: (v) => ({ executor: { enabled: v, relaunch: v, openBeforeClients: v } }) },
    { id: 'expath', t: 'Executor location', d: 'Pick one below, or paste the path to its .exe.', c: 'text', k: 'executor.path', ph: 'C:\\...\\Executor.exe', w: 300 },
    { id: 'exadmin', t: 'Needs administrator rights', d: 'Opens it with Run as administrator, so Windows asks each time unless you set it up once below.', c: 'toggle', k: 'executor.asAdmin' },
    { id: 'exre', t: 'Open it again if it closes', hidden: true, c: 'toggle', k: 'executor.relaunch' },
    { id: 'exbefore', t: 'Open it before clients launch', hidden: true, c: 'toggle', k: 'executor.openBeforeClients' },
    { id: 'exstart', t: 'Open it with the manager', hidden: true, c: 'toggle', k: 'executor.startWithManager' },
  ];
  for (const r of rows) ROWS.set(r.id, r); // custom-block rows save through the same handler as the rest
  return `<div class="rows">${rows.filter((r) => !r.hidden).map(rowHtml).join('')}<div class="row-extra pad"><div id="exec-finder"></div></div></div>`;
}

const ALERT_EVENTS = [['crash', 'Client crashed or closed'], ['disconnect', 'Kicked or disconnected'], ['sameAccount', 'Signed in elsewhere'], ['invalid', 'Sign-in expired'], ['throttled', 'Gave up rejoining'], ['launchFail', 'Launch failed'], ['executor', 'Executor closed'], ['memory', 'Memory running low']];
function discordBlock() {
  const a = S.settings.alerts;
  const rows = [
    { id: 'hook', t: 'Webhook', d: 'Server Settings \u2192 Integrations \u2192 Webhooks \u2192 Copy URL.', c: 'text', k: 'alerts.webhook', ph: 'https://discord.com/api/webhooks/\u2026', w: 300 },
    { id: 'mention', t: 'Mention on errors', d: 'Optional, for example <@your user id> or @here.', c: 'text', k: 'alerts.mention', ph: 'nobody', w: 200 },
    { id: 'quiet', t: 'Quiet hours', d: 'Holds back everything except errors during these hours.', c: 'custom',
      html: () => `<input type="time" class="tx" data-c="quiet.start" value="${esc(a.quiet.start)}" style="width:118px"><span class="mid">to</span><input type="time" class="tx" data-c="quiet.end" value="${esc(a.quiet.end)}" style="width:118px">${ctl.toggle('quiet.on', a.quiet.enabled)}` },
  ];
  for (const r of rows) if (r.k) ROWS.set(r.id, r);
  const ev = ALERT_EVENTS.map(([k, t]) => `<label class="chk"><input type="checkbox" data-c="ev.${k}" ${a.events[k] ? 'checked' : ''}><i></i>${esc(t)}</label>`).join('');
  return `<div class="rows">${rows.map(rowHtml).join('')}<div class="row"><div class="row-t"><b>Send an alert when</b><p>Each alert goes out at most once every ${esc(a.cooldownMin)} minutes per account.</p></div><div class="row-c">${ctl.btn(`${icon('bell')}Send test`, 'data-act="alert-test"')}</div></div><div class="row-extra pad"><div class="chks">${ev}</div></div></div>`;
}

const OWN_KEYS = [
  ['Go to Home', 'Ctrl 1'], ['Go to Play', 'Ctrl 2'], ['Go to Accounts', 'Ctrl 3'], ['Go to Performance', 'Ctrl 4'], ['Go to Servers', 'Ctrl 5'], ['Go to Monitor', 'Ctrl 6'], ['Go to Settings', 'Ctrl 7'],
  ['Add account', 'Ctrl N'], ['Find', 'Ctrl F'], ['Select all shown', 'Ctrl A'], ['Check selected, or all', 'Ctrl R'], ['Remove selected', 'Delete'], ['Press Play', 'Ctrl Enter'], ['Refresh what\'s shown', 'F5'], ['Command palette', 'Ctrl K'], ['Close dialog, clear selection', 'Esc'], ['Show shortcuts', '?'],
];
const kbd = (s) => s.split(' ').map((k) => `<kbd>${esc(k)}</kbd>`).join('');
function keysBlock() {
  const half = Math.ceil(OWN_KEYS.length / 2);
  const col = (list) => `<div class="keys-col">${list.map(([t, k]) => `<div class="krow"><span>${esc(t)}</span><span class="kk">${kbd(k)}</span></div>`).join('')}</div>`;
  return `<div class="rows keys">${col(OWN_KEYS.slice(0, half))}${col(OWN_KEYS.slice(half))}</div>`;
}

function shutdownCtl() {
  if (S.shutdownAt) return `<span class="mid">in ${esc(fmtIn(S.shutdownAt))}</span>${ctl.btn('Cancel', 'data-act="shutdown-cancel"')}`;
  return ctl.btn('Schedule\u2026', 'data-act="shutdown"');
}

// Themes are starting points: each sets the light/dark base and an accent, nothing else.
const THEMES = [
  ['glass', 'Black', 'dark', '', ['#000000', '#ededed']],
  ['midnight', 'Midnight', 'dark', '#7c8cff', ['#0b0d1a', '#7c8cff']],
  ['sakura', 'Sakura', 'dark', '#ff8fb8', ['#1a0f14', '#ff8fb8']],
  ['terminal', 'Terminal', 'dark', '#3ddc84', ['#050a06', '#3ddc84']],
  ['ocean', 'Ocean', 'dark', '#38bdf8', ['#06121c', '#38bdf8']],
  ['paper', 'Paper', 'light', '#e07a3f', ['#f6f1e7', '#e07a3f']],
];
function themesCtl() {
  const cur = look.get('themeName', '') || 'glass';
  return `<div class="themes">${THEMES.map(([id, n, , , [a, b]]) => `<button type="button" class="theme-chip ${cur === id ? 'on' : ''}" data-theme-pick="${id}"><span class="dots"><i style="background:${a}"></i><i style="background:${b}"></i></span>${esc(n)}</button>`).join('')}</div>`;
}
const SWATCHES = ['#f1f1f3', '#0a0a0b', '#c6f432', '#e75ce6', '#f9a8d4', '#fb923c', '#fbbf24', '#facc15', '#5eead4', '#60a5fa', '#a78bfa'];
function accentCtl() {
  const cur = (look.get('accentHex', '') || '').toLowerCase();
  return `<div class="swatches">${SWATCHES.map((c) => `<button type="button" class="sw ${cur === c || (!cur && c === DEFAULT_ACCENT) ? 'on' : ''}" data-hex="${c}" style="--c:${c}" title="${c}"></button>`).join('')}<label class="sw custom" title="Any colour"><input type="color" data-c="accent.custom" value="${esc(cur || DEFAULT_ACCENT)}"></label></div>`;
}

// ---------------------------------------------------------------- row markup
function rowValue(r) {
  if (r.get) return r.get(S.settings);
  if (r.k) return gp(r.k);
  return undefined;
}
function rowHtml(r) {
  if (r.sub) return `<div class="row-sub">${esc(r.sub)}</div>`;
  const v = rowValue(r);
  let c = '';
  if (r.c === 'toggle') c = ctl.toggle(r.id, !!v);
  else if (r.c === 'select') c = ctl.select(r.id, r.opts, v);
  else if (r.c === 'pills') c = ctl.pills(r.id, r.opts, v);
  else if (r.c === 'num') c = ctl.num(r.id, v, r.unit, r.opts);
  else if (r.c === 'text') c = ctl.text(r.id, v, r.ph, r.w);
  else if (r.c === 'hotkey') c = ctl.hotkey(r.id, v);
  else if (r.c === 'togglenum') { const on = Number(v) > 0; c = `<span class="tn ${on ? 'on' : ''}">${ctl.num(r.id + '.n', on ? v : (store.get('last.' + r.k) || r.on), r.unit, r.opts)}</span>${ctl.toggle(r.id, on)}`; }
  else if (r.c === 'custom') c = r.html();
  const q = (r.t + ' ' + (r.d || '') + ' ' + (r.more || '')).toLowerCase();
  const dep = r.dep && !gp(r.dep) ? ' dim' : '';
  return `<div class="row${dep}${r.wide ? ' wide' : ''}" data-row="${r.id}" data-q="${esc(q)}" data-goals="${esc((r.goals || []).join(' '))}">
    <div class="row-t"><b>${r.t}</b>${r.d ? `<p class="${r.mono ? 'mono' : ''}">${esc(r.d)}${r.more ? `<button type="button" class="more" data-more aria-label="More">${icon('chevron')}</button>` : ''}</p>` : ''}
      ${r.more ? `<div class="row-more"><div>${esc(r.more)}</div></div>` : ''}${r.note ? `<p class="note">${esc(r.note)}</p>` : ''}</div>
    <div class="row-c">${c}</div>${r.extra ? r.extra() : ''}</div>`;
}

// Every row by id, for the change handler
let ROWS = new Map();

function buildSettings() {
  const schema = rowsSchema();
  ROWS = new Map();
  for (const a of schema) for (const s of a.secs) for (const r of s.rows || []) if (r.id) ROWS.set(r.id, r);
  const toc = schema.map((a) => `<div class="toc-area" data-area="${esc(a.area)}"><button type="button" class="toc-a" data-jump="area-${a.area.toLowerCase()}">${icon(a.icon)}<span>${esc(a.area)}</span></button>
    <div class="toc-subs">${a.secs.filter((s) => !(a.secs.length === 1 && s.title === a.area)).map((s) => `<button type="button" class="toc-s" data-jump="sec-${s.id}">${esc(s.title)}</button>`).join('')}</div></div>`).join('');
  const goals = GOALS.map(([id, ic, t]) => `<button type="button" class="toc-a goal ${SET.goal === id ? 'on' : ''}" data-goal="${id}">${icon(ic)}<span>${esc(t)}</span></button>`).join('');
  $('#set-toc').innerHTML = SET.mode === 'goals' ? goals : toc;
  const presetName = S.presets && S.presets.list ? (S.presets.list.find((p) => p.id === S.presets.current) || {}).name : '';
  $('#settings-form').innerHTML = schema.map((a) => `<section class="set-area" id="area-${a.area.toLowerCase()}" data-area="${esc(a.area)}">
      <h2>${esc(a.area)}${a.area === 'Performance' ? `<span class="pstate"><i></i>${esc(presetName || 'Your own mix')}</span>` : ''}</h2>
      ${a.secs.map((s) => `<div class="set-sec" id="sec-${s.id}">${s.title === a.area ? '' : `<h3>${esc(s.title)}</h3>`}${s.custom ? `<div class="sec-custom">${s.custom()}</div>` : `<div class="rows">${s.rows.filter((r) => !r.hidden).map(rowHtml).join('')}</div>`}</div>`).join('')}
    </section>`).join('') + '<div class="no-results" hidden></div><div class="set-end"></div>';
  hydrateIcons($('#settings-form'));
  SET.built = true;
  paintBackups();
  paintExecFinder();
  applySetFilter();
  requestAnimationFrame(() => { $$('#settings-form .pills, #set-side .pills').forEach(placePill); spyToc(); });
}

/** Structure changes (vault mode, presets, accounts with their own caps, update status...) rebuild; anything else repaints values. */
function structSig() {
  const st = S.settings;
  return JSON.stringify([S.vaultMode, S.presets && S.presets.current, S.accounts.map((a) => a.perf && a.perf.fpsCap), S.roblox && S.roblox.path, S.update, S.shutdownAt, st.api.passwordSet, st.customFFlags ? 1 : 0, st.tray.hotkeyCloseAll, st.tray.hotkeyOpen, st.tray.hotkeyTile, st.tray.hotkeyMinimizeAll, SET.mode, S.dataDir, st.alerts.cooldownMin]);
}

renderSettings = function renderSettings(force) {
  if (!S || S.locked) return;
  const sig = structSig();
  const active = $('#tab-settings').classList.contains('active');
  if (!active && SET.built && !force) return;
  if (force || !SET.built || sig !== SET.sig) {
    const sc = $('#tab-settings').scrollTop;
    const focused = document.activeElement && document.activeElement.closest('#settings-form') ? document.activeElement : null;
    if (focused && SET.built && !force) { SET.deferred = true; return; } // never rebuild under someone typing
    SET.sig = sig;
    buildSettings();
    $('#tab-settings').scrollTop = sc;
    return;
  }
  paintSettings();
};

/** Brings every control in line with the saved settings, except the one being edited. */
function paintSettings(all = false) {
  if (!SET.built) return;
  for (const r of ROWS.values()) {
    const row = $(`#settings-form [data-row="${r.id}"]`);
    if (!row) continue;
    const v = rowValue(r);
    if (r.dep) row.classList.toggle('dim', !gp(r.dep));
    if (r.now) { const pl = $(`[data-c="${r.id}"]`, row); const v = r.now(); if (pl && !$(`button.on[data-v="${v}"]`, pl)) pickPill(pl, v); continue; }
    if (r.c === 'toggle') { const i = $(`input[data-c="${r.id}"]`, row); if (i) i.checked = !!v; }
    else if (r.c === 'select' || r.c === 'num' || r.c === 'text' || r.c === 'hotkey') {
      const i = $(`[data-c="${r.id}"]`, row);
      if (i && (all || i !== document.activeElement) && !SET.pending.size) i.value = v ?? '';
    } else if (r.c === 'togglenum') {
      const on = Number(v) > 0;
      const t = $(`input[data-c="${r.id}"]`, row); if (t) t.checked = on;
      const n = $(`input[data-c="${r.id}.n"]`, row);
      if (n && on && n !== document.activeElement && !SET.pending.size) n.value = v;
      const tn = $('.tn', row); if (tn) tn.classList.toggle('on', on);
    }
  }
  $$('#settings-form [data-preset]').forEach((b) => b.classList.toggle('on', S.presets && S.presets.current === b.dataset.preset));
  if (SET.deferred && !(document.activeElement && document.activeElement.closest('#settings-form'))) { SET.deferred = false; renderSettings(true); }
}

// ---------------------------------------------------------------- sliding pill indicator ("liquid" segmented controls)
function placePill(p) {
  const ind = p.querySelector('.pill-ind');
  const on = p.querySelector('button.on');
  if (!ind) return;
  if (!on || !p.offsetWidth) { ind.style.opacity = '0'; return; }
  ind.style.opacity = '1';
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
}
function pickPill(p, v) {
  p.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
  placePill(p);
}

// ---------------------------------------------------------------- filter and table of contents
function applySetFilter() {
  const q = (($('#settings-search') || {}).value || '').trim().toLowerCase();
  const goal = SET.mode === 'goals' ? SET.goal : '';
  const form = $('#settings-form');
  form.classList.toggle('filtering', !!(q || goal));
  // a typed command ("fps 12") shows the one row it will change
  const qs = q ? quickSetNow() : null;
  const only = qs && qs.row ? qs.row.id : '';
  let shown = 0;
  $$('.set-sec', form).forEach((sec) => {
    const rows = $$('.row[data-row]', sec);
    let any = false;
    if (!q && !goal) { rows.forEach((r) => r.classList.remove('hidden')); any = true; }
    else if (rows.length) {
      const titleHit = q && $('h3', sec).textContent.toLowerCase().includes(q);
      rows.forEach((r) => {
        const hit = only ? r.dataset.row === only
          : (!q || titleHit || r.dataset.q.includes(q)) && (!goal || r.dataset.goals.split(' ').includes(goal));
        r.classList.toggle('hidden', !hit);
        if (hit) any = true;
      });
      $$('.row-sub', sec).forEach((s) => s.classList.toggle('hidden', true));
    } else any = !goal && !only && sec.textContent.toLowerCase().includes(q);
    if (!q && !goal) $$('.row-sub', sec).forEach((s) => s.classList.remove('hidden'));
    sec.classList.toggle('hidden', !any);
    if (any) shown++;
  });
  $$('.set-area', form).forEach((a) => a.classList.toggle('hidden', !$$('.set-sec:not(.hidden)', a).length));
  const nr = $('.no-results', form);
  if (nr) { nr.hidden = !!shown; nr.textContent = q ? `No settings match "${q}".` : 'Nothing here yet.'; }
}
function spyToc() {
  const tab = $('#tab-settings');
  if (!tab || !SET.built || SET.mode !== 'areas') return;
  const top = tab.getBoundingClientRect().top + 90;
  let area = null; let sec = null;
  for (const a of $$('#settings-form .set-area:not(.hidden)')) if (a.getBoundingClientRect().top <= top) area = a;
  area = area || $('#settings-form .set-area:not(.hidden)');
  if (area) for (const s of $$('.set-sec:not(.hidden)', area)) if (s.getBoundingClientRect().top <= top) sec = s;
  $$('#set-toc .toc-area').forEach((t) => t.classList.toggle('open', !!area && t.dataset.area === area.dataset.area));
  $$('#set-toc .toc-s').forEach((b) => b.classList.toggle('on', !!sec && b.dataset.jump === sec.id));
}
$('#tab-settings').addEventListener('scroll', () => requestAnimationFrame(spyToc), { passive: true });
$('#settings-search').addEventListener('input', () => { applySetFilter(); spyToc(); paintQuickSet(); });

// ---------------------------------------------------------------- type to set: "fps 10", "rejoin off", "texture lowest"
function quickSetNow() {
  const q = ($('#settings-search') || {}).value || '';
  return window.QuickSet ? window.QuickSet.parseQuickSet(q, [...ROWS.values()]) : null;
}
function paintQuickSet() {
  const hint = $('#qs-hint');
  if (!hint) return;
  const r = quickSetNow();
  hint.hidden = !r;
  if (!r) return;
  hint.classList.toggle('bad', !!r.error);
  hint.innerHTML = r.error ? esc(r.error) : `<kbd>Enter</kbd> sets <b>${esc(r.row.t)}</b> to <b>${esc(r.show)}</b>`;
}
$('#settings-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const r = quickSetNow();
  if (!r) return;
  e.preventDefault();
  if (r.error) { toast('warn', r.error); return; }
  const row = r.row;
  if (row.c === 'togglenum' && r.value > 0) store.set('last.' + row.k, r.value);
  const patch = row.set ? row.set(r.value) : nested(row.k, r.value);
  if (patch) saveSetting(patch);
  sfx('switch');
  toast('ok', `${row.t}: ${r.show}`);
  const box = $('#settings-search');
  box.value = '';
  applySetFilter(); paintQuickSet();
  // show the row that changed
  const el = $(`#settings-form [data-row="${row.id}"]`);
  if (el) {
    const tab = $('#tab-settings');
    tab.scrollTo({ top: tab.scrollTop + el.getBoundingClientRect().top - tab.getBoundingClientRect().top - 80, behavior: 'smooth' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
});
$('#set-side').addEventListener('click', (e) => {
  const m = e.target.closest('[data-setmode]');
  if (m) { SET.mode = m.dataset.setmode; SET.goal = SET.mode === 'goals' ? (SET.goal || 'more') : ''; pickPill(m.parentElement, SET.mode); buildSettings(); return; }
  const g = e.target.closest('[data-goal]');
  if (g) { SET.goal = g.dataset.goal; $$('#set-toc [data-goal]').forEach((b) => b.classList.toggle('on', b === g)); applySetFilter(); $('#tab-settings').scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const j = e.target.closest('[data-jump]');
  if (j) {
    const el = document.getElementById(j.dataset.jump);
    if (!el) return;
    const tab = $('#tab-settings');
    tab.scrollTo({ top: tab.scrollTop + el.getBoundingClientRect().top - tab.getBoundingClientRect().top - 12, behavior: look.get('motion9', 'on') === 'off' ? 'auto' : 'smooth' });
  }
});

// ---------------------------------------------------------------- changes
const form = () => $('#settings-form');
form().addEventListener('change', (e) => {
  const el = e.target.closest('[data-c]');
  if (!el) return;
  const id = el.dataset.c;
  const r = ROWS.get(id);
  if (r && r.c === 'toggle') {
    sfx('switch');
    saveSetting(r.set ? r.set(el.checked) : nested(r.k, el.checked));
    if (r.k && r.k === 'gfx.lighter') $$('#settings-form .row').forEach((x) => { const rr = ROWS.get(x.dataset.row); if (rr && rr.dep === 'gfx.lighter') x.classList.toggle('dim', !el.checked); });
    return;
  }
  if (r && r.c === 'select') { saveSetting(nested(r.k, el.value)); return; }
  if (r && r.c === 'togglenum') {
    sfx('switch');
    const n = $(`input[data-c="${id}.n"]`, el.closest('.row'));
    const val = el.checked ? (Number(n.value) || r.on) : 0;
    el.closest('.row').querySelector('.tn').classList.toggle('on', el.checked);
    saveSetting(nested(r.k, val));
    return;
  }
  if (id.endsWith('.n') && ROWS.get(id.slice(0, -2))) {
    const rr = ROWS.get(id.slice(0, -2));
    const t = $(`input[data-c="${rr.id}"]`, el.closest('.row'));
    if (Number(el.value) > 0) store.set('last.' + rr.k, Number(el.value));
    if (t && t.checked) saveSetting(nested(rr.k, Number(el.value)), { delay: 300 });
    return;
  }
  const S2 = S.settings;
  switch (id) {
    case 'giveup.n': saveSetting({ watchdog: { breakerDisconnects: Number(el.value) } }); return;
    case 'giveup.m': saveSetting({ watchdog: { breakerWindowMin: Number(el.value) } }); return;
    case 'afk.every': saveSetting({ antiAfk: { intervalMin: Number(el.value) } }); return;
    case 'cleanlogs': sfx('switch'); saveSetting({ cleanRobloxLogs: el.checked }); return;
    case 'updates': sfx('switch'); saveSetting({ checkUpdates: el.checked }); return;
    case 'quiet.on': sfx('switch'); saveSetting({ alerts: { quiet: { ...S2.alerts.quiet, enabled: el.checked } } }); return;
    case 'quiet.start': case 'quiet.end': saveSetting({ alerts: { quiet: { ...S2.alerts.quiet, [id.slice(6)]: el.value } } }); return;
    case 'api.pw': if (el.value) { saveSetting({ api: { password: el.value } }); el.value = ''; } return;
    case 'plan.n': { store.set('planN', Number(el.value) || 4); const box = $('#sec-presets .sec-custom'); if (box) { box.innerHTML = presetsBlock(); hydrateIcons(box); } return; }
    case 'look.sound': look.set('sound', el.checked ? 'on' : 'off'); sfx('switch'); return;
    case 'accent.custom': setAccentHex(el.value); return;
    default:
      if (id.startsWith('ev.')) { sfx('switch'); saveSetting({ alerts: { events: { [id.slice(3)]: el.checked } } }); }
  }
});
form().addEventListener('input', (e) => {
  const el = e.target.closest('[data-c]');
  if (!el) return;
  const r = ROWS.get(el.dataset.c);
  if (r && (r.c === 'num' || r.c === 'text')) {
    const v = r.c === 'num' ? Number(el.value) : el.value;
    if (r.c === 'num' && el.value === '') return;
    saveSetting(nested(r.k, v), { delay: r.c === 'num' ? 500 : 700, key: r.k });
  }
  if (el.dataset.c === 'accent.custom') setAccentHex(el.value, true);
});
form().addEventListener('click', (e) => {
  const more = e.target.closest('[data-more]');
  if (more) { more.closest('.row').classList.toggle('open'); return; }
  const pb = e.target.closest('.pills button');
  if (pb) { onPill(pb.parentElement.dataset.c, pb.dataset.v, pb); return; }
  const th = e.target.closest('[data-theme-pick]');
  if (th) { applyThemePreset(th.dataset.themePick); $$('#settings-form [data-theme-pick]').forEach((x) => x.classList.toggle('on', x === th)); return; }
  const sw = e.target.closest('[data-hex]');
  if (sw) { setAccentHex(sw.dataset.hex); return; }
  const hx = e.target.closest('[data-hk-x]');
  if (hx) { const r = ROWS.get(hx.dataset.hkX); if (r) { saveSetting(nested(r.k, '')); $(`[data-c="${r.id}"]`, hx.parentElement).value = ''; } return; }
  const a = e.target.closest('[data-act]');
  if (a) { sfx('click'); runAct(a.dataset.act, a); }
});

function onPill(id, v, b) {
  if (!id) return;
  const p = b.parentElement;
  sfx('click');
  if (id === 'look.theme') { setThemeMode(v); pickPill(p, v); return; }
  if (id === 'look.corners') { look.set('corners', v); applyLook(); pickPill(p, v); requestAnimationFrame(() => $$('.pills').forEach(placePill)); return; }
  if (id === 'look.motion') { look.set('motion9', v); applyLook(); pickPill(p, v); return; }
  if (id === 'look.density') { if ((v === 'compact') !== !!store.get('compact', false)) $('#btn-density').click(); pickPill(p, v); return; }
  if (id === 'watch.every') { saveSetting({ validateEveryHours: Number(v) }); pickPill(p, v); return; }
  if (id === 'afk.action') { saveSetting({ antiAfk: { action: v } }); pickPill(p, v); return; }
  if (id === 'vault.mode') { if ((v === 'scrypt') !== (S.vaultMode === 'scrypt')) run(() => changeVaultMode(v)); return; }
  const r = ROWS.get(id);
  if (r && r.pick) { const patch = r.pick(v); if (patch) saveSetting(patch); pickPill(p, v); return; }
  if (r && r.k) { saveSetting(nested(r.k, isNaN(Number(v)) ? v : Number(v))); pickPill(p, v); }
}

// Hotkey recorder: click the box, press the keys.
form().addEventListener('keydown', (e) => {
  const el = e.target;
  if (!el.matches || !el.matches('input.hkrec') || e.key === 'Tab') return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape') { el.blur(); return; }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  const r = ROWS.get(el.dataset.c);
  if (!r) return;
  if ((e.key === 'Backspace' || e.key === 'Delete') && !(e.ctrlKey || e.altKey || e.metaKey)) { el.value = ''; saveSetting(nested(r.k, '')); return; }
  const fk = /^F([1-9]|1\d|2[0-4])$/;
  const k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : fk.test(e.code) ? e.code : '';
  if (!k) { toast('error', 'Use a letter, a digit or F1 to F24'); return; }
  if (!(e.ctrlKey || e.altKey || e.metaKey)) { toast('error', 'Add Ctrl, Alt or Win'); return; }
  el.value = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Win', k].filter(Boolean).join('+');
  const patch = nested(r.k, el.value);
  if (!S.settings.tray.enabled) patch.tray.enabled = true; // global keys live in the tray helper
  saveSetting(patch);
  el.blur();
});
form().addEventListener('focusin', (e) => { if (e.target.matches && e.target.matches('input.hkrec')) { e.target.dataset.was = e.target.value; e.target.value = ''; e.target.placeholder = 'Press the keys\u2026'; } });
form().addEventListener('focusout', (e) => { if (e.target.matches && e.target.matches('input.hkrec')) { if (!e.target.value) e.target.value = e.target.dataset.was || ''; e.target.placeholder = 'Click to set'; } });

// ---------------------------------------------------------------- actions
async function runAct(act, b) {
  try {
    b.disabled = true;
    switch (act) {
      case 'fflags': return await editFFlags();
      case 'measure': return measure();
      case 'share-copy': { const r = await call('/ui/share/export', {}); await navigator.clipboard.writeText(r.code); toast('ok', 'Share code copied'); return; }
      case 'share-paste': { const code = await promptDialog('Paste a share code', { placeholder: 'IRAMS1:\u2026', ok: 'Apply', hint: 'Only performance settings change.' }); if (code) { const r = await call('/ui/share/import', { code }); toast('ok', `${r.applied} settings applied`); } return; }
      case 'share-save': { const r = await call('/ui/share/export', {}); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.code], { type: 'text/plain' })); a.download = '10k-setup.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); return; }
      case 'share-load': { const f = await pickFile('.txt'); if (!f) return; const code = (await f.text()).trim(); const r = await call('/ui/share/import', { code }); toast('ok', `${r.applied} settings applied`); return; }
      case 'shutdown': {
        const m = await promptDialog('Shut down the PC in how many minutes?', { value: '60', ok: 'Schedule', hint: 'Windows shows its own warning before it shuts down. You can cancel it here.' });
        if (m === null) return;
        const n = Number(m);
        if (!(n > 0)) throw new Error('Enter a number of minutes');
        await call('/ui/shutdown', { minutes: n }); toast('ok', `The PC shuts down in ${n} min`); return;
      }
      case 'shutdown-cancel': await call('/ui/shutdown', { minutes: 0 }); toast('ok', 'Shutdown cancelled'); return;
      case 'bg-choose': { const f = await pickFile('image/*'); if (f) { await setBackground(f); renderSettings(true); } return; }
      case 'bg-clear': localStorage.removeItem('iram_bgimg'); applyBackground(); renderSettings(true); return;
      case 'mp-change': return await changeVaultMode('scrypt', true);
      case 'api-copy': await navigator.clipboard.writeText(S.apiUrl); toast('ok', 'Address copied'); return;
      case 'open-data': await call('/ui/folder', { which: 'data' }); return;
      case 'open-logs': await call('/ui/folder', { which: 'logs' }); return;
      case 'backup-now': { const r = await call('/ui/backups/create', {}); toast('ok', `Backup made: ${r.name}`); await refreshBackups(); return; }
      case 'clean-logs': { const r = await call('/ui/roblox-logs/clean', {}); toast('ok', r.removed ? `Removed ${r.removed} old log file(s), ${Math.round(r.bytes / 1048576)} MB` : 'No old Roblox logs to remove'); return; }
      case 'diag': return await exportDiagnostics();
      case 'update-check': { const r = await call('/ui/update/check', {}); toast(r.error ? 'error' : 'ok', r.error ? r.error : r.available ? `Version ${r.latest} is out` : 'You have the newest version'); return; }
      case 'shortcut': await call('/ui/shortcut', {}); toast('ok', 'Shortcut added to your desktop'); return;
      case 'alert-test': await call('/ui/alerts/test', {}); toast('ok', 'Test alert sent. Check your Discord channel'); return;
    }
  } catch (e) { toast('error', e.message); } finally { b.disabled = false; }
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.onchange = () => resolve(i.files[0] || null);
    i.click();
  });
}

async function editFFlags() {
  const d = openDialog(`<h2>Custom FFlags</h2><p class="muted small">JSON. Merged over the graphics settings, written as each client starts.</p>
    <textarea id="ff-text" spellcheck="false" style="width:100%;min-height:220px;font-family:var(--mono);font-size:12.5px">${esc(S.settings.customFFlags ? JSON.stringify(JSON.parse(S.settings.customFFlags), null, 2) : '{\n  \n}')}</textarea>
    <div class="err small" id="ff-err"></div>
    <div class="foot"><button class="btn ghost" data-close>Cancel</button><button class="btn" id="ff-clear">Clear</button><button class="btn primary" id="ff-save">Save</button></div>`, { wide: true });
  const save = async (txt) => {
    let out = '';
    if (txt.trim() && txt.trim() !== '{}') {
      try { const o = JSON.parse(txt); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('Use an object: { "Name": value }'); out = JSON.stringify(o); }
      catch (e) { $('#ff-err', d).textContent = e.message; return; }
    }
    await call('/ui/settings', { customFFlags: out });
    closeDialog(); flashSaved();
  };
  bind($('#ff-save', d), () => save($('#ff-text', d).value));
  bind($('#ff-clear', d), () => save(''));
}

async function changeVaultMode(to, changeOnly = false) {
  const cur = S.vaultMode === 'scrypt';
  const curPw = cur ? await promptDialog('Current master password', { type: 'password', ok: 'Next' }) : '';
  if (curPw === null) return;
  let pw = '';
  if (to === 'scrypt') {
    pw = await promptDialog(changeOnly ? 'New master password' : 'Choose a master password', { type: 'password', ok: 'Next', hint: 'At least 6 characters. If you forget it, the vault cannot be opened.' });
    if (pw === null) return;
    if (pw.length < 6) throw new Error('Use at least 6 characters');
    const again = await promptDialog('Type it again', { type: 'password', ok: 'Confirm' });
    if (again === null) return;
    if (again !== pw) throw new Error('The passwords did not match');
  }
  await call('/ui/security/master-password', { current: curPw, password: pw });
  toast('ok', to === 'scrypt' ? (changeOnly ? 'Master password changed' : 'Cookies are now protected by your master password') : 'Cookies are now tied to your Windows account');
}

// For this PC: watch running clients for 25 seconds and suggest settings for the planned number.
function measure() {
  const insts = (S.launcher.instances || []).filter((i) => i.pid);
  const n = Number(($('#settings-form [data-c="plan.n"]') || {}).value) || 4;
  if (!insts.length) { SET.measure = { result: 'No clients are open. Start one or two in a game first, then measure.' }; repaintMeasure(); return; }
  SET.measure = { running: true, n: insts.length, until: Date.now() + 25000, samples: [] };
  repaintMeasure();
  const tick = setInterval(() => {
    const now = (S.launcher.instances || []).filter((i) => i.pid);
    const cpu = now.map((i) => i.cpuPct).filter((x) => Number.isFinite(x));
    const mem = now.map((i) => i.privMB || i.memMB).filter((x) => Number.isFinite(x));
    if (cpu.length || mem.length) SET.measure.samples.push({ cpu: cpu.length ? cpu.reduce((a, b) => a + b, 0) / cpu.length : null, mem: mem.length ? mem.reduce((a, b) => a + b, 0) / mem.length : null });
    if (Date.now() >= SET.measure.until) { clearInterval(tick); finishMeasure(n); }
    else repaintMeasure();
  }, 1000);
}
function finishMeasure(n) {
  const s = SET.measure.samples;
  const avg = (k) => { const v = s.map((x) => x[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const cpu = avg('cpu'); const mem = avg('mem');
  const ramMB = (S.pc ? S.pc.ramGB : 16) * 1024;
  const totCpu = cpu != null ? cpu * n : null; const totMem = mem != null ? mem * n : null;
  const tips = [];
  if (totMem != null && totMem > ramMB * 0.8) tips.push('turn on Start clients tiny, Lighter rendering with Lowest textures, and Trim memory every 10 min');
  else if (totMem != null && totMem > ramMB * 0.6) tips.push('turn on Trim memory every 15 min');
  if (totCpu != null && totCpu > 85) tips.push('set the FPS cap to 10\u201315 and turn on Adaptive limits with Fair CPU cap');
  else if (totCpu != null && totCpu > 60) tips.push('set the FPS cap to 20\u201330 and turn on Adaptive limits');
  const line = `Each client uses about ${cpu != null ? cpu.toFixed(1) + '% CPU' : '? CPU'} and ${mem != null ? Math.round(mem) + ' MB' : '? MB'}. ${n} would need about ${totCpu != null ? Math.round(totCpu) + '%' : '?'} CPU and ${totMem != null ? (totMem / 1024).toFixed(1) + ' GB' : '?'} of your ${S.pc ? S.pc.ramGB : '?'} GB.`;
  SET.measure = { result: esc(line) + '<br>' + (tips.length ? '<b>Suggested:</b> ' + esc(tips.join('; ')) + '.' : '<b>Your PC has room for that.</b> No change needed.') };
  repaintMeasure();
}
function repaintMeasure() {
  const box = $('#sec-thispc .sec-custom');
  if (box) { const keep = $('#settings-form [data-c="plan.n"]'); const v = keep ? keep.value : 4; box.innerHTML = measureBlock(); hydrateIcons(box); const k2 = $('#settings-form [data-c="plan.n"]'); if (k2) k2.value = v; }
}

// ---------------------------------------------------------------- appearance that lives in this window
function setThemeMode(mode) {
  look.set('themeMode', mode);
  const want = mode === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : mode;
  if (document.documentElement.getAttribute('data-theme') !== want) $('#btn-theme').click();
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (look.get('themeMode', '') === 'system') setThemeMode('system'); });

function hexToRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
function setAccentHex(hex, live = false) {
  look.set('accentHex', hex);
  look.set('accent', '');
  applyAccentHex();
  if (!live) { $$('#settings-form .sw[data-hex]').forEach((x) => x.classList.toggle('on', x.dataset.hex === hex)); sfx('click'); }
}
const DEFAULT_ACCENT = '#f1f1f3'; // white accent on the black background (9.4.7); any colour can be picked
function applyAccentHex() {
  const de = document.documentElement;
  // 9.4.7: black is the background now, not the accent. The black accent that 9.4.2-9.4.5 set goes back to the default once.
  if (!look.get('accentV5', '')) { if ((look.get('accentHex', '') || '').toLowerCase() === '#0a0a0b') look.set('accentHex', ''); look.set('accentV5', '1'); }
  const hex = look.get('accentHex', '') || DEFAULT_ACCENT;
  const rgb = hexToRgb(hex);
  if (!rgb) { ['--accent', '--accent-text', '--on-accent', '--accent-soft'].forEach((p) => de.style.removeProperty(p)); de.removeAttribute('data-accent-dark'); de.removeAttribute('data-accent-light'); return; }
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  de.removeAttribute('data-accent');
  // a very dark colour needs a light outline and light lines on the dark theme (style.css: [data-accent-dark])
  if (lum < 0.18) de.setAttribute('data-accent-dark', ''); else de.removeAttribute('data-accent-dark');
  // a very light colour on the light theme would vanish: the light theme then uses ink for it (style.css: [data-accent-light])
  if (lum > 0.82) de.setAttribute('data-accent-light', ''); else de.removeAttribute('data-accent-light');
  de.style.setProperty('--accent', hex);
  de.style.setProperty('--accent-text', hex);
  de.style.setProperty('--on-accent', lum > 0.6 ? '#0a0a0b' : '#ffffff');
  de.style.setProperty('--accent-soft', `rgba(${rgb.join(',')},.16)`);
}
// "accent red", "colour #ff8800", "primary black"
const NAMED_COLOURS = { black: '#0a0a0b', white: '#f1f1f3', gray: '#8b8f98', grey: '#8b8f98', red: '#ef4444', orange: '#fb923c', yellow: '#facc15', gold: '#fbbf24', lime: '#c6f432', green: '#22c55e', teal: '#5eead4', cyan: '#22d3ee', blue: '#60a5fa', purple: '#a78bfa', violet: '#a78bfa', pink: '#f9a8d4', magenta: '#e75ce6' };
function parseColour(v) {
  const t = String(v || '').trim().toLowerCase().replace(/\s+/g, '');
  if (NAMED_COLOURS[t]) return { value: NAMED_COLOURS[t], show: t[0].toUpperCase() + t.slice(1) };
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(t);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return { value: '#' + h, show: '#' + h };
}
function applyThemePreset(id) {
  const t = THEMES.find((x) => x[0] === id);
  if (!t) return;
  const glass = id === 'glass'; // the default look: no skin, and your own accent stays
  look.set('themeName', glass ? '' : id);
  setThemeMode(t[2]);
  look.set('themeMode', t[2]);
  if (glass) document.documentElement.removeAttribute('data-skin'); else document.documentElement.setAttribute('data-skin', id);
  if (t[3]) setAccentHex(t[3]);
  $$('#settings-form [data-c="look.theme"]').forEach((p) => pickPill(p, t[2]));
}
function applySkin() { const n = look.get('themeName', ''); if (n) document.documentElement.setAttribute('data-skin', n); else document.documentElement.removeAttribute('data-skin'); }

async function setBackground(file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 1920 / img.width);
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.82);
  try { localStorage.setItem('iram_bgimg', url); } catch { throw new Error('That picture is too large. Try a smaller one.'); }
  applyBackground();
}
function applyBackground() {
  const url = localStorage.getItem('iram_bgimg');
  document.documentElement.classList.toggle('has-bg', !!url);
  document.body.style.setProperty('--bg-img', url ? `url("${url}")` : 'none');
}

// Sound effects: tiny synthesized ticks, no files. Off by default.
let actx = null;
function sfx(kind) {
  if (look.get('sound', 'off') !== 'on') return;
  try {
    actx = actx || new AudioContext();
    const o = actx.createOscillator(); const g = actx.createGain();
    const t = actx.currentTime;
    o.type = 'sine';
    o.frequency.setValueAtTime(kind === 'switch' ? 660 : kind === 'note' ? 880 : 520, t);
    o.frequency.exponentialRampToValueAtTime(kind === 'switch' ? 990 : 420, t + 0.06);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    o.connect(g).connect(actx.destination);
    o.start(t); o.stop(t + 0.1);
  } catch { /* no audio device */ }
}
document.addEventListener('click', (e) => { if (e.target.closest('.nav button, .btn.primary')) sfx('click'); }, true);

applySkin();
applyAccentHex();
applyBackground();
if (look.get('themeMode', '') === 'system') setThemeMode('system');
window.addEventListener('resize', () => $$('.pills').forEach(placePill));
