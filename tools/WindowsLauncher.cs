using System;
using Microsoft.Win32;
using System.Diagnostics;
using System.Net;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("10k's Account Manager")]
[assembly: AssemblyProduct("10k's Account Manager")]

// ──────────────────────────────────────────────────────────────────────────────
//  WindowsLauncher — self-extracting installer + WinForms/WebView2 host
//
//  Design:
//    1. Installs the exe to %LOCALAPPDATA%\IsaRobloxAccountManager\ (unchanged).
//    2. Starts node.exe with --no-ui; launcher owns the browser window.
//    3. Polls DATA/manager.lock until the HTTP server is ready (up to 30 s).
//    4. Opens a WinForms window with an embedded WebView2 control.
//       No Edge app-mode window; no window-reuse bugs.
//    5. Job object ensures node.exe dies if the launcher is killed.
//
//  Assembly resolution:
//    Microsoft.Web.WebView2.{Core,WinForms}.dll are embedded as manifest
//    resources and loaded from memory via AppDomain.AssemblyResolve.
//    WebView2Loader.dll is a native DLL; it is extracted to appDir at startup
//    so Windows can find it via the standard DLL search path.
// ──────────────────────────────────────────────────────────────────────────────

internal static class WindowsLauncher
{
    private const string AppName     = "IsaRobloxAccountManager";
    private const string FriendlyName = "10k's Account Manager";

    // Static constructor runs before Main, so the resolver is in place before
    // any method that references WebView2 types is JIT-compiled.
    static WindowsLauncher()
    {
        AppDomain.CurrentDomain.AssemblyResolve += ResolveEmbeddedAssembly;
    }

    private static Assembly ResolveEmbeddedAssembly(object sender, ResolveEventArgs args)
    {
        string simpleName = new AssemblyName(args.Name).Name;
        Stream stream = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream(simpleName + ".dll");
        if (stream == null) return null;
        byte[] bytes = new byte[stream.Length];
        stream.Read(bytes, 0, bytes.Length);
        return Assembly.Load(bytes);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            // Windows Settings > Apps runs "<exe> --uninstall"
            foreach (var a in args)
                if (string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase))
                    return Uninstall(Array.Exists(args, x => string.Equals(x, "--quiet", StringComparison.OrdinalIgnoreCase)));

            // ---- Make sure the WebView2 Runtime is installed (installs it silently if not) ----
            if (!EnsureWebView2Runtime()) return 1;

            var appDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                AppName);
            Directory.CreateDirectory(appDir);

            var assembly    = Assembly.GetExecutingAssembly();
            var currentExe  = Path.GetFullPath(assembly.Location);
            var installedExe = Path.Combine(appDir, AppName + ".exe");

            // ---- Unpack the embedded runtime zip ----
            string payloadHash;
            var runtime = UnpackRuntime(assembly, Path.Combine(appDir, "runtime"), out payloadHash);

            // ---- Detect a live instance before touching the runtime folders ----
            var earlyDataDir = Environment.GetEnvironmentVariable("IRAM_DATA_DIR");
            earlyDataDir = string.IsNullOrWhiteSpace(earlyDataDir)
                ? Path.Combine(appDir, "data")
                : Path.GetFullPath(earlyDataDir);
            bool instanceAlive = IsManagerAlive(Path.Combine(earlyDataDir, "manager.lock"));

            // ---- Install / update ----
            var hashFile    = Path.Combine(appDir, "installed.hash");
            var storedHash  = File.Exists(hashFile) ? File.ReadAllText(hashFile).Trim() : "";
            var isInstalledCopy = string.Equals(currentExe, Path.GetFullPath(installedExe),
                StringComparison.OrdinalIgnoreCase);

            var needsInstall = !string.Equals(storedHash, payloadHash, StringComparison.OrdinalIgnoreCase)
                               || !File.Exists(installedExe);

            if (needsInstall)
            {
                IOException copyErr = null;
                try { File.Copy(currentExe, installedExe, overwrite: true); }
                catch (IOException ex) { copyErr = ex; }
                if (copyErr != null && !isInstalledCopy && instanceAlive)
                {
                    // An older version is running. Offer to close it (its Roblox clients keep running) and update in place.
                    var lockFile = Path.Combine(earlyDataDir, "manager.lock");
                    // --update answers yes without asking (for scripted updates)
                    bool unattended = Array.Exists(args, x => string.Equals(x, "--update", StringComparison.OrdinalIgnoreCase));
                    if (!unattended && MessageBox.Show("10k's Account Manager is open. Close it and update now?\n\nYour Roblox clients keep running.",
                            FriendlyName, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                        return 0;
                    QuitRunningManager(lockFile);
                    instanceAlive = IsManagerAlive(lockFile);
                }
                if (copyErr != null && !isInstalledCopy && !instanceAlive)
                {
                    // The manager is not running, so whatever still holds the installed exe is a leftover window or tray
                    // stub from a quit manager. End those (only copies of the installed exe) and try once more.
                    int me = Process.GetCurrentProcess().Id;
                    foreach (var p in Process.GetProcesses())
                    {
                        try
                        {
                            if (p.Id == me) continue;
                            if (string.Equals(p.MainModule.FileName, Path.GetFullPath(installedExe), StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(3000); }
                        }
                        catch { }
                    }
                    copyErr = null;
                    try { File.Copy(currentExe, installedExe, overwrite: true); }
                    catch (IOException ex) { copyErr = ex; }
                }
                if (copyErr != null && !isInstalledCopy)
                    throw new InvalidOperationException(
                        "Could not replace the installed copy of the manager — it may still be running.\n" +
                        "Close the manager and try again.\n\n(" + copyErr.Message + ")");

                File.WriteAllText(hashFile, payloadHash);

                try
                {
                    var startMenuDir = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs");
                    Directory.CreateDirectory(startMenuDir);
                    CreateShortcut(Path.Combine(startMenuDir, FriendlyName + ".lnk"),
                        installedExe, FriendlyName);
                }
                catch { /* shortcuts are best-effort */ }

                if (!instanceAlive) CleanOldRuntimes(Path.Combine(appDir, "runtime"), payloadHash);

                if (!isInstalledCopy)
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName        = installedExe,
                        Arguments       = QuoteArgs(args),
                        UseShellExecute = true,
                    });
                    return 0; // installed copy takes over
                }
            }

            if (isInstalledCopy || File.Exists(installedExe)) RegisterUninstall(installedExe, appDir);

            // ---- Extract native WebView2 loader next to the exe ----
            // The managed WebView2 assemblies P/Invoke into WebView2Loader.dll.
            // Windows finds it via the exe's directory (first entry in DLL search path).
            ExtractEmbeddedToDisk(assembly, "WebView2Loader.dll",
                Path.Combine(appDir, "WebView2Loader.dll"));

            // ---- Resolve data directory ----
            var dataDir = Environment.GetEnvironmentVariable("IRAM_DATA_DIR");
            dataDir = string.IsNullOrWhiteSpace(dataDir)
                ? Path.Combine(appDir, "data")
                : Path.GetFullPath(dataDir);

            var launcherExe = File.Exists(installedExe) ? installedExe : currentExe;

            // ---- Start Node.js with --no-ui (launcher owns the window) ----
            var startInfo = new ProcessStartInfo
            {
                FileName        = Path.Combine(runtime, "node.exe"),
                Arguments       = "src\\main.js --no-ui",
                WorkingDirectory = runtime,
                UseShellExecute  = false,
                CreateNoWindow   = true
            };
            startInfo.EnvironmentVariables["IRAM_DATA_DIR"]    = dataDir;
            startInfo.EnvironmentVariables["IRAM_LAUNCHER_EXE"] = launcherExe;

            var nodeProcess = Process.Start(startInfo);
            KillWithThisProcess(nodeProcess);

            // ---- Wait for the HTTP server to be ready ----
            var lockPath   = Path.Combine(dataDir, "manager.lock");
            string managerUrl = WaitForServer(lockPath, nodeProcess, 30000);
            if (managerUrl == null)
            {
                int exitCode = -1;
                try { if (nodeProcess.HasExited) exitCode = nodeProcess.ExitCode; } catch { }
                throw new InvalidOperationException(
                    exitCode > 0
                        ? "The manager exited with code " + exitCode + ".\n" +
                          "Check logs in " + Path.Combine(dataDir, "logs") + "."
                        : "The manager did not start within 30 seconds.\n" +
                          "Check logs in " + Path.Combine(dataDir, "logs") + ".");
            }

            // ---- Run the native window (WebView2 form) ----
            // ShowManagerWindow is a separate method so its body is JIT-compiled
            // only after the assembly resolver above is registered — that guarantees
            // the WebView2 managed DLLs resolve from embedded resources.
            // The built-in WebView2 window needs no browser. Chrome or Edge is only the fallback if WebView2 cannot start.
            if (!ShowManagerWindow(managerUrl, appDir, nodeProcess))
                ShowChromeWindow(managerUrl, appDir, nodeProcess, runtime);

            // Form closed. With "Close to tray" on (Settings > Appearance > Window) the manager keeps running behind its tray icon,
            // and the tray's Open brings a window back; otherwise closing the window quits the manager.
            if (CloseToTray(dataDir) && !nodeProcess.HasExited)
            {
                try { nodeProcess.WaitForExit(); } catch { }
            }
            try { if (!nodeProcess.HasExited) nodeProcess.Kill(); } catch { }
            nodeProcess.Dispose();
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, FriendlyName,
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppName;

    // Adds the app to Windows Settings > Apps (per user, no admin needed) with a working Uninstall button.
    private static void RegisterUninstall(string installedExe, string appDir)
    {
        try
        {
            var v = Assembly.GetExecutingAssembly().GetName().Version;
            string ver = v.Major + "." + v.Minor + "." + v.Build;
            long bytes = 0;
            try { foreach (var f in new DirectoryInfo(Path.Combine(appDir, "runtime")).GetFiles("*", SearchOption.AllDirectories)) bytes += f.Length; } catch { }
            try { bytes += new FileInfo(installedExe).Length; } catch { }
            using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                k.SetValue("DisplayName", FriendlyName);
                k.SetValue("DisplayVersion", ver);
                k.SetValue("Publisher", "10k");
                k.SetValue("DisplayIcon", installedExe + ",0");
                k.SetValue("InstallLocation", appDir);
                k.SetValue("UninstallString", "\"" + installedExe + "\" --uninstall");
                k.SetValue("QuietUninstallString", "\"" + installedExe + "\" --uninstall --quiet");
                k.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, bytes / 1024), RegistryValueKind.DWord);
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }
        catch { /* best effort */ }
    }

    // Removes the app: stops it, removes shortcuts, the autostart entry and the Apps entry, then deletes the install folder.
    // Saved accounts and settings (the data folder) are kept unless the person chooses to delete them.
    private static int Uninstall(bool quiet)
    {
        var appDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppName);
        bool deleteData = false;
        if (!quiet)
        {
            if (MessageBox.Show("Remove " + FriendlyName + " from this PC?\n\nRoblox and your Roblox accounts are not affected.",
                    "Uninstall " + FriendlyName, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 0;
            deleteData = MessageBox.Show("Also delete your saved accounts, settings and backups?\n\nYes deletes them for good. No keeps them, so a later install picks up where you left off.",
                "Uninstall " + FriendlyName, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }

        // stop anything running from the install folder (the manager, its node.exe and helpers), except this process
        try
        {
            int me = Process.GetCurrentProcess().Id;
            string root = appDir.TrimEnd('\\') + "\\";
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.Id == me) continue;
                    string path = p.MainModule.FileName;
                    if (path != null && path.StartsWith(root, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(3000); }
                }
                catch { }
            }
        }
        catch { }

        try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }
        try { using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true)) if (k != null) k.DeleteValue(AppName, false); } catch { }
        try { File.Delete(Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "Programs"), FriendlyName + ".lnk")); } catch { }
        try
        {
            string desk = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            File.Delete(Path.Combine(desk, "Roblox Account Manager.lnk"));
            File.Delete(Path.Combine(desk, FriendlyName + ".lnk"));
        }
        catch { }

        // this exe lives in the folder being removed, so a short-lived cmd finishes the job once we have exited
        string cmd = deleteData
            ? "ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + appDir + "\""
            : "ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + Path.Combine(appDir, "runtime") + "\" & rmdir /s /q \"" + Path.Combine(appDir, "app-browser") + "\" & del /f /q \"" + appDir + "\\*.exe\" \"" + appDir + "\\*.dll\" \"" + appDir + "\\installed.hash\"";
        try
        {
            Process.Start(new ProcessStartInfo("cmd.exe", "/c " + cmd) { UseShellExecute = false, CreateNoWindow = true });
        }
        catch { }
        if (!quiet)
            MessageBox.Show(FriendlyName + " was removed." + (deleteData ? "" : "\n\nYour saved data was kept in:\n" + Path.Combine(appDir, "data")),
                "Uninstall " + FriendlyName, MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    private static bool CloseToTray(string dataDir)
    {
        try
        {
            string json = File.ReadAllText(Path.Combine(dataDir, "settings.json"));
            return System.Text.RegularExpressions.Regex.IsMatch(json, "\"closeToTray\"\\s*:\\s*true");
        }
        catch { return false; }
    }

    // Keep this in a separate method so the JIT does not load ManagerForm
    // (and therefore WebView2 assemblies) until after AssemblyResolve is hooked.
    // Returns false when the WebView2 control could not start, so the caller can fall back to a browser window.
    private static bool ShowManagerWindow(string url, string appDir, Process nodeProcess)
    {
        using (var form = new ManagerForm(url, appDir))
        {
            // If Node crashes (non-zero exit), close the window so the user knows.
            try
            {
                nodeProcess.EnableRaisingEvents = true;
                nodeProcess.Exited += (s, e) =>
                {
                    try
                    {
                        int code = -1;
                        try { code = nodeProcess.ExitCode; } catch { }
                        if (code != 0 && !form.IsDisposed)
                            form.BeginInvoke((Action)form.Close);
                    }
                    catch { }
                };
            }
            catch { /* process may have already exited; that's fine */ }

            Application.Run(form);
            return !form.StartFailed;
        }
    }

    // The manager window is a Chrome app window (Edge if Chrome is missing) in its own profile, with a black caption.
    // Closing it quits the manager, the same as closing the old WebView2 window.
    private static void ShowChromeWindow(string url, string appDir, Process nodeProcess, string runtime)
    {
        string browser = FindChromium();
        if (browser == null)
            throw new InvalidOperationException("Chrome or Edge is needed to show the manager window.");

        string profile = Path.Combine(appDir, "app-browser");
        Directory.CreateDirectory(profile);

        // A window left from an earlier run would make this launch hand off to it and exit at once.
        KillBrowsersOnProfile(profile);

        var win = Process.Start(new ProcessStartInfo(browser,
            "--user-data-dir=\"" + profile + "\" --app=" + url +
            " --window-size=1400,900 --no-first-run --no-default-browser-check")
        { UseShellExecute = false });
        if (win == null)
            throw new InvalidOperationException("The browser for the manager window did not start.");

        Process titlebar = null;
        try
        {
            string script = Path.Combine(runtime, "src", "titlebar.ps1");
            if (File.Exists(script))
                titlebar = Process.Start(new ProcessStartInfo("powershell.exe",
                    "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File \"" + script + "\"")
                { UseShellExecute = false, CreateNoWindow = true });
        }
        catch { }

        try
        {
            // Wait until the window closes or the manager stops.
            while (!win.HasExited && !nodeProcess.HasExited) Thread.Sleep(500);
        }
        finally
        {
            try { if (titlebar != null && !titlebar.HasExited) titlebar.Kill(); } catch { }
            try { if (!win.HasExited) win.Kill(); } catch { }
            win.Dispose();
        }
    }

    private static string FindChromium()
    {
        string pf   = Environment.GetEnvironmentVariable("ProgramFiles") ?? @"C:\Program Files";
        string pf86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)") ?? @"C:\Program Files (x86)";
        string la   = Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? "";
        string[] candidates = {
            Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(la, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
        };
        foreach (var c in candidates)
            if (File.Exists(c)) return c;
        return null;
    }

    // Stops browser processes that were started with this profile (only ours, never the user's own browser).
    private static void KillBrowsersOnProfile(string profile)
    {
        try
        {
            string script = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*user-data-dir=\"' + '" +
                profile.Replace("'", "''") + "' + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
            string enc = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            var p = Process.Start(new ProcessStartInfo("powershell.exe",
                "-NoProfile -NonInteractive -EncodedCommand " + enc)
            { UseShellExecute = false, CreateNoWindow = true });
            if (p != null) p.WaitForExit(10000);
        }
        catch { }
    }

    // Poll DATA/manager.lock until {port, token} appear and the PID is alive.
    // Returns the manager URL, or null on timeout / Node crash.
    private static string WaitForServer(string lockPath, Process nodeProcess, int timeoutMs)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            // Fail fast if Node crashed before writing the lock file.
            try
            {
                if (nodeProcess.HasExited && nodeProcess.ExitCode != 0)
                    return null;
            }
            catch { }

            try
            {
                if (File.Exists(lockPath))
                {
                    string json = File.ReadAllText(lockPath);

                    Match pidM  = Regex.Match(json, "\"pid\"\\s*:\\s*(\\d+)");
                    Match portM = Regex.Match(json, "\"port\"\\s*:\\s*(\\d+)");
                    Match tokM  = Regex.Match(json, "\"token\"\\s*:\\s*\"([^\"]+)\"");

                    if (pidM.Success && portM.Success && tokM.Success)
                    {
                        int pid = int.Parse(pidM.Groups[1].Value);

                        // Reject stale lock files left by a previous crash.
                        bool pidAlive = false;
                        try { Process.GetProcessById(pid); pidAlive = true; } catch { }
                        if (!pidAlive) { Thread.Sleep(500); continue; }

                        string port  = portM.Groups[1].Value;
                        string token = tokM.Groups[1].Value;
                        return "http://127.0.0.1:" + port + "/?t=" + Uri.EscapeDataString(token);
                    }
                }
            }
            catch { /* lock file may be partially written — retry */ }

            Thread.Sleep(500);
        }
        return null;
    }

    // Write an embedded resource to a file on disk (always overwrites).
    // The DLL is not yet loaded into this process, so overwriting is safe.
    private static void ExtractEmbeddedToDisk(Assembly assembly, string resourceName, string destPath)
    {
        Stream stream = assembly.GetManifestResourceStream(resourceName);
        if (stream == null) return;
        byte[] bytes = new byte[stream.Length];
        stream.Read(bytes, 0, bytes.Length);
        try { File.WriteAllBytes(destPath, bytes); } catch { }
    }

    // Quote args for re-launch: wrap in double quotes if the arg contains spaces.
    private static string QuoteArgs(string[] args)
    {
        var sb = new StringBuilder();
        foreach (var a in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            if (a.Contains(" "))
            {
                sb.Append('"');
                sb.Append(a.Replace("\"", "\"\""));
                sb.Append('"');
            }
            else sb.Append(a);
        }
        return sb.ToString();
    }

    // Create a Windows .lnk shortcut via the WScript.Shell COM object.
    private static void CreateShortcut(string lnkPath, string targetPath, string description)
    {
        var shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return;
        var shell = Activator.CreateInstance(shellType);
        var sc = shellType.InvokeMember("CreateShortcut",
            BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
        var scType = sc.GetType();
        scType.InvokeMember("TargetPath",   BindingFlags.SetProperty, null, sc, new object[] { targetPath });
        scType.InvokeMember("Description",  BindingFlags.SetProperty, null, sc, new object[] { description });
        scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { targetPath + ",0" });
        scType.InvokeMember("Save",         BindingFlags.InvokeMethod, null, sc, null);
    }

    // ── Microsoft Edge WebView2 Runtime (Evergreen) ─────────────────────────────
    // Detection keys and silent switches: Microsoft Learn, WebView2 distribution docs.
    private const string WebView2ClientGuid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    // Evergreen bootstrapper link. It redirects to MicrosoftEdgeWebview2Setup.exe on
    // msedge.sf.dl.delivery.mp.microsoft.com (checked 2026-11-22). The installer is Authenticode-checked before it runs.
    private const string WebView2BootstrapperUrl = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
    private const string WebView2DownloadPage = "https://developer.microsoft.com/microsoft-edge/webview2/";

    // Runtime is present when the pv value under the EdgeUpdate client key is non-empty and not 0.0.0.0.
    private static bool IsWebView2RuntimeInstalled()
    {
        var locations = new[]
        {
            new { Root = Registry.LocalMachine, Sub = @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\" + WebView2ClientGuid },
            new { Root = Registry.LocalMachine, Sub = @"SOFTWARE\Microsoft\EdgeUpdate\Clients\" + WebView2ClientGuid },
            new { Root = Registry.CurrentUser,  Sub = @"Software\Microsoft\EdgeUpdate\Clients\" + WebView2ClientGuid },
        };
        foreach (var loc in locations)
        {
            try
            {
                using (var key = loc.Root.OpenSubKey(loc.Sub))
                {
                    var pv = key == null ? null : key.GetValue("pv") as string;
                    if (!string.IsNullOrWhiteSpace(pv) && pv.Trim() != "0.0.0.0") return true;
                }
            }
            catch { /* key not readable: treat as absent */ }
        }
        return false;
    }

    // The bootstrapper is downloaded at run time, so it only runs if Microsoft signed it.
    private static bool IsMicrosoftSigned(string path)
    {
        try
        {
            using (var cert = new X509Certificate2(X509Certificate.CreateFromSignedFile(path)))
                return cert.Subject.IndexOf("O=Microsoft Corporation", StringComparison.OrdinalIgnoreCase) >= 0;
        }
        catch { return false; }
    }

    // Installs the Evergreen Runtime silently if it is missing. Returns false (after telling the person) if it still is not there.
    private static bool EnsureWebView2Runtime()
    {
        if (IsWebView2RuntimeInstalled()) return true;

        var setup = Path.Combine(Path.GetTempPath(), "MicrosoftEdgeWebview2Setup-" + Guid.NewGuid().ToString("N") + ".exe");
        string problem = null;
        try
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            using (var web = new WebClient()) web.DownloadFile(WebView2BootstrapperUrl, setup);

            if (!IsMicrosoftSigned(setup))
            {
                problem = "the downloaded WebView2 installer is not signed by Microsoft";
            }
            else
            {
                using (var installer = Process.Start(new ProcessStartInfo(setup, "/silent /install")
                       { UseShellExecute = false, CreateNoWindow = true }))
                {
                    if (installer == null) problem = "the WebView2 installer did not start";
                    else if (!installer.WaitForExit(15 * 60 * 1000)) problem = "the WebView2 installer did not finish within 15 minutes";
                }
            }
        }
        catch (Exception e) { problem = e.Message; }
        finally { try { File.Delete(setup); } catch { } }

        if (problem == null && IsWebView2RuntimeInstalled()) return true;

        MessageBox.Show(
            "The Microsoft Edge WebView2 Runtime is required and could not be installed automatically" +
            (problem == null ? "." : " (" + problem + ").") +
            "\n\nInstall it from:\n" + WebView2DownloadPage + "\n\nThen start the manager again.",
            FriendlyName, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return false;
    }
    // True when manager.lock names a PID that is still running. A live instance
    // runs from its own runtime folder, so that folder must not be deleted.
    /** Asks the running manager to quit (clients stay open) and waits up to 20 s for it to end. */
    private static void QuitRunningManager(string lockPath)
    {
        try
        {
            var text = File.ReadAllText(lockPath);
            var pid = Regex.Match(text, "\"pid\"\\s*:\\s*(\\d+)");
            var port = Regex.Match(text, "\"port\"\\s*:\\s*(\\d+)");
            var token = Regex.Match(text, "\"token\"\\s*:\\s*\"([a-f0-9]+)\"");
            if (!pid.Success || !port.Success || !token.Success) return;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port.Groups[1].Value + "/ui/quit");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Headers.Add("Cookie", "iram_t=" + token.Groups[1].Value);
                req.Timeout = 5000;
                var body = Encoding.UTF8.GetBytes("{\"closeClients\":false}");
                using (var st = req.GetRequestStream()) st.Write(body, 0, body.Length);
                using (req.GetResponse()) { }
            }
            catch { }
            try { Process.GetProcessById(int.Parse(pid.Groups[1].Value)).WaitForExit(20000); } catch { }
        }
        catch { }
    }

    private static bool IsManagerAlive(string lockPath)
    {
        try
        {
            if (!File.Exists(lockPath)) return false;
            var m = Regex.Match(File.ReadAllText(lockPath), "\"pid\"\\s*:\\s*(\\d+)");
            if (!m.Success) return false;
            Process.GetProcessById(int.Parse(m.Groups[1].Value));
            return true;
        }
        catch { return false; }
    }

    // Delete runtime subdirectories from old versions to reclaim disk space.
    private static void CleanOldRuntimes(string runtimeDir, string keepHash)
    {
        try
        {
            if (!Directory.Exists(runtimeDir)) return;
            foreach (var dir in Directory.GetDirectories(runtimeDir))
            {
                if (!string.Equals(Path.GetFileName(dir), keepHash, StringComparison.OrdinalIgnoreCase))
                    try { Directory.Delete(dir, recursive: true); } catch { }
            }
        }
        catch { }
    }

    // ── Job object: ending this exe also ends node.exe ─────────────────────────
    private static IntPtr job = IntPtr.Zero;
    private const int  JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE  = 0x2000;

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long    PerProcessUserTimeLimit;
        public long    PerJobUserTimeLimit;
        public uint    LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint    ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint    PriorityClass;
        public uint    SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    private static void KillWithThisProcess(Process process)
    {
        try
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return;
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info,
                    Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
                AssignProcessToJobObject(job, process.Handle);
        }
        catch { /* best effort */ }
    }

    // Unpack app.zip embedded resource; returns the destination directory path.
    private static string UnpackRuntime(Assembly assembly, string runtimeDir, out string payloadHash)
    {
        using (var payload = assembly.GetManifestResourceStream("app.zip"))
        using (var sha256  = SHA256.Create())
        {
            var hash = BitConverter.ToString(sha256.ComputeHash(payload)).Replace("-", "");
            payloadHash = hash;
            var destination = Path.Combine(runtimeDir, hash);
            if (Directory.Exists(destination)) return destination;

            Directory.CreateDirectory(runtimeDir);
            var staging = Path.Combine(runtimeDir, Guid.NewGuid().ToString("N") + ".tmp");
            Directory.CreateDirectory(staging);
            try
            {
                payload.Position = 0;
                using (var archive = new ZipArchive(payload, ZipArchiveMode.Read, true))
                    archive.ExtractToDirectory(staging);
                try { Directory.Move(staging, destination); }
                catch (IOException) { if (!Directory.Exists(destination)) throw; }
            }
            finally
            {
                if (Directory.Exists(staging)) Directory.Delete(staging, true);
            }
            return destination;
        }
    }
}

// ──────────────────────────────────────────────────────────────────────────────
//  ManagerForm — WinForms window hosting the WebView2 control
// ──────────────────────────────────────────────────────────────────────────────

internal sealed class ManagerForm : Form
{
    private readonly WebView2 _wv;
    internal bool StartFailed;
    private readonly string   _url;
    private readonly string   _appDir;
    private const string Title = "10k's Account Manager";

    internal ManagerForm(string url, string appDir)
    {
        _url    = url;
        _appDir = appDir;
        _wv     = new WebView2();

        Text          = Title;
        // Window icon: the same multi-size icon the exe carries.
        try { Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        Width         = 1400;
        Height        = 900;
        StartPosition = FormStartPosition.CenterScreen;

        _wv.Dock = DockStyle.Fill;
        Controls.Add(_wv);

        Load += OnFormLoadAsync;
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    // Black caption on Windows 11 (dark mode on Windows 10 1809+). Best effort: an older Windows keeps the light bar.
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int dark = 1, caption = 0x000000, text = 0x00FFFFFF; // COLORREF is 0x00BBGGRR
        DwmSetWindowAttribute(Handle, 20, ref dark, 4);    // DWMWA_USE_IMMERSIVE_DARK_MODE
        DwmSetWindowAttribute(Handle, 35, ref caption, 4); // DWMWA_CAPTION_COLOR
        DwmSetWindowAttribute(Handle, 36, ref text, 4);    // DWMWA_TEXT_COLOR
    }

    private async void OnFormLoadAsync(object sender, EventArgs e)
    {
        try
        {
            string userDataFolder = Path.Combine(_appDir, "webview2-data");
            Directory.CreateDirectory(userDataFolder);

            CoreWebView2Environment env =
                await CoreWebView2Environment.CreateAsync(null, userDataFolder);
            await _wv.EnsureCoreWebView2Async(env);

            // Open target="_blank" links in the user's default browser, not a new WebView2 window.
            _wv.CoreWebView2.NewWindowRequested += OnNewWindowRequested;

            _wv.Source = new Uri(_url);
        }
        catch (Exception)
        {
            StartFailed = true; // the launcher falls back to a browser window
            Close();
        }
    }

    private void OnNewWindowRequested(object sender,
        CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); }
        catch { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && _wv != null) _wv.Dispose();
        base.Dispose(disposing);
    }
}
