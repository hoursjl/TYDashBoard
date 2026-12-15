"use strict";

const frameTypeSource = String.raw`
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class DesktopBoardFrameSurface {
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct Size { public int Width, Height; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] private struct Blend { public byte Op, Flags, Alpha, Format; }
    [StructLayout(LayoutKind.Sequential)] private struct DibHeader {
        public uint Size;
        public int Width, Height;
        public ushort Planes, Bits;
        public uint Compression, ImageSize;
        public int XPels, YPels;
        public uint Used, Important;
    }

    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr screen, IntPtr destination, ref Size size, IntPtr memory, ref Point source, uint key, ref Blend blend, uint flags);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref DibHeader header, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);

    public static string Present(long handle, uint owner, byte[] png, bool reset) {
        var hwnd = new IntPtr(handle);
        uint process;
        if (GetWindowThreadProcessId(hwnd, out process) == 0 || process != owner || !IsWindowVisible(hwnd)) return "skip-window-changed";
        Rect bounds;
        if (!GetWindowRect(hwnd, out bounds)) return "skip-window-changed";
        int width = bounds.Right - bounds.Left, height = bounds.Bottom - bounds.Top;
        if (width < 1 || height < 1 || width > 8192 || height > 8192 || (long)width * height > 16777216) return "unsupported-bounds";
        if (png.Length < 24 || png.Length > 16 * 1024 * 1024) return "unsupported-frame";
        if (PngInt(png, 16) != width || PngInt(png, 20) != height) return "skip-frame-size";
        using (var stream = new MemoryStream(png, false))
        using (var image = new Bitmap(stream))
        using (var frame = new Bitmap(width, height, PixelFormat.Format32bppPArgb)) {
            if (image.Width != width || image.Height != height) return "skip-frame-size";
            using (var graphics = Graphics.FromImage(frame)) {
                graphics.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
                graphics.DrawImageUnscaled(image, 0, 0);
            }
            return Submit(hwnd, owner, frame, reset);
        }
    }

    private static int PngInt(byte[] png, int position) {
        return (png[position] << 24) | (png[position + 1] << 16) | (png[position + 2] << 8) | png[position + 3];
    }

    private static string Submit(IntPtr hwnd, uint owner, Bitmap frame, bool reset) {
        IntPtr screen = GetDC(IntPtr.Zero);
        IntPtr dc = IntPtr.Zero, bitmap = IntPtr.Zero, previous = IntPtr.Zero;
        try {
            if (screen == IntPtr.Zero) return "screen-dc-unavailable";
            dc = CreateCompatibleDC(screen);
            var header = new DibHeader { Size = 40, Width = frame.Width, Height = -frame.Height, Planes = 1, Bits = 32 };
            IntPtr bits;
            bitmap = CreateDIBSection(screen, ref header, 0, out bits, IntPtr.Zero, 0);
            if (dc == IntPtr.Zero || bitmap == IntPtr.Zero || bits == IntPtr.Zero) return "layer-dib-unavailable";
            previous = SelectObject(dc, bitmap);
            if (previous == IntPtr.Zero || previous == new IntPtr(-1)) return "layer-dib-select-failed";
            var sourceFrame = frame.LockBits(new Rectangle(0, 0, frame.Width, frame.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
            try {
                int stride = frame.Width * 4;
                if (sourceFrame.Stride != stride) return "layer-dib-stride";
                var pixels = new byte[stride * frame.Height];
                Marshal.Copy(sourceFrame.Scan0, pixels, 0, pixels.Length);
                Marshal.Copy(pixels, 0, bits, pixels.Length);
            } finally { frame.UnlockBits(sourceFrame); }
            uint process;
            Rect bounds;
            if (GetWindowThreadProcessId(hwnd, out process) == 0 || process != owner || !IsWindowVisible(hwnd) || !GetWindowRect(hwnd, out bounds) ||
                bounds.Right - bounds.Left != frame.Width || bounds.Bottom - bounds.Top != frame.Height) return "skip-window-changed";
            const long layered = 0x00080000;
            const int extendedStyle = -20;
            long before = GetWindowLongPtr(hwnd, extendedStyle).ToInt64();
            if (reset && (before & layered) != 0) SetWindowLongPtr(hwnd, extendedStyle, new IntPtr(before & ~layered));
            if (reset || (before & layered) == 0) SetWindowLongPtr(hwnd, extendedStyle, new IntPtr(before | layered));
            var size = new Size { Width = frame.Width, Height = frame.Height };
            var source = new Point();
            var blend = new Blend { Alpha = 255, Format = 1 };
            if (UpdateLayeredWindow(hwnd, screen, IntPtr.Zero, ref size, dc, ref source, 0, ref blend, 2)) return "presented";
            int error = Marshal.GetLastWin32Error();
            if ((before & layered) == 0) SetWindowLongPtr(hwnd, extendedStyle, new IntPtr(before));
            return "layer-update-" + error;
        } finally {
            if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(dc, previous);
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (dc != IntPtr.Zero) DeleteDC(dc);
            if (screen != IntPtr.Zero) ReleaseDC(IntPtr.Zero, screen);
        }
    }
}
`;

module.exports = { frameTypeSource };
