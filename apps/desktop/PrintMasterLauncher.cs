using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace PrintMasterErpLauncher
{
    static class Program
    {
        private const string AppUrl = "http://localhost:4000";
        private const string HealthUrl = "http://127.0.0.1:4000/api/health";
        private const string LatestManifestUrl = "https://github.com/hamzawy0/print-master-erp/releases/latest/download/latest.json";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            // Enable TLS 1.2 for GitHub HTTPS downloads
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls12;
            }
            catch { }

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string serverEntry = Path.Combine(baseDir, @"apps\api\dist\server.js");
            string profileDir = Path.Combine(baseDir, @"data\desktop_profile");

            // 1. Mandatory Auto-Update Check BEFORE starting local Node server (offline-safe)
            if (!IsServerHealthy())
            {
                CheckAndApplyMandatoryUpdate(baseDir);
            }

            if (!File.Exists(serverEntry))
            {
                MessageBox.Show(
                    "لم يتم العثور على ملفات تشغيل الخادم:\n" + serverEntry,
                    "PRINT MASTER ERP",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            Process serverProc = null;
            bool startedServer = false;

            try
            {
                if (!IsServerHealthy())
                {
                    string nodeExe = FindNodeExe(baseDir);
                    if (string.IsNullOrEmpty(nodeExe))
                    {
                        MessageBox.Show(
                            "يرجى التأكد من تثبيت Node.js على الجهاز لتشغيل البرنامج.",
                            "PRINT MASTER ERP",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }

                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = "\"" + serverEntry + "\"",
                        WorkingDirectory = baseDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    };

                    serverProc = Process.Start(psi);
                    startedServer = true;

                    bool ready = false;
                    for (int i = 0; i < 60; i++)
                    {
                        if (IsServerHealthy())
                        {
                            ready = true;
                            break;
                        }
                        if (serverProc != null && serverProc.HasExited) break;
                        Thread.Sleep(250);
                    }

                    if (!ready)
                    {
                        MessageBox.Show(
                            "تعذر بدء تشغيل الخادم المحلي للبرنامج على المنفذ 4000.",
                            "PRINT MASTER ERP",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }
                }

                Directory.CreateDirectory(profileDir);
                string browserExe = FindAppHostBrowser();
                bool startFullscreen = ReadFullscreenPreference(baseDir);
                string windowFlag = startFullscreen ? "--start-fullscreen" : "--start-maximized";

                if (!string.IsNullOrEmpty(browserExe))
                {
                    var uiPsi = new ProcessStartInfo
                    {
                        FileName = browserExe,
                        Arguments = string.Format(
                            "--app={0} {1} --user-data-dir=\"{2}\" --no-first-run --no-default-browser-check --disable-features=TranslateUI",
                            AppUrl,
                            windowFlag,
                            profileDir
                        ),
                        UseShellExecute = false
                    };
                    using (Process uiProc = Process.Start(uiPsi))
                    {
                        if (uiProc != null)
                        {
                            uiProc.WaitForExit();
                        }
                    }
                }
                else
                {
                    Process.Start(new ProcessStartInfo { FileName = AppUrl, UseShellExecute = true });
                    startedServer = false;
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "حدث خطأ أثناء تشغيل البرنامج:\n" + ex.Message,
                    "PRINT MASTER ERP",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            finally
            {
                if (startedServer && serverProc != null)
                {
                    try
                    {
                        if (!serverProc.HasExited)
                        {
                            serverProc.Kill();
                            serverProc.WaitForExit(3000);
                        }
                    }
                    catch { }
                    finally
                    {
                        serverProc.Dispose();
                    }
                }
            }
        }

        private static void CheckAndApplyMandatoryUpdate(string baseDir)
        {
            try
            {
                string localVer = ReadLocalVersion(baseDir);
                string json = DownloadStringWithTimeout(LatestManifestUrl, 4000);
                if (string.IsNullOrEmpty(json)) return;

                string remoteVer = ExtractJsonString(json, "version");
                string downloadUrl = ExtractJsonString(json, "downloadUrl");
                string expectedSha256 = ExtractJsonString(json, "sha256");

                if (string.IsNullOrEmpty(remoteVer) || string.IsNullOrEmpty(downloadUrl)) return;
                if (CompareVersions(remoteVer, localVer) <= 0) return;

                // Show mandatory update progress window and download + apply cleanly
                using (var form = new Form())
                {
                    form.Text = "تحديث تلقائي — PRINT MASTER ERP";
                    form.FormBorderStyle = FormBorderStyle.FixedDialog;
                    form.MaximizeBox = false;
                    form.MinimizeBox = false;
                    form.ControlBox = false;
                    form.StartPosition = FormStartPosition.CenterScreen;
                    form.RightToLeft = RightToLeft.Yes;
                    form.RightToLeftLayout = true;
                    form.Width = 460;
                    form.Height = 165;
                    form.BackColor = Color.FromArgb(15, 23, 42);
                    form.ForeColor = Color.White;

                    var lbl = new Label
                    {
                        Text = string.Format(
                            "يتوفر تحديث إجباري جديد للبرنامج (الإصدار v{0})\nجاري التحميل والتثبيت تلقائيًا مع الحفاظ الكامل على بياناتك...",
                            remoteVer
                        ),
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

                    var worker = new Thread(() =>
                    {
                        string tempZip = Path.Combine(Path.GetTempPath(), "pmerp_update_" + Guid.NewGuid().ToString("N") + ".zip");
                        try
                        {
                            // 1. Safety backup of client SQLite database before touching any files
                            string dbPath = Path.Combine(baseDir, @"data\print_master.db");
                            if (File.Exists(dbPath))
                            {
                                string backupDir = Path.Combine(baseDir, @"data\backups");
                                Directory.CreateDirectory(backupDir);
                                string bakFile = Path.Combine(
                                    backupDir,
                                    string.Format("pre_update_v{0}_{1}.db", remoteVer, DateTime.Now.ToString("yyyyMMdd_HHmmss"))
                                );
                                File.Copy(dbPath, bakFile, true);
                            }

                            // 2. Download update-payload.zip
                            using (var wc = new WebClient())
                            {
                                wc.Headers.Add("User-Agent", "PrintMasterERP-Updater/1.0");
                                wc.DownloadFile(downloadUrl, tempZip);
                            }

                            // 3. Verify SHA-256 checksum if provided
                            if (!string.IsNullOrEmpty(expectedSha256))
                            {
                                string actualHash = ComputeFileSha256(tempZip);
                                if (!string.Equals(actualHash, expectedSha256, StringComparison.OrdinalIgnoreCase))
                                {
                                    return; // Integrity mismatch: abort safely without modifying installation
                                }
                            }

                            // 4. Extract update payload while NEVER overwriting data\ or runtime\
                            using (var archive = ZipFile.OpenRead(tempZip))
                            {
                                foreach (var entry in archive.Entries)
                                {
                                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                                    if (string.IsNullOrEmpty(rel)) continue;
                                    if (rel.StartsWith(@"data\", StringComparison.OrdinalIgnoreCase)) continue;
                                    if (rel.StartsWith(@"runtime\", StringComparison.OrdinalIgnoreCase)) continue;

                                    string destPath = Path.Combine(baseDir, rel);
                                    if (rel.EndsWith(Path.DirectorySeparatorChar.ToString()))
                                    {
                                        Directory.CreateDirectory(destPath);
                                        continue;
                                    }
                                    Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                                    using (var es = entry.Open())
                                    using (var fs = File.Create(destPath))
                                    {
                                        es.CopyTo(fs);
                                    }
                                }
                            }
                        }
                        catch
                        {
                            // If network drops mid-download, continue launching current working version
                        }
                        finally
                        {
                            try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
                            try { form.BeginInvoke((Action)(() => form.Close())); } catch { }
                        }
                    });
                    worker.IsBackground = true;
                    form.Shown += (s, e) => worker.Start();
                    Application.Run(form);
                }
            }
            catch
            {
                // Offline or unreachable: proceed smoothly with offline launch
            }
        }

        private static string ReadLocalVersion(string baseDir)
        {
            try
            {
                string verPath = Path.Combine(baseDir, "version.json");
                if (!File.Exists(verPath)) return "1.0.0";
                string ver = ExtractJsonString(File.ReadAllText(verPath), "version");
                return string.IsNullOrEmpty(ver) ? "1.0.0" : ver;
            }
            catch
            {
                return "1.0.0";
            }
        }

        private static string DownloadStringWithTimeout(string url, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.UserAgent = "PrintMasterERP-Updater/1.0";
                req.AllowAutoRedirect = true;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream()))
                {
                    return sr.ReadToEnd();
                }
            }
            catch
            {
                return null;
            }
        }

        private static string ExtractJsonString(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return null;
            var m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"([^\"]+)\"");
            return m.Success ? m.Groups[1].Value : null;
        }

        private static int CompareVersions(string v1, string v2)
        {
            string[] p1 = (v1 ?? "0").TrimStart('v', 'V').Split('.');
            string[] p2 = (v2 ?? "0").TrimStart('v', 'V').Split('.');
            int len = Math.Max(p1.Length, p2.Length);
            for (int i = 0; i < len; i++)
            {
                int n1 = 0, n2 = 0;
                if (i < p1.Length) int.TryParse(p1[i], out n1);
                if (i < p2.Length) int.TryParse(p2[i], out n2);
                if (n1 != n2) return n1.CompareTo(n2);
            }
            return 0;
        }

        private static string ComputeFileSha256(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(fs);
                return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
            }
        }

        private static bool ReadFullscreenPreference(string baseDir)
        {
            try
            {
                string cfgPath = Path.Combine(baseDir, @"data\launch_config.json");
                if (!File.Exists(cfgPath)) return true;
                string txt = File.ReadAllText(cfgPath).ToLowerInvariant();
                if (txt.Contains("\"fullscreen\"") && txt.Contains("false")) return false;
                return true;
            }
            catch
            {
                return true;
            }
        }

        private static bool IsServerHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(HealthUrl);
                req.Timeout = 1000;
                req.Method = "GET";
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static string FindNodeExe(string baseDir)
        {
            string[] candidates = new string[]
            {
                Path.Combine(baseDir, @"runtime\node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"nodejs\node.exe"),
                "node.exe"
            };
            foreach (string c in candidates)
            {
                if (c == "node.exe" || File.Exists(c)) return c;
            }
            return null;
        }

        private static string FindAppHostBrowser()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe")
            };
            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            return null;
        }
    }
}
