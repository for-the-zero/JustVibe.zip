using Atds.Studio.RVC.Core;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Atds.Studio.RVC.Bridge;

/// <summary>Runtime statistics surfaced to the UI.</summary>
public sealed class EngineStats
{
    public long CallbackCount;
    public long UnderrunCount;
    public long DroppedFrames;
    public double OutputRms;
    public double LatencyMs;
    public int SampleRate;
    public double MaxCallbackMs;
    public double LastCallbackMs;
}

/// <summary>
/// Real-time voice-change engine: WASAPI capture (native device format) -> float-mono
/// SPSC ring -> dedicated DSP thread (VoiceProcessor) -> float-mono SPSC ring ->
/// resample to speaker rate -> WASAPI render. Handles 16/24/32-bit and float capture
/// formats and differing capture/render sample rates.
/// </summary>
public sealed class RealtimeEngine : IDisposable
{
    private readonly object _sync = new();
    private WasapiCapture? _capture;
    private WasapiOut? _playback;
    private RingBuffer? _inRing;
    private RingBuffer? _outRing;
    private Thread? _dspThread;
    private volatile bool _running;
    private VoiceProcessor? _processor;
    private readonly EngineStats _stats = new();
    private readonly int _block;
    private string? _captureId;
    private string? _playbackId;
    private bool _useLoopback;
    private int _captureRate = 48000;

    public RealtimeEngine(int blockSamples = 256)
    {
        _block = blockSamples;
    }

    public EngineStats Stats => _stats;
    public bool IsRunning => _running;
    public VoiceParameters Parameters
    {
        get => _processor?.Parameters ?? VoiceParameters.Default;
        set { if (_processor != null) _processor.Parameters = value; }
    }

    public void Configure(string? captureDeviceId, string? playbackDeviceId, bool loopback)
    {
        lock (_sync) { _captureId = captureDeviceId; _playbackId = playbackDeviceId; _useLoopback = loopback; }
    }

    public void Start()
    {
        lock (_sync)
        {
            if (_running) return;
            using var devEnum = new MMDeviceEnumerator();
            MMDevice capDev = _useLoopback
                ? devEnum.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia)
                : (_captureId != null ? devEnum.GetDevice(_captureId) : devEnum.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Multimedia));
            MMDevice playDev = _playbackId != null ? devEnum.GetDevice(_playbackId) : devEnum.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);

            _capture = new WasapiCapture(capDev, true, 100) { ShareMode = AudioClientShareMode.Shared };
            _captureRate = _capture.WaveFormat.SampleRate;
            int speakerRate = playDev.AudioClient.MixFormat.SampleRate;

            _processor = new VoiceProcessor(_captureRate, 1024);
            int ringCap = NextPow2(_captureRate * 2);
            _inRing = new RingBuffer(ringCap);
            _outRing = new RingBuffer(ringCap);

            _capture.DataAvailable += OnCaptureData;
            _capture.RecordingStopped += OnCaptureStopped;

            // Playback chain: outRing (float @ captureRate) -> resample -> speakerRate -> 16-bit -> WASAPI.
            var outSampleSource = new RingSampleSource(_outRing, _captureRate);
            ISampleProvider chain = outSampleSource;
            if (speakerRate != _captureRate)
                chain = new WdlResamplingSampleProvider(chain, speakerRate);
            _playback = new WasapiOut(playDev, AudioClientShareMode.Shared, true, 100);
            _playback.Init(new SampleToWaveProvider16(chain));
            _playback.PlaybackStopped += OnPlaybackStopped;

            _stats.SampleRate = _captureRate;
            _stats.LatencyMs = _processor.LatencyMs + 100;
            _running = true;
            _dspThread = new Thread(DspLoop) { Name = "RVC-DSP", Priority = ThreadPriority.AboveNormal, IsBackground = true };
            _dspThread.Start();
            _capture.StartRecording();
            _playback.Play();
        }
    }

    public void Stop()
    {
        lock (_sync)
        {
            if (!_running) return;
            _running = false;
            try { _capture?.StopRecording(); } catch { }
            try { _playback?.Stop(); } catch { }
        }
        _dspThread?.Join(500);
        lock (_sync)
        {
            _capture?.Dispose(); _capture = null;
            _playback?.Dispose(); _playback = null;
            _inRing = null; _outRing = null; _processor = null;
        }
    }

    private float[] _convBuf = new float[1024];

    private void OnCaptureData(object? sender, WaveInEventArgs e)
    {
        _stats.CallbackCount++;
        var ring = _inRing;
        if (ring == null) return;
        var fmt = _capture!.WaveFormat;
        int bytesPer = fmt.BitsPerSample / 8;
        int frames = e.BytesRecorded / (bytesPer * fmt.Channels);
        if (frames <= 0) return;
        if (_convBuf.Length < frames) _convBuf = new float[frames];
        int n = AudioFormatConverter.ToMono(e.Buffer.AsSpan(0, e.BytesRecorded), fmt, _convBuf.AsSpan(0, frames));
        ring.Write(_convBuf.AsSpan(0, n));
        if (ring.AvailableToWrite < 64) _stats.DroppedFrames += 64;
    }

    private void OnCaptureStopped(object? sender, StoppedEventArgs e) { }
    private void OnPlaybackStopped(object? sender, StoppedEventArgs e) { }

    private void DspLoop()
    {
        var sw = new System.Diagnostics.Stopwatch();
        Span<float> inBuf = new float[_block];
        Span<float> outBuf = new float[_block];
        long lastDataTicks = Environment.TickCount64;
        while (_running)
        {
            var inRing = _inRing; var outRing = _outRing; var proc = _processor;
            if (inRing == null || outRing == null || proc == null) { Thread.Sleep(1); continue; }

            // Wait for a full block instead of busy-spinning on an empty ring.
            if (inRing.AvailableToRead < inBuf.Length)
            {
                Thread.Sleep(1);
                // Only count a genuine underrun if starved for > 20ms.
                if (Environment.TickCount64 - lastDataTicks > 20) { _stats.UnderrunCount++; lastDataTicks = Environment.TickCount64; }
                continue;
            }
            lastDataTicks = Environment.TickCount64;

            inRing.Read(inBuf);
            sw.Restart();
            proc.Process(inBuf, outBuf);
            sw.Stop();
            double ms = sw.Elapsed.TotalMilliseconds;
            _stats.LastCallbackMs = ms;
            if (ms > _stats.MaxCallbackMs) _stats.MaxCallbackMs = ms;

            outRing.Write(outBuf);
            _stats.OutputRms = proc.OutputRms;
        }
    }

    private static int NextPow2(int v) { int p = 1; while (p < v) p <<= 1; return p; }

    public void Dispose() => Stop();
}

/// <summary>ISampleProvider (float, mono) that pulls from a ring buffer.</summary>
internal sealed class RingSampleSource : ISampleProvider
{
    private readonly RingBuffer _ring;
    public RingSampleSource(RingBuffer ring, int sampleRate) { _ring = ring; WaveFormat = WaveFormat.CreateIeeeFloatWaveFormat(sampleRate, 1); }
    public WaveFormat WaveFormat { get; }
    public int Read(float[] buffer, int offset, int count)
    {
        int r = _ring.Read(buffer.AsSpan(offset, count));
        if (r < count) buffer.AsSpan(offset + r, count - r).Fill(0f);
        return count;
    }
}

/// <summary>Converts float samples to 16-bit PCM for WASAPI.</summary>
internal sealed class SampleToWaveProvider16 : IWaveProvider
{
    private readonly ISampleProvider _src;
    private readonly WaveFormat _fmt;
    public SampleToWaveProvider16(ISampleProvider src) { _src = src; _fmt = new WaveFormat(src.WaveFormat.SampleRate, 16, src.WaveFormat.Channels); }
    public WaveFormat WaveFormat => _fmt;
    public int Read(byte[] buffer, int offset, int count)
    {
        int samples = count / 2;
        float[] tmp = new float[samples];
        int got = _src.Read(tmp, 0, samples);
        for (int i = 0; i < got; i++)
        {
            short s = (short)(Math.Clamp(tmp[i], -1f, 1f) * 32767f);
            buffer[offset + i * 2] = (byte)(s & 0xFF);
            buffer[offset + i * 2 + 1] = (byte)((s >> 8) & 0xFF);
        }
        return got * 2;
    }
}