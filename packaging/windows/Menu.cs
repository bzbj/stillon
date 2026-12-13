using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

static class StillOnMenu {
    static void Send(string command) {
        Console.Out.WriteLine(command);
        Console.Out.Flush();
    }

    static void Receive(ToolStripItem status, string line) {
        int space = line.IndexOf(' ');
        if (space < 0) return;
        string text = line.Substring(space + 1);
        if (!line.StartsWith("offer ")) {
            status.Text = text;
            if (line.StartsWith("notice ")) MessageBox.Show(text, "StillOn");
            return;
        }
        using (var dialog = new Form {
            Text = "StillOn update available", ClientSize = new Size(405, 134),
            FormBorderStyle = FormBorderStyle.FixedDialog, StartPosition = FormStartPosition.CenterScreen,
            MaximizeBox = false, MinimizeBox = false, TopMost = true, AutoScaleMode = AutoScaleMode.Font
        }) {
            dialog.Controls.Add(new Label { Left = 16, Top = 16, Width = 370, Height = 58,
                Text = "StillOn " + text + " is available. Download now and restart after your work finishes?" });
            var install = new Button { Text = "Update when idle", Left = 137, Top = 87, Width = 150, Height = 31, DialogResult = DialogResult.OK };
            var later = new Button { Text = "Later", Left = 297, Top = 87, Width = 90, Height = 31, DialogResult = DialogResult.Cancel };
            dialog.Controls.Add(install);
            dialog.Controls.Add(later);
            dialog.CancelButton = later;
            Send((dialog.ShowDialog() == DialogResult.OK ? "install " : "later ") + text);
        }
    }

    [STAThread]
    static void Main(string[] args) {
        if (args.Length != 1) return;
        Application.EnableVisualStyles();
        using (var menu = new ContextMenuStrip())
        using (var icon = new NotifyIcon()) {
            menu.Items.Add("StillOn " + args[0]).Enabled = false;
            var status = menu.Items.Add("Starting...");
            status.Enabled = false;
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Open workspace", null, delegate { Send("open"); });
            menu.Items.Add("Check for updates...", null, delegate { Send("check"); });
            icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            icon.Text = "StillOn";
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += delegate { Send("open"); };
            icon.Visible = true;
            var handle = menu.Handle;
            var reader = new Thread(new ThreadStart(delegate {
                while (true) {
                    string message = Console.In.ReadLine();
                    if (message == null) break;
                    menu.BeginInvoke(new Action(delegate { Receive(status, message); }));
                }
                menu.BeginInvoke(new Action(Application.Exit));
            }));
            reader.IsBackground = true;
            reader.Start();
            Application.Run();
        }
    }
}
