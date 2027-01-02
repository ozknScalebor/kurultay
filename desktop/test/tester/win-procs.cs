// The programs of a Windows computer as /proc tells them on Linux (win-proc.mjs): one line each – pid, parent, command
// line, folder, environment (the last three in base64) – and "suspend <pid>", "resume <pid>" (SIGSTOP and SIGCONT there).
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

class Procs {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public IntPtr Exit, Peb, Affinity, Priority, Pid, Parent; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int kind, ref Basic b, int size, out int got);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr at, byte[] into, IntPtr size, out IntPtr got);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  static byte[] Read(IntPtr h, long at, int size) {
    byte[] b = new byte[size]; IntPtr got;
    return ReadProcessMemory(h, new IntPtr(at), b, new IntPtr(size), out got) ? b : null;
  }
  static long Pointer(IntPtr h, long at) { byte[] b = Read(h, at, 8); return b == null ? 0 : BitConverter.ToInt64(b, 0); }
  static string Words(IntPtr h, long at) {
    byte[] n = Read(h, at, 2);
    if (n == null) return "";
    int size = BitConverter.ToUInt16(n, 0);
    byte[] b = size == 0 ? null : Read(h, Pointer(h, at + 8), size);
    return b == null ? "" : Encoding.Unicode.GetString(b);
  }
  static string B(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s)); }

  static int Main(string[] a) {
    if (a.Length == 2) {
      IntPtr one = OpenProcess(0x0800, false, int.Parse(a[1]));
      if (one == IntPtr.Zero) return 1;
      int r = a[0] == "suspend" ? NtSuspendProcess(one) : NtResumeProcess(one);
      CloseHandle(one);
      return r == 0 ? 0 : 1;
    }
    StringBuilder o = new StringBuilder();
    foreach (Process p in Process.GetProcesses()) {
      IntPtr h = OpenProcess(0x0410, false, p.Id);
      if (h == IntPtr.Zero) continue;
      try {
        Basic b = new Basic(); int got;
        if (NtQueryInformationProcess(h, 0, ref b, Marshal.SizeOf(b), out got) != 0) continue;
        long pars = b.Peb == IntPtr.Zero ? 0 : Pointer(h, b.Peb.ToInt64() + 0x20);
        if (pars == 0) continue;
        string env = "";
        byte[] size = Read(h, pars + 0x3F0, 8);
        long n = size == null ? 0 : BitConverter.ToInt64(size, 0);
        if (n > 0 && n < 1 << 20) { byte[] e = Read(h, Pointer(h, pars + 0x80), (int)n); if (e != null) env = Encoding.Unicode.GetString(e).TrimEnd('\0'); }
        o.Append(p.Id).Append('\t').Append(b.Parent.ToInt64()).Append('\t').Append(B(Words(h, pars + 0x70))).Append('\t').Append(B(Words(h, pars + 0x38))).Append('\t').Append(B(env)).Append('\n');
      } catch (Exception) { /* ended meanwhile */ } finally { CloseHandle(h); }
    }
    Console.Write(o.ToString());
    return 0;
  }
}
