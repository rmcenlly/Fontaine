<#
.SYNOPSIS
  Writes the M5b bench PDF: 100 pages, deterministic, offline, licence-free. No library: a PDF is
  objects plus a byte-offset table, written here directly.

  Pages mix three kinds, so a viewer's cost shows on each:
    - dense text in the standard fonts (Helvetica, Times, Courier; nothing embedded),
    - vector pages (a ruled table, line art built from Bézier curves),
    - a large embedded RGB image (1600x1200, Flate-compressed) on every tenth page, each different.

.EXAMPLE
  pwsh scripts/bench/make-pdf.ps1 -Out "$env:TEMP/fontaine-bench/bench-100.pdf"
#>
param(
  [string] $Out = "$env:TEMP/fontaine-bench/bench-100.pdf",
  [int] $Pages = 100
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;

public static class BenchPdf {
    static readonly string[] Words = (
        "the quick brown fox jumps over lazy dog editor window file folder search index card catalogue " +
        "theme session note backup preview render scroll line column encoding branch commit stash merge " +
        "table figure section chapter page measure budget memory startup paint frame cursor selection " +
        "keyboard command palette status explorer drawer inquire acquire fontaine paper ink brass").Split(' ');

    public static void Write(string path, int pages) {
        var objs = new List<byte[]>();
        Func<string, int> add = s => { objs.Add(Encoding.ASCII.GetBytes(s)); return objs.Count; };
        Func<byte[], int> addRaw = b => { objs.Add(b); return objs.Count; };

        add("<< /Type /Catalog /Pages 2 0 R >>");   // 1
        add("PAGES");                                // 2, filled in at the end
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");      // 3
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");    // 4
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");        // 5
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"); // 6

        var rng = new Random(42);
        var kids = new List<int>();
        for (int p = 1; p <= pages; p++) {
            string content;
            string xobj = "";
            if (p % 10 == 0) {
                int img = addRaw(Image(1600, 1200, p));
                xobj = " /XObject << /Im1 " + img + " 0 R >>";
                content = "BT /F4 18 Tf 72 740 Td (Figure " + (p / 10) + ": generated image, page " + p + ") Tj ET\n" +
                          "q 468 0 0 351 72 360 cm /Im1 Do Q\n" + Paragraphs(rng, 300, 4, "/F4", 11);
            } else if (p % 10 == 5) {
                content = Vector(p, rng);
            } else {
                string font = new[] { "/F3", "/F4", "/F5" }[p % 3];
                content = "BT /F6 20 Tf 72 742 Td (Section " + p + ") Tj ET\n" + Paragraphs(rng, 720, 52, font, font == "/F5" ? 9 : 10);
            }
            content += "BT /F3 9 Tf 300 30 Td (" + p + ") Tj ET\n";
            byte[] cbytes = Encoding.ASCII.GetBytes(content);
            int stream = addRaw(Stream("", cbytes));
            kids.Add(add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents " + stream + " 0 R " +
                "/Resources << /Font << /F3 3 0 R /F4 4 0 R /F5 5 0 R /F6 6 0 R >>" + xobj + " >> >>"));
        }
        var k = new StringBuilder();
        foreach (var id in kids) k.Append(id).Append(" 0 R ");
        objs[1] = Encoding.ASCII.GetBytes("<< /Type /Pages /Count " + kids.Count + " /Kids [" + k + "] >>");

        using (var fs = File.Create(path)) {
            var head = Encoding.ASCII.GetBytes("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
            fs.Write(head, 0, head.Length);
            var offsets = new long[objs.Count + 1];
            for (int i = 0; i < objs.Count; i++) {
                offsets[i + 1] = fs.Position;
                var pre = Encoding.ASCII.GetBytes((i + 1) + " 0 obj\n");
                fs.Write(pre, 0, pre.Length);
                fs.Write(objs[i], 0, objs[i].Length);
                var post = Encoding.ASCII.GetBytes("\nendobj\n");
                fs.Write(post, 0, post.Length);
            }
            long xref = fs.Position;
            var sb = new StringBuilder();
            sb.Append("xref\n0 ").Append(objs.Count + 1).Append("\n0000000000 65535 f \n");
            for (int i = 1; i <= objs.Count; i++) sb.Append(offsets[i].ToString("D10")).Append(" 00000 n \n");
            sb.Append("trailer\n<< /Size ").Append(objs.Count + 1).Append(" /Root 1 0 R >>\nstartxref\n").Append(xref).Append("\n%%EOF\n");
            var tail = Encoding.ASCII.GetBytes(sb.ToString());
            fs.Write(tail, 0, tail.Length);
        }
    }

    static byte[] Stream(string dict, byte[] data) {
        var head = Encoding.ASCII.GetBytes("<< /Length " + data.Length + dict + " >>\nstream\n");
        var tail = Encoding.ASCII.GetBytes("\nendstream");
        var all = new byte[head.Length + data.Length + tail.Length];
        Buffer.BlockCopy(head, 0, all, 0, head.Length);
        Buffer.BlockCopy(data, 0, all, head.Length, data.Length);
        Buffer.BlockCopy(tail, 0, all, head.Length + data.Length, tail.Length);
        return all;
    }

    static string Paragraphs(Random rng, int top, int lines, string font, int size) {
        var sb = new StringBuilder();
        sb.Append("BT ").Append(font).Append(' ').Append(size).Append(" Tf ").Append(size + 3).Append(" TL 72 ").Append(top).Append(" Td\n");
        for (int l = 0; l < lines; l++) {
            var line = new StringBuilder();
            int target = size >= 11 ? 80 : 92;
            while (line.Length < target) line.Append(Words[rng.Next(Words.Length)]).Append(' ');
            sb.Append('(').Append(line.ToString().TrimEnd()).Append(") '\n");
        }
        sb.Append("ET\n");
        return sb.ToString();
    }

    static string Vector(int p, Random rng) {
        var sb = new StringBuilder();
        sb.Append("BT /F6 20 Tf 72 742 Td (Table and line art, page ").Append(p).Append(") Tj ET\n");
        // A ruled 6 x 18 table with numbers in it.
        sb.Append("0.6 w 0.2 0.2 0.2 RG\n");
        for (int r = 0; r <= 18; r++) sb.Append("72 ").Append(700 - r * 18).Append(" m 540 ").Append(700 - r * 18).Append(" l S\n");
        for (int c = 0; c <= 6; c++) sb.Append(72 + c * 78).Append(" 700 m ").Append(72 + c * 78).Append(" 376 l S\n");
        sb.Append("BT /F5 9 Tf\n");
        for (int r = 0; r < 18; r++)
            for (int c = 0; c < 6; c++)
                sb.Append("1 0 0 1 ").Append(78 + c * 78).Append(' ').Append(687 - r * 18).Append(" Tm (").Append(rng.Next(100000)).Append(") Tj\n");
        sb.Append("ET\n");
        // Line art: rings of Bézier curves.
        sb.Append("0.8 w\n");
        for (int i = 0; i < 40; i++) {
            double cx = 306, cy = 200, rad = 20 + i * 3.4, k = 0.5523 * rad;
            sb.AppendFormat(System.Globalization.CultureInfo.InvariantCulture,
                "{0:0.##} {1:0.##} {2:0.##} RG {3:0.##} {4:0.##} m {3:0.##} {5:0.##} {6:0.##} {7:0.##} {8:0.##} {7:0.##} c " +
                "{9:0.##} {7:0.##} {10:0.##} {5:0.##} {10:0.##} {4:0.##} c {10:0.##} {11:0.##} {9:0.##} {12:0.##} {8:0.##} {12:0.##} c " +
                "{6:0.##} {12:0.##} {3:0.##} {11:0.##} {3:0.##} {4:0.##} c S\n",
                (i * 7 % 40) / 40.0, (i * 3 % 40) / 40.0, 0.5,
                cx + rad, cy, cy + k, cx + k, cy + rad, cx, cx - k, cx - rad, cy - k, cy - rad);
        }
        return sb.ToString();
    }

    static byte[] Image(int w, int h, int seed) {
        var raw = new byte[(w * 3 + 0) * h];
        int i = 0;
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++) {
                raw[i++] = (byte)((x * 255 / w + seed * 13) & 255);
                raw[i++] = (byte)((y * 255 / h + seed * 7) & 255);
                raw[i++] = (byte)(((((x >> 5) ^ (y >> 5)) & 1) * 150 + seed * 29) & 255);
            }
        byte[] packed;
        using (var ms = new MemoryStream()) {
            using (var z = new ZLibStream(ms, CompressionLevel.Optimal, true)) z.Write(raw, 0, raw.Length);
            packed = ms.ToArray();
        }
        return Stream(" /Type /XObject /Subtype /Image /Width " + w + " /Height " + h +
            " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode", packed);
    }
}
'@

$full = [IO.Path]::GetFullPath($Out)
New-Item -ItemType Directory -Force (Split-Path $full) | Out-Null
[BenchPdf]::Write($full, $Pages)
$size = (Get-Item $full).Length
Write-Host ("Wrote {0} ({1} pages, {2:N1} MB)" -f $full, $Pages, ($size / 1MB))
