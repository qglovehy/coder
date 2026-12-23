if ('CodeR.ComputerUseIndicator' -as [type]) { return }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace CodeR
{
    public sealed class ComputerUseIndicator : ApplicationContext
    {
        public const string Title = "AI 正在操作电脑";
        public const string Notice = "AI 可能出错，请留意屏幕";
        private const int GlowExtent = 28;
        private const int BannerWidth = 356;
        private static ComputerUseIndicator current;
        private static Thread thread;
        private static readonly ManualResetEvent ready = new ManualResetEvent(false);
        private static Exception startupError;
        private static string externalStop, externalLease;
        private readonly List<Layer> layers = new List<Layer>();
        private readonly List<GlowAnimation> animations = new List<GlowAnimation>();
        private readonly Stopwatch animationClock = Stopwatch.StartNew();
        private readonly System.Windows.Forms.Timer pulse = new System.Windows.Forms.Timer();
        private readonly Hook callback;
        private readonly string stopFile;
        private IntPtr hook;
        private int cancelled;
        private bool captureHidden;
        private Exception displayError;

        private delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
        [StructLayout(LayoutKind.Sequential)] private struct Point { internal int X, Y; internal Point(int x, int y) { X = x; Y = y; } }
        [StructLayout(LayoutKind.Sequential)] private struct Size { internal int Width, Height; internal Size(int width, int height) { Width = width; Height = height; } }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct Blend { internal byte Operation, Flags, Alpha, Format; }
        [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo
        {
            internal uint HeaderSize;
            internal int Width, Height;
            internal ushort Planes, BitCount;
            internal uint Compression, ImageSize;
            internal int XPels, YPels;
            internal uint ColorsUsed, ColorsImportant;
        }
        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr pixels, IntPtr section, uint offset);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr dc, ref Point destination, ref Size size, IntPtr source, ref Point origin, int color, ref Blend blend, uint flags);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int kind, Hook callback, IntPtr module, uint thread);
        [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string name);

        // Start the passive UI on its own message loop, so Esc is observed during native actions and captures.
        public static void Start(string stopFile, bool resume)
        {
            if (current != null) { throw new InvalidOperationException("电脑操作提示已经显示。"); }
            ready.Reset();
            startupError = null;
            thread = new Thread(delegate()
            {
                try
                {
                    PrepareControl(stopFile, resume);
                    using (var context = new ComputerUseIndicator(stopFile))
                    {
                        current = context;
                        ready.Set();
                        Application.Run(context);
                    }
                }
                catch (Exception error) {
                    startupError = error; ready.Set();
                }
                finally { current = null; }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            WaitForStartup(12000);
        }

        // A new explicit resume request clears the stop state without an extra application dialog.
        private static void PrepareControl(string stopFile, bool resume)
        {
            if (resume) { File.Delete(stopFile); }
            if (File.Exists(stopFile)) { throw new OperationCanceledException("检测到上次电脑操作的停止状态。收到新的明确继续指令后可恢复。"); }
        }

        // A startup timeout is an unavailable UI, never evidence of a physical Escape press.
        private static void WaitForStartup(int timeoutMilliseconds)
        {
            if (!ready.WaitOne(timeoutMilliseconds)) { throw new TimeoutException("电脑操作提示启动超时，请检查本机桌面状态。"); }
            if (startupError != null) { throw startupError; }
        }

        // Keep the UI nonactivating; screen edges and the banner outside stop remain click-through.
        private ComputerUseIndicator(string stopFile)
        {
            this.stopFile = stopFile;
            callback = FilterKey;
            try
            {
                hook = SetWindowsHookEx(13, callback, GetModuleHandle(null), 0);
                if (hook == IntPtr.Zero) { throw new InvalidOperationException("无法监听 Esc，电脑操作未开始。"); }
                double hue = NewHue();
                foreach (Screen screen in Screen.AllScreens)
                {
                    Rectangle b = screen.Bounds;
                    var animation = new GlowAnimation(b.Size, hue);
                    animations.Add(animation);
                    Add(new Rectangle(b.Left, b.Top, b.Width, GlowExtent), 0, animation);
                    Add(new Rectangle(b.Left, b.Bottom - GlowExtent, b.Width, GlowExtent), 1, animation);
                    Add(new Rectangle(b.Left, b.Top + GlowExtent, GlowExtent, Math.Max(1, b.Height - GlowExtent * 2)), 2, animation);
                    Add(new Rectangle(b.Right - GlowExtent, b.Top + GlowExtent, GlowExtent, Math.Max(1, b.Height - GlowExtent * 2)), 3, animation);
                    if (screen.Primary)
                    {
                        int width = Math.Min(BannerWidth, Math.Max(220, b.Width - 32));
                        Add(new Rectangle(b.Left + (b.Width - width) / 2, b.Top + 20, width, 64), 4);
                    }
                }
                pulse.Interval = 33;
                pulse.Tick += delegate
                {
                    try
                    {
                        if (Volatile.Read(ref cancelled) != 0)
                        {
                            foreach (var layer in layers) { layer.Hide(); }
                            return;
                        }
                        byte alpha = 238;
                        if (!captureHidden)
                        {
                            foreach (var animation in animations) { animation.Update(animationClock.Elapsed.TotalSeconds / 8.0); }
                            foreach (var layer in layers) { layer.Update(alpha); }
                        }
                    }
                    catch (Exception error)
                    {
                        Volatile.Write(ref displayError, error);
                        pulse.Stop();
                        foreach (var layer in layers) { layer.Hide(); }
                    }
                };
                pulse.Start();
            }
            catch { Dispose(); throw; }
        }

        // Each screen edge uses a small bitmap, rather than repainting the entire desktop every frame.
        private void Add(Rectangle bounds, int kind, GlowAnimation animation = null)
        {
            var layer = new Layer(bounds, kind, RequestStop);
            layers.Add(layer);
            if (animation != null) { layer.ConfigureGlow(kind, animation); }
            layer.Show();
            layer.Update(238);
        }

        // Choose one palette per task, not per action or frame, so the notification never flashes random colors.
        private static double NewHue()
        {
            return BitConverter.ToUInt32(Guid.NewGuid().ToByteArray(), 0) / (double)uint.MaxValue;
        }

        // Share one cancellation state between local Escape and the banner stop button.
        private void RequestStop()
        {
            Interlocked.Exchange(ref cancelled, 1);
        }

        // Ignore injected Escape: an automation key used inside an app must not impersonate a local stop.
        private IntPtr FilterKey(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0 && (message.ToInt32() == 0x100 || message.ToInt32() == 0x104) && Marshal.ReadInt32(data) == 27 && (Marshal.ReadInt32(data, 8) & 0x10) == 0)
            {
                RequestStop();
                return new IntPtr(1);
            }
            return CallNextHookEx(hook, code, message, data);
        }

        // Persist cancellation outside the keyboard hook, before returning the tool error.
        public static void Check()
        {
            if (externalLease != null)
            {
                if (File.Exists(externalStop)) { throw new OperationCanceledException("检测到电脑操作的停止状态。"); }
                if (!File.Exists(externalLease) || !File.Exists(externalLease + ".ready")) { throw new InvalidOperationException("电脑操作提示已结束，请重新截图。"); }
            }
            var active = current;
            if (active != null && Volatile.Read(ref active.cancelled) != 0)
            {
                File.WriteAllText(active.stopFile, "cancelled\n");
                throw new OperationCanceledException("电脑操作已停止。收到新的明确继续指令后可恢复。");
            }
            if (active != null && Volatile.Read(ref active.displayError) != null)
            {
                throw new InvalidOperationException("电脑操作提示显示失败，操作已停止。", active.displayError);
            }
        }

        // Per-action workers share the indicator owned by the whole task.
        public static void UseExternal(string stopFile, string leaseFile)
        {
            externalStop = stopFile;
            externalLease = leaseFile;
            Check();
        }

        // Modern Windows can omit the layered windows without hiding them at all.
        public static bool CanExclude()
        {
            return current != null && Environment.OSVersion.Version.Build >= 19041 && !current.layers.Exists(layer => !layer.Excluded);
        }

        // Restore the legacy capture fallback without recreating windows or stealing focus.
        public static void AfterCapture()
        {
            var active = current;
            if (active == null) { return; }
            active.layers[0].Invoke((Action)delegate
            {
                if (!active.captureHidden) { return; }
                active.captureHidden = false;
                foreach (var layer in active.layers) { layer.Show(); layer.Update(238); }
            });
        }

        // Exclude the UI from capture; on systems without full exclusion briefly hide it instead.
        public static void BeforeCapture()
        {
            Check();
            if (externalLease != null)
            {
                if (File.ReadAllText(externalLease + ".ready") == "excluded") { return; }
                File.WriteAllText(externalLease + ".hide", "hide");
                DateTime deadline = DateTime.UtcNow.AddSeconds(2);
                while (!File.Exists(externalLease + ".hidden"))
                {
                    Check();
                    if (DateTime.UtcNow > deadline) { throw new InvalidOperationException("无法暂时隐藏电脑操作提示。"); }
                    Thread.Sleep(10);
                }
                return;
            }
            var active = current;
            if (active == null) { return; }
            active.layers[0].Invoke((Action)delegate
            {
                if (Environment.OSVersion.Version.Build < 19041 || active.layers.Exists(layer => !layer.Excluded))
                {
                    active.captureHidden = true;
                    foreach (var layer in active.layers) { layer.Hide(); }
                }
            });
        }

        // Always remove glow, banner, timer, bitmaps and keyboard hook on success, failure or Esc.
        public static void Stop()
        {
            if (externalLease != null) { File.Delete(externalLease + ".hide"); }
            var active = current;
            if (active != null && active.layers.Count > 0)
            {
                active.layers[0].BeginInvoke((Action)delegate { active.ExitThread(); });
            }
            if (thread != null) { thread.Join(1500); thread = null; }
        }

        // Release native and managed UI resources exactly once.
        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                pulse.Dispose();
                if (hook != IntPtr.Zero) { UnhookWindowsHookEx(hook); hook = IntPtr.Zero; }
                foreach (var layer in layers) { layer.Close(); layer.Dispose(); }
                layers.Clear();
                animations.Clear();
            }
            base.Dispose(disposing);
        }

        // Reuse the actual UI painter for isolated visual verification without showing desktop windows.
        public static Bitmap Preview(int width, int height)
        {
            return PreviewCore(width, height, null);
        }

        // Deterministic animation frames share the exact live painter for pixel and continuity tests.
        public static Bitmap PreviewFrame(int width, int height, double hue, double phase)
        {
            var animation = new GlowAnimation(new System.Drawing.Size(width, height), hue);
            animation.Update(phase);
            return PreviewCore(width, height, animation);
        }

        // Composite either the reference glow or a deterministic moving frame on the same neutral desktop.
        private static Bitmap PreviewCore(int width, int height, GlowAnimation animation)
        {
            var image = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(image))
            {
                g.Clear(Color.FromArgb(37, 40, 47));
                foreach (int kind in new int[] { 0, 1, 2, 3, 4 })
                {
                    Rectangle rect = kind == 0 ? new Rectangle(0, 0, width, GlowExtent) : kind == 1 ? new Rectangle(0, height - GlowExtent, width, GlowExtent)
                        : kind == 2 ? new Rectangle(0, GlowExtent, GlowExtent, height - GlowExtent * 2) : kind == 3 ? new Rectangle(width - GlowExtent, GlowExtent, GlowExtent, height - GlowExtent * 2)
                        : new Rectangle((width - Math.Min(BannerWidth, width - 32)) / 2, 20, Math.Min(BannerWidth, width - 32), 64);
                    using (var bitmap = Paint(rect.Size, kind))
                    {
                        if (kind != 4 && animation != null)
                        {
                            var glow = new GlowPixels(rect.Size, kind, animation.Size);
                            glow.Render(animation.Colors);
                            var data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
                            try
                            {
                                for (int y = 0; y < bitmap.Height; y++) { Marshal.Copy(glow.Pixels, y * bitmap.Width * 4, IntPtr.Add(data.Scan0, y * data.Stride), bitmap.Width * 4); }
                            }
                            finally { bitmap.UnlockBits(data); }
                        }
                        g.DrawImageUnscaled(bitmap, rect.Location);
                    }
                }
            }
            return image;
        }

        // Animate a single circular color field around each physical monitor; all four strips share its phase.
        private sealed class GlowAnimation
        {
            internal readonly System.Drawing.Size Size;
            internal readonly Color[] Colors;
            private readonly double hue;

            // Size is one physical monitor; hue is the task's shared starting color on the unit color wheel.
            internal GlowAnimation(System.Drawing.Size size, double hue)
            {
                Size = size;
                this.hue = hue;
                Colors = new Color[Math.Max(1, 2 * (size.Width - 1 + size.Height - 1))];
                Update(0);
            }

            // Build colors along the perimeter, rather than recomputing trigonometry for every glow pixel.
            internal void Update(double phase)
            {
                for (int index = 0; index < Colors.Length; index++)
                {
                    double angle = 2 * Math.PI * (index / (double)Colors.Length - phase);
                    double brightness = 0.55 + 0.45 * Math.Pow((1 + Math.Cos(angle)) / 2, 6);
                    double value = hue + 0.18 * Math.Sin(angle);
                    value = (value - Math.Floor(value)) * 6;
                    int sector = (int)value;
                    int rising = (int)Math.Round(90 + 165 * (value - sector));
                    int falling = 345 - rising;
                    int r = sector == 0 || sector == 5 ? 255 : sector == 1 ? falling : sector == 4 ? rising : 90;
                    int g = sector == 1 || sector == 2 ? 255 : sector == 0 ? rising : sector == 3 ? falling : 90;
                    int b = sector == 3 || sector == 4 ? 255 : sector == 2 ? rising : sector == 5 ? falling : 90;
                    Colors[index] = Color.FromArgb((int)Math.Round(255 * brightness), r, g, b);
                }
            }
        }

        // Cache the Gaussian mask and perimeter coordinates once; a frame only mixes premultiplied color bytes.
        private sealed class GlowPixels
        {
            internal readonly byte[] Pixels;
            private readonly byte[] mask;
            private readonly int[] positions;

            // Cache an edge strip of size for side kind, using screen dimensions for corner-continuous flow.
            internal GlowPixels(System.Drawing.Size size, int kind, System.Drawing.Size screen)
            {
                int count = size.Width * size.Height;
                Pixels = new byte[count * 4];
                mask = new byte[count];
                positions = new int[count];
                int perimeter = Math.Max(1, 2 * (screen.Width - 1 + screen.Height - 1));
                double[] falloff = new double[GlowExtent];
                for (int distance = 0; distance < falloff.Length; distance++) { falloff[distance] = 108.0 / 255 * Math.Exp(-distance * distance / (2.0 * 7.5 * 7.5)); }
                for (int y = 0; y < size.Height; y++)
                {
                    for (int x = 0; x < size.Width; x++)
                    {
                        int index = y * size.Width + x;
                        int distance = kind == 0 ? y : kind == 1 ? size.Height - 1 - y : kind == 2 ? x : size.Width - 1 - x;
                        double opacity = distance < falloff.Length ? falloff[distance] : 0;
                        if (kind < 2)
                        {
                            int side = Math.Min(x, size.Width - 1 - x);
                            double perpendicular = side < falloff.Length ? falloff[side] : 0;
                            opacity = 1 - (1 - opacity) * (1 - perpendicular);
                        }
                        mask[index] = (byte)Math.Round(255 * opacity);
                        int px = kind == 3 ? screen.Width - GlowExtent + x : x;
                        int py = kind == 1 ? screen.Height - GlowExtent + y : kind < 2 ? y : GlowExtent + y;
                        int right = screen.Width - 1 - px, bottom = screen.Height - 1 - py;
                        int position = py <= px && py <= right && py <= bottom ? px
                            : right <= bottom && right <= px ? screen.Width - 1 + py
                            : bottom <= px ? screen.Width - 1 + screen.Height - 1 + screen.Width - 1 - px
                            : perimeter - py;
                        positions[index] = ((position % perimeter) + perimeter) % perimeter;
                    }
                }
            }

            // Mix the current perimeter colors through the cached alpha mask into the retained pixel buffer.
            internal void Render(Color[] colors)
            {
                for (int index = 0; index < mask.Length; index++)
                {
                    Color color = colors[positions[index]];
                    byte alpha = (byte)(mask[index] * color.A / 255);
                    int offset = index * 4;
                    Pixels[offset] = (byte)(color.B * alpha / 255);
                    Pixels[offset + 1] = (byte)(color.G * alpha / 255);
                    Pixels[offset + 2] = (byte)(color.R * alpha / 255);
                    Pixels[offset + 3] = alpha;
                }
            }
        }

        // Blend perpendicular Gaussian glows at corners, keeping every strip join continuous.
        private static void PaintGlow(Bitmap bitmap, int kind)
        {
            int width = bitmap.Width, height = bitmap.Height;
            byte[] pixels = new byte[width * height * 4];
            for (int y = 0; y < height; y++)
            {
                for (int x = 0; x < width; x++)
                {
                    int distance = kind == 0 ? y : kind == 1 ? height - 1 - y : kind == 2 ? x : width - 1 - x;
                    double opacity = 108.0 / 255 * Math.Exp(-distance * distance / (2.0 * 7.5 * 7.5));
                    if (kind < 2)
                    {
                        int sideDistance = Math.Min(x, width - 1 - x);
                        double sideOpacity = 108.0 / 255 * Math.Exp(-sideDistance * sideDistance / (2.0 * 7.5 * 7.5));
                        opacity = 1 - (1 - opacity) * (1 - sideOpacity);
                    }
                    byte alpha = (byte)Math.Round(255 * opacity);
                    int offset = (y * width + x) * 4;
                    pixels[offset] = alpha;
                    pixels[offset + 1] = (byte)(139 * alpha / 255);
                    pixels[offset + 2] = (byte)(74 * alpha / 255);
                    pixels[offset + 3] = alpha;
                }
            }
            var data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
            try
            {
                for (int y = 0; y < height; y++) { Marshal.Copy(pixels, y * width * 4, IntPtr.Add(data.Scan0, y * data.Stride), width * 4); }
            }
            finally { bitmap.UnlockBits(data); }
        }

        // Keep the visible stop control and its mouse hit region aligned.
        private static Rectangle StopBounds(int width)
        {
            return new Rectangle(width - 100, 14, 86, 36);
        }

        // Create a rounded shape using one radius for all four corners.
        private static GraphicsPath Rounded(Rectangle bounds, int radius)
        {
            var path = new GraphicsPath();
            int diameter = radius * 2;
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }

        // Paint a static status banner independently of the animated edge glow.
        private static Bitmap Paint(System.Drawing.Size size, int kind)
        {
            var bitmap = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppPArgb);
            if (kind != 4) { PaintGlow(bitmap, kind); return bitmap; }
            using (var g = Graphics.FromImage(bitmap))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                var stopBounds = StopBounds(size.Width);
                var keyBounds = new Rectangle(stopBounds.Left + 8, 21, 30, 22);
                bool showDot = size.Width >= 260;
                int textLeft = showDot ? 32 : 13;
                int textWidth = stopBounds.Left - textLeft - 8;

                var panelBounds = new Rectangle(4, 2, size.Width - 9, size.Height - 9);

                using (var panel = Rounded(panelBounds, 17))
                using (var panelFill = new SolidBrush(Color.FromArgb(250, 20, 23, 30)))
                using (var button = Rounded(stopBounds, 12))
                using (var buttonFill = new SolidBrush(Color.FromArgb(42, 48, 61)))
                using (var keycap = Rounded(keyBounds, 6))
                using (var keyFill = new SolidBrush(Color.FromArgb(61, 70, 89)))
                using (var accent = new SolidBrush(Color.FromArgb(125, 173, 255)))
                using (var title = new Font("Microsoft YaHei UI", 14, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var notice = new Font("Microsoft YaHei UI", 11, FontStyle.Regular, GraphicsUnit.Pixel))
                using (var key = new Font("Segoe UI", 11, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var stop = new Font("Microsoft YaHei UI", 12, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var foreground = new SolidBrush(Color.FromArgb(246, 248, 252)))
                using (var secondary = new SolidBrush(Color.FromArgb(178, 189, 207)))
                using (var keyText = new SolidBrush(Color.FromArgb(216, 230, 255)))
                using (var centered = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                using (var format = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
                {
                    for (int spread = 3; spread >= 0; spread--)
                    {
                        var shadowBounds = Rectangle.Inflate(panelBounds, spread, spread);
                        shadowBounds.Offset(0, 3);
                        using (var shadow = Rounded(shadowBounds, 17 + spread))
                        using (var shade = new SolidBrush(Color.FromArgb(8 + (3 - spread) * 6, 0, 0, 0)))
                        {
                            g.FillPath(shade, shadow);
                        }
                    }
                    g.FillPath(panelFill, panel);
                    if (showDot) { g.FillEllipse(accent, 16, 18, 7, 7); }
                    g.FillPath(buttonFill, button);
                    g.FillPath(keyFill, keycap);
                    g.DrawString(Title, title, foreground, new RectangleF(textLeft, 12, textWidth, 20), format);
                    g.DrawString(Notice, notice, secondary, new RectangleF(textLeft, 34, textWidth, 18), format);
                    g.DrawString("Esc", key, keyText, keyBounds, centered);
                    g.DrawString("停止", stop, foreground, new RectangleF(stopBounds.Left + 42, 14, 36, 36), centered);
                }
            }
            return bitmap;
        }

        private sealed class Layer : Form
        {
            private readonly Bitmap image;
            private readonly bool banner;
            private readonly Action requestStop;
            private GlowAnimation animation;
            private GlowPixels glow;
            private IntPtr memory, surface, pixels, previousSurface;
            internal bool Excluded;

            // Only the stop area accepts pointer input; neither the banner nor the edges take focus.
            internal Layer(Rectangle bounds, int kind, Action requestStop)
            {
                FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; AutoScaleMode = AutoScaleMode.None;
                Bounds = bounds; TopMost = true; ShowInTaskbar = false;
                banner = kind == 4;
                this.requestStop = requestStop;
                Cursor = banner ? Cursors.Hand : Cursors.Default;
                image = ComputerUseIndicator.Paint(bounds.Size, kind);
            }

            // Associate this edge kind with its monitor's shared animation before the window is first shown.
            internal void ConfigureGlow(int kind, GlowAnimation animation)
            {
                this.animation = animation;
                glow = new GlowPixels(image.Size, kind, animation.Size);
            }
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override CreateParams CreateParams
            {
                get { var value = base.CreateParams; value.ExStyle |= 0x08080080 | (banner ? 0 : 0x20); return value; }
            }
            // Use one hit region for the Esc keycap, stop text and the space around them.
            private bool IsStopPoint(System.Drawing.Point point)
            {
                return banner && StopBounds(ClientSize.Width).Contains(point);
            }
            // Pass other points through and keep mouse activation from changing the controlled application's focus.
            protected override void WndProc(ref Message message)
            {
                if (message.Msg == 0x84)
                {
                    long position = message.LParam.ToInt64();
                    var point = PointToClient(new System.Drawing.Point((short)(position & 0xffff), (short)((position >> 16) & 0xffff)));
                    message.Result = new IntPtr(IsStopPoint(point) ? 1 : -1);
                    return;
                }
                if (message.Msg == 0x21) { message.Result = new IntPtr(3); return; }
                base.WndProc(ref message);
            }
            // A left click on stop uses the same cancellation path as physical Escape.
            protected override void OnMouseUp(MouseEventArgs args)
            {
                base.OnMouseUp(args);
                if (args.Button == MouseButtons.Left && IsStopPoint(args.Location) && requestStop != null) { requestStop(); }
            }
            // Only the companion's own windows are excluded, never the target application's content.
            protected override void OnHandleCreated(EventArgs args)
            {
                base.OnHandleCreated(args);
                Excluded = SetWindowDisplayAffinity(Handle, 0x11);
            }
            // Reuse a top-down DIB surface instead of allocating a native bitmap for every animation frame.
            private void PrepareSurface(IntPtr dc)
            {
                if (surface != IntPtr.Zero) { return; }
                if (dc == IntPtr.Zero) { throw new InvalidOperationException("无法访问电脑操作提示画面。"); }
                memory = CreateCompatibleDC(dc);
                var info = new BitmapInfo { HeaderSize = 40, Width = image.Width, Height = -image.Height, Planes = 1, BitCount = 32 };
                surface = CreateDIBSection(dc, ref info, 0, out pixels, IntPtr.Zero, 0);
                if (memory == IntPtr.Zero || surface == IntPtr.Zero || pixels == IntPtr.Zero) { throw new InvalidOperationException("无法创建电脑操作提示画面。"); }
                previousSurface = SelectObject(memory, surface);
                if (previousSurface == IntPtr.Zero || previousSurface == new IntPtr(-1)) { throw new InvalidOperationException("无法初始化电脑操作提示画布。"); }
                var data = image.LockBits(new Rectangle(0, 0, image.Width, image.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
                try
                {
                    byte[] row = new byte[image.Width * 4];
                    for (int y = 0; y < image.Height; y++)
                    {
                        Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                        Marshal.Copy(row, 0, IntPtr.Add(pixels, y * row.Length), row.Length);
                    }
                }
                finally { image.UnlockBits(data); }
            }

            // The shell may raise its topmost taskbar after ours; renew Z-order without activation on every frame.
            internal void Update(byte alpha)
            {
                IntPtr dc = GetDC(IntPtr.Zero);
                try
                {
                    PrepareSurface(dc);
                    if (glow != null)
                    {
                        glow.Render(animation.Colors);
                        Marshal.Copy(glow.Pixels, 0, pixels, glow.Pixels.Length);
                    }
                    var position = new Point(Left, Top); var origin = new Point(0, 0); var size = new Size(Width, Height);
                    var blend = new Blend { Alpha = banner ? (byte)248 : alpha, Format = 1 };
                    if (!UpdateLayeredWindow(Handle, dc, ref position, ref size, memory, ref origin, 0, ref blend, 2))
                    {
                        throw new InvalidOperationException("无法显示电脑操作提示。");
                    }
                    if (!SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0213))
                    {
                        throw new InvalidOperationException("无法保持电脑操作提示位于任务栏上方。");
                    }
                }
                finally
                {
                    if (dc != IntPtr.Zero) { ReleaseDC(IntPtr.Zero, dc); }
                }
            }
            // Release the retained bitmap when the action UI closes.
            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    if (memory != IntPtr.Zero && previousSurface != IntPtr.Zero && previousSurface != new IntPtr(-1)) { SelectObject(memory, previousSurface); }
                    previousSurface = IntPtr.Zero;
                    if (surface != IntPtr.Zero) { DeleteObject(surface); surface = IntPtr.Zero; }
                    if (memory != IntPtr.Zero) { DeleteDC(memory); memory = IntPtr.Zero; }
                    pixels = IntPtr.Zero;
                    image.Dispose();
                }
                base.Dispose(disposing);
            }
        }
    }
}
'@
