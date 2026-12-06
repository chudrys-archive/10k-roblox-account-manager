'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Files in a Roblox version folder that Roblox itself does not ship. Exploit loaders often rename
 * RobloxPlayerBeta.dll to *_old.dll and drop their own DLL in its place; the anti-cheat then closes every
 * client about a minute after it starts (exit code 13), or it crashes (0xC0000005), whatever the manager does.
 * Only the top level is checked: Roblox's own DLLs there are RobloxPlayerBeta.dll and WebView2Loader.dll.
 */
const ROBLOX_DLLS = new Set(['robloxplayerbeta.dll', 'webview2loader.dll']);

function foreignFiles(dir, fsImpl = fs) {
  let names;
  try { names = fsImpl.readdirSync(dir); } catch { return []; }
  return names.filter((n) => {
    const l = n.toLowerCase();
    if (/_old\.(dll|exe)$/.test(l)) return true;
    return l.endsWith('.dll') && !ROBLOX_DLLS.has(l);
  });
}

/** foreignFiles for the folder of a detected client ({ path }), or [] when there is none. */
function checkClient(roblox, fsImpl = fs) {
  if (!roblox || !roblox.path) return [];
  return foreignFiles(path.dirname(roblox.path), fsImpl);
}

module.exports = { foreignFiles, checkClient };
