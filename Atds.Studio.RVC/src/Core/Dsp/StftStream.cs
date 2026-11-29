namespace Atds.Studio.RVC.Core.Dsp;

/// <summary>Per-frame spectral transform: receives magnitude and phase spans (length n), edits in place.</summary>
public delegate void SpectralTransform(Span<float> magnitude, Span<float> phase);

/// <summary>
/// Streaming STFT / ISTFT engine, 75% overlap Hann analysis+synthesis (COLA satisfied).
/// Fixed circular overlap-add buffer (size 2n) — O(1) memory, exact reconstruction,
/// no compaction, no periodic glitches. One window of latency.
/// </summary>
public sealed class StftStream
{
    private readonly Fft _fft;
    private readonly int _n;
    private readonly int _hop;
    private readonly int _len;      // circular buffer length (pow2 >= 2n)
    private readonly float[] _win;
    private readonly float[] _re;
    private readonly float[] _im;
    private readonly float[] _mag;
    private readonly float[] _phase;

    private readonly float[] _in;
    private int _fill;

    private readonly float[] _acc;  // circular overlap-add accumulator
    private readonly float[] _nrm;  // circular window-square normalization
    private int _wpos;              // write position of the newest frame start

    private float[] _fifo; // output FIFO (grows on burst; allocation-free in steady state)
    private int _fifoPos;
    private int _fifoRead;
    private int _fifoCount;

    public StftStream(int fftSize)
    {
        if (fftSize < 8 || (fftSize & (fftSize - 1)) != 0) throw new ArgumentException("fftSize must be power of two >= 8");
        _n = fftSize;
        _hop = fftSize / 4;
        int len = _n * 2; while (len < _n * 2) len <<= 1; // pow2 >= 2n
        _len = len;
        _fft = new Fft(fftSize);
        _win = new float[_n]; Windows.Hann(_win);
        _re = new float[_n]; _im = new float[_n];
        _mag = new float[_n]; _phase = new float[_n];
        _in = new float[_n];
        _acc = new float[_len]; _nrm = new float[_len];
        _fifo = new float[_hop * 2];
    }

    public int Size => _n;
    public int Hop => _hop;
    public int LatencySamples => _n;
    public int Available => _fifoCount;

    public void Reset()
    {
        Array.Clear(_in); Array.Clear(_acc); Array.Clear(_nrm);
        _fill = 0; _wpos = 0; _fifoPos = 0; _fifoRead = 0; _fifoCount = 0;
    }

    public void Push(ReadOnlySpan<float> input, SpectralTransform transform)
    {
        int idx = 0;
        while (idx < input.Length)
        {
            int space = _n - _fill;
            int take = Math.Min(space, input.Length - idx);
            input.Slice(idx, take).CopyTo(_in.AsSpan(_fill, take));
            _fill += take; idx += take;
            if (_fill == _n)
            {
                ProcessFrame(transform);
                Array.Copy(_in, _hop, _in, 0, _n - _hop);
                _fill = _n - _hop;
            }
        }
    }

    private void Emit(float y)
    {
        if (_fifoCount == _fifo.Length) GrowFifo();
        _fifo[_fifoPos] = y;
        _fifoPos = (_fifoPos + 1) % _fifo.Length;
        _fifoCount++;
    }

    private void GrowFifo()
    {
        int newLen = _fifo.Length * 2;
        var next = new float[newLen];
        for (int i = 0; i < _fifoCount; i++)
            next[i] = _fifo[(_fifoRead + i) % _fifo.Length];
        _fifo = next;
        _fifoRead = 0;
        _fifoPos = _fifoCount % newLen;
    }

    private void ProcessFrame(SpectralTransform transform)
    {
        for (int i = 0; i < _n; i++) { _re[i] = _in[i] * _win[i]; _im[i] = 0f; }
        _fft.Forward(_re, _im);
        for (int i = 0; i < _n; i++)
        {
            _mag[i] = MathF.Sqrt(_re[i] * _re[i] + _im[i] * _im[i]);
            _phase[i] = MathF.Atan2(_im[i], _re[i]);
        }
        transform(_mag, _phase);
        for (int i = 0; i < _n; i++)
        {
            _re[i] = _mag[i] * MathF.Cos(_phase[i]);
            _im[i] = _mag[i] * MathF.Sin(_phase[i]);
        }
        _fft.Inverse(_re, _im);

        int mask = _len - 1;
        int w = _wpos;
        for (int i = 0; i < _n; i++)
        {
            _acc[w] += _re[i] * _win[i];
            _nrm[w] += _win[i] * _win[i];
            w = (w + 1) & mask;
        }
        // The hop samples starting at _wpos are now final (no future frame touches them).
        int e = _wpos;
        for (int i = 0; i < _hop; i++)
        {
            float y = _nrm[e] > 1e-6f ? _acc[e] / _nrm[e] : 0f;
            Emit(y);
            _acc[e] = 0f; _nrm[e] = 0f;
            e = (e + 1) & mask;
        }
        _wpos = (_wpos + _hop) & mask;
    }

    public float Pop()
    {
        if (_fifoCount == 0) return 0f;
        float y = _fifo[_fifoRead];
        _fifoRead = (_fifoRead + 1) % _fifo.Length;
        _fifoCount--;
        return y;
    }
}