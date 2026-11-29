namespace Atds.Studio.RVC.Core.Dsp;

/// <summary>
/// Second-order IIR (biquad) filter. Direct Form I transposed.
/// Used for EQ bands, formant resonators, high-pass DC removal, presence/warmth shelves.
/// </summary>
public sealed class Biquad
{
    // coefficients
    private float _b0, _b1, _b2, _a1, _a2;
    // state
    private float _z1, _z2;

    public Biquad() { SetLowpass(1000f, 0.707f, 48000); }

    public void SetLowpass(float freq, float q, int sampleRate)
    {
        float w0 = 2f * MathF.PI * freq / sampleRate;
        float cw = MathF.Cos(w0), sw = MathF.Sin(w0);
        float alpha = sw / (2f * q);
        float a0 = 1f + alpha;
        _b0 = (1f - cw) / 2f / a0;
        _b1 = (1f - cw) / a0;
        _b2 = _b0;
        _a1 = -2f * cw / a0;
        _a2 = (1f - alpha) / a0;
    }

    public void SetHighpass(float freq, float q, int sampleRate)
    {
        float w0 = 2f * MathF.PI * freq / sampleRate;
        float cw = MathF.Cos(w0), sw = MathF.Sin(w0);
        float alpha = sw / (2f * q);
        float a0 = 1f + alpha;
        _b0 = (1f + cw) / 2f / a0;
        _b1 = -(1f + cw) / a0;
        _b2 = _b0;
        _a1 = -2f * cw / a0;
        _a2 = (1f - alpha) / a0;
    }

    /// <summary>Peaking EQ (RBJ cookbook). gainDb in dB.</summary>
    public void SetPeaking(float freq, float q, float gainDb, int sampleRate)
    {
        float A = MathF.Pow(10f, gainDb / 40f);
        float w0 = 2f * MathF.PI * freq / sampleRate;
        float cw = MathF.Cos(w0), sw = MathF.Sin(w0);
        float alpha = sw / (2f * q);
        float a0 = 1f + alpha / A;
        _b0 = (1f + alpha * A) / a0;
        _b1 = -2f * cw / a0;
        _b2 = (1f - alpha * A) / a0;
        _a1 = -2f * cw / a0;
        _a2 = (1f - alpha / A) / a0;
    }

    /// <summary>Low shelf (RBJ). gainDb in dB, s = shelf slope.</summary>
    public void SetLowshelf(float freq, float gainDb, float s, int sampleRate)
    {
        float A = MathF.Pow(10f, gainDb / 40f);
        float w0 = 2f * MathF.PI * freq / sampleRate;
        float cw = MathF.Cos(w0), sw = MathF.Sin(w0);
        float alpha = sw / 2f * MathF.Sqrt((A + 1f / A) * (1f / s - 1f) + 2f);
        float tsa = 2f * MathF.Sqrt(A) * alpha;
        float a0 = (A + 1f) + (A - 1f) * cw + tsa;
        _b0 = A * ((A + 1f) - (A - 1f) * cw + tsa) / a0;
        _b1 = 2f * A * ((A - 1f) - (A + 1f) * cw) / a0;
        _b2 = A * ((A + 1f) - (A - 1f) * cw - tsa) / a0;
        _a1 = -2f * ((A - 1f) + (A + 1f) * cw) / a0;
        _a2 = ((A + 1f) + (A - 1f) * cw - tsa) / a0;
    }

    /// <summary>High shelf (RBJ). gainDb in dB, s = shelf slope.</summary>
    public void SetHighshelf(float freq, float gainDb, float s, int sampleRate)
    {
        float A = MathF.Pow(10f, gainDb / 40f);
        float w0 = 2f * MathF.PI * freq / sampleRate;
        float cw = MathF.Cos(w0), sw = MathF.Sin(w0);
        float alpha = sw / 2f * MathF.Sqrt((A + 1f / A) * (1f / s - 1f) + 2f);
        float tsa = 2f * MathF.Sqrt(A) * alpha;
        float a0 = (A + 1f) - (A - 1f) * cw + tsa;
        _b0 = A * ((A + 1f) + (A - 1f) * cw + tsa) / a0;
        _b1 = -2f * A * ((A - 1f) + (A + 1f) * cw) / a0;
        _b2 = A * ((A + 1f) + (A - 1f) * cw - tsa) / a0;
        _a1 = 2f * ((A - 1f) - (A + 1f) * cw) / a0;
        _a2 = (A + 1f) - (A - 1f) * cw - tsa;
        _a2 /= a0;
    }

    /// <summary>Two-pole resonator (formant). freq, bandwidth in Hz.</summary>
    public void SetResonator(float freq, float bandwidth, int sampleRate)
    {
        float r = MathF.Exp(-MathF.PI * bandwidth / sampleRate);
        float theta = 2f * MathF.PI * freq / sampleRate;
        _b0 = 1f - r;
        _b1 = 0f;
        _b2 = 0f;
        _a1 = -2f * r * MathF.Cos(theta);
        _a2 = r * r;
    }

    public void Reset() { _z1 = 0; _z2 = 0; }

    public float Process(float x)
    {
        float y = _b0 * x + _z1;
        _z1 = _b1 * x - _a1 * y + _z2;
        _z2 = _b2 * x - _a2 * y;
        return y;
    }

    public void Process(Span<float> buf)
    {
        for (int i = 0; i < buf.Length; i++) buf[i] = Process(buf[i]);
    }
}