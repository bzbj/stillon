using System;
using System.Diagnostics;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
using System.Text;
using System.Security.Principal;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.7")]

static partial class Launcher {
  [System.Runtime.InteropServices.DllImport("kernel32.dll")]
  static extern uint SetThreadExecutionState(uint flags);
  // Keep the silhouette fixed. All movement is drawn at the monitor's DPI.
  sealed class Mark : Control {
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly Timer timer = new Timer { Interval = 40 };
    readonly Random random = new Random();
    long next, began;
    int motion, duration;
    public bool Success, Failed;
    public Mark() {
      DoubleBuffered = true;
      next = random.Next(1300,3200);
      timer.Tick += (s,e) => {
        if (Failed || Success || !SystemInformation.IsMenuAnimationEnabled) return;
        long now = clock.ElapsedMilliseconds;
        if (now >= next) {
          int previous = motion;
          do { motion = random.Next(6); } while (motion == previous);
          began = now;
          duration = motion == 0 ? 210 : motion == 1 ? 450 : random.Next(750,1350);
          next = now + duration + random.Next(1750,5200);
        }
        if (now - began <= duration + 100) Invalidate();
      };
      timer.Start();
    }
    public void Nod() {
      if (!SystemInformation.IsMenuAnimationEnabled) return;
      motion = 6; began = clock.ElapsedMilliseconds; duration = 380;
      next = began + random.Next(1800,3700);
    }
    protected override void Dispose(bool disposing) {
      if (disposing) timer.Dispose();
      base.Dispose(disposing);
    }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.ScaleTransform(Width / 64f, Height / 64f);
      double t = duration == 0 ? 1 : Math.Min(1, (clock.ElapsedMilliseconds - began) / (double)duration);
      float pulse = Success || Failed || !SystemInformation.IsMenuAnimationEnabled ? 0 : (float)Math.Pow(Math.Sin(Math.PI*t),2);
      float blink = motion == 0 ? pulse : motion == 1 && pulse > 0 ? (float)Math.Pow(Math.Sin(2*Math.PI*t),2) : 0;
      g.TranslateTransform(32,32 + (motion == 6 ? pulse*3 : 0));
      g.RotateTransform(Failed ? -9 : motion == 5 ? -11*pulse : 0);
      g.TranslateTransform(-32,-32);
      using (var shape = new GraphicsPath())
      using (var brush = new SolidBrush(Color.FromArgb(104,92,241)))
      using (var pen = new Pen(Color.White, 5.5f)) {
        shape.AddBezier(26,5,41,1,55,11,57,25);
        shape.AddBezier(57,25,60,39,54,54,41,58);
        shape.AddBezier(41,58,27,62,8,57,5,46);
        shape.AddBezier(5,46,1,35,14,8,26,5);
        g.FillPath(brush, shape);
        g.TranslateTransform(motion == 2 ? -5*pulse : motion == 3 ? 4*pulse : 0, motion == 4 ? 6*pulse : 0);
        pen.StartCap = pen.EndCap = LineCap.Round;
        for (int i=0; i<2; i++) {
          float x = 29+12*i, y = 20-5*i;
          if (Success) g.DrawBezier(pen,x-2,y+6,x-1,y-1,x+4,y-1,x+6,y+3);
          else g.DrawLine(pen,x,y+4*blink,x+5,y+7-4*blink);
        }
      }
    }
  }

  sealed class Checklist : Control {
    static readonly Dictionary<string,string> labels = new Dictionary<string,string> {
      {"check","Check this installation"}, {"profile","Back up existing data"},
      {"copy","Copy StillOn files"}, {"files","Verify copied files"}, {"prepare","Prepare background services"},
      {"pausing","Pause the previous service"}, {"backing-up","Back up local data"},
      {"starting","Start StillOn"}, {"verifying","Verify the service"}, {"browser","Open workspace in browser"},
      {"remove","Remove background services"}
    };
    string[] rows;
    int current;
    string issue;
    readonly Mark face;
    public readonly Stopwatch StepTime = Stopwatch.StartNew();
    public bool Manual, Recovering;
    public Checklist(Mark mark, string plan) {
      face = mark;
      DoubleBuffered = true;
      AccessibleRole = AccessibleRole.List;
      Plan(plan);
    }
    void Plan(string plan) {
      string names;
      switch (plan) {
        case "upgrade": names = "check copy files prepare pausing backing-up starting verifying browser"; break;
        case "resume": names = "check pausing backing-up starting verifying browser"; break;
        case "restore": names = "check profile copy files prepare starting verifying browser"; break;
        case "install": names = "check copy files prepare starting verifying browser"; break;
        case "staged": names = "check prepare starting verifying browser"; break;
        case "remove": names = "remove"; break;
        default: names = "check browser"; break;
      }
      rows = names.Split(' ');
      current = 0;
      UpdateView();
    }
    void UpdateView() {
      AccessibleName = issue ?? (current < rows.Length ? labels[rows[current]] : "Completed");
      Invalidate();
      face.Invalidate();
    }
    public void Advance(string step) {
      if (step.StartsWith("plan ")) { Plan(step.Substring(5)); return; }
      if (step == "manual") { Manual = true; issue = "Open the workspace manually"; UpdateView(); return; }
      if (step == "rolling-back" || step == "recovery-required" || step == "rolled-back") {
        Recovering = true;
        Stop(step == "rolling-back" ? "Restoring the previous version" :
          step == "rolled-back" ? "Previous version restored" : "Recovery required");
        return;
      }
      if (Recovering) return;
      int index = Array.IndexOf(rows, step);
      if (index <= current) return;
      current = index;
      StepTime.Restart();
      face.Nod();
      UpdateView();
    }
    public void Stop(string reason) {
      face.Failed = true; issue = reason; UpdateView();
    }
    public void Complete() {
      if (Recovering || Manual) return;
      current = rows.Length;
      face.Success = true;
      UpdateView();
    }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      float scale = Width/468f;
      float h = Height/9f;
      float offset = (9-rows.Length)*h/2;
      using (var bold = new Font(Font, FontStyle.Bold))
      for (int i=0; i<rows.Length; i++) {
        float cy = offset + (i+0.5f)*h;
        bool active = i==current;
        Color color = i < current ? Color.FromArgb(16,128,96) : !active ? Color.FromArgb(106,108,126)
          : issue == null ? Color.FromArgb(90,70,215) : Color.FromArgb(172,70,20);
        using (var pen = new Pen(color, 1.8f*scale)) {
          pen.StartCap = pen.EndCap = LineCap.Round;
          if (i < current) g.DrawLines(pen, new [] { new PointF(3*scale,cy),new PointF(8*scale,cy+4*scale),new PointF(16*scale,cy-5*scale) });
          else {
            g.DrawEllipse(pen,3*scale,cy-6*scale,12*scale,12*scale);
            if (active) using (var fill = new SolidBrush(color)) g.FillEllipse(fill,6*scale,cy-3*scale,6*scale,6*scale);
          }
        }
        TextRenderer.DrawText(g, active && issue != null ? issue : labels[rows[i]], active ? bold : Font,
          new Rectangle((int)(25*scale),(int)(cy-h/2),Width-(int)(25*scale),(int)h), color,
          TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis);
      }
    }
  }

  static Form Window(string title, int height) {
    var form = new Form {
      Text = "StillOn 0.8.8 Preview 5", StartPosition = FormStartPosition.CenterScreen,
      FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
      Font = new Font("Segoe UI", 10f), BackColor = Color.White, ForeColor = Color.FromArgb(33,32,57),
      ClientSize = new Size(524, height)
    };
    form.Controls.Add(new Mark { Left = 22, Top = 18, Width = 56, Height = 56 });
    form.Controls.Add(new Label { Left = 90, Top = 27, Width = 420, Height = 42,
      Name = "heading", Text = title, Font = new Font("Segoe UI", 15f, FontStyle.Bold) });
    return form;
  }

  static void ScaleWindow(Form form) {
    form.SuspendLayout();
    form.AutoScroll = true;
    form.AutoScaleMode = AutoScaleMode.Dpi;
    form.AutoScaleDimensions = new SizeF(96,96);
    form.ResumeLayout(true);
    form.MaximumSize = Screen.FromControl(form).WorkingArea.Size;
    // Inherited point fonts can retain a 96-DPI native handle even when
    // WinForms scales the dialog bounds. Set each text control explicitly
    // from a fixed design size after layout, never from the previous font.
    var owned = new List<Font>();
    Action<int> applyFonts = dpi => {
      var previous = owned;
      owned = new List<Font>();
      float scale = dpi / 96f;
      var body = new Font("Segoe UI", 14f * scale, FontStyle.Regular, GraphicsUnit.Pixel);
      var strong = new Font("Segoe UI", 14f * scale, FontStyle.Bold, GraphicsUnit.Pixel);
      var heading = new Font("Segoe UI", 20f * scale, FontStyle.Bold, GraphicsUnit.Pixel);
      owned.AddRange(new [] { body, strong, heading });
      foreach (Control item in form.Controls) {
        if (item is Mark || item is ProgressBar) continue;
        item.Font = item.Name == "heading" ? heading : item.Font.Bold ? strong : body;
        item.Invalidate();
      }
      foreach (var font in previous) font.Dispose();
    };
    form.Load += (sender, e) => {
      int dpi = form.DeviceDpi;
#if UI_TEST
      int simulated;
      if (Int32.TryParse(Environment.GetEnvironmentVariable("STILLON_TEST_DPI"), out simulated)) {
        form.MaximumSize = Size.Empty;
        form.Scale(new SizeF((float)simulated/dpi, (float)simulated/dpi));
        dpi = simulated;
      }
#endif
      applyFonts(dpi);
    };
    form.DpiChanged += (sender, e) => form.BeginInvoke((MethodInvoker)delegate {
      if (!form.IsDisposed) applyFonts(form.DeviceDpi);
    });
    form.Disposed += (sender, e) => { foreach (var font in owned) font.Dispose(); };

  }

  static bool Prompt(string title, string message, string action, bool cancel, bool heavy = false) {
    int lines;
    using (var g = Graphics.FromHwnd(IntPtr.Zero))
    using (var font = new Font("Segoe UI",14f*g.DpiX/96f,GraphicsUnit.Pixel)) {
      float scale = g.DpiX/96f;
      lines = (int)Math.Ceiling(TextRenderer.MeasureText(g, message, font, new Size((int)(456*scale),Int32.MaxValue),
        TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix).Height/scale);
    }
    int body = cancel ? Math.Max(58,lines+22) : Math.Min(230,Math.Max(82,lines+24));
    int buttons = 94 + body + (heavy ? 86 : 0);
    using (var form = Window(title, buttons+58)) {
      ((Mark)form.Controls[0]).Failed = !cancel && action == "Close";
      if (cancel) {
        form.Controls.Add(new Label { Left=28, Top=83, Width=468, Height=body, Text=message, UseMnemonic=false });
      } else {
        form.Controls.Add(new TextBox { Left=28, Top=83, Width=468, Height=body,
          BackColor=Color.White, ReadOnly=true, Multiline=true, BorderStyle=BorderStyle.None,
          ScrollBars=lines > body ? ScrollBars.Vertical : ScrollBars.None, TabStop=false, Text=message });
      }
      if (heavy) form.Controls.Add(new Label {
        Left=28, Top=84+body, Width=468, Height=78, Padding=new Padding(11,7,10,5),
        ForeColor=Color.FromArgb(112,65,8), BackColor=Color.FromArgb(255,247,221),
        Font=new Font("Segoe UI",10f,FontStyle.Bold),
        Text="Keep your computer on and awake. Do not restart.\r\nFinish running tasks and close embedded terminals before you continue."
      });
      var yes = new Button { Text=action, Left=330, Top=buttons, Width=166, Height=36, DialogResult=DialogResult.OK,
        BackColor=Color.FromArgb(87,71,214), ForeColor=Color.White, FlatStyle=FlatStyle.Flat };
      if (cancel) {
        var no = new Button { Text="Later", Left=216, Top=buttons, Width=102, Height=36, DialogResult=DialogResult.Cancel };
        form.Controls.Add(no);
        form.CancelButton=no;
      }
      form.Controls.Add(yes);
      if (!heavy) form.AcceptButton=yes;
      ScaleWindow(form);
#if UI_TEST
      form.Show();
      Capture(form,"confirmation");
      return true;
#else
      return form.ShowDialog() == DialogResult.OK;
#endif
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
  static async Task<string> ReadOutput(StreamReader reader, Label progress, Checklist list = null) {
    var output = new StringBuilder();
    string line;
    while ((line = await reader.ReadLineAsync()) != null) {
      if (output.Length < 64 * 1024) output.AppendLine(line.Substring(0, Math.Min(line.Length, 64 * 1024 - output.Length)));
      const string milestone = "STILLON_DESKTOP_STEP: ";
      if (list != null && line.StartsWith(milestone, StringComparison.Ordinal)) {
        string step = line.Substring(milestone.Length);
        list.Advance(step);
        if (step == "rolled-back" && progress != null)
          progress.Text = "Upgrade stopped. The previous version was restored.";
        continue;
      }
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
    Application.SetCompatibleTextRenderingDefault(false);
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
#if UI_TEST
    migration = false;
    upgrade = true;
#endif
    if (!uninstall && (migration || upgrade || !File.Exists(marker))) {
      string prompt = migration
        ? "Allow several minutes for a backup and service restart. Large backups may take longer. A trusted source checkout may need Git and a local build. Local code changes will stay in the old checkout."
        : upgrade
        ? "StillOn will pause briefly to back up your data and restart. This can take several minutes, or longer for large workspaces."
        : "StillOn starts at sign-in and runs in the background. Your workspace will open in your browser. You can set up Codex or connect Claude Code there.";
      prompt += admin
        ? "\n\nThis launcher is elevated. The setup worker runs as the signed-in user and may be unable to update an administrator-owned task. Choose Later to review the account first."
        : upgrade ? "" : "\n\nSetup checks the signed-in user's permission to update the StillOn task before switching services.";
      if (!Prompt(migration ? "Migrate StillOn" : upgrade ? "Upgrade StillOn" : "Ready to launch StillOn",
          prompt, migration ? "Start migration" : upgrade ? "Start upgrade" : "Launch StillOn", true, migration || upgrade)) return 0;
    }
    try {
      Log("Starting desktop command: " + (uninstall ? "uninstall" : migration ? "migrate" : upgrade ? "update" : "open"));
      var start = new ProcessStartInfo(Path.Combine(payload, "runtime", "bun.exe")) {
        Arguments = "--no-env-file \"" + Path.Combine(payload, "bin", "desktop") + "\"" + (uninstall ? " --uninstall" : migration ? " --migrate" : upgrade ? " --update" : ""),
        WorkingDirectory = payload, UseShellExecute = false, CreateNoWindow = true,
        RedirectStandardError = true, RedirectStandardOutput = true,
        StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false)
      };
      using (var form = Window(uninstall ? "Removing StillOn" : upgrade ? "Upgrading StillOn" : migration ? "Migrating StillOn" : "Starting StillOn", 490)) {
        form.ControlBox = false;
        var list = new Checklist((Mark)form.Controls[0], uninstall ? "remove" : upgrade || migration ? "upgrade" : File.Exists(marker) ? "open" : "install") {
          Top=78, Left=28, Width=468, Height=216
        };
        var progress = new Label { Text = uninstall ? "Removing background services..." : "Checking your installation...",
          Width = 468, Height = 60, Left = 28, Top = 306 };
        var bar = new ProgressBar { Left = 28, Top = 370, Width = 468, Height = 10, Style = ProgressBarStyle.Marquee };
        var elapsed = new Label { Width = 338, Height = 30, Left = 28, Top = 393 };
        var help = new Label { Width = 468, Height = 56, Top = 427, Left = 28,
          Text = "Keep your computer on and awake until StillOn finishes." };
        var log = new LinkLabel { Left = 370, Top = 393, Width = 132, Height = 28, Text = "Open setup log", Visible = false };
        log.LinkClicked += (s, click) => {
          try { Process.Start(Path.Combine(Environment.SystemDirectory, "notepad.exe"), "\"" + LogFile + "\""); }
          catch { help.Text = LogFile; }
        };
        form.Controls.AddRange(new Control[] { list, progress, bar, log, elapsed, help });
        ScaleWindow(form);
        var watch = Stopwatch.StartNew();

        progress.TextChanged += (s, change) => {
          string value = progress.Text;
          bool copying = value.StartsWith("Copying ", StringComparison.Ordinal);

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
          elapsed.Text = "Total " + watch.Elapsed.ToString(@"mm\:ss") + "     Current step " + list.StepTime.Elapsed.ToString(@"mm\:ss");
          log.Visible = watch.Elapsed.TotalSeconds >= 60;
          if (log.Visible) help.Text = list.StepTime.Elapsed.TotalMinutes >= 3
            ? "Keep your computer awake. This step is taking longer than usual. Check the log before retrying."
            : "Keep your computer on and awake. Do not restart or run setup again.";
        };
        timer.Start();
        form.Shown += async (sender, e) => {
          // Only hold an automatic sleep request for the lifetime of the operation.
          uint prior = SetThreadExecutionState(0x80000001u);
          try {
#if UI_TEST
            await Exercise(form, progress, list);
#else
            using (var process = Process.Start(start)) {
              var stdout = ReadOutput(process.StandardOutput, progress, list); var stderr = ReadOutput(process.StandardError, null);
              await Task.Run(() => process.WaitForExit());
              string output = await stdout, errors = await stderr;
              Log("exit=" + process.ExitCode + "\nSTDOUT:\n" + output + "\nSTDERR:\n" + errors);
              if (process.ExitCode != 0) {
                if (!list.Recovering) list.Stop("Needs attention");
                Failure(progress.Text + "\r\n" + (String.IsNullOrWhiteSpace(errors) ? output : errors));
              } else if (list.Manual || progress.Text.StartsWith("StillOn is ready. Open ") || progress.Text.Contains("Connect needs attention")) {
                Prompt("StillOn is ready", progress.Text, "OK", false);
              } else {
                list.Complete();
                progress.Text = uninstall ? "StillOn was removed." : "StillOn is ready.";
                bar.Style = ProgressBarStyle.Continuous;
                bar.Value = bar.Maximum;
                await Task.Delay(700);
              }
            }
#endif
          } catch (Exception error) { list.Stop("Needs attention"); Log(error.ToString()); Failure(error.Message); }
          finally {
            if (prior != 0) SetThreadExecutionState(prior | 0x80000000u);
            timer.Dispose(); form.Close();
          }
        };
        Application.Run(form);
      }
      return Environment.ExitCode;
    } catch (Exception error) { Log(error.ToString()); Failure(error.Message); return 1; }
  }
}
