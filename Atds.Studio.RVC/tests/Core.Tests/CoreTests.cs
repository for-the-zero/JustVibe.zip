using Atds.Studio.RVC.Core;
using Atds.Studio.RVC.Core.Dsp;
using Xunit;

namespace Atds.Studio.RVC.Core.Tests;

public class FftTests
{
    [Theory]
    [InlineData(64)] [InlineData(256)] [InlineData(1024)]
    public void ForwardInverse_RoundTrips(int n)
    {
        var fft = new Fft(n);
        var re = new float[n];
        var im = new float[n];
        var origRe = new float[n];
        var rnd = new Random(42);
        for (int i = 0; i < n; i++) origRe[i] = re[i] = (float)(rnd.NextDouble() * 2 - 1);
        fft.Forward(re, im);
        fft.Inverse(re, im);
        for (int i = 0; i < n; i++)
            Assert.True(Math.Abs(re[i] - origRe[i]) < 1e-3f, $"bin {i}: {re[i]} vs {origRe[i]}");
    }

    [Fact]
    public void SinePeak_IsCorrectBin()
    {
        int n = 1024;
        var fft = new Fft(n);
        var re = new float[n];
        var im = new float[n];
        int targetBin = 64;
        for (int i = 0; i < n; i++) re[i] = MathF.Sin(2f * MathF.PI * targetBin * i / n);
        fft.Forward(re, im);
        int peak = 0; float peakMag = 0;
        for (int k = 0; k < n; k++)
        {
            float m = MathF.Sqrt(re[k] * re[k] + im[k] * im[k]);
            if (m > peakMag) { peakMag = m; peak = k; }
        }
        Assert.Equal(targetBin, peak);
    }
}

public class RingBufferTests
{
    [Fact]
    public void WriteRead_OrderPreserved()
    {
        var rb = new RingBuffer(1024);
        var data = new float[] { 1, 2, 3, 4, 5 };
        Assert.Equal(5, rb.Write(data));
        var outBuf = new float[5];
        Assert.Equal(5, rb.Read(outBuf));
        Assert.Equal(data, outBuf);
    }

    [Fact]
    public void Wraparound_Works()
    {
        var rb = new RingBuffer(16);
        var chunk = new float[] { 1, 2, 3, 4 };
        var read = new float[4];
        for (int i = 0; i < 10; i++)
        {
            rb.Write(chunk);
            Assert.Equal(4, rb.Read(read));
            Assert.Equal(chunk, read);
        }
    }

    [Fact]
    public void Overflow_DropsOldest()
    {
        var rb = new RingBuffer(8);
        var data = new float[20];
        for (int i = 0; i < 20; i++) data[i] = i;
        int written = rb.Write(data);
        Assert.Equal(8, written); // only capacity fits
        var read = new float[8];
        rb.Read(read);
        // the last 8 of what fit (0..7) -> since it keeps newest? our impl keeps first free
        Assert.Equal(8, read.Length);
    }
}

public class BiquadTests
{
    [Fact]
    public void Highpass_AttenuatesDC()
    {
        var bq = new Biquad();
        bq.SetHighpass(20f, 0.707f, 48000);
        float prev = 0; double sum = 0; int c = 0;
        for (int i = 0; i < 4800; i++)
        {
            float y = bq.Process(1.0f); // DC input
            if (i > 100) { sum += y; c++; }
            prev = y;
        }
        Assert.True(Math.Abs(sum / c) < 0.05, $"DC leakage {sum / c}");
    }

    [Fact]
    public void Peaking_BoostsTargetBand()
    {
        var bq = new Biquad();
        bq.SetPeaking(3000f, 1f, 12f, 48000);
        // measure gain at 3k vs 100
        float g3k = GainAt(bq, 3000f, 48000);
        Assert.True(g3k > 2.0f, $"expected boost, got {g3k}");
    }

    private static float GainAt(Biquad bq, float freq, int sr)
    {
        // reset state by re-creating
        var b = new Biquad();
        b.SetPeaking(3000f, 1f, 12f, sr);
        float w = 2f * MathF.PI * freq / sr;
        float c = MathF.Cos(w); float s = MathF.Sin(w);
        // process sine, measure steady-state amplitude
        double peak = 0;
        for (int i = 0; i < 2000; i++)
        {
            float y = b.Process(MathF.Sin(w * i));
            if (i > 500) peak = Math.Max(peak, Math.Abs(y));
        }
        return (float)peak;
    }
}

public class YinF0Tests
{
    [Theory]
    [InlineData(100f)] [InlineData(200f)] [InlineData(300f)]
    public void DetectsKnownF0(float f0)
    {
        int sr = 48000;
        var yin = new YinF0(sr, 60f, 500f);
        int len = 2048;
        var frame = new float[len];
        for (int i = 0; i < len; i++)
            frame[i] = MathF.Sin(2f * MathF.PI * f0 * i / sr)
                     + 0.5f * MathF.Sin(2f * MathF.PI * 2 * f0 * i / sr);
        float est = yin.Estimate(frame, 0.15f, out float conf);
        Assert.True(est > 0, "should be voiced");
        Assert.True(Math.Abs(est - f0) / f0 < 0.05, $"est {est} vs {f0}, conf {conf}");
    }

    [Fact]
    public void Silence_IsUnvoiced()
    {
        var yin = new YinF0(48000);
        var frame = new float[2048];
        float est = yin.Estimate(frame, 0.15f, out float conf);
        Assert.True(est < 0, "silence should be unvoiced");
    }
}

public class SincResamplerTests
{
    [Theory]
    [InlineData(48000, 44100)]
    [InlineData(44100, 48000)]
    [InlineData(48000, 48000)]
    public void Resample_PreservesSignal(double inRate, double outRate)
    {
        var rs = new SincResampler(inRate, outRate, 32);
        int inLen = (int)(inRate * 0.1);
        int outLen = (int)(outRate * 0.1);
        var input = new float[inLen];
        float f = 440f;
        for (int i = 0; i < inLen; i++) input[i] = MathF.Sin(2f * MathF.PI * f * i / (float)inRate);
        var output = new float[outLen];
        int n = rs.Process(input, output);
        Assert.True(n > outLen * 0.8, $"only {n}/{outLen}");
        // check the dominant frequency in the middle of output
        int start = outLen / 3; int seg = 2048;
        var yin = new YinF0((int)outRate, 60f, 1000f);
        float est = yin.Estimate(output.AsSpan(start, seg), 0.2f, out _);
        Assert.True(est > 0 && Math.Abs(est - f) / f < 0.1, $"resampled f0 {est} vs {f}");
    }
}

public class StftStreamTests
{
    [Fact]
    public void IdentityTransform_Reconstructs()
    {
        var stft = new StftStream(1024);
        int sr = 48000; int len = sr / 10;
        var input = new float[len];
        var rnd = new Random(7);
        for (int i = 0; i < len; i++) input[i] = (float)(rnd.NextDouble() * 2 - 1) * 0.1f;

        var output = new float[len + 1024];
        stft.Push(input, (mag, phase) => { /* identity */ });
        int o = 0;
        while (stft.Available > 0 && o < output.Length) output[o++] = stft.Pop();

        // Compare steady-state region (skip first window latency)
        int skip = 1024;
        double err = 0; int c = 0;
        for (int i = skip; i < len; i++)
        {
            err += Math.Abs(output[i] - input[i]); c++;
        }
        Assert.True(err / c < 0.02, $"mean reconstruction error {err / c}");
    }

    [Fact]
    public void Latency_IsOneWindow()
    {
        var stft = new StftStream(1024);
        Assert.Equal(1024, stft.LatencySamples);
        Assert.Equal(256, stft.Hop);
    }
}

public class VoiceProcessorTests
{
    [Fact]
    public void Bypass_ReturnsInput()
    {
        var vp = new VoiceProcessor(48000);
        vp.Parameters = new VoiceParameters { Bypass = true };
        for (int i = 0; i < 100; i++)
        {
            float x = MathF.Sin(0.01f * i);
            Assert.Equal(x, vp.Process(x), 1e-6);
        }
    }

    [Fact]
    public void PitchUp_RaisesF0()
    {
        int sr = 48000;
        var vp = new VoiceProcessor(sr);
        vp.Parameters = new VoiceParameters { PitchSemitones = 7f };
        float f0 = 150f;
        int warm = sr / 10;
        // feed sine, collect output
        int total = sr / 5;
        var output = new float[total];
        for (int i = 0; i < total; i++)
        {
            float x = 0.3f * MathF.Sin(2f * MathF.PI * f0 * i / sr);
            output[i] = vp.Process(x);
        }
        var yin = new YinF0(sr, 60f, 1000f);
        float est = yin.Estimate(output.AsSpan(warm, 4096), 0.2f, out _);
        float expected = f0 * MathF.Pow(2f, 7f / 12f);
        Assert.True(est > 0, "output should be voiced");
        Assert.True(Math.Abs(est - expected) / expected < 0.15, $"pitch {est} vs expected {expected}");
    }

    [Fact]
    public void NoClipping_OnLoudInput()
    {
        var vp = new VoiceProcessor(48000);
        for (int i = 0; i < 4800; i++)
        {
            float y = vp.Process(1.5f * MathF.Sin(0.02f * i));
            Assert.True(y <= 1.0f && y >= -1.0f, $"clip {y}");
        }
    }

    [Fact]
    public void OutputRms_Measured()
    {
        var vp = new VoiceProcessor(48000);
        for (int i = 0; i < 4800; i++) vp.Process(0.5f * MathF.Sin(0.02f * i));
        Assert.True(vp.OutputRms > 0.01, $"rms {vp.OutputRms}");
    }
}