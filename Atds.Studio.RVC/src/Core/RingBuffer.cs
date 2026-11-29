namespace Atds.Studio.RVC.Core;

/// <summary>
/// Single-producer / single-consumer lock-free ring buffer of floats.
/// Fixed capacity (power of two). Allocation-free after construction.
/// Producer and consumer run on different threads (audio callback vs DSP).
/// </summary>
public sealed class RingBuffer
{
    private readonly float[] _data;
    private readonly int _mask;
    private long _write; // only producer writes
    private long _read;  // only consumer writes

    public RingBuffer(int capacity)
    {
        if (capacity < 2 || (capacity & (capacity - 1)) != 0)
            throw new ArgumentException("capacity must be a power of two >= 2", nameof(capacity));
        _data = new float[capacity];
        _mask = capacity - 1;
    }

    public int Capacity => _data.Length;

    public int AvailableToRead => (int)(Volatile.Read(ref _write) - Volatile.Read(ref _read));
    public int AvailableToWrite => _data.Length - AvailableToRead;

    /// <summary>Producer: write as much as fits, returns count written.</summary>
    public int Write(ReadOnlySpan<float> src)
    {
        int w = (int)(Volatile.Read(ref _write) & _mask);
        int free = AvailableToWrite;
        int n = Math.Min(src.Length, free);
        int first = Math.Min(n, _data.Length - w);
        src[..first].CopyTo(_data.AsSpan(w));
        if (first < n) src[first..n].CopyTo(_data.AsSpan(0));
        Volatile.Write(ref _write, Volatile.Read(ref _write) + n);
        return n;
    }

    /// <summary>Consumer: read up to dst.Length, returns count read.</summary>
    public int Read(Span<float> dst)
    {
        int r = (int)(Volatile.Read(ref _read) & _mask);
        int avail = AvailableToRead;
        int n = Math.Min(dst.Length, avail);
        int first = Math.Min(n, _data.Length - r);
        _data.AsSpan(r, first).CopyTo(dst);
        if (first < n) _data.AsSpan(0, n - first).CopyTo(dst[first..]);
        Volatile.Write(ref _read, Volatile.Read(ref _read) + n);
        return n;
    }

    /// <summary>Consumer: drop n oldest samples (used for latency control / drop-oldest policy).</summary>
    public void Drop(int n)
    {
        int avail = AvailableToRead;
        n = Math.Min(n, avail);
        Volatile.Write(ref _read, Volatile.Read(ref _read) + n);
    }

    public void Clear()
    {
        Volatile.Write(ref _read, 0);
        Volatile.Write(ref _write, 0);
    }
}