using Atds.Studio.RVC.Core;
using NAudio.Wave;

namespace Atds.Studio.RVC.Bridge;

/// <summary>
/// Offline / file bridge: process a WAV file through the VoiceProcessor and write a WAV.
/// Useful for testing and for OBS pre-rendered clips. Also can stream to a file.
/// </summary>
public sealed class FileProcessor
{
    private readonly VoiceProcessor _processor;

    public FileProcessor(int sampleRate, VoiceParameters parameters)
    {
        _processor = new VoiceProcessor(sampleRate, 1024);
        _processor.Parameters = parameters;
    }

    public VoiceProcessor Processor => _processor;

    /// <summary>Process an entire input WAV into an output WAV (16-bit PCM mono).</summary>
    public void ProcessFile(string inputPath, string outputPath)
    {
        using var reader = new WaveFileReader(inputPath);
        int sampleRate = reader.WaveFormat.SampleRate;
        using var writer = new WaveFileWriter(outputPath, new WaveFormat(sampleRate, 16, 1));
        ProcessStream(reader, writer);
    }

    /// <summary>Stream-process: read float frames from a reader, write 16-bit to writer.</summary>
    public void ProcessStream(IWaveProvider input, WaveFileWriter writer)
    {
        int sr = input.WaveFormat.SampleRate;
        var proc = _processor.SampleRate == sr ? _processor : new VoiceProcessor(sr, 1024);
        if (proc != _processor) proc.Parameters = _processor.Parameters;

        byte[] inBytes = new byte[sr * 2 / 100]; // 10ms 16-bit mono
        float[] inFloat = new float[inBytes.Length / 2];
        float[] outFloat = new float[inFloat.Length];
        Span<byte> outBytes = stackalloc byte[2];
        int got;
        while ((got = input.Read(inBytes, 0, inBytes.Length)) > 0)
        {
            int n = got / 2;
            for (int i = 0; i < n; i++)
                inFloat[i] = (short)(inBytes[i * 2] | (inBytes[i * 2 + 1] << 8)) / 32768f;
            proc.Process(inFloat.AsSpan(0, n), outFloat.AsSpan(0, n));
            for (int i = 0; i < n; i++)
            {
                short s = (short)(Math.Clamp(outFloat[i], -1f, 1f) * 32767f);
                outBytes[0] = (byte)(s & 0xFF);
                outBytes[1] = (byte)((s >> 8) & 0xFF);
                writer.Write(outBytes);
            }
        }
    }
}