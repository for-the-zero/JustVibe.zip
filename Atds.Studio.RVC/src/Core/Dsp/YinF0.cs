namespace Atds.Studio.RVC.Core.Dsp;

/// <summary>
/// YIN fundamental-frequency estimator (de Cheveigné & Kawahara, 2002).
/// Difference function + cumulative mean normalized difference + absolute threshold.
/// Also exposes an aperiodicity / voiced-confidence measure from the CMNDF depth.
/// </summary>
public sealed class YinF0
{
    private readonly int _sampleRate;
    private readonly int _maxTau;
    private readonly int _minTau;
    private readonly float[] _diff;
    private readonly float[] _cmnd;

    public YinF0(int sampleRate, float minF0 = 60f, float maxF0 = 500f)
    {
        _sampleRate = sampleRate;
        _minTau = Math.Max(2, (int)(sampleRate / maxF0));
        _maxTau = Math.Min(sampleRate / 2, (int)(sampleRate / minF0));
        _diff = new float[_maxTau + 1];
        _cmnd = new float[_maxTau + 1];
    }

    /// <summary>
    /// Estimate F0 for a frame. Returns -1 if unvoiced.
    /// <paramref name="confidence"/> 0..1 (1 = strongly periodic).
    /// </summary>
    public float Estimate(ReadOnlySpan<float> frame, float threshold, out float confidence)
    {
        confidence = 0f;
        int n = frame.Length;
        if (n < _maxTau + 2) return -1f;

        // Step 1: difference function d(tau)
        _diff[0] = 1f;
        float running = 0f;
        for (int tau = 1; tau <= _maxTau; tau++)
        {
            float sum = 0f;
            int limit = n - tau;
            for (int i = 0; i < limit; i++)
            {
                float d = frame[i] - frame[i + tau];
                sum += d * d;
            }
            _diff[tau] = sum;
            running += sum;
            // Step 2: cumulative mean normalized difference
            _cmnd[tau] = running > 1e-12f ? sum * tau / running : 1f;
        }

        // Step 3: absolute threshold, pick first dip below threshold, then local min
        int tauEstimate = -1;
        for (int tau = _minTau; tau <= _maxTau; tau++)
        {
            if (_cmnd[tau] < threshold)
            {
                while (tau + 1 <= _maxTau && _cmnd[tau + 1] < _cmnd[tau]) tau++;
                tauEstimate = tau;
                break;
            }
        }

        if (tauEstimate == -1)
        {
            // no dip: find global min in range
            float best = 1e9f; int bestTau = -1;
            for (int tau = _minTau; tau <= _maxTau; tau++)
                if (_cmnd[tau] < best) { best = _cmnd[tau]; bestTau = tau; }
            if (bestTau == -1 || best > 0.6f) return -1f; // too aperiodic
            tauEstimate = bestTau;
        }

        // parabolic interpolation around the minimum
        float betterTau = tauEstimate;
        if (tauEstimate > 0 && tauEstimate < _maxTau)
        {
            float s0 = _cmnd[tauEstimate - 1], s1 = _cmnd[tauEstimate], s2 = _cmnd[tauEstimate + 1];
            float denom = 2f * (2f * s1 - s2 - s0);
            if (MathF.Abs(denom) > 1e-12f)
                betterTau = tauEstimate + (s2 - s0) / denom;
        }

        confidence = Math.Clamp(1f - _cmnd[tauEstimate], 0f, 1f);
        return _sampleRate / betterTau;
    }
}