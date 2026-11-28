'use strict';
// A redirector (ProxyBridge, ProxiFyre and similar) matches rules by program, and every client is the same
// RobloxPlayerBeta.exe, so two accounts can't get different proxies. Renaming the exe doesn't work: Roblox's own
// protection blocks a client started under another file name. A proxied account therefore gets its own folder with a
// client of the normal name in it, <data>/proxy-clients/<account>/RobloxPlayerBeta.exe, and the redirector matches that
// full path. The folder mirrors the real Roblox version folder: real directories, with every file a hard link to the
// real one (no extra disk space, unchanged signature). Junctions and symlinks don't work: the client reports its
// content folder as "not a directory".
const fs = require('fs');
const path = require('path');

const EXE = 'RobloxPlayerBeta.exe';
const TAG_RE = /^[A-Za-z0-9_-]{1,40}$/;
const LAYOUT = 'v2';

/** Folder name for an account: only [A-Za-z0-9_-], from the user name, else the alias, else the id. */
function proxyClientTag(acc) {
  const clean = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '');
  const tag = (clean(acc && acc.username) || clean(acc && acc.alias) || clean(acc && acc.id).slice(0, 12)).slice(0, 40);
  if (!tag) throw new Error('account has no usable name for its client folder');
  return tag;
}

/** Where an account's client will be, without creating anything. */
function proxyClientPath(baseDir, tag) {
  if (!TAG_RE.test(tag)) throw new Error('bad client folder name');
  return path.join(baseDir, tag, EXE);
}

/** Deletes a folder made by ensureProxyClient. A junction or symlink (older layout) is removed itself and never followed. */
function removeClientDir(dir, fsImpl = fs) {
  for (const name of fsImpl.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fsImpl.lstatSync(p);
    if (st.isSymbolicLink()) {
      try { fsImpl.unlinkSync(p); } catch { fsImpl.rmdirSync(p); }
    } else if (st.isDirectory()) {
      removeClientDir(p, fsImpl);
    } else {
      fsImpl.unlinkSync(p);
    }
  }
  fsImpl.rmdirSync(dir);
}

function mirror(src, dst, fsImpl) {
  fsImpl.mkdirSync(dst, { recursive: true });
  for (const ent of fsImpl.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dst, ent.name);
    if (ent.isDirectory()) { mirror(from, to, fsImpl); continue; }
    try { fsImpl.linkSync(from, to); } catch { fsImpl.copyFileSync(from, to); }
  }
}

/**
 * Makes <baseDir>/<tag> a working copy of the Roblox version folder that holds realExe and returns the path of its exe.
 * A folder built from the same files is reused untouched; one built from an older Roblox version is rebuilt.
 * Files fall back to a copy if the file system refuses hard links.
 */
function ensureProxyClient(realExe, tag, baseDir, fsImpl = fs) {
  const exe = proxyClientPath(baseDir, tag);
  if (path.basename(realExe).toLowerCase() !== EXE.toLowerCase()) throw new Error('not a Roblox client file');
  const srcDir = path.dirname(realExe);
  const dest = path.dirname(exe);
  const real = fsImpl.statSync(realExe);
  const stamp = path.join(dest, '.source');
  const want = `${LAYOUT}|${srcDir}|${real.size}|${real.mtimeMs}`;
  try { if (fsImpl.readFileSync(stamp, 'utf8') === want && fsImpl.statSync(exe).size === real.size) return exe; } catch { /* not built yet */ }
  let exists = true;
  try { fsImpl.lstatSync(dest); } catch { exists = false; }
  if (exists) removeClientDir(dest, fsImpl);
  mirror(srcDir, dest, fsImpl);
  fsImpl.writeFileSync(stamp, want);
  return exe;
}

module.exports = { proxyClientTag, proxyClientPath, ensureProxyClient, removeClientDir, EXE };