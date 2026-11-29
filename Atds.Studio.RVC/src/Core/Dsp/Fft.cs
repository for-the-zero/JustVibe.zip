using System.Numerics;

namespace Atds.Studio.RVC.Core;

/// <summary>
/// In-place iterative radix-2 Cooley-Tukey FFT. Length must be a power of two.
/// No allocation in the hot path when a plan is reused.
/// </summary>
public sealed class Fft
{
    private readonly int _n;
    private readonly int _logN;
    private readonly int[] _reverse;
    private readonly float[] _cos;
    private readonly float[] _sin;

    public Fft(int n)
    {
        if (n < 2 || (n & (n - 1)) != 0) throw new ArgumentException("FFT length must be a power of two.", nameof(n));
        _n = n;
        _logN = 0; for (int i = n; i > 1; i >>= 1) _logN++;
        _reverse = new int[n];
        for (int i = 0; i < n; i++)
        {
            int x = i, r = 0;
            for (int b = 0; b < _logN; b++) { r = (r << 1) | (x & 1); x >>= 1; }
            _reverse[i] = r;
        }
        _cos = new float[n / 2];
        _sin = new float[n / 2];
        for (int i = 0; i < n / 2; i++)
        {
            double a = -2.0 * Math.PI * i / n;
            _cos[i] = (float)Math.Cos(a);
            _sin[i] = (float)Math.Sin(a);
        }
    }

    public int Length => _n;

    /// <summary>Forward transform of <paramref name="re"/>/<paramref name="im"/> (length n), in place.</summary>
    public void Forward(float[] re, float[] im)
    {
        for (int i = 0; i < _n; i++)
        {
            int j = _reverse[i];
            if (j > i) { (re[i], re[j]) = (re[j], re[i]); (im[i], im[j]) = (im[j], im[i]); }
        }
        for (int size = 2; size <= _n; size <<= 1)
        {
            int half = size >> 1, step = _n / size;
            for (int i = 0; i < _n; i += size)
            {
                for (int k = 0, t = 0; k < half; k++, t += step)
                {
                    float wr = _cos[t], wi = _sin[t];
                    int a = i + k, b = a + half;
                    float xr = re[b] * wr - im[b] * wi;
                    float xi = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - xr; im[b] = im[a] - xi;
                    re[a] += xr; im[a] += xi;
                }
            }
        }
    }

    /// <summary>Inverse transform (1/N scaling applied), in place.</summary>
    public void Inverse(float[] re, float[] im)
    {
        for (int i = 0; i < _n; i++) im[i] = -im[i];
        Forward(re, im);
        float inv = 1f / _n;
        for (int i = 0; i < _n; i++) { re[i] *= inv; im[i] = -im[i] * inv; }
    }

    /// <summary>Real-input forward transform returning magnitude into <paramref name="magnitude"/> (length n).</summary>
    public void ForwardMagnitude(float[] real, Span<float> magnitude)
    {
        var re = new float[_n];
        var im = new float[_n];
        real.CopyTo(re.AsSpan(0, real.Length));
        Forward(re, im);
        for (int i = 0; i < _n; i++)
            magnitude[i] = MathF.Sqrt(re[i] * re[i] + im[i] * im[i]);
    }
}

/// <summary>Simple windowing helpers (periodic windows, N points).</summary>
public static class Windows
{
    public static void Hann(Span<float> w)
    {
        int n = w.Length;
        for (int i = 0; i < n; i++) w[i] = 0.5f - 0.5f * MathF.Cos(2f * MathF.PI * i / n);
    }

    public static void Hamming(Span<float> w)
    {
        int n = w.Length;
        for (int i = 0; i < n; i++) w[i] = 0.54f - 0.46f * MathF.Cos(2f * MathF.PI * i / n);
    }
}