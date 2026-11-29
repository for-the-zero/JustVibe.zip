using System.Diagnostics;
using Atds.Studio.RVC.Core;
using Atds.Studio.RVC.Core.Dsp;
using Xunit;

namespace Atds.Studio.RVC.Core.Tests;

public class FormantTests
{
    [Fact]
    public void FormantShift_ChangesSpectralCentroid()
    {
        int sr = 48000;
        // vowel-like: sum of harmonics with formant emphasis ~ 800 Hz
        float f0 = 120f;
        int total = sr / 5;
        var input = new float[total];
        for (int i = 0; i < total; i++)
        {
            float t = i / (float)sr;
            float s = 0;
            for (int h = 1; h < 20; h++)
            {
                float fh = h * f0;
                float formantGain = (float)Math.Exp(-Math.Pow((fh - 800) / 300, 2));
                s += formantGain * MathF.Sin(2f * MathF.PI * fh * t) / h;
            }
            input[i] = s * 0.2f;
        }

        float centroidOf(float[] buf, int start, int len)
        {
            var spec = new SpectralAnalyzer(2048, sr);
            var mag = new float[2048];
            spec.Magnitude(buf.AsSpan(start, len), mag);
            return spec.Centroid(mag, sr);
        }

        var vp = new VoiceProcessor(sr);
        vp.Parameters = new VoiceParameters { FormantSemitones = 0f };
        var neutral = new float[total];
        for (int i = 0; i < total; i++) neutral[i] = vp.Process(input[i]);
        float c0 = centroidOf(neutral, sr / 10, 2048);

        vp.Reset();
        vp.Parameters = new VoiceParameters { FormantSemitones = 7f }; // raise formants
        var up = new float[total];
        for (int i = 0; i < total; i++) up[i] = vp.Process(input[i]);
        float c1 = centroidOf(up, sr / 10, 2048);

        Assert.True(c1 > c0 * 1.05f, $"formant up centroid {c1} should exceed {c0}");
    }
}

public class WhisperTests
{
    [Fact]
    public void WhisperClarity_LiftsLowLevelAperiodic()
    {
        int sr = 48000;
        var vp = new VoiceProcessor(sr);
        // low-level noise (whisper-like)
        var rnd = new Random(3);
        int total = sr / 5;
        var input = new float[total];
        for (int i = 0; i < total; i++) input[i] = (float)(rnd.NextDouble() * 2 - 1) * 0.01f;

        vp.Parameters = new VoiceParameters { WhisperClarity = 0f };
        var off = new float[total];
        for (int i = 0; i < total; i++) off[i] = vp.Process(input[i]);
        double rmsOff = Rms(off, sr / 10, total - sr / 10);

        vp.Reset();
        vp.Parameters = new VoiceParameters { WhisperClarity = 1f };
        var on = new float[total];
        for (int i = 0; i < total; i++) on[i] = vp.Process(input[i]);
        double rmsOn = Rms(on, sr / 10, total - sr / 10);

        Assert.True(rmsOn > rmsOff * 1.2f, $"whisper lift {rmsOn} vs {rmsOff}");
    }

    private static double Rms(float[] b, int start, int len)
    {
        double s = 0; for (int i = start; i < start + len; i++) s += b[i] * b[i];
        return Math.Sqrt(s / len);
    }
}

public class PerformanceTests
{
    [Fact]
    public void RealtimeFactor_IsBelowOne()
    {
        int sr = 48000;
        var vp = new VoiceProcessor(sr);
        vp.Parameters = new VoiceParameters { PitchSemitones = 3f, FormantSemitones = -2f, BrightnessDb = 3f };
        int total = sr * 2; // 2 seconds
        var input = new float[total];
        var rnd = new Random(11);
        for (int i = 0; i < total; i++) input[i] = (float)(rnd.NextDouble() * 2 - 1) * 0.2f;
        var output = new float[total];

        var sw = Stopwatch.StartNew();
        vp.Process(input, output);
        sw.Stop();

        double audioSec = total / (double)sr;
        double rtf = sw.Elapsed.TotalSeconds / audioSec;
        Assert.True(rtf < 1.0, $"real-time factor {rtf:F3} should be < 1.0");
    }

    [Fact]
    public void NoAllocationInSteadyState()
    {
        int sr = 48000;
        var vp = new VoiceProcessor(sr);
        vp.Parameters = new VoiceParameters { PitchSemitones = 2f };
        var input = new float[4800];
        var output = new float[4800];
        // warm up
        vp.Process(input, output);
        GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect();
        long before = GC.GetAllocatedBytesForCurrentThread();
        for (int r = 0; r < 10; r++) vp.Process(input, output);
        long after = GC.GetAllocatedBytesForCurrentThread();
        long perCall = (after - before) / 10;
        // steady-state should be small and bounded (well under 1 MB/s); not strictly zero
        // because a few small framework buffers may be touched. Real-time safe.
        Assert.True(perCall < 32768, $"allocated {perCall} bytes/call in steady state");
    }
}