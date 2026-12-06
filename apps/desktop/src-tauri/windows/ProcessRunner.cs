using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace DocPilot.Setup {
    // The job dies with its owning helper, including when NSIS stops that helper.
    public sealed class ProcessJob : IDisposable {
        IntPtr handle;
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [StructLayout(LayoutKind.Sequential)] struct Limits {
            public long ProcessTime, JobTime;
            public uint Flags;
            public UIntPtr MinWorkingSet, MaxWorkingSet;
            public uint ActiveProcesses;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)] struct IoCounters {
            public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        }
        [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
            public Limits Basic;
            public IoCounters Io;
            public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        public ProcessJob() {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return;
            handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
            var limits = new ExtendedLimits();
            limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            int length = Marshal.SizeOf(limits);
            IntPtr data = Marshal.AllocHGlobal(length);
            try {
                Marshal.StructureToPtr(limits, data, false);
                if (!SetInformationJobObject(handle, 9, data, (uint)length)) {
                    int error = Marshal.GetLastWin32Error();
                    Dispose();
                    throw new System.ComponentModel.Win32Exception(error);
                }
            } finally { Marshal.FreeHGlobal(data); }
        }
        public void Assign(Process process) {
            if (handle != IntPtr.Zero && !AssignProcessToJobObject(handle, process.Handle))
                throw new System.ComponentModel.Win32Exception();
        }
        public void Dispose() {
            if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; }
        }
    }

    public static class ProcessRunner {
        // Windows command-line quoting must preserve spaces, embedded quotes and
        // backslashes before a closing quote. No shell interprets these arguments.
        public static string Quote(string value) {
            var result = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in value) {
                if (c == '\\') { slashes++; continue; }
                if (c == '"') result.Append('\\', slashes * 2 + 1);
                else result.Append('\\', slashes);
                result.Append(c);
                slashes = 0;
            }
            result.Append('\\', slashes * 2);
            return result.Append('"').ToString();
        }
        public static int Run(string executable, string[] arguments, string directory, int timeoutSeconds) {
            var quoted = new string[arguments.Length];
            for (int i = 0; i < arguments.Length; i++) quoted[i] = Quote(arguments[i]);
            var start = new ProcessStartInfo(executable, string.Join(" ", quoted));
            start.WorkingDirectory = directory;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WindowStyle = ProcessWindowStyle.Hidden;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.RedirectStandardInput = true;
            start.StandardOutputEncoding = Encoding.UTF8;
            start.StandardErrorEncoding = Encoding.UTF8;
            var lines = new ConcurrentQueue<string>();
            using (var job = new ProcessJob())
            using (var process = new Process()) {
                process.StartInfo = start;
                process.OutputDataReceived += (sender, e) => { if (e.Data != null) lines.Enqueue(e.Data); };
                process.ErrorDataReceived += (sender, e) => { if (e.Data != null) lines.Enqueue(e.Data); };
                try {
                    if (!process.Start()) throw new Exception("Process could not start: " + executable);
                    job.Assign(process);
                    process.StandardInput.Close();
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                    var timer = Stopwatch.StartNew();
                    while (!process.WaitForExit(100)) {
                        Drain(lines);
                        if (timer.Elapsed.TotalSeconds >= timeoutSeconds)
                            throw new TimeoutException("Installation exceeded " + timeoutSeconds + " seconds: " + executable);
                    }
                    // Closing the job also closes pipes inherited by lingering descendants.
                    job.Dispose();
                    process.WaitForExit();
                    Drain(lines);
                    return process.ExitCode;
                } finally {
                    job.Dispose();
                    try { if (process.Id > 0 && !process.HasExited) process.Kill(); }
                    catch (InvalidOperationException) { /* Process never started. */ }
                }
            }
        }
        static void Drain(ConcurrentQueue<string> lines) {
            string line;
            while (lines.TryDequeue(out line)) {
                // Keep terminal escape sequences out of the NSIS details control.
                Console.WriteLine(System.Text.RegularExpressions.Regex.Replace(line, "\u001b\\[[0-?]*[ -/]*[@-~]", ""));
            }
        }
    }
}
