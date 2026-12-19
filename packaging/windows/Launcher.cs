using System;
using System.Diagnostics;
using System.IO;
using System.Collections.Generic;
using System.Text;
using System.Security.Principal;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using System.Windows.Forms;

static class Launcher {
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
    if (message.Contains("schtasks.exe /Create") || message.Contains("scheduled task") || message.Contains("requires recovery")) {
      string detail = message.Contains("requires recovery")
        ? "Previous setup needs recovery. Check the StillOn and StillOn Setup tasks before retrying. Keep your workspace and recovery files."
        : "Check the StillOn task in Task Scheduler. Confirm the setup account can update this task. Review the launcher log before retrying.";
      if (message.Contains("before switching services")) detail = "Setup stopped before switching services.\n\n" + detail;
      var result = MessageBox.Show(detail + "\n\nLog: " + LogFile + "\n\nOpen the log folder?", "StillOn setup", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
      if (result == DialogResult.Yes && Directory.Exists(Path.GetDirectoryName(LogFile)))
        Process.Start(new ProcessStartInfo(Path.GetDirectoryName(LogFile)) { UseShellExecute = true });
      return;
    }
    MessageBox.Show(message + "\n\nDetails: " + LogFile, "StillOn needs attention", MessageBoxButtons.OK, MessageBoxIcon.Error);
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
    bool admin;
    using (var identity = WindowsIdentity.GetCurrent()) {
      admin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }
    if (!uninstall && (Control.ModifierKeys & Keys.Shift) != 0) {
      string phase = Value(ReadJson(Path.Combine(root, "setup.json")), "phase") ?? "Not configured";
      string status = "Launcher: " + (admin ? "Elevated" : "Standard") + "\nBackground setup: " + phase
        + "\n\nThe setup worker checks its own task permissions before switching services. Codex Full Access does not change Windows permissions."
        + "\n\nOK continues startup. Cancel exits without changing setup.";
      if (MessageBox.Show(status, "StillOn permissions", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 0;
    }
    if (!uninstall && (migration || upgrade || !File.Exists(marker))) {
      string prompt = migration
        ? "Migrate to the installer version? A registered source service may need a Git download and a local build rehearsal. Continue only for your own trusted source checkout. Chats, settings, themes and connection settings are kept. Source code changes remain in the previous runtime and are not applied to the installer version. Finish agent tasks and close embedded terminals first. Future updates download prebuilt programs."
        : upgrade
        ? "Install the newer StillOn version? Data is backed up before switching and the previous version is restored if the update fails. Finish agent tasks and close embedded terminals first."
        : "StillOn runs in the background and starts when you sign in. Your workspace opens in your browser. You can set up Codex in StillOn or use an existing Claude Code installation. Set up StillOn?";
      prompt += admin
        ? "\n\nThis launcher is elevated. The setup worker runs as the signed-in user and may be unable to update an administrator-owned task. Cancel to review the account before continuing."
        : "\n\nSetup checks the signed-in user's permission to update the StillOn task before switching services.";
      if (MessageBox.Show(prompt, "StillOn", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 0;
    }
    try {
      Log("Starting desktop command: " + (uninstall ? "uninstall" : migration ? "migrate" : upgrade ? "update" : "open"));
      var start = new ProcessStartInfo(Path.Combine(payload, "runtime", "bun.exe")) {
        Arguments = "--no-env-file \"" + Path.Combine(payload, "bin", "desktop") + "\"" + (uninstall ? " --uninstall" : migration ? " --migrate" : upgrade ? " --update" : ""),
        WorkingDirectory = payload, UseShellExecute = false, CreateNoWindow = true,
        RedirectStandardError = true, RedirectStandardOutput = true,
        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
      };
      using (var form = new Form { Text = "StillOn", Width = 530, Height = 190, StartPosition = FormStartPosition.CenterScreen, ControlBox = false }) {
        var progress = new Label { Text = uninstall ? "Removing background services…" : "Checking your installation…", Width = 440, Height = 80, Left = 24, Top = 28 };
        form.Controls.Add(progress);
        var elapsed = new Label { Width = 460, Height = 26, Left = 24, Top = 112 };
        form.Controls.Add(elapsed);
        var watch = Stopwatch.StartNew();
        var timer = new System.Windows.Forms.Timer { Interval = 1000 };
        timer.Tick += (s, tick) => {
          elapsed.Text = watch.Elapsed.ToString(@"mm\:ss") + (watch.Elapsed.TotalSeconds >= 60 ? "  Still waiting. See " + LogFile : "  Elapsed");
        };
        timer.Start();
        form.Shown += async (sender, e) => {
          try {
            using (var process = Process.Start(start)) {
              var stdout = ReadOutput(process.StandardOutput, progress); var stderr = ReadOutput(process.StandardError, null);
              await Task.Run(() => process.WaitForExit());
              string output = await stdout, errors = await stderr;
              Log("exit=" + process.ExitCode + "\nSTDOUT:\n" + output + "\nSTDERR:\n" + errors);
              if (process.ExitCode != 0) Failure(progress.Text + "\n" + (String.IsNullOrWhiteSpace(errors) ? output : errors));
              else if (progress.Text.StartsWith("Setup complete.") || progress.Text.StartsWith("StillOn is ready. Open "))
                MessageBox.Show(progress.Text, "StillOn", MessageBoxButtons.OK, MessageBoxIcon.Information);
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
