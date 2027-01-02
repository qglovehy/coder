using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class CodeRDesktop : Form
{
    private const int WmSettingChange = 0x001A;
    private const int WmSysColorChange = 0x0015;
    private const int WmDpiChanged = 0x02E0;
    private const int DwmUseImmersiveDarkMode = 20;
    private const int DwmUseImmersiveDarkModeLegacy = 19;
    private const int DwmCaptionColor = 35;
    private const int DwmTextColor = 36;
    private const int DwmColorDefault = -1;
    private const int EInvalidArg = unchecked((int)0x80070057);
    private const uint RedrawFrame = 0x0401; // RDW_FRAME | RDW_INVALIDATE
    private const uint ResizeWindow = 0x0014; // SWP_NOZORDER | SWP_NOACTIVATE

    // Both the launcher and workbench set the effective theme on the document root.
    private const string ObservePageTheme = @"
        (() => {
            if (window !== window.top) return;
            window.__coderWindowVisibility = true;
            const observe = () => {
                const root = document.documentElement;
                const sync = () => {
                    const theme = root.dataset.theme;
                    if (theme === 'light' || theme === 'dark') {
                        window.chrome.webview.postMessage('coder-theme:' + theme);
                    }
                };
                new MutationObserver(sync).observe(root, {
                    attributes: true,
                    attributeFilter: ['data-theme']
                });
                sync();
            };
            if (document.documentElement) observe();
            else document.addEventListener('DOMContentLoaded', observe, { once: true });
        })();";

    private readonly WebView2 view = new WebView2();
    private readonly Uri target;
    private readonly string profile;
    private bool? pageThemeDark;
    private bool pageVisibilityReady;
    private bool windowMinimized;
    private Rectangle? windowedBounds;
    private FormWindowState windowedState;
    private FormBorderStyle windowedBorderStyle;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left, Top, Right, Bottom;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadFile(IntPtr handle, byte[] buffer, int count,
        out int read, IntPtr overlapped);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute,
        ref int value, int size);

    [DllImport("user32.dll")]
    private static extern bool RedrawWindow(IntPtr window, IntPtr update, IntPtr region, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after,
        int x, int y, int width, int height, uint flags);

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Uri url;
        if (args.Length != 1 || !TryLocalUrl(ReadTarget(), out url))
        {
            MessageBox.Show("CodeR 工作区地址无效。", "CodeR", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        using (var window = new CodeRDesktop(url, args[0]))
        {
            Application.Run(window);
        }
    }

    // A windowed process can receive a redirected pipe without a Windows console.
    private static string ReadTarget()
    {
        var buffer = new byte[4096];
        var input = GetStdHandle(-10);
        using (var data = new MemoryStream())
        {
            int count;
            while (ReadFile(input, buffer, buffer.Length, out count, IntPtr.Zero) && count > 0)
            {
                if (data.Length + count > 65536) return "";
                data.Write(buffer, 0, count);
            }
            return Encoding.UTF8.GetString(data.ToArray());
        }
    }

    private static bool TryLocalUrl(string value, out Uri url)
    {
        return Uri.TryCreate(value, UriKind.Absolute, out url)
            && url.Scheme == "http" && url.Host == "127.0.0.1" && url.UserInfo.Length == 0;
    }

    private CodeRDesktop(Uri url, string userDataFolder)
    {
        target = url;
        profile = userDataFolder;
        Text = "CodeR";
        var workArea = Screen.PrimaryScreen.WorkingArea;
        Size = new Size((int)(workArea.Width * 0.72), (int)(workArea.Height * 0.8));
        StartPosition = FormStartPosition.CenterScreen;
        var image = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        if (image != null) Icon = image;
        view.Dock = DockStyle.Fill;
        // Let the workbench composer receive files dragged from Windows apps.
        view.AllowExternalDrop = true;
        Controls.Add(view);
    }

    protected override void OnHandleCreated(EventArgs args)
    {
        base.OnHandleCreated(args);
        ApplyTitleBarTheme(Handle);
    }

    protected override void OnResize(EventArgs args)
    {
        base.OnResize(args);
        bool minimized = WindowState == FormWindowState.Minimized;
        if (windowMinimized == minimized) return;

        windowMinimized = minimized;
        if (pageVisibilityReady) SendWindowVisibility();
    }

    private void SendWindowVisibility()
    {
        if (view.CoreWebView2 != null && !IsDisposed)
            view.CoreWebView2.PostWebMessageAsString(
                windowMinimized ? "coder-window:hidden" : "coder-window:visible");
    }

    protected override void WndProc(ref Message message)
    {
        base.WndProc(ref message);
        if (message.Msg == WmSettingChange || message.Msg == WmSysColorChange)
        {
            ApplyTitleBarTheme(message.HWnd);
        }
        else if (message.Msg == WmDpiChanged)
        {
            // Windows supplies the new window bounds in physical pixels.
            var suggested = (NativeRect)Marshal.PtrToStructure(message.LParam, typeof(NativeRect));
            var bounds = Rectangle.FromLTRB(suggested.Left, suggested.Top, suggested.Right, suggested.Bottom);
            if (windowedBounds.HasValue) bounds = Screen.FromRectangle(bounds).Bounds;
            SetWindowPos(message.HWnd, IntPtr.Zero, bounds.X, bounds.Y, bounds.Width, bounds.Height, ResizeWindow);
        }
    }

    private void ApplyTitleBarTheme(IntPtr window)
    {
        const string personalize = @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
        bool highContrast = SystemInformation.HighContrast;
        bool darkTheme = !highContrast && (pageThemeDark ?? Equals(
            Registry.GetValue(personalize, "AppsUseLightTheme", 1), 0));
        int dark = darkTheme ? 1 : 0;

        // Early Windows 10 builds used a different attribute for the same setting.
        if (DwmSetWindowAttribute(window, DwmUseImmersiveDarkMode, ref dark, sizeof(int)) == EInvalidArg)
        {
            DwmSetWindowAttribute(window, DwmUseImmersiveDarkModeLegacy, ref dark, sizeof(int));
        }

        // Windows 11 caption colors also honor a manual theme opposite the OS setting.
        bool usePageColors = pageThemeDark.HasValue && !highContrast;
        int caption = usePageColors ? (darkTheme ? 0x202020 : 0xffffff) : DwmColorDefault;
        int text = usePageColors ? (darkTheme ? 0xffffff : 0x000000) : DwmColorDefault;
        DwmSetWindowAttribute(window, DwmCaptionColor, ref caption, sizeof(int));
        DwmSetWindowAttribute(window, DwmTextColor, ref text, sizeof(int));
        RedrawWindow(window, IntPtr.Zero, IntPtr.Zero, RedrawFrame);
    }

    private void OnPageMessage(object sender, CoreWebView2WebMessageReceivedEventArgs message)
    {
        var web = (CoreWebView2)sender;
        Uri source;
        Uri current;
        if (!TryLocalUrl(message.Source, out source) || !TryLocalUrl(web.Source, out current)
            || source.GetLeftPart(UriPartial.Path) != current.GetLeftPart(UriPartial.Path)) return;

        var theme = message.WebMessageAsJson;
        if (theme == "\"coder-window-ready\""
            && source.GetLeftPart(UriPartial.Authority) == target.GetLeftPart(UriPartial.Authority))
        {
            pageVisibilityReady = true;
            SendWindowVisibility();
            return;
        }

        if (theme != "\"coder-theme:dark\"" && theme != "\"coder-theme:light\"") return;
        bool dark = theme == "\"coder-theme:dark\"";
        if (pageThemeDark == dark) return;

        pageThemeDark = dark;
        if (IsHandleCreated) ApplyTitleBarTheme(Handle);
    }

    protected override async void OnShown(EventArgs args)
    {
        base.OnShown(args);
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (IsDisposed) return;
            await view.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;

            var web = view.CoreWebView2;
            web.Settings.AreDefaultContextMenusEnabled = false;
            web.Settings.AreDevToolsEnabled = false;
            web.Settings.AreBrowserAcceleratorKeysEnabled = false;
            web.Settings.IsStatusBarEnabled = false;
            web.Settings.UserAgent += " CodeRDesktop/1";
            web.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs request)
            {
                Uri url;
                request.Cancel = !TryLocalUrl(request.Uri, out url);
                if (!request.Cancel)
                {
                    pageVisibilityReady = false;
                }
            };
            web.LaunchingExternalUriScheme += delegate(object sender, CoreWebView2LaunchingExternalUriSchemeEventArgs request)
            {
                request.Cancel = true;
            };
            web.ContainsFullScreenElementChanged += delegate
            {
                SetFullscreen(web.ContainsFullScreenElement);
            };
            web.NewWindowRequested += OnNewWindow;
            web.WebMessageReceived += OnPageMessage;
            await web.AddScriptToExecuteOnDocumentCreatedAsync(ObservePageTheme);
            if (IsDisposed) return;
            web.Navigate(target.AbsoluteUri);
        }
        catch (Exception error)
        {
            if (IsDisposed) return;

            RecordStartupError("WebView2", error);
            ShowBrowserRecovery(error);
        }
    }

    private void RecordStartupError(string step, Exception error)
    {
        try
        {
            var logs = Path.Combine(Path.GetDirectoryName(profile), "logs");
            Directory.CreateDirectory(logs);
            // The workspace address contains a local connection token. Record only the error code.
            var windowsError = error as Win32Exception;
            File.AppendAllText(Path.Combine(logs, "desktop-startup.log"),
                DateTime.UtcNow.ToString("o") + " " + step + " " + error.GetType().Name
                + " 0x" + error.HResult.ToString("X8")
                + (windowsError == null ? "" : " Win32=" + windowsError.NativeErrorCode)
                + Environment.NewLine);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private void ShowBrowserRecovery(Exception error)
    {
        Controls.Remove(view);
        view.Dispose();

        var content = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            Padding = new Padding(24),
            AutoScroll = true,
            ColumnCount = 1,
            AutoSize = true,
        };
        var explanation = error is WebView2RuntimeNotFoundException
            ? "未找到 Microsoft Edge WebView2 Runtime。可以先在浏览器中使用 CodeR。"
            : "CodeR 桌面窗口启动失败（0x" + error.HResult.ToString("X8") + "）。可以先在浏览器中使用 CodeR。";
        var address = new TextBox { ReadOnly = true, Dock = DockStyle.Top, Visible = false };
        var status = new Label { AutoSize = true, Margin = new Padding(3, 12, 3, 0) };
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true };
        var open = new Button { Text = "打开默认浏览器", AutoSize = true };
        var edge = new Button { Text = "用 Microsoft Edge 打开", AutoSize = true };
        var copy = new Button { Text = "复制地址", AutoSize = true };

        open.Click += delegate { OpenRecoveryBrowser(false, status); };
        edge.Click += delegate { OpenRecoveryBrowser(true, status); };
        copy.Click += delegate
        {
            try
            {
                Clipboard.SetText(target.AbsoluteUri);
                status.Text = "已复制地址，请粘贴到浏览器。";
            }
            catch (ExternalException)
            {
                address.Text = target.AbsoluteUri;
                address.Show();
                address.Focus();
                address.SelectAll();
                status.Text = "请手动复制下方地址。";
            }
        };
        buttons.Controls.Add(open);
        buttons.Controls.Add(edge);
        buttons.Controls.Add(copy);
        content.Controls.Add(new Label { AutoSize = true, Text = explanation });
        content.Controls.Add(buttons);
        content.Controls.Add(status);
        content.Controls.Add(address);
        Controls.Add(content);
        if (!OpenRecoveryBrowser(false, status)) OpenRecoveryBrowser(true, status);
    }

    private bool OpenRecoveryBrowser(bool edge, Label status)
    {
        try
        {
            StartBrowser(edge ? "microsoft-edge:" + target.AbsoluteUri : target.AbsoluteUri);
            status.Text = edge ? "已请求打开 Microsoft Edge。" : "已请求打开默认浏览器。";
            return true;
        }
        catch (Win32Exception error)
        {
            RecordStartupError(edge ? "Edge" : "DefaultBrowser", error);
            status.Text = edge ? "无法打开 Microsoft Edge，请复制地址后手动打开。"
                : "无法打开默认浏览器，请用 Microsoft Edge 打开或复制地址。";
            return false;
        }
    }

    private void SetFullscreen(bool fullscreen)
    {
        if (fullscreen == windowedBounds.HasValue) return;

        if (fullscreen)
        {
            var screenBounds = Screen.FromHandle(Handle).Bounds;
            windowedState = WindowState;
            windowedBorderStyle = FormBorderStyle;
            windowedBounds = windowedState == FormWindowState.Normal ? Bounds : RestoreBounds;

            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = screenBounds;
        }
        else
        {
            var bounds = windowedBounds.Value;
            windowedBounds = null;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = windowedBorderStyle;
            Bounds = bounds;
            WindowState = windowedState;
        }
    }

    private void OnNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs request)
    {
        request.Handled = true;
        if (!request.IsUserInitiated) return;

        Uri url;
        if (TryLocalUrl(request.Uri, out url))
        {
            view.CoreWebView2.Navigate(url.AbsoluteUri);
        }
        else if (Uri.TryCreate(request.Uri, UriKind.Absolute, out url)
            && (url.Scheme == "https" || url.Scheme == "http") && url.UserInfo.Length == 0)
        {
            OpenBrowser(url);
        }
    }

    private void OpenBrowser(Uri url)
    {
        try
        {
            StartBrowser(url.AbsoluteUri);
        }
        catch (Win32Exception)
        {
            MessageBox.Show(this, "无法打开默认浏览器。", "CodeR", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static void StartBrowser(string address)
    {
        using (Process.Start(new ProcessStartInfo(address)
        {
            UseShellExecute = true,
            Verb = "open",
            ErrorDialog = false,
        })) { }
    }
}
