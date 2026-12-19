// Compiled only into an isolated UI test executable. No desktop command runs.
using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Threading.Tasks;

static partial class Launcher {
  static void Capture(Form form, string name) {
    int dpi;
    if (Int32.TryParse(Environment.GetEnvironmentVariable("STILLON_TEST_DPI"), out dpi)) {
      name += "-" + dpi;
      foreach (Control item in form.Controls) {
        if (item is Mark || item is ProgressBar) continue;
        float expected = (item.Name == "heading" ? 20f : 14f) * dpi / 96f;
        if (item.Font.Unit != GraphicsUnit.Pixel || Math.Abs(item.Font.Size - expected) > 0.1f)
          throw new Exception("Wrong DPI font for " + item.GetType().Name);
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
    string lines = "STILLON_DESKTOP_STEP: plan upgrade\nSTILLON_DESKTOP_STEP: copy\n" +
      "STILLON_DESKTOP_PROGRESS: Copying 127 of 200 local files...\n";
    using (var input = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(lines)), Encoding.UTF8)) {
      await ReadOutput(input,progress,list);
    }
    if (list.AccessibleName != "Copy StillOn files") throw new Exception("Missing copy milestone");
    Capture(form,"copy");
    foreach (var phase in new [] { "files","prepare","pausing","backing-up" }) list.Advance(phase);
    progress.Text = "Backing up local data. Larger workspaces take longer.";
    await Task.Delay(200);
    if (list.AccessibleName != "Back up local data") throw new Exception("Missing backup milestone");
    await Task.Delay(1200);
    foreach (Control child in form.Controls)
      if (child is LinkLabel) child.Visible = true;
    form.AutoScrollPosition = new Point(0, 2000);
    Capture(form,"backup");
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
