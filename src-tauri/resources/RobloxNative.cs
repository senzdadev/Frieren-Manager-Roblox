// RobloxNative.exe -- precompiled native helper for Frieren Manager.
//
// Resident helper spawned in daemon mode (`RobloxNative.exe daemon`) that holds
// Roblox's singleton mutexes, closes stray singleton handles, locks the shared
// RobloxCookies.dat file, controls CoreAudio per-session Roblox volume, watches
// RobloxPlayerBeta PIDs, runs quiet offscreen Anti-AFK taps, handles free-resize
// window tiling/hiding/focusing, and captures PrintWindow JPEG previews and
// cropped PNG screenshots. Exits automatically on stdin EOF.
//
// Line protocol (UTF-8, '|' separated, '\n' line endings):
//   in   <id>|<cmd>[|arg...]
//   out  R|<id>|OK|<payload>
//        R|<id>|ERR|<message>
//        E|<event>|<payload>
//
// Build (Windows built-in .NET Framework 4 C# compiler):
//   csc /nologo /optimize+ /platform:x64 /target:exe /r:System.Drawing.dll /out:RobloxNative.exe RobloxNative.cs

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

[assembly: AssemblyTitle("Frieren Manager Native Helper")]
[assembly: AssemblyDescription("Multi-instance, window, anti-AFK, and audio helper for Frieren Manager")]
[assembly: AssemblyCompany("Frieren Manager")]
[assembly: AssemblyProduct("Frieren Manager")]
[assembly: AssemblyCopyright("Copyright (c) 2026 Frieren Manager")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal static class RobloxNative
{
    private static int Main(string[] args)
    {
        AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
        {
            Protocol.Warn("RobloxNative unhandled: " + e.ExceptionObject);
        };

        string cmd = args.Length > 0 ? args[0].ToLowerInvariant() : "";
        if (cmd != "daemon")
        {
            Console.Error.WriteLine("Usage: RobloxNative.exe daemon");
            return 2;
        }

        try
        {
            return Daemon.Run();
        }
        catch (Exception ex)
        {
            Protocol.Warn("RobloxNative fatal: " + ex);
            return 1;
        }
    }
}

// ── Protocol: thread-safe stdout writer and invariant argument parsing ──────
internal static class Protocol
{
    static readonly object _outLock = new object();
    static StreamWriter _out;

    public static void Open()
    {
        lock (_outLock)
        {
            _out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 1 << 16);
            _out.AutoFlush = false;
        }
    }

    public static void Reply(string id, string payload) { WriteLine("R|", id, "|OK|", payload); }
    public static void Fail(string id, string message)  { WriteLine("R|", id, "|ERR|", Sanitize(message)); }
    public static void Emit(string name, string payload) { WriteLine("E|", name, "|", payload); }

    public static void Warn(string message)
    {
        try { Console.Error.WriteLine(message); } catch { }
    }

    static void WriteLine(string a, string b, string c, string d)
    {
        lock (_outLock)
        {
            if (_out == null) return;
            try
            {
                _out.Write(a);
                _out.Write(b);
                _out.Write(c);
                _out.Write(d ?? "");
                _out.Write('\n');
                _out.Flush();
            }
            catch { }
        }
    }

    static string Sanitize(string s)
    {
        if (s == null) return "";
        return s.Replace("\r", " ").Replace("\n", " ").Replace("|", "/");
    }

    public static string Arg(string[] parts, int index)
    {
        return index < parts.Length ? parts[index] : null;
    }

    public static bool TryParseInt(string s, out int value)
    {
        value = 0;
        if (s == null) return false;
        return int.TryParse(s.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out value);
    }

    public static bool TryParseDouble(string s, out double value)
    {
        value = 0;
        if (s == null) return false;
        return double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out value)
            && !double.IsNaN(value) && !double.IsInfinity(value);
    }
}

// ── Daemon: resident single-instance helper process ─────────────────────────
internal static class Daemon
{
    // Unique to Frieren Manager so it never collides with other managers.
    const string SingletonName = "FrierenManager_NativeHelper_v1";
    static Mutex _singleInstance;

    static readonly Worker _pidWatcher = new Worker("PidWatch", 2000);
    static readonly Worker _antiAfk = new Worker("AntiAfk", 3000);
    static readonly Worker _layoutKeep = new Worker("LayoutKeep", 2000);

    public static int Run()
    {
        Protocol.Open();

        bool createdNew;
        _singleInstance = new Mutex(true, SingletonName, out createdNew);
        if (!createdNew)
        {
            Protocol.Emit("DUPLICATE", "another Frieren Manager helper is already running");
            return 3;
        }

        WindowFocus.EnableDpiAwareness();
        MutexHolder.Start();
        Protocol.Emit("READY", MutexHolder.Held ? "1" : "0");

        try
        {
            using (var stdin = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
            {
                string line;
                while ((line = stdin.ReadLine()) != null)
                {
                    string request = line.Trim();
                    if (request.Length == 0) continue;
                    if (request == "0|shutdown") break;
                    ThreadPool.QueueUserWorkItem(Dispatch, request);
                }
            }
        }
        finally
        {
            // Restore hidden windows & release cookie lock FIRST before joining workers (up to 7s),
            // so Rust's shutdown timeout never strands hidden windows invisibly.
            HiddenWindows.ShowAll();
            SignInLock.Apply(false);
            StopWorkers();
        }
        return 0;
    }

    static void StopWorkers()
    {
        _pidWatcher.Stop();
        _antiAfk.Stop();
        _layoutKeep.Stop();
    }

    static void Dispatch(object state)
    {
        string line = (string)state;
        string[] p = line.Split('|');
        string id = p[0];
        string cmd = p.Length > 1 ? p[1].Trim().ToLowerInvariant() : "";
        try
        {
            switch (cmd)
            {
                case "ping":         Protocol.Reply(id, "pong"); break;
                case "pids":         Protocol.Reply(id, RobloxProcesses.PidList()); break;
                case "closehandles": HandleCloseHandles(id, p); break;
                case "mutex":        HandleMutex(id, p); break;
                case "volume":       HandleVolume(id, p); break;
                case "watch":        HandleWatch(id, p); break;
                case "antiafk":      HandleAntiAfk(id, p); break;
                case "capture":      HandleCapture(id, p); break;
                case "preview":      HandlePreview(id, p); break;
                case "tile":         HandleTile(id, p); break;
                case "monitors":     Protocol.Reply(id, WindowLayout.ListMonitors()); break;
                case "winmode":      HandleWinMode(id, p); break;
                case "fgpid":        HandleFgPid(id); break;
                case "health":       HandleHealth(id, p); break;
                case "untile":
                    _layoutKeep.Stop();
                    Protocol.Reply(id, WindowLayout.Untile().ToString(CultureInfo.InvariantCulture));
                    break;
                case "signin":       Protocol.Reply(id, SignInLock.Apply(Protocol.Arg(p, 2) != "off") ? "1" : "0"); break;
                case "shutdown":
                    Protocol.Reply(id, "ok");
                    StopWorkers();
                    SignInLock.Apply(false);
                    HiddenWindows.ShowAll();
                    Environment.Exit(0);
                    break;
                default:
                    Protocol.Fail(id, "unknown command: " + cmd);
                    break;
            }
        }
        catch (Exception ex)
        {
            Protocol.Fail(id, ex.Message);
        }
    }

    static void HandleCloseHandles(string id, string[] p)
    {
        HashSet<int> exempt = null;
        string list = Protocol.Arg(p, 2);
        if (!string.IsNullOrWhiteSpace(list))
        {
            exempt = new HashSet<int>();
            foreach (string token in list.Split(','))
            {
                int pid;
                if (Protocol.TryParseInt(token, out pid) && pid > 0) exempt.Add(pid);
            }
        }
        Protocol.Reply(id, HandleCloser.CloseRobloxSingletonHandles(exempt).ToString(CultureInfo.InvariantCulture));
    }

    static void HandleMutex(string id, string[] p)
    {
        string mode = (Protocol.Arg(p, 2) ?? "on").Trim().ToLowerInvariant();
        bool held;
        if (mode == "off")         held = MutexHolder.Apply(false, false, 15000);
        else if (mode == "rehold") held = MutexHolder.Apply(true, true, 15000);
        else                       held = MutexHolder.Apply(true, false, 15000);
        Protocol.Reply(id, held ? "1" : "0");
    }

    static void HandleVolume(string id, string[] p)
    {
        int pct;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out pct))
        {
            double d;
            pct = Protocol.TryParseDouble(Protocol.Arg(p, 2), out d) ? (int)Math.Round(d) : 0;
        }
        if (pct < 0) pct = 0;
        if (pct > 100) pct = 100;

        int[] pids = RobloxProcesses.Snapshot();
        if (pids == null) throw new InvalidOperationException("could not enumerate Roblox processes");
        int changed = pids.Length == 0 ? 0 : AudioVolume.Apply(pct / 100.0f, new HashSet<int>(pids));
        Protocol.Reply(id, changed.ToString(CultureInfo.InvariantCulture));
    }

    static void HandleWatch(string id, string[] p)
    {
        int ms;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out ms)) ms = 0;
        if (ms <= 0)
        {
            _pidWatcher.Stop();
        }
        else
        {
            int interval = ms < 250 ? 250 : ms;
            _pidWatcher.Start(delegate(WaitHandle stop) { RunPidWatch(stop, interval); });
        }
        Protocol.Reply(id, "ok");
    }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    const int SYNCHRONIZE = 0x00100000;
    const int MaxWatchedProcesses = 63;

    static void RunPidWatch(WaitHandle stop, int rescanMs)
    {
        var pids = new List<int>();
        var text = new StringBuilder(64);
        var waits = new Dictionary<int, ProcessWaitHandle>();
        var exited = new HashSet<int>();
        string last = null;
        try
        {
            while (true)
            {
                if (RobloxProcesses.Find(pids))
                {
                    exited.IntersectWith(pids);
                    pids.RemoveAll(exited.Contains);
                    pids.Sort();
                    string now = RobloxProcesses.Join(pids, text);
                    if (now != last) { Protocol.Emit("PIDS", now); last = now; }

                    var gone = new List<int>();
                    foreach (int known in waits.Keys) if (!pids.Contains(known)) gone.Add(known);
                    foreach (int g in gone) { waits[g].Dispose(); waits.Remove(g); }
                    foreach (int pid in pids)
                    {
                        if (waits.Count >= MaxWatchedProcesses) break;
                        if (waits.ContainsKey(pid)) continue;
                        IntPtr h = OpenProcess(SYNCHRONIZE, false, pid);
                        if (h != IntPtr.Zero) waits[pid] = new ProcessWaitHandle(h);
                    }
                }

                var set = new WaitHandle[waits.Count + 1];
                var order = new int[waits.Count + 1];
                set[0] = stop;
                int k = 1;
                foreach (KeyValuePair<int, ProcessWaitHandle> w in waits) { set[k] = w.Value; order[k] = w.Key; k++; }
                int hit = WaitHandle.WaitAny(set, rescanMs);
                if (hit == 0) return;
                if (hit > 0 && hit < set.Length)
                {
                    int pid = order[hit];
                    exited.Add(pid);
                    waits[pid].Dispose();
                    waits.Remove(pid);
                }
            }
        }
        finally
        {
            foreach (ProcessWaitHandle w in waits.Values) w.Dispose();
        }
    }

    sealed class ProcessWaitHandle : WaitHandle
    {
        public ProcessWaitHandle(IntPtr handle)
        {
            SafeWaitHandle = new Microsoft.Win32.SafeHandles.SafeWaitHandle(handle, true);
        }
    }

    static void HandleWinMode(string id, string[] p)
    {
        int pid;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out pid) || pid <= 0)
        {
            Protocol.Fail(id, "Invalid PID");
            return;
        }
        string mode = (Protocol.Arg(p, 3) ?? "").Trim().ToLowerInvariant();
        if (mode == "hide")   { Protocol.Reply(id, HiddenWindows.Hide(pid) ? "1" : "0"); return; }
        if (mode == "show" || mode == "focus") { Protocol.Reply(id, HiddenWindows.Show(pid) ? "1" : "0"); return; }
        if (mode == "unhide") { Protocol.Reply(id, HiddenWindows.Unhide(pid) ? "1" : "0"); return; }

        IntPtr hwnd = WindowFocus.LargestWindowOf(pid);
        if (hwnd == IntPtr.Zero)
        {
            Protocol.Reply(id, "0");
            return;
        }
        if (mode == "min")
        {
            WindowFocus.ShowWindow(hwnd, 7); // SW_SHOWMINNOACTIVE
            Protocol.Reply(id, "1");
            return;
        }
        if (mode == "small")
        {
            int w, h;
            if (!Protocol.TryParseInt(Protocol.Arg(p, 4), out w)) w = 420;
            if (!Protocol.TryParseInt(Protocol.Arg(p, 5), out h)) h = 260;
            Protocol.Reply(id, WindowLayout.ShrinkOne(hwnd, w, h) ? "1" : "0");
            return;
        }
        Protocol.Fail(id, "unknown window mode: " + mode);
    }

    static void HandleAntiAfk(string id, string[] p)
    {
        int sec;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out sec)) sec = 0;
        int vk = AntiAfk.DefaultVirtualKey;
        int v;
        if (Protocol.TryParseInt(Protocol.Arg(p, 3), out v) && v > 0 && v < 256) vk = v;

        if (sec <= 0)
        {
            _antiAfk.Stop();
            Protocol.Reply(id, "off");
            return;
        }
        if (sec < 60) sec = 60;
        if (sec > 1080) sec = 1080;

        int deadline = sec;
        _antiAfk.Start(delegate(WaitHandle stop)
        {
            AntiAfk.RunLoop(deadline, (byte)vk, delegate(uint pid)
            {
                Protocol.Emit("AFK", pid.ToString(CultureInfo.InvariantCulture));
            }, delegate(uint pid)
            {
                Protocol.Emit("AFKFAIL", pid.ToString(CultureInfo.InvariantCulture));
            }, stop);
        });
        Protocol.Reply(id, sec.ToString(CultureInfo.InvariantCulture));
    }

    static void HandlePreview(string id, string[] p)
    {
        int pid, maxW, quality;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out pid) || pid <= 0)
        {
            Protocol.Fail(id, "Invalid PID");
            return;
        }
        if (!Protocol.TryParseInt(Protocol.Arg(p, 3), out maxW)) maxW = 240;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 4), out quality)) quality = 50;
        maxW = Math.Max(16, Math.Min(maxW, 640));
        quality = Math.Max(5, Math.Min(quality, 90));
        Protocol.Reply(id, WindowPreview.Jpeg(pid, maxW, quality));
    }

    static void HandleTile(string id, string[] p)
    {
        var pids = new List<int>();
        string list = Protocol.Arg(p, 2);
        if (!string.IsNullOrWhiteSpace(list))
        {
            foreach (string token in list.Split(','))
            {
                int pid;
                if (Protocol.TryParseInt(token, out pid) && pid > 0) pids.Add(pid);
            }
        }
        int w, h;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 3), out w)) w = 420;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 4), out h)) h = 260;
        int corner, gap, append;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 5), out corner)) corner = 0;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 6), out gap)) gap = 6;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 7), out append)) append = 0;
        string mode = (Protocol.Arg(p, 8) ?? "").Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(mode))
            mode = (w <= 0 || h <= 0) ? "auto" : "fixed";
        int monitor;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 9), out monitor)) monitor = -1;
        w = w <= 0 ? 0 : Math.Max(120, Math.Min(w, 7680));
        h = h <= 0 ? 0 : Math.Max(75, Math.Min(h, 4320));
        corner = Math.Max(0, Math.Min(corner, 3));
        gap = Math.Max(0, Math.Min(gap, 64));
        int placed = WindowLayout.Tile(pids, w, h, corner, gap, append == 1, mode, monitor);
        if (placed > 0) _layoutKeep.Start(WindowLayout.KeepLoop);
        Protocol.Reply(id, placed.ToString(CultureInfo.InvariantCulture));
    }

    static void HandleFgPid(string id)
    {
        uint pid = WindowFocus.ForegroundPid();
        Protocol.Reply(id, pid.ToString(CultureInfo.InvariantCulture));
    }

    static void HandleHealth(string id, string[] p)
    {
        string list = Protocol.Arg(p, 2);
        if (string.IsNullOrWhiteSpace(list))
        {
            Protocol.Reply(id, "");
            return;
        }
        var sb = new StringBuilder();
        foreach (string token in list.Split(','))
        {
            int pid;
            if (!Protocol.TryParseInt(token, out pid) || pid <= 0) continue;
            bool hung = WindowFocus.IsProcessWindowHung(pid);
            if (sb.Length > 0) sb.Append(',');
            sb.Append(pid.ToString(CultureInfo.InvariantCulture));
            sb.Append(hung ? ":hung" : ":ok");
        }
        Protocol.Reply(id, sb.ToString());
    }

    static void HandleCapture(string id, string[] p)
    {
        int pid;
        if (!Protocol.TryParseInt(Protocol.Arg(p, 2), out pid) || pid <= 0)
        {
            Protocol.Fail(id, "Invalid PID");
            return;
        }
        double x = 0, y = 0, w = 1, h = 1;
        bool crop = p.Length >= 7
            && Protocol.TryParseDouble(p[3], out x) && Protocol.TryParseDouble(p[4], out y)
            && Protocol.TryParseDouble(p[5], out w) && Protocol.TryParseDouble(p[6], out h);
        if (!crop) { x = 0; y = 0; w = 1; h = 1; }
        Protocol.Reply(id, WindowCapture.CaptureBase64(pid, crop, x, y, w, h));
    }
}

// ── Worker: restartable background thread with stop signal ──────────────────
internal sealed class Worker
{
    readonly string _name;
    readonly int _joinTimeoutMs;
    readonly object _lock = new object();
    Thread _thread;
    ManualResetEvent _stop;

    public Worker(string name, int joinTimeoutMs)
    {
        _name = name;
        _joinTimeoutMs = joinTimeoutMs;
    }

    public void Start(Action<WaitHandle> body)
    {
        lock (_lock)
        {
            StopLocked();
            var stop = new ManualResetEvent(false);
            string name = _name;
            var thread = new Thread(delegate()
            {
                try { body(stop); }
                catch (Exception ex) { Protocol.Warn(name + ": " + ex); }
            });
            thread.IsBackground = true;
            thread.Name = name;
            thread.Start();
            _thread = thread;
            _stop = stop;
        }
    }

    public void Stop()
    {
        lock (_lock) { StopLocked(); }
    }

    void StopLocked()
    {
        if (_thread == null) return;
        _stop.Set();
        if (_thread.Join(_joinTimeoutMs))
            _stop.Dispose();
        else
            Protocol.Warn(_name + ": worker did not stop within " + _joinTimeoutMs + "ms");
        _thread = null;
        _stop = null;
    }
}

// ── Reusable native buffer for NtQuerySystemInformation ─────────────────────
internal sealed class SystemInfoBuffer
{
    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int infoClass, IntPtr buffer, int length, out int returnLength);

    const int STATUS_INFO_LENGTH_MISMATCH = unchecked((int)0xC0000004);
    const int STATUS_BUFFER_TOO_SMALL = unchecked((int)0xC0000023);
    const int MaxSize = 512 << 20;

    readonly int _infoClass;
    IntPtr _pointer;
    int _size;

    public SystemInfoBuffer(int infoClass, int initialSize)
    {
        _infoClass = infoClass;
        _size = initialSize;
    }

    public IntPtr Pointer { get { return _pointer; } }
    public int Size { get { return _size; } }

    public bool Query()
    {
        if (_pointer == IntPtr.Zero) Allocate(_size);
        for (int attempt = 0; attempt < 8; attempt++)
        {
            int needed;
            int status = NtQuerySystemInformation(_infoClass, _pointer, _size, out needed);
            if (status == 0) return true;
            if (status != STATUS_INFO_LENGTH_MISMATCH && status != STATUS_BUFFER_TOO_SMALL) return false;
            long next = needed > _size ? (long)needed + needed / 4 : (long)_size * 2;
            if (next > MaxSize) return false;
            Allocate((int)next);
        }
        return false;
    }

    public void Trim()
    {
        if (_pointer == IntPtr.Zero) return;
        Marshal.FreeHGlobal(_pointer);
        _pointer = IntPtr.Zero;
    }

    void Allocate(int size)
    {
        if (_pointer != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(_pointer);
            _pointer = IntPtr.Zero;
        }
        _pointer = Marshal.AllocHGlobal(size);
        _size = size;
    }
}

// ── Fast Roblox process enumeration via SYSTEM_PROCESS_INFORMATION ──────────
// Requires /platform:x64 for raw kernel struct offsets; automatically falls
// back to Process.GetProcessesByName if not x64 or if layout looks unexpected.
internal static class RobloxProcesses
{
    const int SystemProcessInformation = 5;
    const string ImageName = "robloxplayerbeta.exe";

    const int ImageNameLengthOffsetX64 = 0x38;
    const int ImageNameBufferOffsetX64 = 0x40;
    const int ProcessIdOffsetX64 = 0x50;
    const int MinEntrySizeX64 = 0x58;

    static readonly object _lock = new object();
    static readonly SystemInfoBuffer _buffer = new SystemInfoBuffer(SystemProcessInformation, 512 * 1024);

    public static bool Find(List<int> into)
    {
        into.Clear();
        if (IntPtr.Size != 8) return FindFallback(into);
        lock (_lock)
        {
            if (!_buffer.Query()) return FindFallback(into);
            long start = _buffer.Pointer.ToInt64();
            long size = _buffer.Size;
            long offset = 0;
            int entriesSeen = 0;
            while (offset + MinEntrySizeX64 <= size)
            {
                IntPtr entry = new IntPtr(start + offset);
                if (ImageNameMatches(entry))
                {
                    int pid = (int)Marshal.ReadIntPtr(entry, ProcessIdOffsetX64).ToInt64();
                    if (pid > 0) into.Add(pid);
                }
                entriesSeen++;
                int next = Marshal.ReadInt32(entry);
                if (next == 0) break;
                if (next < MinEntrySizeX64 || offset + next > size)
                    return FindFallback(into);
                offset += next;
            }
            if (entriesSeen == 0) return FindFallback(into);
        }
        return true;
    }

    static bool FindFallback(List<int> into)
    {
        into.Clear();
        try
        {
            Process[] procs = Process.GetProcessesByName("RobloxPlayerBeta");
            for (int i = 0; i < procs.Length; i++)
            {
                try { into.Add(procs[i].Id); }
                finally { procs[i].Dispose(); }
            }
            return true;
        }
        catch { return false; }
    }

    public static int[] Snapshot()
    {
        var pids = new List<int>();
        return Find(pids) ? pids.ToArray() : null;
    }

    public static string PidList()
    {
        var pids = new List<int>();
        if (!Find(pids)) throw new InvalidOperationException("could not enumerate Roblox processes");
        return Join(pids, new StringBuilder(64));
    }

    public static string Join(List<int> pids, StringBuilder text)
    {
        text.Length = 0;
        for (int i = 0; i < pids.Count; i++)
        {
            if (i > 0) text.Append(',');
            text.Append(pids[i].ToString(CultureInfo.InvariantCulture));
        }
        return text.ToString();
    }

    static bool ImageNameMatches(IntPtr entry)
    {
        int bytes = (ushort)Marshal.ReadInt16(entry, ImageNameLengthOffsetX64);
        if (bytes != ImageName.Length * 2) return false;
        IntPtr chars = Marshal.ReadIntPtr(entry, ImageNameBufferOffsetX64);
        if (chars == IntPtr.Zero) return false;
        for (int i = 0; i < ImageName.Length; i++)
        {
            char c = (char)Marshal.ReadInt16(chars, i * 2);
            if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
            if (c != ImageName[i]) return false;
        }
        return true;
    }
}

// ── Dedicated-thread Roblox singleton mutex ownership ───────────────────────
internal static class MutexHolder
{
    const string SingletonMutexName = "ROBLOX_singletonMutex";
    const string SingletonEventName = "ROBLOX_singletonEvent";

    static Mutex _singleton, _event;
    static readonly ManualResetEvent _ready = new ManualResetEvent(false);
    static readonly object _applyLock = new object();
    static readonly object _sync = new object();

    static bool _wantHeld = true;
    static bool _reholdRequested;
    static long _requested, _applied;
    static volatile bool _held;

    public static bool Held { get { return _held; } }

    public static void Start()
    {
        var t = new Thread(Loop);
        t.IsBackground = true;
        t.Name = "MutexHolder";
        t.Start();
        _ready.WaitOne(8000);
    }

    public static bool Apply(bool hold, bool rehold, int timeoutMs)
    {
        lock (_applyLock)
        {
            lock (_sync)
            {
                _wantHeld = hold;
                if (rehold) _reholdRequested = true;
                long ticket = ++_requested;
                Monitor.PulseAll(_sync);

                int deadline = Environment.TickCount + timeoutMs;
                while (_applied < ticket)
                {
                    int remaining = deadline - Environment.TickCount;
                    if (remaining <= 0) break;
                    Monitor.Wait(_sync, remaining);
                }
            }
            return _held;
        }
    }

    static void Loop()
    {
        Acquire();
        _ready.Set();
        SlowPart();

        while (true)
        {
            long target;
            bool hold, rehold;
            lock (_sync)
            {
                while (_applied == _requested) Monitor.Wait(_sync);
                target = _requested;
                hold = _wantHeld;
                rehold = _reholdRequested;
                _reholdRequested = false;
            }

            try
            {
                if (!hold) Release();
                else if (!_held || rehold)
                {
                    Release();
                    Acquire();
                    SlowPart();
                }
            }
            catch (Exception ex) { Protocol.Warn("MutexHolder: " + ex.Message); }

            lock (_sync)
            {
                _applied = target;
                Monitor.PulseAll(_sync);
            }
        }
    }

    static void Acquire()
    {
        _singleton = TryHold(SingletonMutexName, "HoldMutex");
        if (_singleton == null)
        {
            try { HandleCloser.CloseRobloxSingletonHandles(null, true); }
            catch (Exception ex) { Protocol.Warn("CloseHandles(contested): " + ex.Message); }
            _singleton = TryHold(SingletonMutexName, "HoldMutex");
        }
        _held = _singleton != null;
    }

    static void SlowPart()
    {
        try { HandleCloser.CloseRobloxSingletonHandles(null); }
        catch (Exception ex) { Protocol.Warn("CloseHandles(hold): " + ex.Message); }
        _event = TryHold(SingletonEventName, "HoldEventMutex");
    }

    static Mutex TryHold(string name, string what)
    {
        Mutex m = null;
        try
        {
            bool created;
            m = new Mutex(true, name, out created);
            bool owned = created;
            if (!created)
            {
                try { owned = m.WaitOne(0); }
                catch (AbandonedMutexException) { owned = true; }
            }
            if (owned) return m;
            m.Dispose();
            return null;
        }
        catch (Exception ex)
        {
            if (m != null) { try { m.Dispose(); } catch { } }
            Protocol.Warn(what + ": " + ex.Message);
            return null;
        }
    }

    static void Release()
    {
        ReleaseOne(ref _event);
        ReleaseOne(ref _singleton);
        _held = false;
    }

    static void ReleaseOne(ref Mutex m)
    {
        if (m == null) return;
        try { m.ReleaseMutex(); } catch { }
        try { m.Dispose(); } catch { }
        m = null;
    }
}

// ── Exclusive read-lock on RobloxCookies.dat to prevent session cross-talk ──
internal static class SignInLock
{
    const int Attempts = 6;
    const int RetryMs = 150;

    static readonly object _gate = new object();
    static FileStream _file;

    public static bool Apply(bool hold)
    {
        lock (_gate)
        {
            if (!hold)
            {
                if (_file != null) { _file.Dispose(); _file = null; }
                return false;
            }
            if (_file != null) return true;
            string path = FilePath();
            if (path == null) return false;
            for (int attempt = 0; attempt < Attempts; attempt++)
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    _file = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Read, FileShare.None);
                    return true;
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                Thread.Sleep(RetryMs);
            }
            return false;
        }
    }

    static string FilePath()
    {
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrEmpty(local)) return null;
        return Path.Combine(local, "Roblox", "LocalStorage", "RobloxCookies.dat");
    }
}

// ── System handle scanner that closes ROBLOX_singletonEvent handles ─────────
internal static class HandleCloser
{
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr sourceHandle, IntPtr targetProcess, out IntPtr targetHandle, int access, bool inherit, int options);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtQueryObject(IntPtr handle, int infoClass, IntPtr buffer, int length, out int returnLength);

    const int SystemExtendedHandleInformation = 64;
    const int ObjectNameInformation = 1;
    const int ObjectTypeInformation = 2;
    const int PROCESS_DUP_HANDLE = 0x0040;
    const int DUPLICATE_CLOSE_SOURCE = 0x1;
    const int DUPLICATE_SAME_ACCESS = 0x2;
    const string EventName = "ROBLOX_singletonEvent";
    const string MutexName = "ROBLOX_singletonMutex";
    const int ScratchSize = 4096;

    static readonly int HeaderSize = IntPtr.Size * 2;
    static readonly int EntrySize = IntPtr.Size * 3 + 16;
    static readonly int PidOffset = IntPtr.Size;
    static readonly int HandleOffset = IntPtr.Size * 2;
    static readonly int TypeIndexOffset = IntPtr.Size * 3 + 6;

    static readonly object _lock = new object();
    static readonly SystemInfoBuffer _table = new SystemInfoBuffer(SystemExtendedHandleInformation, 4 << 20);
    static readonly Dictionary<int, bool> _typeMayCarryName = new Dictionary<int, bool>();
    static IntPtr _scratch;

    public static int CloseRobloxSingletonHandles(HashSet<int> exemptPids, bool includeMutex = false)
    {
        lock (_lock)
        {
            int[] pids = RobloxProcesses.Snapshot();
            if (pids == null) throw new InvalidOperationException("could not enumerate Roblox processes");

            var targets = new HashSet<int>();
            foreach (int pid in pids)
                if (exemptPids == null || !exemptPids.Contains(pid)) targets.Add(pid);
            if (targets.Count == 0) return 0;

            try
            {
                if (!_table.Query()) throw new InvalidOperationException("could not read the system handle table");
                if (_scratch == IntPtr.Zero) _scratch = Marshal.AllocHGlobal(ScratchSize);
                return Scan(targets, includeMutex);
            }
            finally
            {
                if (_table.Size > (32 << 20)) _table.Trim();
            }
        }
    }

    static int Scan(HashSet<int> targets, bool includeMutex)
    {
        int closed = 0;
        IntPtr self = GetCurrentProcess();
        var processes = new Dictionary<int, IntPtr>();
        try
        {
            long count = Marshal.ReadIntPtr(_table.Pointer).ToInt64();
            long capacity = (_table.Size - HeaderSize) / EntrySize;
            if (count > capacity) count = capacity;
            long entries = _table.Pointer.ToInt64() + HeaderSize;

            for (long i = 0; i < count; i++)
            {
                if (targets.Count == 0) break;
                IntPtr entry = new IntPtr(entries + i * EntrySize);

                int pid = (int)Marshal.ReadIntPtr(entry, PidOffset).ToInt64();
                if (!targets.Contains(pid)) continue;

                int typeIndex = (ushort)Marshal.ReadInt16(entry, TypeIndexOffset);
                bool mayCarryName;
                bool typeKnown = _typeMayCarryName.TryGetValue(typeIndex, out mayCarryName);
                if (typeKnown && !mayCarryName) continue;

                IntPtr process = OpenOnce(processes, pid);
                if (process == IntPtr.Zero) continue;

                IntPtr sourceHandle = Marshal.ReadIntPtr(entry, HandleOffset);
                IntPtr local;
                if (!DuplicateHandle(process, sourceHandle, self, out local, 0, false, DUPLICATE_SAME_ACCESS))
                    continue;
                try
                {
                    // Always verify the duplicated handle's real kernel type before ObjectNameInformation
                    // to prevent TOCTOU deadlocks on recycled synchronous Named Pipe handles.
                    string typeName = QueryUnicodeString(local, ObjectTypeInformation);
                    if (typeName == null) continue;
                    bool isValidType = typeName == "Event" || (includeMutex && typeName == "Mutant");
                    if (!typeKnown && TypeIndexOfLastQuery() == typeIndex)
                        _typeMayCarryName[typeIndex] = (typeName == "Event" || typeName == "Mutant");
                    if (!isValidType) continue;

                    string name = QueryUnicodeString(local, ObjectNameInformation);
                    if (name == null) continue;
                    bool isTarget = name.IndexOf(EventName, StringComparison.Ordinal) >= 0
                        || (includeMutex && name.IndexOf(MutexName, StringComparison.Ordinal) >= 0);
                    if (!isTarget) continue;

                    IntPtr ignored;
                    if (DuplicateHandle(process, sourceHandle, IntPtr.Zero, out ignored, 0, false, DUPLICATE_CLOSE_SOURCE))
                    {
                        closed++;
                        if (!includeMutex) targets.Remove(pid);
                    }
                }
                finally { CloseHandle(local); }
            }
        }
        finally
        {
            foreach (IntPtr h in processes.Values)
                if (h != IntPtr.Zero) CloseHandle(h);
        }
        return closed;
    }

    static IntPtr OpenOnce(Dictionary<int, IntPtr> processes, int pid)
    {
        IntPtr h;
        if (!processes.TryGetValue(pid, out h))
        {
            h = OpenProcess(PROCESS_DUP_HANDLE, false, pid);
            processes[pid] = h;
        }
        return h;
    }

    const int TypeIndexFieldOffset = 0x5A;
    static int TypeIndexOfLastQuery()
    {
        if (IntPtr.Size != 8) return -1;
        return Marshal.ReadByte(_scratch, TypeIndexFieldOffset);
    }

    static string QueryUnicodeString(IntPtr handle, int infoClass)
    {
        int returned;
        if (NtQueryObject(handle, infoClass, _scratch, ScratchSize, out returned) != 0) return null;
        int bytes = (ushort)Marshal.ReadInt16(_scratch);
        if (bytes == 0) return "";
        IntPtr chars = Marshal.ReadIntPtr(_scratch, IntPtr.Size);
        if (chars == IntPtr.Zero) return "";
        return Marshal.PtrToStringUni(chars, bytes / 2);
    }
}

// ── CoreAudio per-session Roblox volume control ─────────────────────────────
internal static class AudioVolume
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        int GetAudioSessionControl();
        int GetSimpleAudioVolume();
        int GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
    }

    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        int GetCount(out int count);
        int GetSession(int index, out IAudioSessionControl session);
    }

    [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl
    {
        int GetState(out int state);
        int GetDisplayName(out IntPtr name);
        int SetDisplayName(string value, ref Guid ctx);
        int GetIconPath(out IntPtr path);
        int SetIconPath(string value, ref Guid ctx);
        int GetGroupingParam(out Guid param);
        int SetGroupingParam(ref Guid over, ref Guid ctx);
        int RegisterAudioSessionNotification(IntPtr n);
        int UnregisterAudioSessionNotification(IntPtr n);
    }

    [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        int R1(); int R2(); int R3(); int R4(); int R5();
        int R6(); int R7(); int R8(); int R9();
        int GetSessionIdentifier(out IntPtr id);
        int GetSessionInstanceIdentifier(out IntPtr id);
        int GetProcessId(out int pid);
    }

    [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISimpleAudioVolume
    {
        int SetMasterVolume(float level, ref Guid eventContext);
        int GetMasterVolume(out float level);
        int SetMute(bool mute, ref Guid eventContext);
        int GetMute(out bool mute);
    }

    const int eRender = 0;
    const int eConsole = 0;
    const int CLSCTX_ALL = 0x17;
    static readonly Guid IID_IAudioSessionManager2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

    public static int Apply(float level, HashSet<int> pids)
    {
        object enumeratorObj = null;
        IMMDevice device = null;
        object managerObj = null;
        IAudioSessionEnumerator sessions = null;
        try
        {
            enumeratorObj = new MMDeviceEnumerator();
            var enumerator = (IMMDeviceEnumerator)enumeratorObj;
            if (enumerator.GetDefaultAudioEndpoint(eRender, eConsole, out device) != 0 || device == null)
                return 0;

            Guid iid = IID_IAudioSessionManager2;
            if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out managerObj) != 0 || managerObj == null)
                return 0;
            if (((IAudioSessionManager2)managerObj).GetSessionEnumerator(out sessions) != 0 || sessions == null)
                return 0;

            int count;
            if (sessions.GetCount(out count) != 0) return 0;

            Guid context = Guid.Empty;
            int changed = 0;
            for (int i = 0; i < count; i++)
            {
                IAudioSessionControl control = null;
                try
                {
                    if (sessions.GetSession(i, out control) != 0 || control == null) continue;
                    var control2 = control as IAudioSessionControl2;
                    if (control2 == null) continue;
                    int pid;
                    if (control2.GetProcessId(out pid) != 0 || !pids.Contains(pid)) continue;
                    var volume = control as ISimpleAudioVolume;
                    if (volume == null) continue;
                    if (volume.SetMasterVolume(level, ref context) == 0) changed++;
                }
                finally { ReleaseCom(control); }
            }
            return changed;
        }
        finally
        {
            ReleaseCom(sessions);
            ReleaseCom(managerObj);
            ReleaseCom(device);
            ReleaseCom(enumeratorObj);
        }
    }

    static void ReleaseCom(object o)
    {
        if (o == null || !Marshal.IsComObject(o)) return;
        try { Marshal.ReleaseComObject(o); } catch { }
    }
}

// ── Window focus, DPI awareness, and quiet offscreen restore ────────────────
internal static class WindowFocus
{
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    public const int SW_RESTORE = 9;
    public const int SW_MINIMIZE = 6;
    public const int SW_SHOWNOACTIVATE = 4;
    static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

    public static readonly object Gate = new object();

    public static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return;
        }
        catch (EntryPointNotFoundException) { }
        try { SetProcessDPIAware(); } catch { }
    }

    public static void ForceForeground(IntPtr hWnd)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == hWnd) return;
        uint thisThread = GetCurrentThreadId();
        uint ignoredPid;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out ignoredPid) : 0;
        uint targetThread = GetWindowThreadProcessId(hWnd, out ignoredPid);
        bool attached = fgThread != 0 && fgThread != thisThread && fgThread != targetThread
            && AttachThreadInput(thisThread, fgThread, true);
        try
        {
            SetForegroundWindow(hWnd);
            BringWindowToTop(hWnd);
        }
        finally
        {
            if (attached) AttachThreadInput(thisThread, fgThread, false);
        }
    }

    public static bool TryForeground(IntPtr hWnd)
    {
        for (int attempt = 0; attempt < 3; attempt++)
        {
            ForceForeground(hWnd);
            if (attempt > 0) SwitchToThisWindow(hWnd, true);
            Thread.Sleep(60 + attempt * 60);
            if (GetForegroundWindow() == hWnd) return true;
        }
        return false;
    }

    public static void RestoreForeground(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return;
        try
        {
            Thread.Sleep(40);
            ForceForeground(hWnd);
            Thread.Sleep(40);
            SetForegroundWindow(hWnd);
        }
        catch { }
    }

    public static void FindMainWindows(List<int> pids, Dictionary<uint, IntPtr> into)
    {
        into.Clear();
        if (pids.Count == 0) return;
        var wanted = new HashSet<uint>();
        foreach (int pid in pids) wanted.Add((uint)pid);
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;
            if (GetWindowTextLength(hWnd) == 0) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (wanted.Contains(pid) && !into.ContainsKey(pid)) into[pid] = hWnd;
            return true;
        }, IntPtr.Zero);
    }

    [StructLayout(LayoutKind.Sequential)] internal struct WinRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out WinRect rect);

    [StructLayout(LayoutKind.Sequential)] internal struct WinPoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    internal struct WinPlacement
    {
        public int Length, Flags, ShowCmd;
        public WinPoint MinPos, MaxPos;
        public WinRect Normal;
    }
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr hWnd, ref WinPlacement placement);
    [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr hWnd, ref WinPlacement placement);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hWnd, int attribute, ref int value, int size);

    const int DWMWA_TRANSITIONS_FORCEDISABLED = 3;
    const int DWMWA_CLOAK = 13;
    const int SW_SHOWMINNOACTIVE = 7;
    const uint SWP_QUIET = 0x1 | 0x4 | 0x10;
    const int OffscreenAt = -30000;

    public sealed class QuietWindow
    {
        internal IntPtr Hwnd;
        internal WinPlacement Original;
        internal bool Cloaked;
    }

    static bool DwmFlag(IntPtr hWnd, int attribute, bool on)
    {
        try { int v = on ? 1 : 0; return DwmSetWindowAttribute(hWnd, attribute, ref v, 4) == 0; }
        catch { return false; }
    }

    public static QuietWindow RestoreOffscreen(IntPtr hWnd)
    {
        try
        {
            var p = new WinPlacement();
            p.Length = Marshal.SizeOf(typeof(WinPlacement));
            if (!GetWindowPlacement(hWnd, ref p)) return null;
            var q = new QuietWindow { Hwnd = hWnd, Original = p };
            q.Cloaked = DwmFlag(hWnd, DWMWA_CLOAK, true);
            DwmFlag(hWnd, DWMWA_TRANSITIONS_FORCEDISABLED, true);
            ShowWindow(hWnd, SW_SHOWNOACTIVATE);
            SetWindowPos(hWnd, IntPtr.Zero, OffscreenAt, OffscreenAt, 0, 0, SWP_QUIET);
            return q;
        }
        catch { return null; }
    }

    public static void PutBack(QuietWindow q)
    {
        if (q == null || !IsWindow(q.Hwnd)) return;
        try
        {
            var back = q.Original;
            back.ShowCmd = SW_SHOWMINNOACTIVE;
            if (!SetWindowPlacement(q.Hwnd, ref back)) ShowWindow(q.Hwnd, SW_SHOWMINNOACTIVE);
        }
        catch { }
        finally
        {
            if (q.Cloaked) DwmFlag(q.Hwnd, DWMWA_CLOAK, false);
            DwmFlag(q.Hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, false);
        }
    }

    [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeoutMs, out IntPtr result);
    const uint SMTO_ABORTIFHUNG = 0x0002;
    const int ERROR_TIMEOUT = 1460;

    public static uint ForegroundPid()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return 0;
        uint pid;
        GetWindowThreadProcessId(fg, out pid);
        return pid;
    }

    public static bool IsProcessWindowHung(int pid)
    {
        IntPtr hwnd = LargestWindowOf(pid);
        if (hwnd == IntPtr.Zero) hwnd = HiddenWindows.Of(pid);
        if (hwnd == IntPtr.Zero) return false;
        if (IsHungAppWindow(hwnd)) return true;
        IntPtr result;
        IntPtr ok = SendMessageTimeoutW(hwnd, 0, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 400, out result);
        if (ok != IntPtr.Zero) return false;
        return Marshal.GetLastWin32Error() == ERROR_TIMEOUT;
    }

    public static IntPtr LargestWindowOf(int targetPid)
    {
        IntPtr best = IntPtr.Zero;
        long bestArea = -1;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid != (uint)targetPid || !IsWindowVisible(hWnd) || GetWindowTextLength(hWnd) == 0) return true;
            WinRect r;
            if (!GetWindowRect(hWnd, out r)) return true;
            long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
            if (area > bestArea) { bestArea = area; best = hWnd; }
            return true;
        }, IntPtr.Zero);
        return best;
    }
}

// ── Foreground lock timeout override (restored cleanly on exit) ─────────────
internal static class ForegroundLockTimeout
{
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out uint value, uint winIni);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, IntPtr value, uint winIni);

    const uint SPI_GETFOREGROUNDLOCKTIMEOUT = 0x2000;
    const uint SPI_SETFOREGROUNDLOCKTIMEOUT = 0x2001;

    static readonly object _lock = new object();
    static int _users;
    static bool _overridden;
    static uint _saved;
    static bool _exitHooked;

    public static void Acquire()
    {
        lock (_lock)
        {
            _users++;
            if (_users > 1) return;
            try
            {
                uint previous;
                if (!SystemParametersInfo(SPI_GETFOREGROUNDLOCKTIMEOUT, 0, out previous, 0) || previous == 0)
                    return;
                if (!SystemParametersInfo(SPI_SETFOREGROUNDLOCKTIMEOUT, 0, IntPtr.Zero, 0)) return;
                _saved = previous;
                _overridden = true;
                if (!_exitHooked)
                {
                    _exitHooked = true;
                    AppDomain.CurrentDomain.ProcessExit += delegate { RestoreLocked(); };
                }
            }
            catch { }
        }
    }

    public static void Release()
    {
        lock (_lock)
        {
            if (_users > 0) _users--;
            if (_users == 0) RestoreLocked();
        }
    }

    static void RestoreLocked()
    {
        lock (_lock)
        {
            if (!_overridden) return;
            _overridden = false;
            try { SystemParametersInfo(SPI_SETFOREGROUNDLOCKTIMEOUT, 0, new IntPtr((long)_saved), 0); }
            catch { }
        }
    }
}

// ── Headless / Hidden window registry ───────────────────────────────────────
internal static class HiddenWindows
{
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);

    const int SW_HIDE = 0;
    const int SW_SHOWMINNOACTIVE = 7;

    static readonly object _lock = new object();
    static readonly Dictionary<int, IntPtr> _byPid = new Dictionary<int, IntPtr>();

    static IntPtr Valid(int pid)
    {
        IntPtr h;
        if (!_byPid.TryGetValue(pid, out h)) return IntPtr.Zero;
        uint owner;
        if (!IsWindow(h) || GetWindowThreadProcessId(h, out owner) == 0 || owner != (uint)pid)
        {
            _byPid.Remove(pid);
            return IntPtr.Zero;
        }
        return h;
    }

    public static IntPtr Of(int pid)
    {
        lock (_lock) return Valid(pid);
    }

    public static IntPtr TakeForTile(int pid)
    {
        lock (_lock)
        {
            IntPtr h = Valid(pid);
            if (h != IntPtr.Zero) { _byPid.Remove(pid); return h; }
        }
        return FindStranded(pid);
    }

    static IntPtr FindStranded(int pid)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner != (uint)pid || IsWindowVisible(h) || GetWindowTextLength(h) == 0 || !WindowFocus.IsIconic(h)) return true;
            found = h;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    public static bool Hide(int pid)
    {
        lock (WindowFocus.Gate)
        {
            IntPtr h = WindowFocus.LargestWindowOf(pid);
            if (h == IntPtr.Zero)
            {
                lock (_lock)
                {
                    IntPtr known = Valid(pid);
                    if (known == IntPtr.Zero)
                    {
                        known = FindStranded(pid);
                        if (known != IntPtr.Zero) _byPid[pid] = known;
                    }
                    return known != IntPtr.Zero && !IsWindowVisible(known);
                }
            }
            if (WindowFocus.IsHungAppWindow(h)) return false;
            if (!WindowFocus.IsIconic(h))
            {
                WindowFocus.ShowWindow(h, SW_SHOWMINNOACTIVE);
                Thread.Sleep(80);
            }
            WindowFocus.ShowWindow(h, SW_HIDE);
            lock (_lock) _byPid[pid] = h;
            return true;
        }
    }

    public static bool Show(int pid)
    {
        lock (WindowFocus.Gate)
        {
            IntPtr h;
            lock (_lock)
            {
                h = Valid(pid);
                _byPid.Remove(pid);
            }
            if (h == IntPtr.Zero) h = WindowFocus.LargestWindowOf(pid);
            if (h == IntPtr.Zero) h = FindStranded(pid);
            if (h == IntPtr.Zero || WindowFocus.IsHungAppWindow(h)) return false;
            if (WindowFocus.IsIconic(h) || !IsWindowVisible(h))
                WindowFocus.ShowWindow(h, WindowFocus.SW_RESTORE);
            WindowFocus.TryForeground(h);
            return true;
        }
    }

    public static bool Unhide(int pid)
    {
        lock (WindowFocus.Gate)
        {
            IntPtr h;
            lock (_lock)
            {
                h = Valid(pid);
                _byPid.Remove(pid);
            }
            if (h == IntPtr.Zero) h = FindStranded(pid);
            if (h == IntPtr.Zero || WindowFocus.IsHungAppWindow(h)) return false;
            WindowFocus.ShowWindow(h, SW_SHOWMINNOACTIVE);
            return true;
        }
    }

    public static void AddTo(List<int> pids, Dictionary<uint, IntPtr> windows)
    {
        lock (_lock)
        {
            foreach (int pid in pids)
            {
                if (windows.ContainsKey((uint)pid)) continue;
                IntPtr h = Valid(pid);
                if (h == IntPtr.Zero) h = FindStranded(pid);
                if (h != IntPtr.Zero) windows[(uint)pid] = h;
            }
        }
    }

    public static void HideAgainIfHidden(IntPtr hWnd)
    {
        bool ours;
        lock (_lock) ours = _byPid.ContainsValue(hWnd);
        if (!ours || !IsWindow(hWnd) || WindowFocus.IsHungAppWindow(hWnd)) return;
        if (!WindowFocus.IsIconic(hWnd)) WindowFocus.ShowWindow(hWnd, SW_SHOWMINNOACTIVE);
        WindowFocus.ShowWindow(hWnd, SW_HIDE);
    }

    public static void ShowAll()
    {
        List<IntPtr> toShow;
        lock (_lock)
        {
            toShow = new List<IntPtr>(_byPid.Values);
            _byPid.Clear();
        }
        foreach (IntPtr h in toShow)
            if (IsWindow(h) && !WindowFocus.IsHungAppWindow(h)) WindowFocus.ShowWindow(h, SW_SHOWMINNOACTIVE);
    }
}

// ── Anti-AFK quiet offscreen key-tapper ─────────────────────────────────────
internal static class AntiAfk
{
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extraInfo);

    public const int DefaultVirtualKey = 0x10; // VK_SHIFT
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const int PassIntervalMs = 15 * 1000;
    const long RetryAfterFailMs = 15000;
    const long MaxJitterMs = 240000;
    const int ReportEveryFailures = 4;

    public static void RunLoop(int deadlineSec, byte vk, Action<uint> onTap, Action<uint> onStuck, WaitHandle stop)
    {
        ForegroundLockTimeout.Acquire();
        try
        {
            RunLoopCore(deadlineSec * 1000L, vk, onTap, onStuck, stop);
        }
        finally
        {
            ForegroundLockTimeout.Release();
        }
    }

    static void RunLoopCore(long deadlineMs, byte vk, Action<uint> onTap, Action<uint> onStuck, WaitHandle stop)
    {
        byte scan = (byte)MapVirtualKey(vk, 0);
        var rng = new Random();
        var clock = Stopwatch.StartNew();
        var lastReset = new Dictionary<uint, long>();
        var failures = new Dictionary<uint, int>();
        var pids = new List<int>();
        var windows = new Dictionary<uint, IntPtr>();
        var due = new List<uint>();
        var gone = new List<uint>();

        while (!stop.WaitOne(PassIntervalMs))
        {
            try
            {
                if (!RobloxProcesses.Find(pids)) continue;
                WindowFocus.FindMainWindows(pids, windows);
                HiddenWindows.AddTo(pids, windows);

                long now = clock.ElapsedMilliseconds;
                gone.Clear();
                foreach (uint pid in lastReset.Keys) if (!windows.ContainsKey(pid)) gone.Add(pid);
                foreach (uint pid in gone) { lastReset.Remove(pid); failures.Remove(pid); }

                foreach (uint pid in windows.Keys)
                {
                    if (!lastReset.ContainsKey(pid))
                    {
                        long firstTap = 60000L + rng.Next(60001);
                        lastReset[pid] = now - Math.Max(0, deadlineMs - firstTap);
                    }
                }

                due.Clear();
                foreach (var kv in windows)
                    if (now - lastReset[kv.Key] >= deadlineMs) due.Add(kv.Key);
                if (due.Count == 0) continue;

                TapAll(due, windows, lastReset, failures, clock, deadlineMs, vk, scan, rng, onTap, onStuck, stop);
            }
            catch (Exception ex)
            {
                Protocol.Warn("AntiAfk: " + ex.Message);
            }
        }
    }

    static long JitterAdvanceMs(long deadlineMs, Random rng)
    {
        long maxJitter = Math.Min(deadlineMs / 4, MaxJitterMs);
        if (maxJitter <= 0) return 0;
        return rng.Next((int)maxJitter + 1);
    }

    static void TapAll(List<uint> due, Dictionary<uint, IntPtr> windows, Dictionary<uint, long> lastReset,
                       Dictionary<uint, int> failures, Stopwatch clock, long deadlineMs, byte vk, byte scan,
                       Random rng, Action<uint> onTap, Action<uint> onStuck, WaitHandle stop)
    {
        // Release WindowFocus.Gate between tabs so 13-tab Anti-AFK never starves UI window actions
        foreach (uint pid in due)
        {
            if (stop.WaitOne(0)) break;
            IntPtr target = windows[pid];
            if (WindowFocus.IsHungAppWindow(target))
            {
                lastReset[pid] = clock.ElapsedMilliseconds - Math.Max(0, deadlineMs - RetryAfterFailMs);
                continue;
            }
            bool tapped;
            lock (WindowFocus.Gate)
            {
                IntPtr originalFg = WindowFocus.GetForegroundWindow();
                try { tapped = TapWindow(target, vk, scan, rng); }
                finally { WindowFocus.RestoreForeground(originalFg); }
            }
            long t = clock.ElapsedMilliseconds;
            lastReset[pid] = tapped
                ? (t - JitterAdvanceMs(deadlineMs, rng))
                : (t - Math.Max(0, deadlineMs - RetryAfterFailMs));
            if (tapped)
            {
                failures[pid] = 0;
                if (onTap != null) onTap(pid);
            }
            else
            {
                int count;
                failures.TryGetValue(pid, out count);
                failures[pid] = ++count;
                if (count % ReportEveryFailures == 0 && onStuck != null) onStuck(pid);
            }
            if (due.Count > 1 && stop.WaitOne(250)) break;
        }
    }

    static bool IsExtendedKey(byte vk)
    {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E;
    }

    static bool TapWindow(IntPtr hWnd, byte vk, byte scan, Random rng)
    {
        if (WindowFocus.IsHungAppWindow(hWnd)) return false;
        bool wasMinimised = WindowFocus.IsIconic(hWnd);
        WindowFocus.QuietWindow quiet = null;
        try
        {
            if (wasMinimised)
            {
                quiet = WindowFocus.RestoreOffscreen(hWnd);
                if (quiet == null) WindowFocus.ShowWindow(hWnd, WindowFocus.SW_RESTORE);
            }
            if (!WindowFocus.TryForeground(hWnd)) return false;
            uint ext = IsExtendedKey(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
            Thread.Sleep(20 + rng.Next(40));
            keybd_event(vk, scan, ext, IntPtr.Zero);
            Thread.Sleep(35 + rng.Next(40));
            keybd_event(vk, scan, KEYEVENTF_KEYUP | ext, IntPtr.Zero);
            Thread.Sleep(30 + rng.Next(30));
            return true;
        }
        catch { return false; }
        finally
        {
            if (quiet != null) WindowFocus.PutBack(quiet);
            else if (wasMinimised && !WindowFocus.IsHungAppWindow(hWnd)) WindowFocus.ShowWindow(hWnd, WindowFocus.SW_MINIMIZE);
            HiddenWindows.HideAgainIfHidden(hWnd);
        }
    }
}

// ── Borderless free-resize window tiling & layout keeper ────────────────────
internal static class WindowLayout
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct WINDOWPLACEMENT
    {
        public int length, flags, showCmd;
        public POINT ptMinPosition, ptMaxPosition;
        public RECT rcNormalPosition;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public int dwFlags; }

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT r);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);
    [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MONITORINFOEXW
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szDevice;
    }

    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", CharSet = CharSet.Unicode)]
    static extern bool GetMonitorInfoEx(IntPtr monitor, ref MONITORINFOEXW info);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

    const uint MONITORINFOF_PRIMARY = 1;
    const int MDT_EFFECTIVE_DPI = 0;

    class MonEntry
    {
        public IntPtr Handle;
        public string Name;
        public bool Primary;
        public RECT Work;
        public double DpiScale;
        public string AspectClass;
    }

    static string ClassifyAspect(int w, int h)
    {
        if (h > w) return "portrait";
        double ratio = (double)w / Math.Max(1, h);
        if (ratio >= 2.1) return "ultrawide";
        if (w <= 1400 || h <= 820) return "compact";
        return "standard";
    }

    static double ReadMonitorDpiScale(IntPtr hMon)
    {
        try
        {
            uint dx, dy;
            if (GetDpiForMonitor(hMon, MDT_EFFECTIVE_DPI, out dx, out dy) == 0 && dx >= 48 && dx <= 480)
                return dx / 96.0;
        }
        catch { }
        return 1.0;
    }

    static List<MonEntry> EnumMonitors()
    {
        var list = new List<MonEntry>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data)
        {
            MONITORINFOEXW mi = new MONITORINFOEXW();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEXW));
            if (GetMonitorInfoEx(hMon, ref mi))
            {
                int w = Math.Max(1, mi.rcWork.Right - mi.rcWork.Left);
                int h = Math.Max(1, mi.rcWork.Bottom - mi.rcWork.Top);
                string dev = (mi.szDevice ?? "DISPLAY").Replace(@"\\.\", "").Replace(",", "").Replace(";", "").Trim();
                if (string.IsNullOrEmpty(dev)) dev = "DISPLAY";
                list.Add(new MonEntry
                {
                    Handle = hMon,
                    Name = dev,
                    Primary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0,
                    Work = mi.rcWork,
                    DpiScale = ReadMonitorDpiScale(hMon),
                    AspectClass = ClassifyAspect(w, h)
                });
            }
            return true;
        }, IntPtr.Zero);

        list.Sort(delegate(MonEntry a, MonEntry b)
        {
            if (a.Primary != b.Primary) return a.Primary ? -1 : 1;
            int cmpX = a.Work.Left.CompareTo(b.Work.Left);
            if (cmpX != 0) return cmpX;
            return a.Work.Top.CompareTo(b.Work.Top);
        });
        return list;
    }

    public static string ListMonitors()
    {
        var mons = EnumMonitors();
        var sb = new StringBuilder(128);
        for (int i = 0; i < mons.Count; i++)
        {
            MonEntry m = mons[i];
            int w = Math.Max(1, m.Work.Right - m.Work.Left);
            int h = Math.Max(1, m.Work.Bottom - m.Work.Top);
            if (i > 0) sb.Append(';');
            sb.Append(i.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(m.Name).Append(',')
              .Append(m.Primary ? '1' : '0').Append(',')
              .Append(m.Work.Left.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(m.Work.Top.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(w.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(h.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(m.DpiScale.ToString("F2", CultureInfo.InvariantCulture)).Append(',')
              .Append(m.AspectClass);
        }
        return sb.ToString();
    }

    const int GWL_STYLE = -16;
    const long WS_POPUP = 0x80000000L, WS_CAPTION = 0xC00000L, WS_THICKFRAME = 0x40000L, WS_SYSMENU = 0x80000L;
    const long WS_MINIMIZEBOX = 0x20000L, WS_MAXIMIZEBOX = 0x10000L, WS_MAXIMIZE = 0x1000000L;
    const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20;
    const uint MONITOR_DEFAULTTONEAREST = 2;
    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    const int SW_SHOWNOACTIVATE = 4, SW_SHOWMAXIMIZED = 3;
    const int KeepEveryMs = 4000;

    static readonly object _sync = new object();
    static readonly Dictionary<IntPtr, WINDOWPLACEMENT> _before = new Dictionary<IntPtr, WINDOWPLACEMENT>();
    static readonly Dictionary<IntPtr, int[]> _kept = new Dictionary<IntPtr, int[]>();
    static readonly Dictionary<IntPtr, int> _slot = new Dictionary<IntPtr, int>();

    static long StyleOf(IntPtr hwnd) { return GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64() & 0xFFFFFFFFL; }
    static void SetStyle(IntPtr hwnd, long style) { SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(style)); }
    static long Borderless(long style)
    {
        return (style & ~(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)) | WS_POPUP;
    }

    static void FreeResize(IntPtr hwnd, int x, int y, int w, int h, bool keepPlace)
    {
        uint flags = SWP_NOZORDER | SWP_NOACTIVATE | (keepPlace ? SWP_NOMOVE : 0);
        // Roblox clamps standard window resize at ~800x600; skip the futile first SetWindowPos
        // for smaller grid cells (e.g. 13-tab grids) to save an extra D3D11 ResizeBuffers stall.
        if (w >= 820 && h >= 640)
        {
            SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, flags);
            RECT after;
            if (GetWindowRect(hwnd, out after))
            {
                int aw = after.Right - after.Left;
                int ah = after.Bottom - after.Top;
                if (Math.Abs(aw - w) <= 4 && Math.Abs(ah - h) <= 4)
                    return;
            }
        }
        long style = StyleOf(hwnd);
        SetStyle(hwnd, Borderless(style));
        try
        {
            SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, flags);
        }
        finally
        {
            SetStyle(hwnd, style);
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
        }
    }

    public static bool ShrinkOne(IntPtr hwnd, int cw, int ch)
    {
        lock (_sync)
        {
            if (!IsWindow(hwnd) || WindowFocus.IsIconic(hwnd) || IsHungAppWindow(hwnd)) return false;
            cw = Math.Max(120, Math.Min(cw, 1280));
            ch = Math.Max(75, Math.Min(ch, 720));
            if ((StyleOf(hwnd) & WS_MAXIMIZE) != 0) WindowFocus.ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            RECT win, client;
            if (!GetWindowRect(hwnd, out win) || !GetClientRect(hwnd, out client)) return false;
            int frameW = Math.Max(0, (win.Right - win.Left) - (client.Right - client.Left));
            int frameH = Math.Max(0, (win.Bottom - win.Top) - (client.Bottom - client.Top));
            FreeResize(hwnd, 0, 0, cw + frameW, ch + frameH, true);
            return true;
        }
    }

    static bool PlaceWindow(IntPtr h, int seenLeft, int seenTop, int visW, int visH, IntPtr targetMonitor)
    {
        if (!_before.ContainsKey(h))
        {
            WINDOWPLACEMENT wp = new WINDOWPLACEMENT();
            wp.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
            if (GetWindowPlacement(h, ref wp)) _before[h] = wp;
        }
        if ((StyleOf(h) & WS_MAXIMIZE) != 0) WindowFocus.ShowWindow(h, SW_SHOWNOACTIVATE);

        IntPtr origMon = MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST);
        RECT win, client;
        if (!GetWindowRect(h, out win) || !GetClientRect(h, out client)) return false;
        int frameW = Math.Max(0, (win.Right - win.Left) - (client.Right - client.Left));
        int frameH = Math.Max(0, (win.Bottom - win.Top) - (client.Bottom - client.Top));

        int insetL = 0, insetT = 0, insetR = 0, insetB = 0;
        RECT seen;
        if (DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out seen, Marshal.SizeOf(typeof(RECT))) == 0)
        {
            insetL = Math.Max(0, seen.Left - win.Left);
            insetT = Math.Max(0, seen.Top - win.Top);
            insetR = Math.Max(0, win.Right - seen.Right);
            insetB = Math.Max(0, win.Bottom - seen.Bottom);
        }

        int outerW = Math.Max(120, visW + insetL + insetR);
        int outerH = Math.Max(75, visH + insetT + insetB);
        int clientW = Math.Max(100, outerW - frameW);
        int clientH = Math.Max(65, outerH - frameH);
        int x = seenLeft - insetL, y = seenTop - insetT;
        int curW = win.Right - win.Left, curH = win.Bottom - win.Top;
        if (Math.Abs(win.Left - x) <= 4 && Math.Abs(win.Top - y) <= 4 && Math.Abs(curW - outerW) <= 4 && Math.Abs(curH - outerH) <= 4)
        {
            _kept[h] = new int[] { clientW, clientH };
            return true;
        }
        FreeResize(h, x, y, outerW, outerH, false);

        // Second pass when crossing monitors to settle mixed-DPI WM_DPICHANGED frame/size adjustments
        if (targetMonitor != IntPtr.Zero && origMon != targetMonitor)
        {
            Thread.Sleep(25);
            if (GetWindowRect(h, out win) && GetClientRect(h, out client))
            {
                frameW = Math.Max(0, (win.Right - win.Left) - (client.Right - client.Left));
                frameH = Math.Max(0, (win.Bottom - win.Top) - (client.Bottom - client.Top));
                insetL = insetT = insetR = insetB = 0;
                if (DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out seen, Marshal.SizeOf(typeof(RECT))) == 0)
                {
                    insetL = Math.Max(0, seen.Left - win.Left);
                    insetT = Math.Max(0, seen.Top - win.Top);
                    insetR = Math.Max(0, win.Right - seen.Right);
                    insetB = Math.Max(0, win.Bottom - seen.Bottom);
                }
                outerW = Math.Max(120, visW + insetL + insetR);
                outerH = Math.Max(75, visH + insetT + insetB);
                clientW = Math.Max(100, outerW - frameW);
                clientH = Math.Max(65, outerH - frameH);
                x = seenLeft - insetL;
                y = seenTop - insetT;
                FreeResize(h, x, y, outerW, outerH, false);
            }
        }

        _kept[h] = new int[] { clientW, clientH };
        return true;
    }

    static bool TryParseGridMode(string mode, out int cols, out int rows)
    {
        cols = 0; rows = 0;
        if (string.IsNullOrEmpty(mode) || !mode.StartsWith("grid:")) return false;
        string spec = mode.Substring(5);
        int sep = spec.IndexOf('x');
        if (sep <= 0 || sep >= spec.Length - 1) return false;
        if (!Protocol.TryParseInt(spec.Substring(0, sep), out cols)) return false;
        if (!Protocol.TryParseInt(spec.Substring(sep + 1), out rows)) return false;
        cols = Math.Max(1, Math.Min(cols, 8));
        rows = Math.Max(1, Math.Min(rows, 8));
        return true;
    }

    static void AutoGridDims(int n, int areaW, int areaH, out int cols, out int rows)
    {
        if (n <= 1) { cols = 1; rows = 1; return; }
        double aspect = (double)areaW / Math.Max(1, areaH);

        // Portrait monitor (height > width): prefer vertical stacks
        if (areaH > areaW)
        {
            if (n <= 3) { cols = 1; rows = n; }
            else if (n <= 6) { cols = 2; rows = (n + 1) / 2; }
            else if (n <= 8) { cols = 2; rows = 4; }
            else if (n <= 12) { cols = 3; rows = (n + 2) / 3; }
            else
            {
                cols = Math.Max(1, (int)Math.Ceiling(Math.Sqrt(n * aspect)));
                rows = Math.Max(1, (int)Math.Ceiling((double)n / cols));
            }
            return;
        }

        // Ultrawide / Super-ultrawide monitor (21:9, 32:9): prefer wider horizontal strips
        if (aspect >= 2.1)
        {
            if (aspect >= 3.0)
            {
                if (n <= 4) { cols = n; rows = 1; return; }
                if (n <= 8) { cols = 4; rows = 2; return; }
                if (n <= 12) { cols = 6; rows = 2; return; }
            }
            else
            {
                if (n <= 3) { cols = n; rows = 1; return; }
                if (n == 4) { cols = 2; rows = 2; return; }
                if (n <= 6) { cols = 3; rows = 2; return; }
                if (n <= 8) { cols = 4; rows = 2; return; }
                if (n <= 10) { cols = 5; rows = 2; return; }
                if (n <= 12) { cols = 4; rows = 3; return; }
            }
        }

        // Standard / Compact landscape
        if (n == 2) { cols = 2; rows = 1; }
        else if (n <= 4) { cols = 2; rows = 2; }
        else if (n <= 6) { cols = 3; rows = 2; }
        else if (n <= 8) { cols = 4; rows = 2; }
        else if (n == 9) { cols = 3; rows = 3; }
        else if (n <= 12) { cols = 4; rows = 3; }
        else if (n <= 16) { cols = 4; rows = 4; }
        else
        {
            cols = Math.Max(1, (int)Math.Ceiling(Math.Sqrt(n * aspect)));
            rows = Math.Max(1, (int)Math.Ceiling((double)n / cols));
        }
    }

    static int TileOnMonitor(List<IntPtr> wins, MonEntry mon, int cw, int ch, int corner, int gap, bool append, string normMode, int slotOffset)
    {
        if (wins.Count == 0) return 0;
        RECT work = mon.Work;
        int areaW = Math.Max(1, work.Right - work.Left);
        int areaH = Math.Max(1, work.Bottom - work.Top);
        bool fromRight = corner == 1 || corner == 3, fromBottom = corner == 2 || corner == 3;
        bool isCompact = areaW <= 1400 || areaH <= 820;
        int minCellW = isCompact ? 120 : 160;
        int minCellH = isCompact ? 75 : 90;
        int placed = 0;

        if (normMode == "master")
        {
            if (wins.Count == 1)
            {
                try
                {
                    if (PlaceWindow(wins[0], work.Left + gap, work.Top + gap, Math.Max(minCellW, areaW - gap * 2), Math.Max(minCellH, areaH - gap * 2), mon.Handle))
                    {
                        _slot[wins[0]] = slotOffset;
                        placed++;
                    }
                }
                catch (Exception ex) { Protocol.Warn("Tile(master): " + ex.Message); }
                return placed;
            }

            bool isPortrait = areaH > areaW;
            if (isPortrait)
            {
                // Portrait master: Top 62% master, Bottom 38% alt stack
                int usableH = Math.Max(200, areaH - gap * 3);
                int masterH = (int)Math.Round(usableH * 0.62);
                int stackH = Math.Max(minCellH, usableH - masterH);
                int masterW = Math.Max(minCellW, areaW - gap * 2);
                int masterY = fromBottom ? work.Bottom - gap - masterH : work.Top + gap;
                int stackY = fromBottom ? work.Top + gap : masterY + masterH + gap;

                try
                {
                    if (PlaceWindow(wins[0], work.Left + gap, masterY, masterW, masterH, mon.Handle))
                    {
                        _slot[wins[0]] = slotOffset;
                        placed++;
                    }
                }
                catch (Exception ex) { Protocol.Warn("Tile(master0p): " + ex.Message); }

                int alts = wins.Count - 1;
                int sRows = alts <= 3 ? 1 : 2;
                int sCols = Math.Max(1, (int)Math.Ceiling((double)alts / sRows));
                int cellW = Math.Max(minCellW, (masterW - gap * (sCols - 1)) / sCols);
                int cellH = Math.Max(minCellH, (stackH - gap * (sRows - 1)) / sRows);

                for (int i = 0; i < alts; i++)
                {
                    IntPtr h = wins[i + 1];
                    int c = i % sCols, r = i / sCols;
                    int x = work.Left + gap + c * (cellW + gap);
                    int y = stackY + r * (cellH + gap);
                    try
                    {
                        if (PlaceWindow(h, x, y, cellW, cellH, mon.Handle))
                        {
                            _slot[h] = slotOffset + i + 1;
                            placed++;
                        }
                    }
                    catch (Exception ex) { Protocol.Warn("Tile(stackp): " + ex.Message); }
                }
                return placed;
            }

            // Landscape master: Ultrawide 55%/45%, Standard 62%/38%
            double ratio = (double)areaW / Math.Max(1, areaH);
            double masterShare = ratio >= 2.1 ? 0.55 : 0.62;
            int usableW = Math.Max(320, areaW - gap * 3);
            int masterW2 = (int)Math.Round(usableW * masterShare);
            int stackW = Math.Max(minCellW, usableW - masterW2);
            int masterH2 = Math.Max(180, areaH - gap * 2);
            int masterX = fromRight ? work.Right - gap - masterW2 : work.Left + gap;
            int stackX = fromRight ? work.Left + gap : masterX + masterW2 + gap;

            try
            {
                if (PlaceWindow(wins[0], masterX, work.Top + gap, masterW2, masterH2, mon.Handle))
                {
                    _slot[wins[0]] = slotOffset;
                    placed++;
                }
            }
            catch (Exception ex) { Protocol.Warn("Tile(master0): " + ex.Message); }

            int alts2 = wins.Count - 1;
            int sCols2 = alts2 <= 4 ? 1 : 2;
            int sRows2 = Math.Max(1, (int)Math.Ceiling((double)alts2 / sCols2));
            int cellW2 = Math.Max(minCellW, (stackW - gap * (sCols2 - 1)) / sCols2);
            int cellH2 = Math.Max(minCellH, (masterH2 - gap * (sRows2 - 1)) / sRows2);

            for (int i = 0; i < alts2; i++)
            {
                IntPtr h = wins[i + 1];
                int c = i % sCols2, r = i / sCols2;
                int x = stackX + c * (cellW2 + gap);
                int y = work.Top + gap + r * (cellH2 + gap);
                try
                {
                    if (PlaceWindow(h, x, y, cellW2, cellH2, mon.Handle))
                    {
                        _slot[h] = slotOffset + i + 1;
                        placed++;
                    }
                }
                catch (Exception ex) { Protocol.Warn("Tile(stack): " + ex.Message); }
            }
            return placed;
        }

        int gridCols = 1, gridRows = 1;
        if (normMode == "auto" || TryParseGridMode(normMode, out gridCols, out gridRows))
        {
            if (normMode == "auto")
                AutoGridDims(wins.Count, areaW, areaH, out gridCols, out gridRows);
            int visW = Math.Max(minCellW, (areaW - gap * (gridCols + 1)) / gridCols);
            int visH = Math.Max(minCellH, (areaH - gap * (gridRows + 1)) / gridRows);
            int perScreen = Math.Max(1, gridCols * gridRows);

            for (int i = 0; i < wins.Count; i++)
            {
                IntPtr h = wins[i];
                int slot = i % perScreen;
                int col = slot % gridCols, row = slot / gridCols;
                int seenLeft = fromRight
                    ? work.Right - gap - visW - col * (visW + gap)
                    : work.Left + gap + col * (visW + gap);
                int seenTop = fromBottom
                    ? work.Bottom - gap - visH - row * (visH + gap)
                    : work.Top + gap + row * (visH + gap);
                try
                {
                    if (PlaceWindow(h, seenLeft, seenTop, visW, visH, mon.Handle))
                    {
                        _slot[h] = slotOffset + i;
                        placed++;
                    }
                }
                catch (Exception ex) { Protocol.Warn("Tile(grid): " + ex.Message); }
            }
            return placed;
        }

        // Fixed-size mode (anchored to corner with outer margin `gap`)
        if (cw <= 0) cw = 420;
        if (ch <= 0) ch = 260;
        IntPtr first = wins[0];
        RECT win0, client0;
        if (!GetWindowRect(first, out win0) || !GetClientRect(first, out client0)) return 0;
        int frameW0 = Math.Max(0, (win0.Right - win0.Left) - (client0.Right - client0.Left));
        int frameH0 = Math.Max(0, (win0.Bottom - win0.Top) - (client0.Bottom - client0.Top));
        int insetL0 = 0, insetT0 = 0, insetR0 = 0, insetB0 = 0;
        RECT seen0;
        if (DwmGetWindowAttribute(first, DWMWA_EXTENDED_FRAME_BOUNDS, out seen0, Marshal.SizeOf(typeof(RECT))) == 0)
        {
            insetL0 = Math.Max(0, seen0.Left - win0.Left);
            insetT0 = Math.Max(0, seen0.Top - win0.Top);
            insetR0 = Math.Max(0, win0.Right - seen0.Right);
            insetB0 = Math.Max(0, win0.Bottom - seen0.Bottom);
        }
        int fixedVisW = Math.Max(minCellW, cw + frameW0 - insetL0 - insetR0);
        int fixedVisH = Math.Max(minCellH, ch + frameH0 - insetT0 - insetB0);
        int cols = Math.Max(1, (areaW - gap) / (fixedVisW + gap));
        int rows = Math.Max(1, (areaH - gap) / (fixedVisH + gap));
        int perScr = Math.Max(1, cols * rows);

        var taken = new HashSet<int>();
        if (append)
            foreach (KeyValuePair<IntPtr, int> kv in _slot)
                if (IsWindow(kv.Key) && _kept.ContainsKey(kv.Key)) taken.Add(kv.Value);

        for (int i = 0; i < wins.Count; i++)
        {
            IntPtr h = wins[i];
            int cell = slotOffset + i;
            if (append)
            {
                cell = 0;
                while (taken.Contains(cell)) cell++;
                taken.Add(cell);
            }
            int slot = cell % perScr;
            int col = slot % cols, row = slot / cols;
            int seenLeft = fromRight
                ? work.Right - gap - fixedVisW - col * (fixedVisW + gap)
                : work.Left + gap + col * (fixedVisW + gap);
            int seenTop = fromBottom
                ? work.Bottom - gap - fixedVisH - row * (fixedVisH + gap)
                : work.Top + gap + row * (fixedVisH + gap);
            try
            {
                if (PlaceWindow(h, seenLeft, seenTop, fixedVisW, fixedVisH, mon.Handle))
                {
                    _slot[h] = cell;
                    placed++;
                }
            }
            catch (Exception ex) { Protocol.Warn("Tile(fixed): " + ex.Message); }
        }
        return placed;
    }

    public static int Tile(List<int> pids, int cw, int ch, int corner, int gap, bool append, string mode, int monitor)
    {
        lock (_sync)
        {
            string normMode = string.IsNullOrWhiteSpace(mode) ? "auto" : mode.Trim().ToLowerInvariant();
            var wins = new List<IntPtr>();
            bool restoredAny = false;

            foreach (int pid in pids)
            {
                IntPtr h = WindowFocus.LargestWindowOf(pid);
                bool fromHidden = false;
                if (h == IntPtr.Zero)
                {
                    h = HiddenWindows.Of(pid);
                    fromHidden = h != IntPtr.Zero;
                }
                if (h == IntPtr.Zero || wins.Contains(h) || IsHungAppWindow(h)) continue;
                if (append && normMode == "fixed" && _kept.ContainsKey(h)) continue;
                if (fromHidden) HiddenWindows.TakeForTile(pid);
                if (WindowFocus.IsIconic(h) || !IsWindowVisible(h))
                {
                    WindowFocus.ShowWindow(h, SW_SHOWNOACTIVATE);
                    restoredAny = true;
                }
                wins.Add(h);
            }
            if (wins.Count == 0) return 0;
            if (restoredAny) Thread.Sleep(50);

            if (normMode == "master")
            {
                // Promote currently focused Roblox window to master slot 0 if present
                IntPtr fg = WindowFocus.GetForegroundWindow();
                int fgIdx = wins.IndexOf(fg);
                if (fgIdx > 0)
                {
                    wins.RemoveAt(fgIdx);
                    wins.Insert(0, fg);
                }
            }

            var mons = EnumMonitors();
            if (mons.Count == 0)
            {
                MONITORINFO mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                IntPtr hMon = MonitorFromWindow(wins[0], MONITOR_DEFAULTTONEAREST);
                if (!GetMonitorInfo(hMon, ref mi)) return 0;
                int fw = Math.Max(1, mi.rcWork.Right - mi.rcWork.Left);
                int fh = Math.Max(1, mi.rcWork.Bottom - mi.rcWork.Top);
                mons.Add(new MonEntry
                {
                    Handle = hMon,
                    Name = "DISPLAY1",
                    Primary = true,
                    Work = mi.rcWork,
                    DpiScale = ReadMonitorDpiScale(hMon),
                    AspectClass = ClassifyAspect(fw, fh)
                });
            }

            // Span All Displays (monitor == -2) across multiple monitors
            if (monitor == -2 && mons.Count > 1)
            {
                int total = wins.Count;
                int mCount = mons.Count;
                int basePer = total / mCount;
                int extra = total % mCount;
                int cursor = 0;
                int totalPlaced = 0;
                for (int miIdx = 0; miIdx < mCount && cursor < total; miIdx++)
                {
                    int take = basePer + (miIdx < extra ? 1 : 0);
                    if (take <= 0) continue;
                    var slice = wins.GetRange(cursor, take);
                    // On secondary monitors in master mode, tile alts as auto grid so primary holds master
                    string subMode = (normMode == "master" && miIdx > 0) ? "auto" : normMode;
                    totalPlaced += TileOnMonitor(slice, mons[miIdx], cw, ch, corner, gap, append, subMode, cursor);
                    cursor += take;
                }
                return totalPlaced;
            }

            // Pick target monitor: -1 = active monitor of first window; >=0 = specific index (fallback Primary 0)
            MonEntry target = mons[0];
            if (monitor == -1)
            {
                IntPtr activeMon = MonitorFromWindow(wins[0], MONITOR_DEFAULTTONEAREST);
                for (int i = 0; i < mons.Count; i++)
                {
                    if (mons[i].Handle == activeMon) { target = mons[i]; break; }
                }
            }
            else if (monitor >= 0 && monitor < mons.Count)
            {
                target = mons[monitor];
            }

            return TileOnMonitor(wins, target, cw, ch, corner, gap, append, normMode, 0);
        }
    }

    public static int Untile()
    {
        lock (_sync)
        {
            int back = 0;
            foreach (KeyValuePair<IntPtr, WINDOWPLACEMENT> kv in _before)
            {
                if (!IsWindow(kv.Key)) continue;
                try
                {
                    WINDOWPLACEMENT wp = kv.Value;
                    if (wp.showCmd != SW_SHOWMAXIMIZED) wp.showCmd = SW_SHOWNOACTIVATE;
                    if (SetWindowPlacement(kv.Key, ref wp)) back++;
                }
                catch (Exception ex) { Protocol.Warn("Untile: " + ex.Message); }
            }
            _before.Clear();
            _kept.Clear();
            _slot.Clear();
            return back;
        }
    }

    public static void KeepLoop(WaitHandle stop)
    {
        // Only run 2 brief settle checks after Tile so newly booting Roblox tabs don't bounce,
        // then stop completely so focusing/resizing/dragging any tab later is NEVER fought.
        for (int pass = 0; pass < 2; pass++)
        {
            if (stop.WaitOne(2500)) return;
            try { Keep(); }
            catch (Exception ex) { Protocol.Warn("Keep small: " + ex.Message); }
        }
    }

    static void Keep()
    {
        if ((GetAsyncKeyState(0x01) & 0x8000) != 0) return;
        IntPtr fg = WindowFocus.GetForegroundWindow();
        lock (_sync)
        {
            foreach (IntPtr h in new List<IntPtr>(_kept.Keys))
            {
                if (!IsWindow(h)) { _kept.Remove(h); _before.Remove(h); _slot.Remove(h); continue; }
                // Never snap/flicker a tab the user is actively focused on, hidden, minimized, or maximized
                if (h == fg || !IsWindowVisible(h) || WindowFocus.IsIconic(h) || IsHungAppWindow(h) || (StyleOf(h) & WS_MAXIMIZE) != 0) continue;
                int[] want = _kept[h];
                RECT win, client;
                if (!GetWindowRect(h, out win) || !GetClientRect(h, out client)) continue;
                int haveW = client.Right - client.Left, haveH = client.Bottom - client.Top;
                if (Math.Abs(haveW - want[0]) <= 4 && Math.Abs(haveH - want[1]) <= 4) continue;
                int frameW = (win.Right - win.Left) - haveW, frameH = (win.Bottom - win.Top) - haveH;
                FreeResize(h, 0, 0, want[0] + frameW, want[1] + frameH, true);
            }
        }
    }
}

// ── Non-intrusive PrintWindow JPEG thumbnail previews ───────────────────────
internal static class WindowPreview
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

    const uint PW_RENDERFULLCONTENT = 2;
    const int MaxWindowSide = 16384;

    public static string Jpeg(int pid, int maxWidth, int quality)
    {
        IntPtr hwnd = WindowFocus.LargestWindowOf(pid);
        if (hwnd == IntPtr.Zero && HiddenWindows.Of(pid) != IntPtr.Zero) return "MIN";
        if (hwnd == IntPtr.Zero) throw new Exception("Roblox window not found");
        if (WindowFocus.IsIconic(hwnd)) return "MIN";

        RECT r;
        if (!GetWindowRect(hwnd, out r)) throw new Exception("Could not read window bounds");
        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        if (width <= 0 || height <= 0 || width > MaxWindowSide || height > MaxWindowSide) return "BLANK";

        using (var whole = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        {
            bool drew;
            using (var g = Graphics.FromImage(whole))
            {
                IntPtr hdc = g.GetHdc();
                try { drew = PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT); }
                finally { g.ReleaseHdc(hdc); }
            }
            Rectangle area = WindowCapture.ClientAreaIn(hwnd, r.Left, r.Top, width, height);
            if (!drew || WindowCapture.IsBlank(whole, area)) return "BLANK";

            int tw = Math.Max(8, Math.Min(maxWidth, area.Width));
            int th = Math.Max(8, (int)((long)area.Height * tw / area.Width));
            using (var small = new Bitmap(tw, th, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(small))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
                    g.DrawImage(whole, new Rectangle(0, 0, tw, th), area, GraphicsUnit.Pixel);
                }
                ImageCodecInfo jpeg = null;
                foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
                    if (codec.MimeType == "image/jpeg") { jpeg = codec; break; }
                if (jpeg == null) throw new Exception("No JPEG encoder");
                using (var ms = new MemoryStream())
                using (var options = new EncoderParameters(1))
                {
                    options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                    small.Save(ms, jpeg, options);
                    return Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
                }
            }
        }
    }
}

// ── Full / cropped PNG screenshot capture for Discord Tracking ──────────────
internal static class WindowCapture
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out RECT value, int size);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT p);

    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    const uint PW_RENDERFULLCONTENT = 2;
    const int MaxWindowSide = 16384;

    public static string CaptureBase64(int pid, bool hasCrop, double xFrac, double yFrac, double wFrac, double hFrac)
    {
        IntPtr hwnd = MainWindowOf(pid);

        lock (WindowFocus.Gate)
        {
            IntPtr previousFg = WindowFocus.GetForegroundWindow();
            bool wasMinimised = WindowFocus.IsIconic(hwnd);
            bool tookFocus = false;
            try
            {
                if (wasMinimised)
                {
                    WindowFocus.ShowWindow(hwnd, WindowFocus.SW_SHOWNOACTIVATE);
                    Thread.Sleep(300);
                }

                Rectangle area = CaptureArea(hwnd, hasCrop, xFrac, yFrac, wFrac, hFrac);
                Bitmap image = RenderWindow(hwnd, area);
                if (image == null)
                {
                    tookFocus = true;
                    image = CopyFromScreen(hwnd, hasCrop, xFrac, yFrac, wFrac, hFrac);
                }
                using (image)
                using (var ms = new MemoryStream())
                {
                    image.Save(ms, ImageFormat.Png);
                    return Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
                }
            }
            finally
            {
                if (wasMinimised) WindowFocus.ShowWindow(hwnd, WindowFocus.SW_MINIMIZE);
                HiddenWindows.HideAgainIfHidden(hwnd);
                if ((tookFocus || wasMinimised) && previousFg != hwnd) WindowFocus.RestoreForeground(previousFg);
            }
        }
    }

    static Bitmap RenderWindow(IntPtr hwnd, Rectangle area)
    {
        RECT r;
        if (!GetWindowRect(hwnd, out r)) return null;
        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        if (width <= 0 || height <= 0 || width > MaxWindowSide || height > MaxWindowSide) return null;

        var crop = new Rectangle(area.Left - r.Left, area.Top - r.Top, area.Width, area.Height);
        crop.Intersect(new Rectangle(0, 0, width, height));
        if (crop.Width <= 0 || crop.Height <= 0) return null;

        Rectangle game = ClientAreaIn(hwnd, r.Left, r.Top, width, height);

        for (int attempt = 0; attempt < 3; attempt++)
        {
            if (attempt > 0) Thread.Sleep(150);
            using (var whole = new Bitmap(width, height, PixelFormat.Format24bppRgb))
            {
                bool drew;
                using (var g = Graphics.FromImage(whole))
                {
                    IntPtr hdc = g.GetHdc();
                    try { drew = PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT); }
                    finally { g.ReleaseHdc(hdc); }
                }
                if (drew && !IsBlank(whole, game)) return whole.Clone(crop, PixelFormat.Format24bppRgb);
            }
        }
        return null;
    }

    internal static Rectangle ClientAreaIn(IntPtr hwnd, int left, int top, int width, int height)
    {
        Rectangle all = new Rectangle(0, 0, width, height);
        RECT c;
        POINT origin = new POINT();
        if (!GetClientRect(hwnd, out c) || !ClientToScreen(hwnd, ref origin)) return all;
        Rectangle client = new Rectangle(origin.X - left, origin.Y - top, c.Right - c.Left, c.Bottom - c.Top);
        client.Intersect(all);
        return client.Width > 0 && client.Height > 0 ? client : all;
    }

    internal static bool IsBlank(Bitmap image)
    {
        return IsBlank(image, new Rectangle(0, 0, image.Width, image.Height));
    }

    internal static bool IsBlank(Bitmap image, Rectangle area)
    {
        const int Steps = 16, Tolerance = 6;
        Color first = image.GetPixel(area.Left, area.Top);
        for (int y = 0; y < Steps; y++)
        {
            for (int x = 0; x < Steps; x++)
            {
                Color c = image.GetPixel(
                    area.Left + x * (area.Width - 1) / (Steps - 1),
                    area.Top + y * (area.Height - 1) / (Steps - 1));
                if (Math.Abs(c.R - first.R) > Tolerance || Math.Abs(c.G - first.G) > Tolerance || Math.Abs(c.B - first.B) > Tolerance)
                    return false;
            }
        }
        return true;
    }

    static Bitmap CopyFromScreen(IntPtr hwnd, bool hasCrop, double xFrac, double yFrac, double wFrac, double hFrac)
    {
        if (!WindowFocus.TryForeground(hwnd))
            throw new Exception("Could not bring Roblox window to the front");
        Rectangle area = CaptureArea(hwnd, hasCrop, xFrac, yFrac, wFrac, hFrac);
        Bitmap bitmap = null;
        for (int attempt = 0; attempt < 2; attempt++)
        {
            Thread.Sleep(attempt == 0 ? 200 : 350);
            if (bitmap != null) bitmap.Dispose();
            bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(bitmap))
            {
                g.CopyFromScreen(area.Left, area.Top, 0, 0, area.Size, CopyPixelOperation.SourceCopy);
            }
            if (!IsBlank(bitmap)) break;
        }
        return bitmap;
    }

    static IntPtr MainWindowOf(int pid)
    {
        IntPtr hwnd = WindowFocus.LargestWindowOf(pid);
        if (hwnd != IntPtr.Zero) return hwnd;
        hwnd = HiddenWindows.Of(pid);
        if (hwnd != IntPtr.Zero) return hwnd;

        Process process;
        try { process = Process.GetProcessById(pid); }
        catch { throw new Exception("Process not found"); }
        using (process)
        {
            hwnd = process.MainWindowHandle;
            if (hwnd == IntPtr.Zero) throw new Exception("Roblox window not found");
            return hwnd;
        }
    }

    static Rectangle CaptureArea(IntPtr hwnd, bool hasCrop, double xFrac, double yFrac, double wFrac, double hFrac)
    {
        RECT r;
        if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0
            && !GetWindowRect(hwnd, out r))
            throw new Exception("Could not read Roblox window bounds");

        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        if (width <= 0 || height <= 0) throw new Exception("Roblox window has invalid bounds");
        if (!hasCrop) return new Rectangle(r.Left, r.Top, width, height);

        int cx = Clamp((int)(Fraction(xFrac) * width), 0, width - 1);
        int cy = Clamp((int)(Fraction(yFrac) * height), 0, height - 1);
        int cw = Clamp((int)(Fraction(wFrac) * width), 1, width - cx);
        int ch = Clamp((int)(Fraction(hFrac) * height), 1, height - cy);
        return new Rectangle(r.Left + cx, r.Top + cy, cw, ch);
    }

    static double Fraction(double v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
    static int Clamp(int v, int min, int max) { return v < min ? min : (v > max ? max : v); }
}
