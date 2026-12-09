using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("互传站")]
[assembly: AssemblyDescription("启动互传站并打开浏览器")]
[assembly: AssemblyProduct("互传站")]

internal static class Launcher
{
    private const string BrowserAddress = "http://localhost:8787/";
    private const string ProbeAddress = "http://127.0.0.1:8787/";

    [STAThread]
    private static int Main()
    {
        try
        {
            using (var startup = new Mutex(false, @"Local\LanRelayLauncher"))
            {
                try
                {
                    if (!startup.WaitOne(TimeSpan.FromSeconds(35)))
                        throw new InvalidOperationException("互传站正在启动，请稍后再试。");
                }
                catch (AbandonedMutexException)
                {
                    // The previous launcher closed before releasing the mutex.
                }

                try
                {
                    if (!IsReady())
                    {
                        var project = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
                        StartServer(project);
                    }
                }
                finally
                {
                    startup.ReleaseMutex();
                }
            }

            Process.Start(new ProcessStartInfo(BrowserAddress) { UseShellExecute = true });
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "互传站", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static bool IsReady()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(ProbeAddress);
            request.Timeout = 750;
            request.ReadWriteTimeout = 750;
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
            {
                return response.StatusCode == HttpStatusCode.OK &&
                    reader.ReadToEnd().Contains("<title>互传站</title>");
            }
        }
        catch (WebException)
        {
            return false;
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static void StartServer(string project)
    {
        if (!File.Exists(Path.Combine(project, "server.js")))
            throw new InvalidOperationException("找不到互传站的 server.js。请保留启动器和项目文件夹的位置。");

        var settings = new ProcessStartInfo(FindNode(), "server.js");
        settings.WorkingDirectory = project;
        settings.UseShellExecute = false;
        settings.CreateNoWindow = true;
        settings.EnvironmentVariables["LAN_RELAY_HOST"] = "127.0.0.1";
        settings.EnvironmentVariables["PORT"] = "8787";
        settings.EnvironmentVariables.Remove("LAN_RELAY_TAILSCALE");

        using (var server = Process.Start(settings))
        {
            var elapsed = Stopwatch.StartNew();
            while (elapsed.Elapsed < TimeSpan.FromSeconds(30))
            {
                if (IsReady()) return;
                if (server.HasExited)
                    throw new InvalidOperationException("互传站启动失败。请运行 start-windows-private.bat 查看错误。");
                Thread.Sleep(200);
            }
        }
        throw new InvalidOperationException("互传站还在启动。请稍后再次点击快捷方式。");
    }

    private static string FindNode()
    {
        var installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        if (File.Exists(installed)) return installed;

        var searchPath = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var directory in searchPath.Split(Path.PathSeparator))
        {
            var folder = directory.Trim().Trim('"');
            if (folder.Length == 0) continue;
            var candidate = Path.Combine(folder, "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        throw new InvalidOperationException("找不到 Node.js。请安装 Node.js 22 或更新版本后再启动互传站。");
    }
}
