# 10k's Roblox Account Manager

A from-scratch, zero-dependency Roblox multi-account manager for Windows. It's a Node.js service plus a local web UI that opens in its own Edge app window.

**v9.6.0:** Monitor redesigned: one row per client with its memory line, a 24-hour strip per account showing when it ran and where it dropped, and a plain list of recent runs. Tile and Close all moved to the page header.

**v9.5.3:** Recent runs: the reason follows the result without a stray gap.

**v9.5.2:** Fixes two false reconnects: a client in a lobby server could show no network connection (Roblox's newer transport) and was restarted. A client whose log is read is now only restarted for a missing connection when its window shows a disconnect or error dialog. Recent runs read as short times with a status light instead of red text.

**v9.5.1:** Second pass on the look. Monitor shows four clear figures with a quiet status line under them; Home's tools sit in one slim strip; Play drops the step numbers; drawn check boxes in tables; settings no longer repeat a heading twice; the default theme is called Black.

**v9.5.0:** A calmer, solid look. Pages sit in a labelled rail on the left; panels are plain black with thin lines instead of glass, glow and stars; status is a small light plus plain words; Home cards show uptime, memory and CPU as figures with one memory line. The accent colour is still yours to set.

**v9.4.7:** The background is black. The accent colour (buttons, switches, highlights) is white by default and stays yours to change: type "accent blue" or "accent #ff8800", or pick one in Settings.

**v9.4.6:** Auto reconnect catches every drop: each client's server connection is checked once a minute, so a dialog with any error code (even one Roblox never logs) brings the account back within about 3 minutes. Signed in elsewhere and rejected joins now rest 30 minutes and try again instead of switching auto reconnect off. A captcha in a client window, FunCaptcha or Roblox's own press-and-hold check, leaves that window open, pauses all automation, and everything continues by itself once it is solved.

**v9.4.5:** Switches the primary colour to black once for everyone, including anyone who had picked a colour before.

**v9.4.4:** Makes sure the switch to black runs once for everyone, including anyone who installed 9.4.2.

**v9.4.3:** The black primary colour also replaces the older named accents (Blue, Teal and others).

**v9.4.2:** Black is the default primary colour (buttons, switches, the page bar), with a light outline on the dark theme. Pick any other colour in Appearance, or type it: "primary blue", "accent #ff8800".

**v9.4.1:** Executor watch is one switch, "Keep the executor open" (it opens before clients and again if it closes). Fixes the executor switches and the Discord webhook box, which did not save. Hovering a preset shows a short summary.

**v9.4.0:** Fewer, combined settings. Performance is now Presets, Graphics (FPS cap, one Lowest graphics switch that covers every graphics saving) and Clients (Start clients: Normal, Tiny or Hidden; Keep memory low; Spread over CPU cores). Auto reconnect holds its rest rule, and Launching keeps only the gap and the panic hotkey. Removed rows can still be set by typing.

**v9.3.7:** Recent runs now say "dropped: kicked from the game" when auto reconnect replaced a client, not "closed on purpose". A client without a readable log shows "in game" while it is connected to a server.

**v9.3.6:** The connection check now needs a live connection to a game server, so a client stuck on a black loading screen is also caught. Its log line reads "dropped: no connection to a game server for 3 min".

**v9.3.5:** A client whose Roblox log is gone is now also watched through its game connection. If it has none for about 3 minutes (sitting on a Disconnected screen), it is reconnected, even when its window is covered.

**v9.3.4:** Roblox sometimes removes a running client's log file, which left the manager blind to its kicks. Clients without a readable log are now checked once a minute for a Disconnected dialog and reconnected.

**v9.3.3:** Fixes a client whose kicks were never noticed: its Roblox log was sometimes read before the launch tag was written and then never matched. A missing log is now looked for again every minute. Idle kicks (20 minutes AFK) no longer count toward "Rest after".

**v9.3.2:** Notices pop up in the bottom-right corner, so they no longer cover the buttons at the top of a page.

**v9.3.1:** A resting account keeps its "back at" time if the manager restarts.

**v9.3.0:** Auto reconnect no longer switches itself off for an account that keeps dropping. It closes the client, rests it until the time window clears (shown as "back at 10:42 PM"), and then brings it back by itself. The setting is now called "Rest after".

**v9.2.11:** The Settings button opens at Launching; the Performance button opens at the top.

**v9.2.10:** Fixes 9.2.9 showing a blank page when the manager reopened on Settings. A new test catches this kind of startup mistake.

**v9.2.9:** Settings opens on Launching (Performance has its own button). The Servers list shows a spinner while it loads.

**v9.2.8:** The Servers page loads the game from Play every time you open it. Account status reads "Signed in". The last "keep-alive" wording is now "auto reconnect".

**v9.2.7:** Each Home card shows a small memory graph. Cards are a little wider so the game name fits.

**v9.2.6:** Opening a page brings its cards in one after another. Table numbers and the status line use the same font as the rest of the page.

**v9.2.5:** A Glass chip in Themes returns to the default glass look. Type "theme glass" or "theme ocean" to switch skins. The background stars are softer.

**v9.2.4:** Auto reconnect also brings back a client that has been frozen (not responding) for 3 minutes.

**v9.2.3:** Max alts only makes clients lighter. It no longer sets a hard CPU cap (that froze a client on an older PC) or touches executor, anti-AFK or schedule settings.

**v9.2.2:** An account that was reconnecting when the manager closed or updated is brought back when it opens again.

**v9.2.1:** Small clients are borderless with no title bar, so the game fills the whole tile. Real check marks, clearer preset previews.

**v9.2.0:** New Glass look: soft slate background with faint stars, frosted panels with a bright rim, pill buttons, a glass navigation bar, menus and dialogs. Ready-made themes keep their own colours.

**v9.1.1:** Keep-alive is now one setting, **Auto reconnect**: an account that is kicked, disconnected, crashes or is closed comes back into the same game. Turning it on covers the clients already running. Type "auto reconnect on".

**v9.0.13:** A client whose CPU time Windows hides shows a dash instead of a false 0%.

**v9.0.12:** Type "watch sign-ins 6h". A value that is not a choice lists the choices.

**v9.0.11:** Type "corners round", "motion reduced", "density compact", "clean logs on" or "updates off". Favorites are never saved twice. Target and Use as launch target go to Play.

**v9.0.10:** Servers opens on the game picked on Play. Accounts show the game name. The recommended preset is the one that fits the clients you plan for. Unknown Roblox windows are named.

**v9.0.9:** Type more settings in plain words: "graphics lowest", "msaa off", "mute all", "afk 15", "dark mode", "window 320x240".

**v9.0.8:** Home and Accounts show game names, not place IDs. Play asks before relaunching an account that is already playing. Smoother settings search and server list. Clearer relaunch wording on Home, and a visible Stop button on each card.

**v9.0.7:** Found what froze clients: a second CPU-cap job stacked on top of one from an earlier run of the manager. Caps now reuse one named job per client, and a cap left from an earlier run is lifted when no cap is wanted. Frozen clients show "Not responding".

**v9.0.6:** The manager can no longer freeze when a Roblox client freezes (its log is read on a background thread and a stuck file is skipped). Fixed the squished selected row on Accounts, the quit dialog checkbox, and an install that failed while an old copy was still open.

**v9.0.5:** Clients that Roblox hands to its hidden tray copy are followed (they stay tracked, small and kept alive), and that copy no longer steals new launches. A typed setting shows the row it will change. Play has one keep-alive button that shows whether it is on. Home names the Roblox windows the manager did not start.

**v9.0.4:** Settings: type a setting and a value in the search box ("fps 10", "rejoin off", "texture lowest") and press Enter. Niche options are gone (bandwidth limit, shutdown timer, launch arguments, restart timers, local API, sounds, background image, the Goals view). One clear switch, "Relaunch when a client closes", and turning keep-alive on for an account switches it on. Smoother navigation, and the keep-alive status no longer repeats its countdown.

**v9.0.3:** keep-alive only relaunches a client that closed. It no longer restarts an open client because Roblox says it is not in a game, and opening the manager no longer starts accounts by itself (both were on by default; existing settings are moved over once).

**v9.0.2:** fixes clients crashing on load: the memory cap is now a soft limit that starts 3 minutes after launch and is never under 1536 MB (Max alts no longer sets one). The Home page now warns in red when a tool has swapped its own DLL into the Roblox folder, which makes every client close about a minute after it starts.

**v8.1:** the layout now follows RoAlt's: black surfaces, a floating pill navigation bar (Home, Play, Accounts, Performance, Servers, Monitor, Settings), a two-step Play page (who, then where), live client cards on Home, and Settings split into areas. Features that app doesn't have were removed from the interface (Experiments, memory snapshots and maps, cookie checker, ban checker); the executor watch stays. The installer now adds the app to Windows Settings > Apps, so it can be uninstalled from there.

**v8 redesign:** a new flat look with a left sidebar, fewer tiles and buttons on screen, and Settings split into a category list so you see one section at a time. It is still plain HTML and CSS with no blur or glow effects, so it stays light on any PC.

## Run

On Windows x64, download and double-click the `10k-Account-Manager-*-win-x64.exe` release asset. The executable includes Node.js. It keeps your saved data in `%LOCALAPPDATA%\IsaRobloxAccountManager\data`.

To move existing accounts from the source version, quit both versions and copy `accounts.vault` from the project's `data` folder into the executable's data folder before adding new accounts there. A Windows-protected vault needs the original Windows account on the same PC. Keep a private backup of the original vault.

### Run from source

1. Install Node.js 22+ (already present on this PC: v24).
2. Double-click **`Start Manager.vbs`**, which runs without a console window. `start.bat` does the same but shows a console with live output. In Settings → App you can add a desktop shortcut.

Starting it again while it's running just reopens the window. Quit from the sidebar. Quitting stops the manager and all of its background processes; your Roblox clients keep running unless you tick **Also close Roblox clients**.

### Build a Windows executable

With x64 Node.js 22 or later installed, run `./tools/build-exe.ps1` from PowerShell in the project root. The executable is written to `dist` and can be attached to a GitHub Release. The build fetches the bundled Node.js version's license and packages the application files and runtime.

## Features

| Area | What it does |
|---|---|
| **v9 settings** | One settings page laid out by area or by goal, with search and a live table of contents. Every change saves on the spot. **Performance**: three presets (Max alts, Balanced, Roblox defaults), "For this PC" with a 25-second measure, lighter graphics (MSAA, texture quality, gray sky, no grass, lowest quality, pause lighting), fair CPU share and one core pair per client, restart above a memory limit, close after N minutes, a per-client bandwidth cap (Windows QoS policy, asks for admin once), and a share code for your whole setup. **Launching**: minimize on launch, extra launch arguments, auto-rejoin and auto-restart, a gentle close with a grace period. **Housekeeping**: clean old Roblox logs, open the data folder, scheduled PC shutdown. **Global hotkeys**: show, close all, tile, minimize all. **Close to tray**. |
| **Adding accounts** | **Login (browser)** opens a clean, isolated Edge/Chrome window on roblox.com/login. You log in and solve any captcha or 2FA yourself, and the session cookie is captured automatically. **Bulk login** takes `user:pass` lines, opens one window at a time and types the credentials in, so you only solve the captcha. **Import cookies** takes raw cookies, `user:pass:cookie` lines, or any text that contains a cookie. Re-adding an account updates it instead of duplicating it. |
| **Storage** | AES-256-GCM encrypted vault. The key is protected by Windows DPAPI by default, or by a master password (scrypt). Writes are atomic and encrypted backups rotate in `data/backups`. Cookies are redacted from all logs. |
| **Session health** | Validate checks that the cookie is alive, picks up username changes, bans/moderation and Robux. When Roblox rotates a cookie, the new one is saved automatically. **Refresh cookie** mints a fresh session. **Sign out** revokes a cookie on Roblox's side. |
| **Launching** | Uses auth tickets, so **no captcha is ever involved**. Supported targets: place ID or link, Job ID, private server link (`privateServerLinkCode`), new `roblox.com/share?code=…` links, `roblox://` deep links, profile links, and `@username` (follow). Launches run through a serialized queue with a configurable delay so Roblox doesn't throttle you. If your installed Roblox is already the current version, the game starts directly and skips the launcher's update check; otherwise the normal launcher runs and updates first (Settings → "Skip update check when current"). **"Don't update Roblox"** keeps your installed version: it starts the build Roblox registered as installed (or the **Test Roblox executable**, if set) directly and disables Roblox's own updater (`RobloxPlayerInstaller.exe` is renamed to `RobloxPlayerInstaller.exe.iram-blocked` in each Player version folder, and any updater process that starts is closed). Without its updater, the client logs "Updater not found. Skipping update" and keeps running the old build. Turn the setting off to restore the updater. Roblox may refuse to join games on an outdated client (error 280). |
| **Same server** | "Put all selected in the same server": the first account joins, its JobId is read from presence, and the rest join that exact server. If the JobId can't be read, the rest follow the first account. |
| **Multi-instance** | A small detached lock-holder process (`src/lockholder.ps1`) owns `ROBLOX_singletonMutex`. It outlives the manager, so **restarting or crashing the manager never makes your clients close each other**. It exits by itself once the manager is gone and no clients are left. If a client started outside the manager grabbed the lock, the manager refuses to launch more (instead of silently closing the others) and tells you to close all clients once. |
| **Anti-AFK** | Roblox kicks after 20 idle minutes. Every N minutes (default 12) each client briefly gets focus and one real input: jump, a W/S step, a right-click (camera) or a custom key. Your active window and cursor are restored straight after, and minimized clients stay minimized. It waits for you to pause typing, but never more than 3 minutes. It can be turned off per account, and "Nudge all now" runs it immediately. |
| **Fast kick detection** | The manager reads each client's own Roblox log, matched by its unique launch tag so it can't mix clients up. It knows the exact server a client joined and spots kicks and lost connections within seconds. A client stuck on Roblox's "Disconnected" screen is restarted after 25 s instead of after minutes of presence checks. Teleports, which reconnect within seconds, are ignored. On "same account launched elsewhere" (code 264/273) keep-alive pauses instead of fighting the other session. Roblox presence remains as a fallback. |
| **Audio** | Mute all clients, or let only the focused client play sound (Windows volume mixer, per process). Per-account overrides: always muted / never muted. |
| **Discord alerts** | Webhook alerts for crash, kick/disconnect, signed-in-elsewhere, login expired/moderated, relaunch limit reached and (optional) launch failures. Per-account cooldown and Discord rate-limit handling, so a looping problem can't spam the channel. Includes a test button. |
| **Runs in the background** | `Start Manager.vbs` / the desktop shortcut (Settings → App) start it with no console window. Quit from the sidebar. Optional start with Windows. Quitting stops every background process the manager started: `node.exe`, the window helper and the multi-instance lock holder. The lock holder is the one exception while Roblox clients are still open, because without it they would close each other; it exits by itself after the last one closes. Ending the `.exe` in Task Manager also ends its `node.exe`. Quitting or crashing never closes your Roblox clients unless you ask it to. |
| **Restart / Rejoin / Server hop** | Restart relaunches into the same server (no keep-alive needed). Rejoin (launch with an empty target) sends each account back to its last game. Server hop moves an account to a different open server (or the emptiest one), and keep-alive follows it. |
| **Performance** | Set client CPU priority (Normal / Below normal / Idle). Periodic memory trim (in testing, 3 clients went from 3.9 GB to 0.5 GB of working memory). FPS cap. All apply live to running clients. |
| **Performance presets** | Settings > Performance preset applies FPS, graphics, window size, CPU priority, memory trim, CPU cap and minimized-window handling in one click: Max alts, Balanced, or Roblox defaults. Each card shows how many settings it would change. Values are starting points, not measured recommendations; use Experiments to compare them on your PC. |
| **CPU cap** | Optional hard cap per background client (a Windows job object, 3 to 20 percent of the whole PC). The client in front and clients still loading are left alone and a cap is lifted when a client comes to the front. The Clients page shows each client's CPU use and a "cap N%" tag. |
| **Main account** | Mark the account you play yourself (right-click > Mark as Main account). It is left out of select-all, and Close all, the close hotkey, the run-window end and scheduled restarts leave its client running (Settings > Close all leaves my Main account running). |
| **Per-account performance** | Account details can override FPS cap, graphics quality and window size for one account; the override is written before that account launches. |
| **Share profiles** | Launch profiles (Experiments page) can be copied as a short `IRAM1:` code and imported on another install. Codes hold only whitelisted run settings, never cookies or webhooks. |
| **Scheduled login check** | Settings > Re-check logins every 6, 12 or 24 hours validates every account in the background; a dead cookie triggers the usual "login expired" alert. Off by default. |
| **Closed by hand** | A client you close yourself exits with code 0 and is shown as "closed by hand", not as a crash. Keep-alive still relaunches it. |
| **Groups** | Right-click a group chip on the Accounts page to launch, stop, keep-alive or select the whole group. |
| **Appearance and shortcuts** | Accent colours and a Reduce animations switch (Settings > Appearance, saved per window). Press `?` for the keyboard shortcuts sheet. |
| **Favorites** | Save games and servers with name and icon; launch the selection into one with a single click. |
| **UI** | Stats overview, live countdowns, right-click menu on accounts, floating action bar for the selection, drag-to-reorder, group filter chips, and shortcuts: Ctrl+A select all, Enter launch, Del remove, Esc clear, Ctrl+F search. |
| **Process tracking** | Every launch gets a unique browser-tracker ID. The manager reads it back from the process command line, so each PID maps to its account exactly. This survives manager restarts, because running clients are re-adopted. |
| **Windows** | Rename windows to the account name, tile them in a grid, focus or minimize them. You can also close selected clients, all clients, or Roblox windows the manager didn't start. |
| **Verification lockdown** | Whenever Roblox asks an account to verify (a challenge on a sign-in ticket or any other request, or a captcha / security check in the client log), the manager closes that account’s clients, labels it **needs verification**, pauses its keep-alive and blocks launches. Open the account in the browser, complete the check yourself, then click **Validate**: once Roblox issues a sign-in ticket again the label clears and keep-alive resumes. |
| **Captcha guard** (5.1) | The same captcha event also pauses **all automatic activity** for every account: keep-alive rejoins, watchdog restarts, server hops and API launches. A banner stays on the Accounts page until you press **Resume automation** (or set an auto-resume time in Settings → Captcha guard). The pause is saved to disk, so restarting the manager does not resume automation while Roblox still wants a check. Your own Launch, Restart and Server hop clicks keep working. |
| **Account History** (5.1) | Details → History shows a per-account timeline for this session: launches, joined servers, disconnects with Roblox's reason code, restarts, verification requests, identity checks and pauses. It answers "why did this account drop?" without digging through logs. Kept in memory, so it starts empty after a restart. |
| **Rejoin budget** (5.1) | Each kick or disconnect restart is counted per account. After `breakerDisconnects` of them (default 4) inside `breakerWindowMin` (default 60 min), keep-alive is turned off for that account and the client is closed, instead of rejoining into a verification. Settings → Keep-alive watchdog. Set the budget to 0 to turn it off. |
| **Cookie checker** | **Check cookies** validates pasted cookies without saving them and lists username, user ID, account creation date, Robux and status (active, restricted, banned, needs verification, invalid), then imports the valid ones if you want. |
| **Live presence** | Every 30 seconds (one batched request) each account shows Offline / Online / In game, including when it plays from somewhere else. Settings → Launching. |
| **Keep-alive watchdog** | Relaunches when a client crashes or is closed, restarts frozen clients (hung window), and detects **kicks and disconnects**: if the process is alive but presence says "not in game" twice in a row, it restarts it. Rejoins back off so Roblox rarely asks for verification: the first rejoin waits the relaunch delay (15 s by default), each further rejoin within 30 minutes waits twice as long (up to 10 minutes), and every wait gets a small random spread. Failures back off exponentially, there is a per-hour relaunch cap, an optional scheduled restart to fight memory leaks, and a fallback from a dead JobId to any public server. |
| **Server browser** | Lists servers with players, ping and FPS, and loads more pages on request. Join with the selected accounts, or use a server as the launch target. Find a user's server by username and join it. |
| **Client tweaks** | FPS cap and custom FFlags are merged into `ClientAppSettings.json` in every Roblox version folder. |
| **Utilities** | Groups, aliases, descriptions, custom key/value fields, search and sort, friend the selected accounts with each other, export cookies, and open a browser logged in as any account (cookie changes in that browser are synced back). |
| **Local API** | Off by default, with an optional password. Endpoints: `GET /api/accounts`, `/api/status`, `/api/history?account=NAME` (5.1), `/api/launch?account=NAME&placeId=ID[&jobId=]`, `/api/kill?account=`, `/api/keepalive?account=&placeId=&enabled=true`, `/api/field?account=&key=[&value=]`, and `/api/cookie?account=` (only if explicitly allowed and a password is set). |

## Test an older Roblox Player build

1. Keep a separate copy of the complete `version-…` folder for the build you want to test. Keep its files together so the executable can find its dependencies.
2. In the manager, open **Settings → Launching**. Set **Test Roblox executable** to the full path to that copy's `RobloxPlayerBeta.exe` and save.
3. Launch an account. The manager starts the selected executable directly, including for keep-alive retries. If that copy is missing or fails to start, the manager reports the error and skips the Windows protocol fallback. Clear the setting when you're done.

The manager's version check and launcher selection are separate from Roblox Player's own update checks. The selected player can still start its updater or be refused an online join with [Roblox error 280](https://en.help.roblox.com/hc/en-us/articles/36792120219284-Error-Code-280-Your-version-of-Roblox-may-be-out-of-date-Please-update-Roblox-and-try-again). To inspect an older build's startup without downloads, use an offline VM with a copy of the version folder. In supported editions of Windows, you can use [Windows Sandbox with networking disabled](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file). The manager's normal account launch requires a live Roblox authentication ticket.

## One proxy per account (static residential / ISP, TCP and UDP)

Details -> Proxy takes a `socks5://user:pass@host:port` proxy per account. The manager uses it for its own requests, and the game client is sent through the same proxy by [ProxiFyre](https://github.com/wiresock/proxifyre) (a Windows redirector that also carries UDP, which Roblox uses in game; Proxifier does not).

- **Why a folder per account:** ProxiFyre matches a program by its full path, and Roblox blocks a renamed exe. A proxied account therefore starts from `data\proxy-clients\<account>\RobloxPlayerBeta.exe`, a mirror of the real Roblox folder made of hard links (no extra disk space, rebuilt after a Roblox update).
- **Setup, once, inside the app:** open an account's Details, go to Proxy and click **Set up proxy redirection**. After one Windows prompt the manager installs ProxiFyre 2.7.0 if it is missing (official MSI, checked against a pinned SHA-256), creates its starter config, and installs a SYSTEM helper task that applies rules, because ProxiFyre refuses to run when a normal user can write its config. Your own ProxiFyre rules are kept. The scripts are `src/proxifyre-setup.ps1` and `src/proxifyre-apply.ps1`.
- **After that it is automatic:** saving a proxy writes that account's rule and restarts the ProxiFyre service (this briefly drops other proxied clients, so save proxies before playing). Every launch checks that the rule is in place and the service is running, and stops instead of connecting without the proxy.
- HTTP proxies cannot be used for the game client, so such an account refuses to launch.

## About captchas

In **Settings → App → CAPTCHA simulator**, select **Run simulation** to generate a synthetic picture-selection challenge. The manager highlights its automatic choice and shows how the simulator responds to correct and incorrect selections. The entire test runs inside the local manager.

This manager does **not** auto-solve or bypass Roblox's captcha. It doesn't need to for unattended play:

- A captcha appears only at **login**. You do that once per account in the login window.
- After that, launching, relaunching, keep-alive and server-hopping all use the stored session and authentication tickets, which normally don’t show a captcha. Roblox can still ask an account to verify if it rejoins very often; keep-alive spaces rejoins out to avoid that, and if Roblox does ask, it pauses that account for 30 minutes and alerts you instead of retrying. Open the account in the browser from the manager and complete the check yourself.
- Sessions last a long time. Roblox's own cookie rotations are saved automatically, and "Validate" tells you if an account ever needs a fresh login.
- **Automatic pause (5.1):** when a captcha or verification shows up for any account, the captcha guard stops all automatic rejoins, restarts, server hops and API launches until you resolve it and press **Resume automation**. Turn it off, or limit it to the flagged account, in Settings → Captcha guard.

## Security model

- The UI and API listen on `127.0.0.1` only. Host and Origin headers are checked, which blocks DNS-rebinding and cross-site requests.
- The UI needs a per-run random token (set as an HttpOnly, SameSite=Strict cookie by the link `start.bat` opens).
- `data/` holds your encrypted vault. Don't share it. With DPAPI mode it only decrypts under your Windows user.

## Troubleshooting

- **"Multi-instance waiting" / launch refused:** a Roblox client started outside the manager (or while the lock holder wasn't running) owns the lock. Click **Close all** once; the lock is taken automatically and keep-alive accounts come back on their own.
- **"Roblox did not start within Xs":** usually a Roblox update in progress. The client is adopted automatically if it shows up later. Raise the timeout in Settings if your PC is slow.
- **Account shows `invalid`:** the session was revoked (password change, "log out all sessions", or expiry). Use Details → Re-login.
- Logs: Logs tab, or `data/logs/manager.log`.

## Development

```
npm test        # unit tests (vault crypto, target parsing, launch URIs, watchdog state machine)
node src/main.js --no-ui
```

Set `IRAM_DATA_DIR` to use a different data folder, and `IRAM_DEBUG=1` for verbose logs.

Layout: `src/winhelper.ps1` (Win32 + DPAPI helper), `roblox.js` (API client), `vault.js`, `accounts.js`, `launcher.js`, `watchdog.js`, `browser.js` (DevTools-protocol login), `server.js`, `main.js`; the UI is in `public/`.
