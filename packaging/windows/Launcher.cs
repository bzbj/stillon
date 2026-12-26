using System.Security.AccessControl;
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

  sealed partial class Checklist : Control {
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
    public string Milestone { get; private set; }
    public Guid? Waiting { get; private set; }
    public Action RefreshActions;
    public Checklist(Mark mark, string plan) {
      face = mark;
      DoubleBuffered = true;
      AccessibleRole = AccessibleRole.List;
      Plan(plan);
    }
    public void Plan(string plan) {
      Manual = Recovering = face.Failed = face.Success = false;
      Waiting = null;
      Milestone = issue = null;
      StepTime.Restart();
      string names;
      switch (plan) {
        case "upgrade": names = "check copy files prepare pausing starting verifying browser"; break;
        case "resume": names = "check pausing starting verifying browser"; break;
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
      const string wait = "waiting-for-idle ";
      Guid id;
      Waiting = step.StartsWith(wait, StringComparison.Ordinal) && Guid.TryParseExact(step.Substring(wait.Length), "D", out id) ? (Guid?)id : null;
      Milestone = step;
      if (RefreshActions != null) RefreshActions();
      if (Waiting.HasValue) { StepTime.Restart(); return; }
      if (step.StartsWith("plan ")) { Plan(step.Substring(5)); return; }
      if (step == "direct") {
        rows = Array.FindAll(rows, key => key != "copy" && key != "files");
        UpdateView();
        return;
      }
      if (step == "manual") { Manual = true; issue = "Open the workspace manually"; UpdateView(); return; }
      if (step == "rolling-back" || step == "recovery-required" || step == "rolled-back") {
        Recovering = true;
        Stop(step == "rolling-back" ? "Restoring the previous version" :
          step == "rolled-back" ? "Previous version restored" : "Recovery required");
        return;
      }
      if (Recovering) return;
      int index = Array.IndexOf(rows, step);
      // A migration may need a snapshot. Only show it when the worker starts one.
      if (step == "backing-up" && index < 0) {
        index = Array.IndexOf(rows, "starting");
        if (index <= current) return;
        var stages = new List<string>(rows);
        stages.Insert(index, step);
        rows = stages.ToArray();
      }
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
      float h = Height/Math.Max(7f,rows.Length);
      float offset = 0;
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
        PaintText(g, active && issue != null ? issue : labels[rows[i]], active ? bold : Font,
          new RectangleF(29*scale, cy-h/2, Width-29*scale,h),color,false);
      }
    }
  }

  // Use the same pixel coordinate space for measurement and painting. GDI
  // TextRenderer can scale an already scaled font again on a high-DPI desktop.
  static void PaintText(Graphics g, string text, Font font, RectangleF area, Color color, bool center) {
    g.PageUnit = GraphicsUnit.Pixel;
    g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
    using (var ink = new SolidBrush(color))
    using (var format = new StringFormat { Alignment = center ? StringAlignment.Center : StringAlignment.Near,
      LineAlignment = StringAlignment.Center, Trimming = StringTrimming.None }) {
      g.DrawString(text, font, ink, area, format);
    }
  }
  sealed class CopyLabel : Label {
    public CopyLabel() { AutoSize = false; DoubleBuffered = true; }
    protected override void OnPaint(PaintEventArgs e) {
      PaintText(e.Graphics, Text, Font, new RectangleF(Padding.Left,0,Width-Padding.Horizontal,Height), ForeColor,false);
    }
  }
  sealed class ActionButton : Button {
    public ActionButton() { FlatStyle = FlatStyle.Flat; DoubleBuffered = true; }
    protected override void OnPaint(PaintEventArgs e) {
      var g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.Clear(Parent.BackColor);
      float d = Height * .38f;
      using (var path = new GraphicsPath()) {
        path.AddArc(0,0,d,d,180,90); path.AddArc(Width-d-1,0,d,d,270,90);
        path.AddArc(Width-d-1,Height-d-1,d,d,0,90); path.AddArc(0,Height-d-1,d,d,90,90);
        path.CloseFigure();
        using (var fill = new SolidBrush(ClientRectangle.Contains(PointToClient(Cursor.Position)) ?
          ControlPaint.Dark(BackColor,.06f) : BackColor)) g.FillPath(fill,path);
      }
      PaintText(g,Text,Font,ClientRectangle,ForeColor,true);
      if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(ClientRectangle,-5,-5),ForeColor,BackColor);
    }
  }
  sealed class Rail : Control {
    readonly Timer clock = new Timer { Interval = 35 };
    public ProgressBarStyle Style = ProgressBarStyle.Marquee;
    public int Maximum = 100, Value;
    public Rail() { DoubleBuffered=true; clock.Tick += (s,e) => Invalidate(); clock.Start(); }
    protected override void Dispose(bool disposing) { if (disposing) clock.Dispose(); base.Dispose(disposing); }
    protected override void OnPaint(PaintEventArgs e) {
      e.Graphics.Clear(Color.FromArgb(235,232,249));
      bool sweep = Style == ProgressBarStyle.Marquee;
      float w = sweep ? Width*.22f : Width*(float)Value/Maximum;
      float x = sweep ? (Width-w)*(.5f+.5f*(float)Math.Sin(Environment.TickCount/560.0)) : 0;
      using (var ink = new SolidBrush(Color.FromArgb(108,87,235))) e.Graphics.FillRectangle(ink,x,0,w,Height);
    }
  }

  static Form Window(string title, int height) {
    var form = new Form {
      Text = "StillOn", StartPosition = FormStartPosition.CenterScreen,
      FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
      Font = new Font("Segoe UI", 10f), BackColor = Color.White, ForeColor = Color.FromArgb(33,32,57),
      ClientSize = new Size(524, height)
    };
    form.Controls.Add(new Mark { Left = 25, Top = 18, Width = 44, Height = 44 });
    form.Controls.Add(new CopyLabel { Left = 80, Top = 17, Width = 420, Height = 46,
      Name = "heading", Text = title, Font = new Font("Segoe UI", 15f, FontStyle.Bold) });
    return form;
  }

  static void ScaleWindow(Form form) {
    form.AutoScaleMode = AutoScaleMode.None;
    var bounds = new Dictionary<Control, Rectangle>();
    foreach (Control item in form.Controls) bounds[item] = item.Bounds;
    Size design = form.ClientSize;
    var owned = new List<Font>();
    Action<int> layout = dpi => {
      float scale = dpi/96f;
      Func<int,int> px = n => (int)Math.Round(n * scale);
      form.SuspendLayout();
      form.AutoScroll = false;
      var previous = owned;
      owned = new List<Font>();
      var body = new Font("Segoe UI", 14f*scale, GraphicsUnit.Pixel);
      var small = new Font("Segoe UI", 12.5f*scale, GraphicsUnit.Pixel);
      var heading = new Font("Segoe UI Semibold", 20f*scale, GraphicsUnit.Pixel);
      owned.AddRange(new [] { body,small,heading });
      foreach (var pair in bounds) {
        var item = pair.Key; var r = pair.Value;
        item.Bounds = new Rectangle(px(r.X),px(r.Y),px(r.Width),px(r.Height));
        if (item is Mark || item is Rail) continue;
        item.Font = item.Name == "heading" ? heading : item.Name == "meta" ? small : body;
        if (item.Name == "warning") item.Padding = new Padding(px(14),0,px(10),0);
        item.Invalidate();
      }
      var area = Screen.FromControl(form).WorkingArea;
      form.MaximumSize = area.Size;
      form.ClientSize = new Size(px(design.Width),px(design.Height));
      form.AutoScroll = true;
      form.ResumeLayout(true);
      foreach (var font in previous) font.Dispose();
    };
    form.Load += (sender,e) => {
      int dpi=form.DeviceDpi;
#if UI_TEST
      int simulated;
      if (Int32.TryParse(Environment.GetEnvironmentVariable("STILLON_TEST_DPI"), out simulated)) dpi=simulated;
#endif
      layout(dpi);
    };
    form.DpiChanged += (sender,e) => form.BeginInvoke((MethodInvoker)delegate {
      if (!form.IsDisposed) layout(form.DeviceDpi);
    });
    form.Disposed += (sender,e) => { foreach (var font in owned) font.Dispose(); };
  }

  static bool Prompt(string title, string message, string action, bool cancel, bool heavy = false) {
    int lines;
    using (var g = Graphics.FromHwnd(IntPtr.Zero))
    using (var font = new Font("Segoe UI",14f,GraphicsUnit.Pixel)) {
      g.PageUnit = GraphicsUnit.Pixel;
      lines = (int)Math.Ceiling(g.MeasureString(message,font,440).Height);
    }
    int body = cancel ? Math.Max(46,lines+12) : Math.Min(230,Math.Max(82,lines+28));
    int buttons = 96 + body + (heavy ? 68 : 0);
    using (var form = Window(title, buttons+58)) {
      ((Mark)form.Controls[0]).Failed = !cancel && action == "Close";
      if (cancel) {
        form.Controls.Add(new CopyLabel { Left=28, Top=72, Width=468, Height=body, Text=message, UseMnemonic=false });
      } else {
        form.Controls.Add(new TextBox { Left=28, Top=72, Width=468, Height=body,
          BackColor=Color.White, ReadOnly=true, Multiline=true, BorderStyle=BorderStyle.None,
          ScrollBars=lines > body ? ScrollBars.Vertical : ScrollBars.None, TabStop=false, Text=message });
      }
      if (heavy) form.Controls.Add(new CopyLabel {
        Left=28, Name="warning", Top=82+body, Width=468, Height=60, Padding=new Padding(11,7,10,5),
        ForeColor=Color.FromArgb(64,56,102), BackColor=Color.FromArgb(244,242,255),
        Font=new Font("Segoe UI",10f,FontStyle.Bold),
        Text=action=="Start upgrade" ? "We wait up to 10 minutes for spinning chats or maintenance.\r\nUpgrading closes terminals and can interrupt background tasks."
          : "Keep your computer awake. Do not restart or close the lid.\r\nFinish tasks and close embedded terminals before continuing."
      });
      var yes = new ActionButton { Text=action, Left=330, Top=buttons, Width=166, Height=36, DialogResult=DialogResult.OK,
        BackColor=Color.FromArgb(87,71,214), ForeColor=Color.White, FlatStyle=FlatStyle.Flat };
      if (cancel) {
        var no = new ActionButton { Text="Later", BackColor=Color.FromArgb(243,242,248), Left=216, Top=buttons, Width=102, Height=36, DialogResult=DialogResult.Cancel };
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
  static string FailureTitle(string step) {
    switch (step) {
      case "rolled-back": return "Previous version restored";
      case "recovery-required": return "Continue restoring StillOn";
      case "port-occupied": return "Local port unavailable";
      case "access-blocked": return "Check installation permissions";
      case "in-progress": return "StillOn is still updating";
      case "active-work": return "Finish active work first";
      case "failed": return "StillOn did not switch versions";
      case "startup-blocked": return "StillOn could not start";
      default: return "StillOn could not finish setup";
    }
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
    Prompt("StillOn could not finish setup", message + "\r\n\r\nDetails: " + LogFile, "Close", false);
  }
  static Dictionary<string, object> ReadJson(string file) {
    try { return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(file)); }
    catch { return new Dictionary<string, object>(); }
  }
  static string Value(Dictionary<string, object> data, string key) { return data != null && data.ContainsKey(key) ? data[key] as string : null; }
  // Keep Inno's file ownership confined to the launcher directory. The
  // pointer contains only a generated id, never an arbitrary executable path.
  static string BaseFolder = AppDomain.CurrentDomain.BaseDirectory;
  static string LocalRoot = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StillOn", "ManagedUpdates");
  static string UserHome = Environment.GetEnvironmentVariable("USERPROFILE") ??
    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
  static string Location = Path.Combine(UserHome, ".stillon-location");
  static string ReadStorage() {
    string root;
    try { root = File.ReadAllText(Location); }
    catch (FileNotFoundException) { return null; }
    ValidateStorage(root);
    return root;
  }
  static void ValidateStorage(string root) {
    if (!System.Text.RegularExpressions.Regex.IsMatch(root, @"\A[A-Z]:\\StillOn-[a-f0-9]{32}\z") ||
        (File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0 ||
        File.ReadAllText(Path.Combine(root, ".storage-id")) != Path.GetFileName(root) ||
        !Directory.GetAccessControl(root).GetOwner(typeof(SecurityIdentifier)).Equals(WindowsIdentity.GetCurrent().User))
      throw new IOException("Invalid StillOn storage. Check your original drive and Windows account.");
    var app = Path.Combine(root, "App");
    if (Directory.Exists(app) && (File.GetAttributes(app) & FileAttributes.ReparsePoint) != 0)
      throw new IOException("Invalid StillOn program folder.");
  }
  static void RequireFreshProfile() {
    if (File.Exists(Location) || Directory.Exists(Path.Combine(UserHome, ".stillon")) ||
        Directory.Exists(Path.Combine(UserHome, ".kanna")) || Directory.Exists(LocalRoot))
      throw new IOException("Keep the existing StillOn location to protect your conversations.");
  }
  // Invoked by the installer in its private temporary directory. A selected
  // drive never grants the installer permission to replace an arbitrary folder.
  static string PrepareStorage(string drive, bool moving = false) {
    var root = ReadStorage();
    if (drive == "existing") {
      if (root == null) throw new IOException("Missing StillOn location.");
    } else {
      if (!moving) RequireFreshProfile();
      if (!System.Text.RegularExpressions.Regex.IsMatch(drive, @"\A[A-Z]\z")) throw new IOException("Invalid drive.");
      var volume = new DriveInfo(drive);
      if (!volume.IsReady || volume.DriveType != DriveType.Fixed || volume.DriveFormat != "NTFS")
        throw new IOException("Choose a local NTFS drive.");
      root = Path.Combine(volume.RootDirectory.FullName, "StillOn-" + Guid.NewGuid().ToString("N"));
      var security = new System.Security.AccessControl.DirectorySecurity();
      var user = WindowsIdentity.GetCurrent().User;
      security.SetOwner(user);
      security.SetAccessRuleProtection(true, false);
      foreach (var sid in new [] {user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null)}) {
        security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
          InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
      }
      Directory.CreateDirectory(root, security);
      File.WriteAllText(Path.Combine(root, ".storage-id"), Path.GetFileName(root), Encoding.ASCII);
      ValidateStorage(root);
    }
    if (!moving) File.WriteAllText(Path.Combine(BaseFolder, "storage-choice.txt"), root, Encoding.ASCII);
    return root;
  }
  static void SelectStorage(bool staging) {
    var root = ReadStorage();
    var parent = Directory.GetParent(BaseFolder.TrimEnd(Path.DirectorySeparatorChar));
    if (root == null && parent != null && File.Exists(Path.Combine(parent.FullName, ".storage-id"))) {
      if (!staging) throw new IOException("Missing StillOn storage record. Run setup again.");
      RequireFreshProfile();
      root = parent.FullName;
      ValidateStorage(root);
      if (!String.Equals(BaseFolder, Path.Combine(root, "App") + "\\", StringComparison.OrdinalIgnoreCase))
        throw new IOException("Unexpected StillOn program folder.");
      string temp = Location + "." + Guid.NewGuid().ToString("N");
      File.WriteAllText(temp, root, Encoding.ASCII);
      File.Move(temp, Location);
    }
    if (root != null) {
      if (!String.Equals(BaseFolder, Path.Combine(root, "App") + "\\", StringComparison.OrdinalIgnoreCase))
        throw new IOException("Launch StillOn from its selected drive.");
      LocalRoot = Path.Combine(root, "ManagedUpdates");
    }
  }
  // First-time setup may have stopped after staging and before publishing
  // control.json. Include that version in the same upgrade consent flow.
  static string ActiveRuntime(string root) {
    string control = Path.Combine(root, "control.json");
    if (File.Exists(control)) return Value(ReadJson(control), "runtime");
    var marker = ReadJson(Path.Combine(root, "desktop.json"));
    if (Value(marker, "phase") != "staged") return null;
    string runtime = Value(marker, "runtime");
    string releases = Path.GetFullPath(Path.Combine(root, "releases")) + Path.DirectorySeparatorChar;
    if (String.IsNullOrEmpty(runtime) || !runtime.StartsWith(releases, StringComparison.OrdinalIgnoreCase) ||
        !Path.GetFullPath(runtime).StartsWith(releases, StringComparison.OrdinalIgnoreCase)) return null;
    return runtime;
  }

  // The embedded helper can check the installed version before Inno replaces
  // any files. Read only the current local desktop's own package metadata.
  static bool RequiresPreview(string root, string incoming) {
    if (!File.Exists(Path.Combine(root, "desktop.json"))) return false;
    string phase = Value(ReadJson(Path.Combine(root, "desktop-transition.json")), "phase");
    if (phase != null && phase != "failed" && phase != "rolled-back" && phase != "succeeded") return false;
    string active = ActiveRuntime(root);
    string releases = Path.GetFullPath(Path.Combine(root, "releases")) + Path.DirectorySeparatorChar;
    if (String.IsNullOrEmpty(active) || !active.StartsWith(releases, StringComparison.OrdinalIgnoreCase) ||
        !Path.GetFullPath(active).StartsWith(releases, StringComparison.OrdinalIgnoreCase)) return false;
    return InstalledPayload.RequiresPreview(Value(ReadJson(Path.Combine(active, "package.json")), "version"), incoming);
  }

  static string Pointer = Path.Combine(BaseFolder, "runtime.id");

  static void Stage() {
    var original = Path.Combine(BaseFolder, "payload");
    if (!Directory.Exists(original)) return;
    var id = Guid.NewGuid();
    var target = InstalledPayload.StagedPath(LocalRoot, id);
    // If the move fails or is interrupted, the original directory wins.
    // Do not copy across volumes or reuse an existing release directory.
    try {
      if (!String.Equals(Path.GetPathRoot(original), Path.GetPathRoot(target), StringComparison.OrdinalIgnoreCase)) return;
      Directory.CreateDirectory(Path.GetDirectoryName(target));
      if ((File.GetAttributes(original) & FileAttributes.ReparsePoint) != 0) return;
      if (File.Exists(Pointer)) File.Delete(Pointer);
      using (var output = new FileStream(Pointer, FileMode.CreateNew, FileAccess.Write)) {
        var bytes = Encoding.ASCII.GetBytes(id.ToString("N"));
        output.Write(bytes, 0, bytes.Length);
        output.Flush(true);
      }
      Directory.Move(original, target);
    } catch (IOException) { Log("Directory handoff unavailable. Using verified copy."); }
      catch (UnauthorizedAccessException) { Log("Directory handoff denied. Using verified copy."); }
  }

  // Run outside ManagedUpdates so uninstall can rename the inactive tree.
  static int RemoveServices(string payload) {
    var runner = Path.Combine(BaseFolder, "remove-" + Guid.NewGuid().ToString("N") + ".exe");
    File.Copy(Path.Combine(payload, "runtime", "bun.exe"), runner);
    try {
      using (var process = Process.Start(new ProcessStartInfo(runner) {
        WorkingDirectory=BaseFolder, UseShellExecute=false, CreateNoWindow=true,
        Arguments="--no-env-file \"" + Path.Combine(payload, "bin", "desktop") + "\" --uninstall"
      })) {
        process.WaitForExit();
        return process.ExitCode;
      }
    } finally { File.Delete(runner); }
  }

  [STAThread]
  static int Main(string[] args) {
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    try {
      if (args.Length == 2 && args[0] == "--prepare-storage") { PrepareStorage(args[1]); return 0; }
      if (args.Length == 2 && args[0] == "--check-upgrade") {
        var selected = ReadStorage();
        return RequiresPreview(selected == null ? LocalRoot : Path.Combine(selected, "ManagedUpdates"), args[1]) ? 3 : 0;
      }
      bool staging = args.Length == 1 && args[0] == "--stage";
      SelectStorage(staging);
      if (staging) { Stage(); return 0; }
    } catch (Exception error) {
      Log(error.Message);
      if (args.Length == 0) MessageBox.Show("StillOn could not open your storage. Check the selected drive and retry.\n" + error.Message, "StillOn");
      return 1;
    }
    bool resume = args.Length == 4 && (args[0] == "--resume-build" || args[0] == "--check-build");
    string payload;
    try {
#if UI_TEST
      payload = Path.Combine(BaseFolder, "payload");
#else
      payload = InstalledPayload.Resolve(BaseFolder, LocalRoot);
#endif
      if (resume) {
        if (!InstalledPayload.Matches(payload, args[1], args[2], args[3])) return 2;
        if (args[0] == "--check-build") return 0;
      }
      if (args.Length == 1 && args[0] == "--remove-services") return RemoveServices(payload);
    } catch (Exception error) {
      Log(error.Message);
      if (resume) return 2;
      if (args.Length == 0) MessageBox.Show("StillOn could not find its program files. Reopen the installer to repair them.", "StillOn");
      return 1;
    }
    bool uninstall = args.Length == 1 && args[0] == "--uninstall";
    string marker = Path.Combine(LocalRoot, "desktop.json");
    string root = Path.GetDirectoryName(marker);
    bool migration = !File.Exists(marker) && (File.Exists(Path.Combine(root, "deployment.json")) || File.Exists(Path.Combine(root, "service-registration.json")));
    string active = ActiveRuntime(root);
    string targetVersion = Value(ReadJson(Path.Combine(payload, "package.json")), "version");
    string activeVersion = active == null ? null : Value(ReadJson(Path.Combine(active, "package.json")), "version");
    bool upgrade = (File.Exists(marker) || migration) && InstalledPayload.Newer(targetVersion, activeVersion);
    if (!uninstall && upgrade && RequiresPreview(root, targetVersion)) {
      if (MessageBox.Show("Install and open StillOn 0.8.11 Preview 3 (0.8.10.3) once before upgrading from " + activeVersion +
          " to " + targetVersion + ".\n\nOpen the Preview 3 download page?", "Install StillOn Preview 3 first",
          MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
        Process.Start(new ProcessStartInfo("https://stillon.cc/setup/preview-3/") { UseShellExecute = true });
      return 0;
    }
    if (migration) upgrade = false;
    bool moveOnly = args.Length == 1 && args[0] == "--move-data";
    if (moveOnly) {
      if (!File.Exists(marker) || active == null || !File.Exists(Path.Combine(active, "bin", "desktop")) ||
          File.Exists(Location) || File.Exists(Path.Combine(UserHome, ".stillon-data-location"))) return 1;
      payload = active;
      upgrade = true;
    }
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
    if (!moveOnly && !uninstall && (migration || upgrade || !File.Exists(marker))) {
      string prompt = migration
        ? "Allow several minutes for a backup and service restart. Large backups may take longer. A trusted source checkout may need Git and a local build. Local code changes will stay in the old checkout."
        : upgrade
        ? "StillOn " + activeVersion + " to " + targetVersion + ". Your chats and settings stay in place. StillOn makes a backup only when needed."
        : "StillOn starts at sign-in and runs in the background. Your workspace will open in your browser. You can set up Codex or connect Claude Code there.";
      prompt += admin
        ? "\n\nRunning as administrator. Setup checks the signed-in account’s permissions before switching services."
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
      start.EnvironmentVariables["STILLON_DESKTOP_SEED_PARENT"] = BaseFolder;
      start.EnvironmentVariables.Remove("STILLON_MOVE_PROFILE");
#if !UI_TEST
      if (moveOnly && !uninstall && UserHome.StartsWith(@"C:\", StringComparison.OrdinalIgnoreCase)
          && !File.Exists(Location) && !File.Exists(Path.Combine(UserHome, ".stillon-data-location"))
          && Directory.Exists(Path.Combine(UserHome, ".stillon")) && Directory.Exists(@"D:\")) {
        var drive = new DriveInfo("D");
        if (drive.IsReady && drive.DriveType == DriveType.Fixed && drive.DriveFormat == "NTFS") {
          var choice = MessageBox.Show("Move StillOn conversations and settings to D:?\n\nYes: keep a verified backup and a working copy on D: and remove the original data from C: after verification. Keep D: connected. The app stays on C:.\n\nNo: keep your current location.", "StillOn storage", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
          if (choice != DialogResult.Yes) return 0;
          start.EnvironmentVariables["STILLON_MOVE_PROFILE"] = PrepareStorage("D", true);
        }
      }
#endif
      if (moveOnly && !start.EnvironmentVariables.ContainsKey("STILLON_MOVE_PROFILE")) throw new IOException("A fixed NTFS drive D: is required.");
      using (var form = Window(uninstall ? "Removing StillOn" : upgrade ? "Upgrading StillOn" : migration ? "Migrating StillOn" : "Starting StillOn", 478)) {
        form.ControlBox = false;
        var list = new Checklist((Mark)form.Controls[0], uninstall ? "remove" : upgrade || migration ? "upgrade" : File.Exists(marker) ? "open" : "install") {
          Top=74, Left=28, Width=468, Height=234
        };
        var progress = new CopyLabel { Text = uninstall ? "Removing background services..." : "Checking your installation...",
          Width = 468, Height = 60, Left = 28, Top = 308 };
        var bar = new Rail { Left = 28, Top = 370, Width = 468, Height = 4, Style = ProgressBarStyle.Marquee };
        var elapsed = new CopyLabel { Name="meta", ForeColor=Color.FromArgb(94,91,120), Width = 338, Height = 30, Left = 28, Top = 383 };
        var help = new CopyLabel { Name="meta", ForeColor=Color.FromArgb(94,91,120), Width = 468, Height = 56, Top = 414, Left = 28,
          Text = "Keep your computer on and awake until StillOn finishes." };
        var log = new ActionButton { Name="meta", ForeColor=Color.FromArgb(87,71,214), BackColor=Color.FromArgb(245,243,255), Left = 370, Top = 383, Width = 132, Height = 28, Text = "Open setup log", Visible = false };
        log.Click += (s, click) => {
          try { Process.Start(Path.Combine(Environment.SystemDirectory, "notepad.exe"), "\"" + LogFile + "\""); }
          catch { help.Text = LogFile; }
        };
        var later = new ActionButton { Name="meta", ForeColor=Color.FromArgb(87,71,214), BackColor=Color.FromArgb(245,243,255),
          Left = 370, Top = 383, Width = 132, Height = 28, Text = "Install later", Visible = false };
        list.RefreshActions = () => {
          later.Visible = list.Waiting.HasValue;
          later.Enabled = true;
          if (list.Waiting.HasValue) log.Visible = false;
        };
        later.Click += (s, click) => {
          if (!list.Waiting.HasValue) return;
          string request = Path.Combine(root, "transactions", list.Waiting.Value.ToString("D"), "install-later");
          try {
            using (File.Open(request, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) { }
            later.Enabled = false;
            progress.Text = "Checking whether the update can still be postponed...";
          } catch (Exception ex) {
            Log(ex.Message);
            progress.Text = "Could not request a delay. Try again before the service pauses.";
          }
        };
        form.Controls.AddRange(new Control[] { list, progress, bar, log, later, elapsed, help });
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
          log.Visible = !list.Waiting.HasValue && watch.Elapsed.TotalSeconds >= 60;
          if (list.Waiting.HasValue) help.Text = "StillOn will wait up to 10 minutes. You can also choose Install later.";
          else if (log.Visible) help.Text = list.StepTime.Elapsed.TotalMinutes >= 3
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
            for (;;) using (var process = Process.Start(start)) {
              var stdout = ReadOutput(process.StandardOutput, progress, list); var stderr = ReadOutput(process.StandardError, null);
              await Task.Run(() => process.WaitForExit());
              string output = await stdout, errors = await stderr;
              Log("exit=" + process.ExitCode + "\nSTDOUT:\n" + output + "\nSTDERR:\n" + errors);
              if (process.ExitCode != 0) {
                string title = FailureTitle(list.Milestone);
                if (!list.Recovering) list.Stop(title);
                string detail = (String.IsNullOrWhiteSpace(errors) ? progress.Text : errors.Trim()) + "\r\n\r\nLog file: " + LogFile;
                string action = list.Milestone == "recovery-required" ? "Continue recovery" :
                  list.Milestone == "in-progress" ? "Check progress" : "Retry";
                bool retry = !uninstall && !moveOnly;
                if (Prompt(title, detail, retry ? action : "Close", retry) && retry) {
                  list.Plan(upgrade || migration ? "upgrade" : File.Exists(marker) ? "open" : "install");
                  watch.Restart();
                  later.Visible = log.Visible = false;
                  progress.Text = "Rechecking your installation...";
                  help.Text = "Keep your computer on and awake until StillOn finishes.";
                  continue;
                }
                Environment.ExitCode = 1;
              } else if (list.Milestone == "postponed") {
                Prompt("Upgrade postponed", progress.Text, "Close", false);
              } else if (list.Manual || progress.Text.StartsWith("StillOn is ready. Open ") || progress.Text.Contains("Connect needs attention")) {
                Prompt("StillOn is ready", progress.Text, "OK", false);
              } else {
                list.Complete();
                progress.Text = uninstall ? "StillOn was removed." : "StillOn is ready.";
                bar.Style = ProgressBarStyle.Continuous;
                bar.Value = bar.Maximum;
                await Task.Delay(700);
              }
              break;
            }
#endif
          } catch (Exception error) { list.Stop("Could not finish setup"); Log(error.ToString()); Failure(error.Message); }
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
