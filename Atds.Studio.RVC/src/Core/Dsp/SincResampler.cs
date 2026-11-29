namespace Atds.Studio.RVC.Core.Dsp;

/// <summary>
/// Band-limited arbitrary-ratio resampler using a windowed-sinc (Blackman) kernel.
/// Block-based, correct for both down- and up-sampling. Good for rational
/// (44.1k&lt;-&gt;48k) and drifting-clock ratios. Stateful across blocks so it can stream.
/// </summary>
public sealed class SincResampler
{
    private readonly int _taps;
    private readonly float _cutoff;
    private readonly double _step;      // input samples per output sample = inRate/outRate
    private readonly float[] _hist;     // rolling input history, length _taps
    private double _pos;                // absolute input position (in samples) of next output

    public SincResampler(double inRate, double outRate, int taps = 32, double passband = 0.9)
    {
        if (taps % 2 != 0) taps++;
        _taps = taps;
        _cutoff = (float)Math.Min(passband, 0.99);
        _step = inRate / outRate;
        _hist = new float[taps];
        _pos = 0;
    }

    public double Step => _step;

    private float Kernel(double x)
    {
        double a = _taps;
        if (x <= -a || x >= a) return 0f;
        double sinc = x == 0 ? 1.0 : Math.Sin(Math.PI * x * _cutoff) / (Math.PI * x * _cutoff);
        double w = 0.42 - 0.5 * Math.Cos(2 * Math.PI * (x + a) / (2 * a)) + 0.08 * Math.Cos(4 * Math.PI * (x + a) / (2 * a));
        return (float)(sinc * w * _cutoff);
    }

    private float Interp(double baseIndex)
    {
        // baseIndex is the integer index of the left sample; frac in [0,1)
        double frac = baseIndex - Math.Floor(baseIndex);
        int left = (int)Math.Floor(baseIndex);
        double sum = 0, norm = 0;
        for (int k = 0; k < _taps; k++)
        {
            double dist = k - frac; // sample offset relative to left
            float kv = Kernel(-dist);
            sum += kv * _hist[k];
            norm += kv;
        }
        return norm != 0 ? (float)(sum / norm) : 0f;
    }

    /// <summary>
    /// Resample a block. Retains history tail between calls. Returns output count.
    /// </summary>
    public int Process(ReadOnlySpan<float> input, Span<float> output)
    {
        // We keep the last (_taps-1) samples of history, then append the new block.
        int histKeep = _taps - 1;
        var combined = new float[histKeep + input.Length];
        // shift remaining history to front
        int valid = Math.Min(histKeep, _taps);
        for (int i = 0; i < valid; i++) combined[i] = _hist[_taps - valid + i];
        input.CopyTo(combined.AsSpan(valid));

        int outIdx = 0;
        // _pos is absolute; convert to combined-relative index
        double relStart = _pos - (histKeep - valid); // may be negative early on
        double pos = Math.Max(relStart, 0);
        // ensure we start at a sample we have
        while (outIdx < output.Length)
        {
            double left = Math.Floor(pos);
            int li = (int)left;
            if (li + _taps > combined.Length) break; // not enough future samples
            if (li < 0) { pos += _step; continue; }
            // copy window into _hist for Interp
            Array.Copy(combined, li, _hist, 0, _taps);
            output[outIdx++] = Interp(left);
            pos += _step;
        }
        // advance absolute position
        _pos = (histKeep - valid) + pos;
        // save tail history
        int tailStart = combined.Length - histKeep;
        if (tailStart >= 0)
            Array.Copy(combined, tailStart, _hist, 0, histKeep);
        else
            Array.Copy(combined, 0, _hist, 0, combined.Length);
        return outIdx;
    }
}