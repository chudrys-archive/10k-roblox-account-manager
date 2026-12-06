'use strict';
// Small Windows chores behind Settings rows: open folders, clean Roblox's own logs, a PC shutdown timer and a bandwidth limit.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { DATA, logger } = require('./util');

const log = logger('housekeeping');
const isWin = process.platform === 'win32';

function robloxLogDir() {
  const base = process.env.IRAM_ROBLOX_DIR || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Roblox'));
  return base ? path.join(base, 'logs') : '';
}

/** Opens a folder in Explorer: 'data' (the manager's data folder) or 'logs' (its log folder). */
function openFolder(which) {
  const dir = which === 'logs' ? path.join(DATA, 'logs') : DATA;
  fs.mkdirSync(dir, { recursive: true });
  if (!isWin) return dir;
  spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
  return dir;
}

/**
 * Pure: which files in a listing are old enough to delete. Files touched in the last maxAgeMs stay,
 * because a running client still writes to its log.
 */
function staleLogs(files, now, maxAgeMs) {
  return files.filter((f) => /\.(log|txt)$/i.test(f.name) && now - f.mtimeMs > maxAgeMs).map((f) => f.name);
}

/** Deletes Roblox log files older than a day. Returns { removed, bytes }. */
function cleanRobloxLogs({ maxAgeMs = 24 * 3600e3 } = {}) {
  const dir = robloxLogDir();
  let removed = 0; let bytes = 0;
  if (!dir || !fs.existsSync(dir)) return { removed, bytes };
  const files = [];
  for (const name of fs.readdirSync(dir)) {
    try { const st = fs.statSync(path.join(dir, name)); if (st.isFile()) files.push({ name, mtimeMs: st.mtimeMs, size: st.size }); } catch { /* gone */ }
  }
  const sizes = new Map(files.map((f) => [f.name, f.size]));
  for (const name of staleLogs(files, Date.now(), maxAgeMs)) {
    try { fs.rmSync(path.join(dir, name), { force: true }); removed++; bytes += sizes.get(name) || 0; } catch { /* in use */ }
  }
  if (removed) log.info(`removed ${removed} old Roblox log file(s), ${Math.round(bytes / 1048576)} MB`);
  return { removed, bytes };
}

let shutdownAt = 0;
/** Windows' own shutdown timer (shutdown.exe). minutes 0 cancels it. */
function scheduleShutdown(minutes) {
  const m = Math.trunc(Number(minutes) || 0);
  if (!isWin) throw new Error('Shutting down the PC works on Windows only');
  if (m <= 0) {
    execFile('shutdown.exe', ['/a'], { windowsHide: true }, () => {});
    shutdownAt = 0;
    return { at: 0 };
  }
  if (m > 24 * 60) throw new Error('Pick 24 hours or less');
  execFile('shutdown.exe', ['/s', '/t', String(m * 60)], { windowsHide: true }, (e) => { if (e) log.warn('shutdown timer: ' + e.message); });
  shutdownAt = Date.now() + m * 60000;
  return { at: shutdownAt };
}
const shutdownState = () => (shutdownAt > Date.now() ? shutdownAt : 0);

/**
 * Bandwidth limit for RobloxPlayerBeta.exe through a Windows QoS policy. Windows only lets an administrator create one, so this
 * opens one elevated PowerShell (Windows asks once). 0 removes the policy.
 */
const QOS_NAME = 'IRAM-Roblox-Bandwidth';
function qosScript(kbps) {
  const rm = `Remove-NetQosPolicy -Name '${QOS_NAME}' -PolicyStore ActiveStore -Confirm:$false -ErrorAction SilentlyContinue; Remove-NetQosPolicy -Name '${QOS_NAME}' -Confirm:$false -ErrorAction SilentlyContinue`;
  if (!kbps) return rm;
  return `${rm}; New-NetQosPolicy -Name '${QOS_NAME}' -AppPathNameMatchCondition 'RobloxPlayerBeta.exe' -ThrottleRateActionBitsPerSecond ${Math.trunc(kbps) * 1000} | Out-Null`;
}
function applyBandwidth(kbps) {
  if (!isWin) return;
  const enc = Buffer.from(qosScript(Number(kbps) || 0), 'utf16le').toString('base64');
  spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${enc}'`], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
  log.info(kbps ? `bandwidth limit for Roblox set to ${kbps} kbps` : 'bandwidth limit for Roblox removed');
}

module.exports = { openFolder, cleanRobloxLogs, staleLogs, scheduleShutdown, shutdownState, applyBandwidth, qosScript, robloxLogDir };
