using Atds.Studio.RVC.Core.Dsp;

namespace Atds.Studio.RVC.Core;

/// <summary>
/// Real-time, training-free voice transformer. Pipeline per sample:
/// STFT -> spectral (noise reduction, pitch/formant via envelope+fine separation,
/// breathiness, whisper lift) -> ISTFT -> time-domain EQ (warmth/brightness/presence,
/// DC block) -> gain -> limiter.
///
/// All controls are the <see cref="VoiceParameters"/> sliders; nothing is learned.
/// State is streaming and allocation-free in steady state.
/// </summary>
public sealed class VoiceProcessor
{
    private readonly int _sampleRate;
    private readonly StftStream _stft;
    private readonly SpectralAnalyzer _spectral;
    private readonly float[] _env;
    private readonly float[] _magWork;

    // time-domain EQ
    private readonly Biquad _dc = new();
    private readonly Biquad _warmth = new();
    private readonly Biquad _brightness = new();
    private readonly Biquad _presence = new();

    // noise reduction state (power domain, decision-directed Wiener)
    private float[] _noisePow = Array.Empty<float>();   // noise power PSD per bin
    private float[] _prevGain = Array.Empty<float>();   // previous frame Wiener gain
    private float[] _prevGamma = Array.Empty<float>();  // previous frame a posteriori SNR

    // deterministic noise for breathiness/roughness
    private uint _rng = 0x1234567u;

    // phase-vocoder state for pitch shifting
    private float[] _prevInputPhase = Array.Empty<float>();
    private float[] _curInputPhase = Array.Empty<float>();
    private float[] _synthPhase = Array.Empty<float>();
    private int _pvSize;

    private VoiceParameters _p = VoiceParameters.Default;
    private bool _eqDirty = true;
    private readonly SpectralTransform _transform;

    // measured output level (for UI meter), smoothed
    private double _outRms;

    // AGC (automatic gain control) state — makes quiet input loud without clipping
    private float _agcEnv;
    private float _agcGain = 1f;
    private const float AgcTarget = 0.7f;   // target peak
    private const float AgcMaxBoost = 8f;   // up to ~+18 dB
    private const float AgcMinGain = 0.5f;

    public VoiceProcessor(int sampleRate, int fftSize = 1024)
    {
        _sampleRate = sampleRate;
        _stft = new StftStream(fftSize);
        _spectral = new SpectralAnalyzer(fftSize, sampleRate);
        int half = fftSize / 2 + 1;
        _env = new float[half];
        _magWork = new float[half];
        _noisePow = new float[half];
        _prevGain = new float[half];
        _prevGamma = new float[half];
        _prevInputPhase = new float[fftSize];
        _curInputPhase = new float[fftSize];
        _synthPhase = new float[fftSize];
        _pvSize = fftSize;
        _dc.SetHighpass(20f, 0.707f, sampleRate);
        _transform = Transform;
        ApplyEq();
    }

    public int SampleRate => _sampleRate;
    public int LatencySamples => _stft.LatencySamples;
    public double LatencyMs => _stft.LatencySamples * 1000.0 / _sampleRate;
    public double OutputRms => _outRms;

    public VoiceParameters Parameters
    {
        get => _p;
        set { _p = value.Clone(); _p.Clamp(); _eqDirty = true; }
    }

    public void Reset()
    {
        _stft.Reset();
        _dc.Reset(); _warmth.Reset(); _brightness.Reset(); _presence.Reset();
        Array.Clear(_noisePow);
        Array.Clear(_prevGain);
        Array.Clear(_prevGamma);
        Array.Clear(_prevInputPhase);
        Array.Clear(_curInputPhase);
        Array.Clear(_synthPhase);
        _outRms = 0;
        _agcEnv = 0; _agcGain = 1f;
    }

    private void ApplyEq()
    {
        _warmth.SetLowshelf(200f, _p.WarmthDb, 1f, _sampleRate);
        _brightness.SetHighshelf(4000f, _p.BrightnessDb, 1f, _sampleRate);
        _presence.SetPeaking(3000f, 1.0f, _p.PresenceDb, _sampleRate);
        _eqDirty = false;
    }

    private float NextNoise()
    {
        // xorshift32 -> [-1,1]
        _rng ^= _rng << 13; _rng ^= _rng >> 17; _rng ^= _rng << 5;
        return (_rng & 0xFFFFFF) / (float)0x7FFFFF - 1f;
    }

    /// <summary>Process one input sample, return one output sample.</summary>
    public float Process(float inSample)
    {
        if (_eqDirty) ApplyEq();

        if (_p.Bypass)
        {
            _outRms = _outRms * 0.999 + Math.Abs(inSample) * 0.001;
            return inSample;
        }

        _stft.Push(new ReadOnlySpan<float>(in inSample), _transform);
        float y = _stft.Pop();

        // time-domain EQ chain
        y = _dc.Process(y);
        y = _warmth.Process(y);
        y = _brightness.Process(y);
        y = _presence.Process(y);

        // output gain
        y *= DbToGain(_p.OutputGainDb);

        // AGC: envelope-follow the signal and apply makeup gain toward the target.
        // Attack fast (so speech gets loud quickly), release slow (smooth).
        // When NR is on, cap the boost so residual (noise-floor) frames are not pumped back up.
        float nrAmt = _p.NoiseReduction;
        float maxBoost = AgcMaxBoost * (1f - nrAmt * 0.85f); // at full NR -> ~1.2x max
        if (maxBoost < 1.2f) maxBoost = 1.2f;
        float ay = Math.Abs(y);
        if (ay > _agcEnv) _agcEnv += (ay - _agcEnv) * 0.05f;
        else _agcEnv += (ay - _agcEnv) * 0.0005f;
        float desired = AgcTarget / (_agcEnv + 1e-4f);
        if (desired < AgcMinGain) desired = AgcMinGain;
        if (desired > maxBoost) desired = maxBoost;
        _agcGain += (desired - _agcGain) * 0.02f;
        y *= _agcGain;

        // soft limiter (tanh-ish) to avoid clipping
        if (y > 0.95f) y = 0.95f + (float)Math.Tanh((y - 0.95f) * 4.0) * 0.05f;
        else if (y < -0.95f) y = -0.95f + (float)Math.Tanh((y + 0.95f) * 4.0) * 0.05f;

        _outRms = _outRms * 0.999 + Math.Abs(y) * 0.001;
        return y;
    }

    /// <summary>Process a block in place / into output span.</summary>
    public int Process(ReadOnlySpan<float> input, Span<float> output)
    {
        int n = Math.Min(input.Length, output.Length);
        for (int i = 0; i < n; i++) output[i] = Process(input[i]);
        return n;
    }

    private static float DbToGain(float db) => MathF.Pow(10f, db / 20f);

    private void Transform(Span<float> mag, Span<float> phase)
    {
        int n = _stft.Size;
        int half = n / 2 + 1;

        // --- flatness (aperiodicity / whisper detection) ---
        float flat = _spectral.Flatness(mag.Slice(0, n));

        // --- noise reduction: decision-directed Wiener (Ephraim-Malah style) ---
        // Much lower "musical noise" than plain spectral subtraction.
        if (_p.NoiseReduction > 0f)
        {
            float nr = _p.NoiseReduction;
            const float alpha = 0.98f;   // decision-directed smoothing
            // gain floor scales down with strength: at max it reaches full suppression
            float gMin = 0.08f * (1f - nr);
            for (int i = 1; i < half; i++)
            {
                float p = mag[i] * mag[i];                 // a posteriori power
                float np = _noisePow[i];
                // noise PSD tracking: fast down, slow up
                if (p < np) np = np * 0.85f + p * 0.15f;
                else        np = np * 1.002f + p * 0.002f;
                np = MathF.Max(np, 1e-10f);
                _noisePow[i] = np;

                float gamma = p / np;                      // a posteriori SNR
                float xi = alpha * (_prevGain[i] * _prevGain[i] * _prevGamma[i])
                         + (1f - alpha) * MathF.Max(gamma - 1f, 0f); // a priori SNR (decision-directed)
                xi = MathF.Max(xi, 1e-4f);
                float g = xi / (1f + xi);                  // Wiener gain
                if (g < gMin) g = gMin;
                _prevGain[i] = g;
                _prevGamma[i] = gamma;

                // strength blend; gMin already scales to 0 at max strength -> aggressive
                float finalGain = 1f - nr * (1f - g);
                mag[i] *= finalGain;
            }
        }

        // snapshot current ANALYSIS phase before any edits (PV history must be analysis phase)
        phase.CopyTo(_curInputPhase);

        // --- pitch + formant via log-envelope / fine-structure separation ---
        if (_p.PitchSemitones != 0f || _p.FormantSemitones != 0f)
        {
            _spectral.Envelope(mag, _env);
            float pitchRatio = MathF.Pow(2f, _p.PitchSemitones / 12f);
            float formantRatio = MathF.Pow(2f, _p.FormantSemitones / 12f);
            int hop = _stft.Hop;
            float twoPiOverN = 2f * MathF.PI / _pvSize;

            for (int i = 0; i < half; i++) _magWork[i] = MathF.Log(mag[i] + 1e-10f);

            // warped magnitude (formant via envelope, pitch via fine structure)
            float maxMag = 0f;
            for (int i = 0; i < half; i++) if (mag[i] > maxMag) maxMag = mag[i];
            float clampHi = maxMag * 1.5f + 1e-6f;
            for (int i = 0; i < half; i++)
            {
                float envSrc = SampleLog(_env, i / formantRatio, half);
                int si = (int)Math.Clamp(i / pitchRatio, 0, half - 1);
                float fineSrc = _magWork[si] - _env[si];
                float v = MathF.Exp(envSrc + fineSrc);
                mag[i] = v > clampHi ? clampHi : v;
            }

            // phase-vocoder propagation with warped instantaneous frequency
            for (int i = 0; i < _pvSize; i++)
            {
                int si = (int)Math.Clamp(i / pitchRatio, 0, _pvSize / 2);
                float expected = twoPiOverN * si;
                float dp = _curInputPhase[si] - _prevInputPhase[si] - expected;
                dp = Wrap(dp);
                float trueFreq = expected + dp * _pvSize / hop;
                float warped = trueFreq * pitchRatio;
                _synthPhase[i] += warped * hop;
                _synthPhase[i] = Wrap(_synthPhase[i]);
                phase[i] = _synthPhase[i];
            }
            mag[0] = 0f;
        }

        // PV history is always the analysis phase of THIS frame (already snapshotted)
        _curInputPhase.CopyTo(_prevInputPhase);

        // --- breathiness: add shaped noise proportional to (1 - harmonicity) ---
        if (_p.Breathiness > 0f)
        {
            float harm = 1f - flat; // high flatness -> less harmonic
            float amt = _p.Breathiness * (0.3f + 0.7f * flat);
            for (int i = 1; i < half; i++)
            {
                float noise = NextNoise() * amt * mag[i] * 0.5f;
                mag[i] = MathF.Max(0f, mag[i] + noise);
            }
            _ = harm;
        }

        // --- roughness: small deterministic per-bin jitter (hoarse texture) ---
        if (_p.Roughness > 0f)
        {
            float r = _p.Roughness;
            for (int i = 1; i < half; i++)
            {
                float j = 1f + (NextNoise() * 0.25f * r);
                mag[i] *= j;
            }
        }

        // --- whisper clarity: lift aperiodic (whisper/noise) frames ---
        if (_p.WhisperClarity > 0f)
        {
            // high spectral flatness => aperiodic => whisper-like; voiced has low flatness
            float whisperness = Math.Clamp((flat - 0.35f) / 0.4f, 0f, 1f);
            float lift = 1f + _p.WhisperClarity * whisperness * 4f;
            for (int i = 1; i < half; i++) mag[i] *= lift;
        }

        // --- enforce Hermitian symmetry so the inverse FFT yields a real signal ---
        // Without this, the phase-vocoder's per-bin upper-half writes break conjugate
        // symmetry and the real-part-only ISTFT produces a periodic "ticking" artifact.
        for (int i = 1; i < n / 2; i++)
        {
            mag[n - i] = mag[i];
            phase[n - i] = -phase[i];
        }
        phase[0] = 0f;
        phase[n / 2] = 0f;
    }

    private static float SampleLog(float[] logEnv, float pos, int half)
    {
        if (pos <= 0) return logEnv[0];
        if (pos >= half - 1) return logEnv[half - 1];
        int i = (int)pos; float f = pos - i;
        return logEnv[i] * (1f - f) + logEnv[i + 1] * f;
    }

    private static float Wrap(float a)
    {
        while (a > MathF.PI) a -= 2f * MathF.PI;
        while (a < -MathF.PI) a += 2f * MathF.PI;
        return a;
    }
}
