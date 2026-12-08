using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

namespace PrintMasterClientSetup
{
    static class Program
    {
        private const string BuildVersion = "2026.12.08.1";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string installDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"PrintMasterERP\App"
            );
            string launcherExe = Path.Combine(installDir, "PRINT_MASTER_ERP.exe");
            string versionFile = Path.Combine(installDir, "build_version.txt");

            bool needsExtract = !File.Exists(launcherExe)
                || !File.Exists(versionFile)
                || File.ReadAllText(versionFile).Trim() != BuildVersion;

            if (needsExtract)
            {
                using (var form = new Form())
                {
                    form.Text = "PRINT MASTER ERP";
                    form.FormBorderStyle = FormBorderStyle.FixedDialog;
                    form.MaximizeBox = false;
                    form.MinimizeBox = false;
                    form.StartPosition = FormStartPosition.CenterScreen;
                    form.RightToLeft = RightToLeft.Yes;
                    form.RightToLeftLayout = true;
                    form.Width = 440;
                    form.Height = 165;
                    form.BackColor = Color.FromArgb(15, 23, 42);
                    form.ForeColor = Color.White;

                    var lbl = new Label
                    {
                        Text = "جاري تجهيز وتثبيت برنامج الحسابات PRINT MASTER ERP لأول مرة...\nيرجى الانتظار لحظات قليلة.",
                        Dock = DockStyle.Fill,
                        TextAlign = ContentAlignment.MiddleCenter,
                        Font = new Font("Segoe UI", 10.5f, FontStyle.Bold),
                        Padding = new Padding(16)
                    };
                    var bar = new ProgressBar
                    {
                        Style = ProgressBarStyle.Marquee,
                        Dock = DockStyle.Bottom,
                        Height = 12
                    };
                    form.Controls.Add(lbl);
                    form.Controls.Add(bar);

                    Exception extractError = null;
                    var worker = new Thread(() =>
                    {
                        try
                        {
                            ExtractPayload(installDir);
                            File.WriteAllText(versionFile, BuildVersion);
                            TryCreateDesktopShortcut(launcherExe, installDir);
                        }
                        catch (Exception ex)
                        {
                            extractError = ex;
                        }
                        finally
                        {
                            try { form.BeginInvoke((Action)(() => form.Close())); } catch { }
                        }
                    });
                    worker.IsBackground = true;
                    form.Shown += (s, e) => worker.Start();
                    Application.Run(form);

                    if (extractError != null)
                    {
                        MessageBox.Show(
                            "تعذر استخراج ملفات البرنامج:\n" + extractError.Message,
                            "PRINT MASTER ERP",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }
                }
            }

            if (File.Exists(launcherExe))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = launcherExe,
                    WorkingDirectory = installDir,
                    UseShellExecute = true
                });
            }
        }

        private static void ExtractPayload(string installDir)
        {
            Directory.CreateDirectory(installDir);
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream("payload.zip"))
            {
                if (stream == null) throw new Exception("Embedded payload.zip not found.");
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (var entry in archive.Entries)
                    {
                        string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        if (string.IsNullOrEmpty(rel)) continue;
                        string destPath = Path.Combine(installDir, rel);

                        if (rel.EndsWith(Path.DirectorySeparatorChar.ToString()))
                        {
                            Directory.CreateDirectory(destPath);
                            continue;
                        }

                        // Never overwrite existing client database on re-run/upgrade
                        if (rel.StartsWith(@"data\", StringComparison.OrdinalIgnoreCase) && File.Exists(destPath))
                        {
                            continue;
                        }

                        Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                        using (var entryStream = entry.Open())
                        using (var outFile = File.Create(destPath))
                        {
                            entryStream.CopyTo(outFile);
                        }
                    }
                }
            }
        }

        private static void TryCreateDesktopShortcut(string targetExe, string workDir)
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktop, "PRINT MASTER ERP.lnk");
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                dynamic shell = Activator.CreateInstance(shellType);
                dynamic shortcut = shell.CreateShortcut(lnkPath);
                shortcut.TargetPath = targetExe;
                shortcut.WorkingDirectory = workDir;
                shortcut.Description = "PRINT MASTER ERP - برنامج الحسابات";
                shortcut.Save();
            }
            catch
            {
                // non-fatal
            }
        }
    }
}
