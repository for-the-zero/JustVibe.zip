namespace Atds.Studio.RVC.Core.Dsp;

/// <summary>
/// Spectral analysis helpers on top of <see cref="Fft"/>:
/// cepstral smoothing (spectral envelope / formants), spectral centroid (brightness),
/// spectral flatness (aperiodicity / whisper detection) and HNR estimate.
/// All operate on a real frame of length = fft.Length (power of two).
/// </summary>
public sealed class SpectralAnalyzer
{
    private readonly Fft _fft;
    private readonly int _n;
    private readonly float[] _win;
    private readonly float[] _re;
    private readonly float[] _im;
    private readonly float[] _mag;
    private readonly float[] _logMag;
    private readonly float[] _cep;
    private readonly int _lifter; // number of low-quefrency coefficients kept

    public SpectralAnalyzer(int fftSize, int sampleRate)
    {
        _fft = new Fft(fftSize);
        _n = fftSize;
        _win = new float[_n];
        Windows.Hann(_win);
        _re = new float[_n];
        _im = new float[_n];
        _mag = new float[_n];
        _logMag = new float[_n];
        _cep = new float[_n];
        // keep ~ first 1000 Hz of quefrency detail -> lifter ~ sampleRate/1000 * 2
        _lifter = Math.Clamp(sampleRate / 1000 * 2, 8, _n / 4);
    }

    public int Size => _n;
    public int SampleRateLifter => _lifter;

    /// <summary>Windowed magnitude spectrum into <paramref name="magnitude"/> (length n).</summary>
    public void Magnitude(ReadOnlySpan<float> frame, Span<float> magnitude)
    {
        for (int i = 0; i < _n; i++) { _re[i] = frame[i] * _win[i]; _im[i] = 0f; }
        _fft.Forward(_re, _im);
        for (int i = 0; i < _n; i++)
            magnitude[i] = MathF.Sqrt(_re[i] * _re[i] + _im[i] * _im[i]);
    }

    /// <summary>
    /// Cepstrally-smoothed log spectral envelope (real, length n/2+1) written to <paramref name="env"/>.
    /// Reflects the vocal-tract transfer function (formants), pitch removed.
    /// </summary>
    public void Envelope(ReadOnlySpan<float> magnitude, Span<float> env)
    {
        int half = _n / 2 + 1;
        for (int i = 0; i < half; i++) _logMag[i] = MathF.Log(magnitude[i] + 1e-10f);
        for (int i = half; i < _n; i++) _logMag[i] = _logMag[_n - i];
        for (int i = 0; i < _n; i++) { _re[i] = _logMag[i]; _im[i] = 0f; }
        _fft.Forward(_re, _im);
        for (int i = 0; i < _n; i++) _cep[i] = MathF.Sqrt(_re[i] * _re[i] + _im[i] * _im[i]) * (_re[i] < 0 ? -1f : 1f);
        // lifter: zero out high quefrency
        for (int i = _lifter; i < _n - _lifter; i++) _cep[i] = 0f;
        // reconstruct log envelope
        for (int i = 0; i < _n; i++) { _re[i] = _cep[i]; _im[i] = 0f; }
        _fft.Inverse(_re, _im);
        for (int i = 0; i < half; i++) env[i] = _re[i];
    }

    /// <summary>Spectral centroid (Hz) = brightness.</summary>
    public float Centroid(ReadOnlySpan<float> magnitude, int sampleRate)
    {
        double num = 0, den = 0;
        int half = _n / 2;
        for (int i = 1; i < half; i++)
        {
            float f = i * sampleRate / (float)_n;
            num += f * magnitude[i];
            den += magnitude[i];
        }
        return den > 1e-9f ? (float)(num / den) : 0f;
    }

    /// <summary>Spectral flatness (0..1). High = noise-like / whisper.</summary>
    public float Flatness(ReadOnlySpan<float> magnitude)
    {
        int half = _n / 2;
        double logSum = 0, arith = 0; int c = 0;
        for (int i = 1; i < half; i++)
        {
            float m = magnitude[i] + 1e-10f;
            logSum += Math.Log(m);
            arith += m;
            c++;
        }
        if (c == 0 || arith <= 0) return 0f;
        double geo = Math.Exp(logSum / c);
        double am = arith / c;
        return (float)Math.Clamp(geo / am, 0.0, 1.0);
    }
}