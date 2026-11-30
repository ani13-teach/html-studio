using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public sealed class HtmlStudioTray : ApplicationContext
{
    readonly int processId;
    readonly long startTicks;
    readonly string url;
    readonly HttpClient client;
    readonly Timer timer;
    readonly ToolStripMenuItem statusItem;
    readonly ToolStripMenuItem openItem;
    readonly ToolStripMenuItem exitItem;
    readonly Icon artwork;
    bool updating, exiting, disposed;
    string token;
    public NotifyIcon TrayIcon { get; private set; }

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    public static void ConfigureDisplay()
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
    }

    public HtmlStudioTray(int serverProcessId, long serverStartTicks, int port)
    {
        processId = serverProcessId;
        startTicks = serverStartTicks;
        url = "http://127.0.0.1:" + port;
        client = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false });
        client.Timeout = TimeSpan.FromSeconds(5);
        artwork = CreateIcon();
        statusItem = new ToolStripMenuItem("正在连接后台服务…") { Enabled = false };
        openItem = new ToolStripMenuItem("打开网页");
        exitItem = new ToolStripMenuItem("退出后台服务");
        openItem.Click += delegate { OpenPage(); };
        exitItem.Click += async delegate { await StopAsync(); };
        var menu = new ContextMenuStrip();
        menu.Items.AddRange(new ToolStripItem[] { statusItem, new ToolStripSeparator(), openItem, exitItem });
        TrayIcon = new NotifyIcon { Icon = artwork, Text = "HTML Studio · 后台服务运行中", ContextMenuStrip = menu, Visible = true };
        TrayIcon.DoubleClick += delegate { OpenPage(); };
        timer = new Timer { Interval = 2000 };
        timer.Tick += async delegate { await RefreshAsync(); };
        timer.Start();
    }

    static Icon CreateIcon()
    {
        using (var bitmap = new Bitmap(32, 32))
        using (var graphics = Graphics.FromImage(bitmap))
        using (var background = new SolidBrush(Color.FromArgb(37, 39, 34)))
        using (var pen = new Pen(Color.FromArgb(240, 161, 92), 2.5f))
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.Clear(Color.Transparent);
            using (var shape = new GraphicsPath())
            {
                shape.AddArc(0, 0, 14, 14, 180, 90);
                shape.AddArc(17, 0, 14, 14, 270, 90);
                shape.AddArc(17, 17, 14, 14, 0, 90);
                shape.AddArc(0, 17, 14, 14, 90, 90);
                shape.CloseFigure();
                graphics.FillPath(background, shape);
            }
            pen.StartCap = pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            graphics.DrawLines(pen, new[] { new PointF(12.5f, 9.5f), new PointF(6.5f, 16), new PointF(12.5f, 22.5f) });
            graphics.DrawLines(pen, new[] { new PointF(19.5f, 9.5f), new PointF(25.5f, 16), new PointF(19.5f, 22.5f) });
            var handle = bitmap.GetHicon();
            try { return (Icon)Icon.FromHandle(handle).Clone(); }
            finally { DestroyIcon(handle); }
        }
    }

    Process GetServer()
    {
        try
        {
            var process = Process.GetProcessById(processId);
            if (!process.HasExited && process.StartTime.ToUniversalTime().Ticks == startTicks) return process;
            process.Dispose();
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        return null;
    }

    async Task<Dictionary<string, object>> ReadStateAsync()
    {
        using (var response = await client.GetAsync(url + "/api/state"))
        {
            response.EnsureSuccessStatusCode();
            var state = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
            object appId, key, pid;
            if (!state.TryGetValue("appId", out appId) || (string)appId != "html-studio" || !state.TryGetValue("token", out key) || string.IsNullOrEmpty(key as string))
                throw new InvalidOperationException("当前端口的服务无法识别。");
            if (state.TryGetValue("processId", out pid) && Convert.ToInt32(pid) != processId)
                throw new InvalidOperationException("后台服务已更换。");
            if (token != null && token != (string)key) throw new InvalidOperationException("后台服务已更换。");
            token = (string)key;
            return state;
        }
    }

    static bool Flag(Dictionary<string, object> state, string name)
    {
        object value;
        return state.TryGetValue(name, out value) && value is bool && (bool)value;
    }

    public async Task RefreshAsync()
    {
        if (disposed || updating || exiting) return;
        using (var process = GetServer())
        {
            if (process == null) { ExitThread(); return; }
        }
        updating = true;
        try
        {
            var state = await ReadStateAsync();
            if (disposed || exiting) return;
            object value;
            var plan = state.TryGetValue("degradationPlan", out value) ? value as Dictionary<string, object> : null;
            string status = "后台服务运行中";
            if (plan != null && Flag(plan, "active"))
                status = "后台检测中 · 已完成 " + plan["completedRounds"] + " / " + plan["rounds"] + " 次";
            else if (Flag(state, "degradationBusy")) status = "正在检测";
            else if (Flag(state, "auditBusy")) status = "正在审计缓存";
            else if (Flag(state, "busy")) status = "正在生成网页";
            else if (plan != null && (string)plan["status"] == "completed") status = "后台检测已完成";
            else if (plan != null && (string)plan["status"] == "stopped") status = "后台检测已停止";
            else if (plan != null && (string)plan["status"] == "error") status = "后台检测出错，请打开网页查看";
            statusItem.Text = status;
            TrayIcon.Text = ("HTML Studio · " + status).Substring(0, Math.Min(63, ("HTML Studio · " + status).Length));
        }
        catch
        {
            if (!disposed && !exiting) { statusItem.Text = "后台服务连接中…"; TrayIcon.Text = "HTML Studio · 后台服务连接中…"; }
        }
        finally { updating = false; }
    }

    void OpenPage()
    {
        if (exiting || disposed) return;
        using (var process = GetServer())
        {
            if (process == null) { ExitThread(); return; }
        }
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show(e.Message, "HTML Studio", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    async Task PostAsync(string route)
    {
        using (var request = new HttpRequestMessage(HttpMethod.Post, url + route))
        {
            request.Headers.Add("X-Local-Token", token);
            request.Content = new StringContent("{}", System.Text.Encoding.UTF8, "application/json");
            using (var response = await client.SendAsync(request)) { response.EnsureSuccessStatusCode(); }
        }
    }

    public async Task StopAsync()
    {
        if (exiting || disposed) return;
        exiting = true;
        timer.Stop();
        openItem.Enabled = exitItem.Enabled = false;
        statusItem.Text = "正在退出后台服务…";
        try
        {
            using (var process = GetServer())
            {
                if (process == null) { ExitThread(); return; }
            }
            var state = await ReadStateAsync();
            object value;
            var capabilities = state.TryGetValue("capabilities", out value) ? value as Dictionary<string, object> : null;
            if (capabilities != null && Flag(capabilities, "serviceShutdown"))
            {
                await PostAsync("/api/service/stop");
            }
            else
            {
                // Older running servers can be attached without interrupting their current plan.
                if (Flag(state, "degradationBusy")) await PostAsync("/api/degradation-plan/stop");
                using (var process = GetServer()) { if (process != null) process.Kill(); }
            }
            for (int i = 0; i < 100; i++)
            {
                using (var process = GetServer()) { if (process == null) { ExitThread(); return; } }
                await Task.Delay(100);
            }
            throw new InvalidOperationException("后台服务仍在退出，请稍后重试。");
        }
        catch (Exception e)
        {
            using (var process = GetServer()) { if (process == null) { ExitThread(); return; } }
            if (!disposed)
            {
                exiting = false;
                openItem.Enabled = exitItem.Enabled = true;
                statusItem.Text = "退出失败，请重试";
                timer.Start();
                MessageBox.Show(e.Message, "HTML Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    protected override void ExitThreadCore()
    {
        Dispose();
        base.ExitThreadCore();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !disposed)
        {
            disposed = true;
            timer.Stop();
            timer.Dispose();
            TrayIcon.Visible = false;
            TrayIcon.ContextMenuStrip.Dispose();
            TrayIcon.Dispose();
            artwork.Dispose();
            client.Dispose();
        }
        base.Dispose(disposing);
    }
}
