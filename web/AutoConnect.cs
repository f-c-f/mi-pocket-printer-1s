using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("口袋冲印室 · 1S 自动识别")]
[assembly: AssemblyDescription("从 Windows 已配对的蓝牙设备中查找米家口袋照片打印机，打开本地网页。")]
[assembly: AssemblyVersion("6.1.0.0")]
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

internal static class AutoConnect
{
    internal const string PageName = "Mi1S-Direct-v6.html";
    private const string Title = "口袋冲印室 · 1S";

    [StructLayout(LayoutKind.Sequential)]
    internal struct Search {
        public int Size, Authenticated, Remembered, Unknown, Connected, Inquiry;
        public byte Timeout;
        public IntPtr Radio;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct SystemTime {
        public ushort Year, Month, DayOfWeek, Day, Hour, Minute, Second, Milliseconds;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct Device {
        public int Size;
        public ulong Address;
        public uint Class;
        public int Connected, Remembered, Paired;
        public SystemTime LastSeen, LastUsed;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 248)] public string Name;
    }

    [DllImport("bthprops.cpl", SetLastError = true)]
    private static extern IntPtr BluetoothFindFirstDevice(ref Search query, ref Device device);
    [DllImport("bthprops.cpl", SetLastError = true)]
    private static extern bool BluetoothFindNextDevice(IntPtr cursor, ref Device device);
    [DllImport("bthprops.cpl")]
    private static extern bool BluetoothFindDeviceClose(IntPtr cursor);

    internal static IEnumerable<Device> PairedDevices() {
        // fIssueInquiry stays false. Only the existing Windows pairing records are needed.
        var query = new Search { Size = Marshal.SizeOf(typeof(Search)), Authenticated = 1 };
        int size = Marshal.SizeOf(typeof(Device));
        var device = new Device { Size = size };
        IntPtr cursor = BluetoothFindFirstDevice(ref query, ref device);
        if (cursor == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error != 259) throw new Win32Exception(error);
            yield break;
        }
        try {
            do {
                yield return device;
                device = new Device { Size = size };
            } while (BluetoothFindNextDevice(cursor, ref device));
            int end = Marshal.GetLastWin32Error();
            if (end != 0 && end != 259) throw new Win32Exception(end);
        } finally {
            BluetoothFindDeviceClose(cursor);
        }
    }

    internal static string FindAddress(IEnumerable<Device> devices) {
        var addresses = new HashSet<ulong>();
        foreach (var item in devices) {
            if (item.Paired == 0 || item.Address == 0 || item.Address >= 0xFFFFFFFFFFFFUL) continue;
            var name = String.Concat((item.Name ?? "").Where(c => !Char.IsWhiteSpace(c))).ToUpperInvariant();
            if (System.Text.RegularExpressions.Regex.IsMatch(name,
                    @"^(?:(?:米家|小米)口袋(?:照片)?打印机(?:1S)?|(?:MI|XIAOMI)(?:PORTABLE|POCKET)?PHOTOPRINTER1S)(?:[-_]?[0-9A-F]{4})?$"))
                addresses.Add(item.Address);
        }
        if (addresses.Count == 0)
            throw new InvalidOperationException("没有找到已配对的米家口袋打印机 1S。请打开电脑蓝牙，确认 Windows 蓝牙设置中已配对这台打印机，再重试。");
        if (addresses.Count != 1)
            throw new InvalidOperationException("找到了多个匹配的配对记录，未自动选择。请直接打开同目录的 HTML 网页，在浏览器中选定你的打印机。");
        return addresses.Single().ToString("X12");
    }

    internal static string LocalPage(string directory, string mac) {
        string path = Path.GetFullPath(Path.Combine(directory, PageName));
        var page = new Uri(path);
        if (!page.IsFile || page.IsUnc)
            throw new InvalidOperationException("请将整个压缩包解压到本机文件夹后再打开。");
        // Only hand the address to the original, offline HTML bundled in this release.
        using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("page.html"))
        using (var expected = new MemoryStream()) {
            data.CopyTo(expected);
            var file = new FileInfo(path);
            if (!file.Exists || file.Length != expected.Length ||
                !expected.ToArray().SequenceEqual(File.ReadAllBytes(path)))
                throw new InvalidOperationException("没有找到配套的 V6 网页，或内容已更改。请完整解压压缩包，将自动识别程序和原版 HTML 文件放在同一文件夹。");
        }
        return page.AbsoluteUri + "#mi1s=" + mac;
    }

    internal static string Browser() {
        const string key = @"HKEY_CURRENT_USER\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice";
        var choice = Registry.GetValue(key, "ProgId", "") as string ?? "";
        var paths = new[] { @"Google\Chrome\Application\chrome.exe", @"Microsoft\Edge\Application\msedge.exe" };
        if (choice.StartsWith("MSEdge", StringComparison.OrdinalIgnoreCase)) Array.Reverse(paths);
        foreach (string relative in paths) {
            foreach (var folder in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData }) {
                string root = Environment.GetFolderPath(folder);
                if (root.Length == 0) continue;
                string file = Path.Combine(root, relative);
                if (File.Exists(file)) return file;
            }
        }
        throw new InvalidOperationException("未在常用安装位置找到 Chrome 或 Edge。请直接用新版 Chrome 或 Edge 打开同目录的 HTML 网页。");
    }

    [STAThread]
    private static void Main() {
        Application.EnableVisualStyles();
        for (;;) {
            try {
                var url = LocalPage(AppDomain.CurrentDomain.BaseDirectory, FindAddress(PairedDevices()));
                var start = new ProcessStartInfo(Browser(), "\"" + url + "\"") { UseShellExecute = false };
                using (Process process = Process.Start(start)) { }
                return;
            } catch (Exception error) {
                string message = error is InvalidOperationException ? error.Message :
                    "无法读取 Windows 蓝牙记录或打开网页。请确认蓝牙已打开，并已完整解压文件。\n\n" + error.Message;
                if (MessageBox.Show(message, Title, MessageBoxButtons.RetryCancel, MessageBoxIcon.Information) != DialogResult.Retry) return;
            }
        }
    }
}
