'use strict';

// Temporary hard lock, set at the owner's request: keep-alive and the watchdog cannot be turned on from the
// UI, the API, a preset, a saved settings file or a verification clean-up. Set LOCKED to false
// (and rebuild or copy the file into the runtime) to give them back.
let locked = false; // v9: unlocked again. Auto-rejoin and Auto-restart (Settings > Launching > Recovery) are off by default
const KEEPALIVE_LOCK_MESSAGE = 'Keep-alive and the watchdog are locked off in this build.';

const isLocked = () => locked;
/** Test hook only: the watchdog's own tests need keep-alive on. Nothing in the app calls this. */
function _setLockedForTests(v) { locked = !!v; }

/** Pure: forces the watchdog settings off while locked. Mutates and returns `d`. */
function lockSettings(d) {
  if (!locked || !d || typeof d !== 'object') return d;
  d.watchdog = { ...(d.watchdog || {}), enabled: false, startOnEnable: false, resumeAfterRestart: false };
  return d;
}

/** Pure: forces an account's keep-alive object off while locked. Mutates and returns `ka`. */
function lockKeepAlive(ka) {
  if (!locked || !ka || typeof ka !== 'object') return ka;
  ka.enabled = false;
  delete ka.pausedForVerify;
  return ka;
}

module.exports = { isLocked, KEEPALIVE_LOCK_MESSAGE, lockSettings, lockKeepAlive, _setLockedForTests };
