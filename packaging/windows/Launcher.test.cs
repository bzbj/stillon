// Compiled only into an isolated UI test executable. No desktop command runs.
using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Threading.Tasks;

static partial class Launcher {
  sealed partial class Checklist {
    public bool HasBackup { get { return Array.IndexOf(rows, "backing-up") >= 0; } }
  }
  static void Capture(Form form, string name) {
    int dpi;
    if (Int32.TryParse(Environment.GetEnvironmentVariable("STILLON_TEST_DPI"), out dpi)) {
      name += "-" + dpi;
      foreach (Control item in form.Controls) {
        if (item is Mark || item is Rail) continue;
        float expected = (item.Name == "heading" ? 20f : item.Name == "meta" ? 12.5f : 14f) * dpi / 96f;
        if (item.Font.Unit != GraphicsUnit.Pixel || Math.Abs(item.Font.Size - expected) > 0.1f)
          throw new Exception("Wrong DPI font for " + item.GetType().Name);
        if (item.Visible && (item is CopyLabel || item is ActionButton)) {
          using (var g = form.CreateGraphics()) {
            g.PageUnit = GraphicsUnit.Pixel;
            var size = g.MeasureString(item.Text,item.Font,Math.Max(1,item.Width-item.Padding.Horizontal));
            if (size.Height > item.Height+1) throw new Exception("Text clipped: " + item.Text);
          }
        }
        if (item is Checklist && item.Font.Height > item.Height / 9)
          throw new Exception("Checklist row overflow");
      }
    }
    using (var image = new Bitmap(form.Width, form.Height)) {
      form.DrawToBitmap(image, new Rectangle(Point.Empty, image.Size));
      image.Save(Path.Combine("dist/desktop/reports", name + ".png"), System.Drawing.Imaging.ImageFormat.Png);
    }
  }
  static async Task Exercise(Form form, Label progress, Checklist list) {
    string[] versions = { "0.9.7.2", "0.9.8-beta.1", "0.9.8-beta.2", "0.9.8-beta.10", "0.9.8", "0.9.8.1" };
    for (int i = 0; i < versions.Length; i++)
      for (int j = 0; j < versions.Length; j++)
        if (InstalledPayload.Newer(versions[i], versions[j]) != (i > j)) throw new Exception("Wrong upgrade prompt");
    if (!InstalledPayload.RequiresPreview("0.8.10.2", versions[1]) || InstalledPayload.RequiresPreview("0.8.10.3", versions[1]))
      throw new Exception("Wrong bridge decision for Beta");
    string lines = "STILLON_DESKTOP_STEP: plan upgrade\nSTILLON_DESKTOP_STEP: copy\n" +
      "STILLON_DESKTOP_PROGRESS: Copying 127 of 200 local files...\n";
    using (var input = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(lines)), Encoding.UTF8)) {
      await ReadOutput(input,progress,list);
    }
    if (list.AccessibleName != "Copy StillOn files") throw new Exception("Missing copy milestone");
    if (list.HasBackup) throw new Exception("An ordinary upgrade should not announce a backup");
    Capture(form,"copy");
    foreach (var phase in new [] { "files","prepare","pausing","backing-up" }) list.Advance(phase);
    progress.Text = "Backing up StillOn data for recovery...";
    await Task.Delay(200);
    if (list.AccessibleName != "Back up local data") throw new Exception("Missing backup milestone");
    Capture(form,"backup");
    list.Advance("plan upgrade");
    list.Advance("direct");
    list.Advance("reuse");
    if (list.HasBackup) throw new Exception("A retry should not retain the previous backup stage");
    Guid tx = Guid.NewGuid();
    list.Advance("waiting-for-idle " + tx.ToString("D"));
    if (list.Waiting != tx) throw new Exception("Waiting action has the wrong transaction");
    progress.Text = "Waiting for conversations with a spinner to finish. You can continue working or install later.";
    Capture(form, "waiting");
    list.Advance("waiting-for-idle ../another");
    if (list.Waiting.HasValue) throw new Exception("Invalid waiting action");
    list.Advance("starting");
    if (list.Waiting.HasValue) throw new Exception("Install later still available after pause");
    progress.Text = "Starting the updated StillOn service...";
    Capture(form,"direct");
    list.Advance("rolling-back");
    list.Complete();
    if (list.AccessibleName != "Restoring the previous version") throw new Exception("Rollback was hidden");
    using (var input = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes("STILLON_DESKTOP_STEP: rolled-back\n")), Encoding.UTF8)) {
      await ReadOutput(input, progress, list);
    }
    if (list.AccessibleName != "Previous version restored" || !progress.Text.Contains("was restored"))
      throw new Exception("Stale rollback status");
    Capture(form,"rollback");
  }
}
