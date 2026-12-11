// APC Companion.exe: the program players start. It shows the APC icon in the notification area (tray),
// runs the sync engine (engine\node.exe + app\companion\companion.js) without a console window, and opens
// the companion window. It never runs invisibly: while it runs, the tray icon is there, with Open and Quit.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("APC Companion")]
[assembly: AssemblyDescription("Shares Auction Price Capture prices between WoW players")]
[assembly: AssemblyProduct("APC Companion")]
[assembly: AssemblyCompany("Auction Price Capture")]
[assembly: AssemblyCopyright("Auction Price Capture 2026")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]

static class Program {
  const string Port = "8745";
  static readonly string Url = "http://127.0.0.1:" + Port + "/";
  static string baseDir = AppDomain.CurrentDomain.BaseDirectory;
  static Process engine;
  static NotifyIcon tray;
  static Control ui;   // runs engine events on the tray's thread
  static bool quitting;
  static int restarts;

  [STAThread]
  static void Main(string[] args) {
    bool background = Array.IndexOf(args, "--background") >= 0;
    bool created;
    using (var mutex = new Mutex(true, "Local\\APCCompanion", out created)) {
      if (!created) { if (!background) OpenWindow(); return; }   // already running: just show its window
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
      status.Tick += delegate { RefreshStatus(); };
      status.Start();
      if (background) {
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
      Process.Start(edge, "--app=" + Url + " --window-size=1060,760 --user-data-dir=\"" + Path.Combine(DataDir(), "window") + "\"");
      return;
    }
    Process.Start(Url);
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
