using Atds.Studio.RVC.Core;
using Xunit;

namespace Atds.Studio.RVC.Core.Tests;

public sealed class NoiseReductionTests
{
    private static float Rms(float[] b, int start, int len)
    {
        double s = 0; for (int i = start; i < start + len; i++) s += b[i] * b[i];
        return (float)Math.Sqrt(s / len);
    }

    [Fact]
    public void NoiseReduction_SuppressesPureNoise()
    {
        int sr = 48000, n = sr; // 1s
        var rnd = new Random(7);
        var input = new float[n];
        for (int i = 0; i < n; i++) input[i] = (float)(rnd.NextDouble() * 2 - 1) * 0.1f;

        var off = new VoiceProcessor(sr);
        off.Parameters = new VoiceParameters { NoiseReduction = 0f };
        var outOff = new float[n];
        off.Process(input, outOff);
        double rmsOff = Rms(outOff, sr / 2, sr / 2);

        var on = new VoiceProcessor(sr);
        on.Parameters = new VoiceParameters { NoiseReduction = 0.9f };
        var outOn = new float[n];
        on.Process(input, outOn);
        double rmsOn = Rms(outOn, sr / 2, sr / 2);

        // NR must cut the noise floor substantially (ignore AGC loudness: compare to off-path).
        Assert.True(rmsOn < rmsOff * 0.7, $"noise not suppressed: on={rmsOn:F4} off={rmsOff:F4}");
    }

    [Fact]
    public void NoiseReduction_MaxStrength_Aggressive()
    {
        int sr = 48000, n = sr;
        var rnd = new Random(11);
        var input = new float[n];
        for (int i = 0; i < n; i++) input[i] = (float)(rnd.NextDouble() * 2 - 1) * 0.1f;

        var off = new VoiceProcessor(sr);
        off.Parameters = new VoiceParameters { NoiseReduction = 0f };
        var outOff = new float[n];
        off.Process(input, outOff);
        double rmsOff = Rms(outOff, sr / 2, sr / 2);

        var on = new VoiceProcessor(sr);
        on.Parameters = new VoiceParameters { NoiseReduction = 1.0f }; // max
        var outOn = new float[n];
        on.Process(input, outOn);
        double rmsOn = Rms(outOn, sr / 2, sr / 2);

        // at max strength, noise should be strongly suppressed (< 35% of off-path)
        Assert.True(rmsOn < rmsOff * 0.35, $"max NR too weak: on={rmsOn:F4} off={rmsOff:F4}");
    }

    [Fact]
    public void NoiseReduction_PreservesTone()
    {
        int sr = 48000, n = sr;
        var input = new float[n];
        for (int i = 0; i < n; i++) input[i] = 0.3f * MathF.Sin(2f * MathF.PI * 200f * i / sr);

        var on = new VoiceProcessor(sr);
        on.Parameters = new VoiceParameters { NoiseReduction = 0.9f };
        var outOn = new float[n];
        on.Process(input, outOn);
        // steady-state tone should survive (AGC may boost, but not kill the tone)
        double rms = Rms(outOn, sr / 2, sr / 2);
        Assert.True(rms > 0.05, $"tone was suppressed: rms={rms:F4}");
    }
}