'use strict';

/**
 * One-click performance presets. Each preset is a plain set of settings values; nothing here touches the game.
 * Only "barely" is kept: it pins every on/off toggle that matters for running many clients.
 */
const PRESETS = [
  {
    id: 'barely', name: 'Barely run (most clients per PC)',
    blurb: 'The only preset. Every client is held to 7% of the whole PC by a hard CPU cap (measured: a client wants about 5.5% in steady state, and 3% starved the network so clients never joined), with the smallest window, lowest graphics, 10 FPS, below-normal priority, a memory trim every 10 minutes, a 500 MB working-set ceiling per client and minimized windows parked off-screen. Keep-alive and the watchdog stay off, nothing relaunches, and the executor is not relaunched. Uncalibrated: raise the CPU cap or the working-set ceiling if clients lag or disconnect.',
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
      workingSetCapMB: 500,
      cpuCapPct: 7,
      cpuCapSpareFront: false,
      closeAllKeepsMain: true,
      minimizedAction: 'park',
      'watchdog.enabled': false,
      'watchdog.startOnEnable': false,
      'watchdog.resumeAfterRestart': false,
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
];

const LABELS = {
  fpsCap: 'FPS cap', graphicsLevel: 'Graphics quality', fastProfile: 'Textures', windowWidth: 'Window width', windowHeight: 'Window height',
  clientPriority: 'CPU priority', signInGapSec: 'Sign-in gap (s)', launchDelaySec: 'Launch delay (s)', launchTimeoutSec: 'Launch timeout (s)', noPowerThrottle: 'Disable power throttling', customFFlags: 'Custom FFlags',
  trimWhenFreeBelowPct: 'Trim only when free memory is below (%)', cpuCapSpareFront: 'Spare the front window from the CPU cap', closeAllKeepsMain: 'Close all keeps the main account',
  'watchdog.enabled': 'Watchdog', 'watchdog.screenCheckSec': 'Screen check (s)', 'watchdog.frozenMin': 'Frozen picture (min)', 'watchdog.noJoinRestartMin': 'No-join restart (min)', 'watchdog.killHungAfterSec': 'Kill hung after (s)', 'captchaGuard.enabled': 'Captcha guard', trimMemoryMin: 'Memory trim (min)', cpuCapPct: 'CPU cap per background client (%)', minimizedAction: 'Minimized windows',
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
