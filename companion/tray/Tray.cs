// APC Companion.exe: the program players start. It shows the APC icon in the notification area (tray),
// runs the sync engine (engine\node.exe + app\companion\companion.js) without a console window, and opens
// the companion window. It never runs invisibly: while it runs, the tray icon is there, with Open and Quit.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("APC Companion")]
[assembly: AssemblyDescription("Shares Auction Price Capture prices between WoW players")]
[assembly: AssemblyProduct("APC Companion")]
[assembly: AssemblyCompany("Auction Price Capture")]
[assembly: AssemblyCopyright("Auction Price Capture 2026")]
// The version attributes are in Version.cs, written by build.ps1 from companion.js.

static class Program {
  const string Port = "8745";
  const int UpdateExit = 3;   // the engine exits with this after it downloaded and checked an update
  static readonly string Url = "http://127.0.0.1:" + Port + "/";
  static string baseDir = AppDomain.CurrentDomain.BaseDirectory;
  static Process engine;
  static NotifyIcon tray;
  static Control ui;   // runs engine events on the tray's thread
  static Mutex mutex;
  static bool quitting;
  static int restarts;

  [STAThread]
  static void Main(string[] args) {
    bool background = Array.IndexOf(args, "--background") >= 0;
    bool updated = Array.IndexOf(args, "--updated") >= 0;
    bool created;
    using (mutex = new Mutex(true, "Local\\APCCompanion", out created)) {
      if (!created && updated) {   // started by the previous version, which is closing: wait for it
        try { created = mutex.WaitOne(20000); } catch (AbandonedMutexException) { created = true; }
      }
      if (!created) { if (!background) OpenWindow(); return; }   // already running: just show its window
      CleanUpAfterUpdate();
      if (updated) background = true;   // an open companion window reloads by itself
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      ui = new Control();
      ui.CreateControl();
      var handle = ui.Handle;
      tray = new NotifyIcon {
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
        Text = "APC Companion: starting",
        Visible = true,
        ContextMenuStrip = BuildMenu(),
      };
      tray.DoubleClick += delegate { OpenWindow(); };
      if (!StartEngine()) return;
      var status = new System.Windows.Forms.Timer { Interval = 5000 };
      int ticks = 0;
      status.Tick += delegate {
        RefreshStatus();
        if (++ticks == 3) CleanUpAfterUpdate();   // the previous version's program may have been locked at start
      };
      status.Start();
      if (updated) {
        tray.ShowBalloonTip(4000, "APC Companion updated", "Now running version " + Application.ProductVersion + ".", ToolTipIcon.Info);
      } else if (background) {
        tray.ShowBalloonTip(4000, "APC Companion", "Sharing auction prices in the background. Right-click this icon to open or quit.", ToolTipIcon.Info);
      } else {
        WaitReady();
        OpenWindow();
      }
      Application.Run();
      tray.Visible = false;
    }
  }

  static ContextMenuStrip BuildMenu() {
    var menu = new ContextMenuStrip();
    var open = menu.Items.Add("Open APC Companion", null, delegate { OpenWindow(); });
    open.Font = new Font(open.Font, FontStyle.Bold);
    menu.Items.Add("Open data folder", null, delegate {
      Process.Start("explorer.exe", "\"" + DataDir() + "\"");
    });
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add("Quit (stop sharing prices)", null, delegate { Quit(); });
    return menu;
  }

  static string DataDir() {
    string dir = Environment.GetEnvironmentVariable("APC_COMPANION_HOME");   // set only by tests
    if (string.IsNullOrEmpty(dir)) dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "APC Companion");
    Directory.CreateDirectory(dir);
    return dir;
  }

  static bool StartEngine() {
    string node = Path.Combine(baseDir, "engine", "node.exe");
    string script = Path.Combine(baseDir, "app", "companion", "companion.js");
    if (!File.Exists(node) || !File.Exists(script)) {
      MessageBox.Show("APC Companion is missing files. Please download it again.", "APC Companion", MessageBoxButtons.OK, MessageBoxIcon.Error);
      return false;
    }
    var info = new ProcessStartInfo(node, "\"" + script + "\" --no-window") {
      UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = DataDir(),
      RedirectStandardError = true, RedirectStandardOutput = true,
    };
    info.EnvironmentVariables["APC_COMPANION_LAUNCHER"] = Application.ExecutablePath;
    info.EnvironmentVariables["APC_COMPANION_PORT"] = Port;
    engine = Process.Start(info);
    engine.EnableRaisingEvents = true;
    engine.OutputDataReceived += delegate { };
    engine.ErrorDataReceived += (s, e) => { if (e.Data != null) LogEngine(e.Data); };
    engine.BeginOutputReadLine();
    engine.BeginErrorReadLine();
    engine.Exited += delegate { ui.BeginInvoke((MethodInvoker)EngineExited); };
    return true;
  }

  static void EngineExited() {
    {
      if (quitting) return;
      // The window's Quit button stops the engine: then the tray app quits too.
      if (engine.ExitCode == 0) { Quit(); return; }
      if (engine.ExitCode == UpdateExit) { ApplyUpdate(); return; }
      if (restarts++ < 3) { Thread.Sleep(2000); StartEngine(); return; }
      tray.ShowBalloonTip(6000, "APC Companion stopped", "The sync engine keeps failing. See engine.log in the data folder.", ToolTipIcon.Error);
    }
  }

  static void LogEngine(string line) {
    try { File.AppendAllText(Path.Combine(DataDir(), "engine.log"), DateTime.Now.ToString("s") + " " + line + Environment.NewLine); } catch { }
  }

  static string Get(string path) {
    using (var client = new WebClient()) { client.Encoding = System.Text.Encoding.UTF8; return client.DownloadString(Url + path.TrimStart('/')); }
  }

  static void WaitReady() {
    for (int i = 0; i < 50; i++) {
      try { Get("api/state"); return; } catch { Thread.Sleep(200); }
    }
  }

  static void RefreshStatus() {
    string text;
    try {
      string state = Get("api/state");
      text = state.Contains("\"ok\":true") ? "APC Companion: sharing prices" :
             state.Contains("\"ok\":false") ? "APC Companion: offline, retrying" : "APC Companion: connecting";
    } catch { text = "APC Companion: starting"; }
    tray.Text = text;
  }

  static void OpenWindow() {
    string[] edges = {
      Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
      Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
    };
    foreach (string edge in edges) {
      if (!File.Exists(edge)) continue;
      // No "Translate this page?" prompt: the window is the app's own English UI.
      Process.Start(edge, "--app=" + Url + " --window-size=1060,760 --disable-features=Translate,msTranslate --user-data-dir=\"" + Path.Combine(DataDir(), "window") + "\"");
      return;
    }
    Process.Start(Url);
  }

  // ---------- updates ----------
  // The engine left <data>\update\APC-Companion-<version>.zip and pending.json { version, zip, sha256 }.
  // Check the zip's SHA-256 again, unpack it next to the files, rename each current file to "<name>.old"
  // (Windows allows renaming a running program), copy the new one in, then start the new version.
  // Anything going wrong puts the old files back and keeps the old version running.
  static void ApplyUpdate() {
    string dir = Path.Combine(DataDir(), "update");
    string version = "";
    var moved = new System.Collections.Generic.List<string>();   // targets that now have a .old backup
    var added = new System.Collections.Generic.List<string>();   // new files that did not exist before
    try {
      string pending = File.ReadAllText(Path.Combine(dir, "pending.json"));
      version = Field(pending, "version");
      string zip = Field(pending, "zip"), sha256 = Field(pending, "sha256").ToLowerInvariant();
      if (!Regex.IsMatch(version, @"^\d+\.\d+\.\d+$") || !Regex.IsMatch(sha256, "^[0-9a-f]{64}$")) throw new Exception("bad update file");
      if (Path.GetDirectoryName(Path.GetFullPath(zip)) != Path.GetFullPath(dir)) throw new Exception("bad update file");
      using (var stream = File.OpenRead(zip))
      using (var hasher = SHA256.Create()) {
        if (BitConverter.ToString(hasher.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() != sha256) throw new Exception("fingerprint does not match");
      }
      string staging = Path.Combine(dir, "files");
      if (Directory.Exists(staging)) Directory.Delete(staging, true);
      Directory.CreateDirectory(staging);
      string stagingRoot = Path.GetFullPath(staging) + Path.DirectorySeparatorChar;
      using (var archive = ZipFile.OpenRead(zip)) {
        foreach (var entry in archive.Entries) {
          string target = Path.GetFullPath(Path.Combine(staging, entry.FullName));
          if (!target.StartsWith(stagingRoot, StringComparison.OrdinalIgnoreCase)) throw new Exception("bad path in zip");
          if (entry.FullName.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
          Directory.CreateDirectory(Path.GetDirectoryName(target));
          entry.ExtractToFile(target, true);
        }
      }
      // The release zip holds one folder "APC Companion\".
      string root = File.Exists(Path.Combine(staging, "APC Companion", "APC Companion.exe")) ? Path.Combine(staging, "APC Companion") : staging;
      if (!File.Exists(Path.Combine(root, "APC Companion.exe")) || !File.Exists(Path.Combine(root, "engine", "node.exe"))
          || !File.Exists(Path.Combine(root, "app", "companion", "companion.js"))) throw new Exception("the update is incomplete");
      string rootFull = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
      foreach (string file in Directory.GetFiles(root, "*", SearchOption.AllDirectories)) {
        string target = Path.Combine(baseDir, Path.GetFullPath(file).Substring(rootFull.Length));
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        if (File.Exists(target)) {
          if (File.Exists(target + ".old")) File.Delete(target + ".old");
          File.Move(target, target + ".old");
          moved.Add(target);
        } else added.Add(target);
        File.Copy(file, target);
      }
    } catch (Exception error) {
      foreach (string target in added) { try { File.Delete(target); } catch { } }
      foreach (string target in moved) {
        try { if (File.Exists(target)) File.Delete(target); File.Move(target + ".old", target); } catch { }
      }
      LogEngine("update failed: " + error.Message);
      tray.ShowBalloonTip(6000, "APC Companion update failed", "Still running version " + Application.ProductVersion + ". (" + error.Message + ")", ToolTipIcon.Warning);
      StartEngine();
      return;
    }
    LogEngine("updated to " + version);
    quitting = true;
    tray.Visible = false;
    mutex.ReleaseMutex();   // the new version waits for this
    Process.Start(new ProcessStartInfo(Path.Combine(baseDir, "APC Companion.exe"), "--updated") { UseShellExecute = false });
    Application.Exit();
  }

  static string Field(string json, string name) {
    var match = Regex.Match(json, "\"" + name + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
    if (!match.Success) throw new Exception("bad update file");
    return Regex.Unescape(match.Groups[1].Value);
  }

  // After an update: remove the previous version's "<name>.old" files and the downloaded zip.
  static void CleanUpAfterUpdate() {
    try {
      foreach (string old in Directory.GetFiles(baseDir, "*.old", SearchOption.AllDirectories)) { try { File.Delete(old); } catch { } }
      string dir = Path.Combine(DataDir(), "update");
      if (Directory.Exists(dir)) Directory.Delete(dir, true);
    } catch { }
  }

  static void Quit() {
    quitting = true;
    try {
      using (var client = new WebClient()) {
        client.Headers[HttpRequestHeader.ContentType] = "application/json";
        client.Headers["Origin"] = "http://127.0.0.1:" + Port;
        client.UploadString(Url + "api/quit", "{}");
      }
    } catch { }
    try { if (engine != null && !engine.WaitForExit(3000)) engine.Kill(); } catch { }
    tray.Visible = false;
    Application.Exit();
  }
}
