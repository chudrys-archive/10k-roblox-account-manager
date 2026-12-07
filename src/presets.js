'use strict';

/**
 * One-click performance presets. Each preset is a plain set of settings values; nothing here touches the game.
 * Only "barely" is kept: it pins every on/off toggle that matters for running many clients.
 */
const PRESETS = [
  {
    id: 'barely', name: 'Max alts', perClientMB: 650, highlights: ['10 FPS', 'Lowest graphics', 'Start clients tiny', 'CPU cap 7%'],
    blurb: 'Most clients, least detail.',
    settings: {
      fpsCap: 10,
      multiInstance: true,
      launchDelaySec: 10,
      signInGapSec: 30,
      launchTimeoutSec: 90,
      onAlreadyRunning: 'skip',
      neverUpdateRoblox: false,
      skipUpdateCheck: true,
      renameWindows: true,
      autoTile: true,
      dryRun: false,
      graphicsApi: 'auto',
      fastProfile: 'lowest',
      graphicsLevel: 1,
      windowWidth: 320,
      windowHeight: 240,
      customFFlags: '{"DFIntDebugFRMQualityLevelOverride":1,"FIntFRMMinGrassDistance":0,"FIntFRMMaxGrassDistance":0,"DFIntCSGLevelOfDetailSwitchingDistance":0,"DFIntCSGLevelOfDetailSwitchingDistanceL12":0,"DFIntCSGLevelOfDetailSwitchingDistanceL23":0,"DFIntCSGLevelOfDetailSwitchingDistanceL34":0,"DFFlagDebugPauseVoxelizer":"True","FFlagDebugSkyGray":"True","FIntDebugForceMSAASamples":1}',
      noPowerThrottle: true,
      clientPriority: 'BelowNormal',
      trimMemoryMin: 10,
      trimWhenFreeBelowPct: 100,
      workingSetCapMB: 0, // a ceiling crashed clients on load; memory trim does the job safely
      cpuCapPct: 7,
      cpuCapSpareFront: false,
      closeAllKeepsMain: true,
      minimizedAction: 'park',
      'captchaGuard.enabled': true,
      'captchaGuard.pauseAll': true,
      'antiAfk.enabled': false,
      'antiAfk.includeUntracked': false,
      'schedule.enabled': false,
      'schedule.closeAtEnd': false,
      'executor.enabled': true,
      'executor.relaunch': false,
      'executor.startWithManager': true,
      'executor.asAdmin': false,
      'executor.openBeforeClients': true,
      'executor.afterLaunch.rerunOnRestart': true,
    },
  },
  {
    id: 'balanced', name: 'Balanced', perClientMB: 1000, highlights: ['30 FPS', 'Lowest graphics', 'Stay on screen', 'Trim memory'],
    blurb: 'A good start for most PCs.',
    settings: {
      fpsCap: 30, graphicsLevel: 1, fastProfile: 'low', windowWidth: 0, windowHeight: 0, cpuCapPct: 0, cpuFair: false, workingSetCapMB: 0,
      trimMemoryMin: 15, trimWhenFreeBelowPct: 50, clientPriority: 'BelowNormal', minimizedAction: 'leave', 'gfx.lighter': false,
    },
  },
  {
    id: 'defaults', name: 'Roblox defaults', perClientMB: 1600, recommended: true, highlights: ['No FPS cap', 'Your own graphics', 'Stay on screen'],
    blurb: 'Leaves Roblox as it is.',
    settings: {
      fpsCap: 0, graphicsLevel: 0, fastProfile: 'off', windowWidth: 0, windowHeight: 0, cpuCapPct: 0, cpuFair: false, workingSetCapMB: 0, trimMemoryMin: 0,
      clientPriority: 'Normal', minimizedAction: 'leave', customFFlags: '', 'gfx.lighter': false, noPowerThrottle: false,
    },
  },
];

const LABELS = {
  fpsCap: 'FPS cap', graphicsLevel: 'Graphics quality', fastProfile: 'Textures', windowWidth: 'Window width', windowHeight: 'Window height',
  clientPriority: 'CPU priority', signInGapSec: 'Sign-in gap (s)', launchDelaySec: 'Launch delay (s)', launchTimeoutSec: 'Launch timeout (s)', noPowerThrottle: 'Disable power throttling', customFFlags: 'Custom FFlags',
  trimWhenFreeBelowPct: 'Trim only when free memory is below (%)', cpuCapSpareFront: 'Spare the front window from the CPU cap', closeAllKeepsMain: 'Close all keeps the main account',
  'watchdog.enabled': 'Watchdog', 'watchdog.screenCheckSec': 'Screen check (s)', 'watchdog.frozenMin': 'Frozen picture (min)', 'watchdog.noJoinRestartMin': 'No-join restart (min)', 'watchdog.killHungAfterSec': 'Kill hung after (s)', 'captchaGuard.enabled': 'Captcha guard', trimMemoryMin: 'Memory trim (min)', cpuCapPct: 'CPU cap per background client (%)', minimizedAction: 'Minimized windows',
  multiInstance: 'Multi-instance', onAlreadyRunning: 'If already running', neverUpdateRoblox: 'Never update Roblox', skipUpdateCheck: 'Skip Roblox update check',
  renameWindows: 'Name windows after accounts', autoTile: 'Tile windows after launch', dryRun: 'Dry run', graphicsApi: 'Graphics API', workingSetCapMB: 'Throttle on high memory (MB)',
  'captchaGuard.pauseAll': 'Captcha pauses everyone', 'antiAfk.enabled': 'Anti-AFK', 'antiAfk.includeUntracked': 'Anti-AFK for other windows',
  'schedule.enabled': 'Run window', 'schedule.closeAtEnd': 'Close at the end of the run window',
  'executor.enabled': 'Executor watch', 'executor.relaunch': 'Reopen the executor', 'executor.startWithManager': 'Open the executor with the manager',
  'executor.asAdmin': 'Executor as admin', 'executor.openBeforeClients': 'Open the executor before clients', 'executor.afterLaunch.rerunOnRestart': 'Rerun after-launch on restart',
  cpuFair: 'Fair CPU share', 'gfx.lighter': 'Lighter rendering',
};

/** Dotted keys ('watchdog.tickSec') address nested settings. */
const getPath = (obj, key) => key.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
/** A preset's flat key list as the nested patch Settings.update expects. */
function expandPreset(flat) {
  const out = {};
  for (const [key, val] of Object.entries(flat)) {
    const parts = key.split('.');
    let o = out;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] = o[parts[i]] || {};
    o[parts[parts.length - 1]] = val;
  }
  return out;
}

const byId = (id) => PRESETS.find((p) => p.id === id) || null;

/** The preset whose values all equal the current settings, or 'custom'. */
function matchPreset(settings) {
  const s = settings || {};
  for (const p of PRESETS) {
    if (Object.keys(p.settings).every((k) => (getPath(s, k) === undefined ? false : getPath(s, k) === p.settings[k]))) return p.id;
  }
  return 'custom';
}

/** What applying a preset would change: [{ key, label, from, to }]. Empty when nothing differs. */
function diffPreset(settings, id) {
  const p = byId(id);
  if (!p) return [];
  const s = settings || {};
  return Object.keys(p.settings).filter((k) => getPath(s, k) !== p.settings[k]).map((k) => ({ key: k, label: LABELS[k] || k, from: getPath(s, k), to: p.settings[k] }));
}

module.exports = { PRESETS, LABELS, byId, matchPreset, diffPreset, expandPreset };
