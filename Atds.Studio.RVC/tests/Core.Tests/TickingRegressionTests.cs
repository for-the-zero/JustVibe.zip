using Atds.Studio.RVC.Core;
using Xunit;

namespace Atds.Studio.RVC.Core.Tests;

/// <summary>
/// Regression for the "哒哒哒" periodic ticking: caused by the phase-vocoder breaking
/// Hermitian symmetry, so the real-part-only ISTFT produced frame-rate discontinuities.
/// A clean pitched tone must be smooth (no large sample-to-sample jumps at hop boundaries).
/// </summary>
public sealed class TickingRegressionTests
{
    [Fact]
    public void PitchShiftedTone_IsSmooth_NoFrameTicking()
    {
        int sr = 48000;
        float f0 = 200f;
        int total = sr / 2;
        var input = new float[total];
        for (int i = 0; i < total; i++)
            input[i] = MathF.Sin(2f * MathF.PI * f0 * i / sr) * 0.3f;

        var vp = new VoiceProcessor(sr, 1024);
        vp.Parameters = new VoiceParameters { PitchSemitones = 5f };
        var output = new float[total];
        for (int i = 0; i < total; i++) output[i] = vp.Process(input[i]);

        // Skip the STFT warm-up latency.
        int start = 2048;
        double maxDelta = 0;
        for (int i = start + 1; i < total; i++)
            maxDelta = Math.Max(maxDelta, Math.Abs(output[i] - output[i - 1]));

        // A clean tone at ~267 Hz, amplitude ~0.3: max per-sample delta is bounded.
        // Frame-rate ticking would create periodic spikes far above this.
        Assert.True(maxDelta < 0.25, $"max sample delta {maxDelta:F3} indicates ticking/discontinuity");
    }
}