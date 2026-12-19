using System;
using System.Diagnostics;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
using System.Text;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using System.Windows.Forms;

static class Launcher {
  // Draw the homepage mark at the current DPI, including the occasional blink.
  sealed class Mark : Control {
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly Timer timer = new Timer { Interval = 80 };
    public Mark() {
      DoubleBuffered = true;
      timer.Tick += (s, e) => Invalidate();
      timer.Start();
    }
    protected override void Dispose(bool disposing) {
      if (disposing) timer.Dispose();
      base.Dispose(disposing);
    }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.ScaleTransform(Width / 64f, Height / 64f);
      using (var shape = new GraphicsPath())
      using (var brush = new SolidBrush(Color.FromArgb(104,92,241)))
      using (var pen = new Pen(Color.White, 5.5f)) {
        shape.AddBezier(26,5,41,1,55,11,57,25);
        shape.AddBezier(57,25,60,39,54,54,41,58);
        shape.AddBezier(41,58,27,62,8,57,5,46);
        shape.AddBezier(5,46,1,35,14,8,26,5);
        g.FillPath(brush, shape);
        bool blink = SystemInformation.IsMenuAnimationEnabled && clock.ElapsedMilliseconds % 4800 > 4630;
        pen.StartCap = pen.EndCap = LineCap.Round;
        g.DrawLine(pen,29,blink ? 24 : 20,34,blink ? 23 : 27);
        g.DrawLine(pen,41,blink ? 19 : 15,46,blink ? 18 : 22);
      }
    }
  }

  static Form Window(string title, int height) {
    var form = new Form {
      Text = "StillOn 0.8.8 Preview 2", StartPosition = FormStartPosition.CenterScreen,
      FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
      Font = new Font("Segoe UI", 10f), BackColor = Color.White, ForeColor = Color.FromArgb(33,32,57),
      ClientSize = new Size(524, height)
    };
    form.Controls.Add(new Mark { Left = 22, Top = 18, Width = 56, Height = 56 });
    form.Controls.Add(new Label { Left = 90, Top = 27, Width = 420, Height = 42,
      Text = title, Font = new Font("Segoe UI", 15f, FontStyle.Bold) });
    return form;
  }

  static void ScaleWindow(Form form) {
    form.AutoScaleDimensions = new SizeF(96,96);
    form.AutoScaleMode = AutoScaleMode.Dpi;
  }

  static bool Prompt(string title, string message, string action, bool cancel) {
    using (var form = Window(title, 300)) {
      var text = new TextBox { Left = 28, Top = 84, Width = 468, Height = 146,
        BackColor = Color.White, ReadOnly = true, Multiline = true, BorderStyle = BorderStyle.None,
        ScrollBars = ScrollBars.Vertical, TabStop = false, Text = message };
      var yes = new Button { Text = action, Left = 355, Top = 242, Width = 140, Height = 36,
        DialogResult = DialogResult.OK, BackColor = Color.FromArgb(87,71,214), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
      form.Controls.AddRange(new Control[] { text, yes });
      if (cancel) {
        var no = new Button { Text = "Cancel", Left = 240, Top = 242, Width = 104, Height = 36, DialogResult = DialogResult.Cancel };
        form.Controls.Add(no);
        form.CancelButton = no;
      }
      form.AcceptButton = yes;
      ScaleWindow(form);
      return form.ShowDialog() == DialogResult.OK;
    }
  }
  static readonly string LogFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StillOn", "launcher.log");
  static void Log(string message) {
    try {
      Directory.CreateDirectory(Path.GetDirectoryName(LogFile));
      if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 2 * 1024 * 1024) {
        File.Copy(LogFile, LogFile + ".previous", true);
        File.WriteAllText(LogFile, "");
      }
      File.AppendAllText(LogFile, "[" + DateTimeOffset.Now.ToString("O") + "] " + message + Environment.NewLine);
    } catch { /* A logging failure must not prevent startup or recovery. */ }
  }
  static async Task<string> ReadOutput(StreamReader reader, Label progress) {
    var output = new StringBuilder();
    string line;
    while ((line = await reader.ReadLineAsync()) != null) {
      if (output.Length < 64 * 1024) output.AppendLine(line.Substring(0, Math.Min(line.Length, 64 * 1024 - output.Length)));
      const string prefix = "STILLON_DESKTOP_PROGRESS: ";
      if (progress != null && line.StartsWith(prefix, StringComparison.Ordinal)) {
        progress.Text = line.Substring(prefix.Length);
        Log(progress.Text);
      }
    }
    return output.ToString();
  }
  static void Failure(string message) {
    Environment.ExitCode = 1;
    Prompt("StillOn needs attention", message + "\r\n\r\nDetails: " + LogFile, "Close", false);
  }
  static Dictionary<string, object> ReadJson(string file) {
    try { return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(file)); }
    catch { return new Dictionary<string, object>(); }
  }
  static string Value(Dictionary<string, object> data, string key) { return data.ContainsKey(key) ? data[key] as string : null; }
  static bool Newer(string target, string current) {
    Version a, b;
    return Version.TryParse(target, out a) && Version.TryParse(current, out b) && a > b;
  }
  [STAThread]
  static int Main(string[] args) {
    Application.EnableVisualStyles();
    string payload = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "payload");
    bool uninstall = args.Length == 1 && args[0] == "--uninstall";
    string marker = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StillOn", "ManagedUpdates", "desktop.json");
    string root = Path.GetDirectoryName(marker);
    bool migration = !File.Exists(marker) && (File.Exists(Path.Combine(root, "deployment.json")) || File.Exists(Path.Combine(root, "service-registration.json")));
    string active = Value(ReadJson(Path.Combine(root, "control.json")), "runtime");
    bool upgrade = File.Exists(marker) && active != null && Newer(Value(ReadJson(Path.Combine(payload, "package.json")), "version"), Value(ReadJson(Path.Combine(active, "package.json")), "version"));
    if (!uninstall && (migration || upgrade || !File.Exists(marker))) {
      string prompt = migration
        ? "Migrate to the installer version? A registered source service may need a Git download and a local build rehearsal. Continue only for your own trusted source checkout. Chats, settings, themes and connection settings are kept. Source code changes remain in the previous runtime and are not applied to the installer version. Finish agent tasks and close embedded terminals first. Future updates download prebuilt programs."
        : upgrade
        ? "Install the newer StillOn version? Data is backed up before switching and the previous version is restored if the update fails. Finish agent tasks and close embedded terminals first."
        : "StillOn runs in the background and starts when you sign in. Your workspace opens in your browser. You can set up Codex in StillOn or use an existing Claude Code installation. Set up StillOn?";
      if (!Prompt(migration ? "Migrate StillOn" : upgrade ? "Upgrade StillOn" : "Set up StillOn",
          prompt, migration ? "Migrate" : upgrade ? "Upgrade" : "Launch", true)) return 0;
    }
    try {
      Log("Starting desktop command: " + (uninstall ? "uninstall" : migration ? "migrate" : upgrade ? "update" : "open"));
      var start = new ProcessStartInfo(Path.Combine(payload, "runtime", "bun.exe")) {
        Arguments = "--no-env-file \"" + Path.Combine(payload, "bin", "desktop") + "\"" + (uninstall ? " --uninstall" : migration ? " --migrate" : upgrade ? " --update" : ""),
        WorkingDirectory = payload, UseShellExecute = false, CreateNoWindow = true,
        RedirectStandardError = true, RedirectStandardOutput = true,
        StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false)
      };
      using (var form = Window(uninstall ? "Removing StillOn" : upgrade ? "Upgrading StillOn" : migration ? "Migrating StillOn" : "Starting StillOn", 332)) {
        form.ControlBox = false;
        var progress = new Label { Text = uninstall ? "Removing background services..." : "Checking your installation...",
          Width = 468, Height = 64, Left = 28, Top = 88 };
        var bar = new ProgressBar { Left = 28, Top = 156, Width = 468, Height = 10, Style = ProgressBarStyle.Marquee };
        var elapsed = new Label { Width = 465, Height = 30, Left = 28, Top = 184 };
        var help = new Label { Width = 468, Height = 56, Top = 218, Left = 28,
          Text = "This can take several minutes. Keep this window open while StillOn checks your files." };
        var log = new LinkLabel { Left = 28, Top = 282, Width = 260, Height = 28, Text = "Open setup log", Visible = false };
        log.LinkClicked += (s, click) => {
          try { Process.Start(Path.Combine(Environment.SystemDirectory, "notepad.exe"), "\"" + LogFile + "\""); }
          catch { help.Text = LogFile; }
        };
        form.Controls.AddRange(new Control[] { progress, bar, elapsed, help, log });
        ScaleWindow(form);
        var watch = Stopwatch.StartNew();
        var step = Stopwatch.StartNew();
        progress.TextChanged += (s, change) => {
          string value = progress.Text;
          bool copying = value.StartsWith("Copying ", StringComparison.Ordinal);
          if (!copying || bar.Style == ProgressBarStyle.Marquee) step.Restart();
          int count, total;
          var words = value.Split(' ');
          if (copying && words.Length >= 4 && Int32.TryParse(words[1], out count) &&
              Int32.TryParse(words[3], out total) && count >= 0 && total > 0 && count <= total) {
            bar.Style = ProgressBarStyle.Continuous;
            bar.Maximum = total;
            bar.Value = count;
          } else bar.Style = ProgressBarStyle.Marquee;
        };
        var timer = new Timer { Interval = 1000 };
        timer.Tick += (s, tick) => {
          elapsed.Text = "Total " + watch.Elapsed.ToString(@"mm\:ss") + "     Current step " + step.Elapsed.ToString(@"mm\:ss");
          log.Visible = watch.Elapsed.TotalSeconds >= 60;
          if (log.Visible) help.Text = step.Elapsed.TotalMinutes >= 3
            ? "This step is taking longer than expected. Check the setup log for the last completed action. Do not run setup again."
            : "Still working. Keep this window open. Large backups and file checks can take several minutes.";
        };
        timer.Start();
        form.Shown += async (sender, e) => {
          try {
            using (var process = Process.Start(start)) {
              var stdout = ReadOutput(process.StandardOutput, progress); var stderr = ReadOutput(process.StandardError, null);
              await Task.Run(() => process.WaitForExit());
              string output = await stdout, errors = await stderr;
              Log("exit=" + process.ExitCode + "\nSTDOUT:\n" + output + "\nSTDERR:\n" + errors);
              if (process.ExitCode != 0) Failure(progress.Text + "\n" + errors);
              else if (progress.Text.StartsWith("Setup complete.") || progress.Text.StartsWith("StillOn is ready. Open "))
                Prompt("StillOn is ready", progress.Text, "OK", false);
            }
          } catch (Exception error) { Log(error.ToString()); Failure(error.Message); }
          finally { timer.Dispose(); form.Close(); }
        };
        Application.Run(form);
      }
      return Environment.ExitCode;
    } catch (Exception error) { Log(error.ToString()); Failure(error.Message); return 1; }
  }
}
