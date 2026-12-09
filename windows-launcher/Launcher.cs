using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Lan Relay")]
[assembly: AssemblyDescription("Starts Lan Relay and opens the browser")]
[assembly: AssemblyProduct("Lan Relay")]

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
                        throw new InvalidOperationException("Lan Relay is starting. Try again shortly.");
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
            MessageBox.Show(error.Message, "Lan Relay", MessageBoxButtons.OK, MessageBoxIcon.Error);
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
                    reader.ReadToEnd().Contains("<meta name=\"application-name\" content=\"Lan Relay\">");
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
            throw new InvalidOperationException("Could not find server.js. Keep the launcher in the windows-launcher folder.");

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
                    throw new InvalidOperationException("Lan Relay could not start. Run start-windows-private.bat to see the error.");
                Thread.Sleep(200);
            }
        }
        throw new InvalidOperationException("Lan Relay is still starting. Try the shortcut again shortly.");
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
        throw new InvalidOperationException("Node.js was not found. Install Node.js 22 or later and try again.");
    }
}
