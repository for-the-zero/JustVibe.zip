using Atds.Studio.RVC.Bridge;
using NAudio.Wave;
using Xunit;

namespace Atds.Studio.RVC.Integration.Tests;

/// <summary>
/// Proves the capture-format decode is correct for the real device formats
/// (44.1k / 32-bit float / stereo) that previously caused "crackle" when
/// misread as 16-bit mono.
/// </summary>
public sealed class AudioFormatConverterTests
{
    [Fact]
    public void Float32Stereo_DecodesToMonoAverage()
    {
        var fmt = WaveFormat.CreateIeeeFloatWaveFormat(44100, 2);
        // two frames: L/R = (0.5,-0.5) and (1.0, 0.0) -> mono 0.0 and 0.5
        var bytes = new byte[16];
        BitConverter.GetBytes(0.5f).CopyTo(bytes, 0);
        BitConverter.GetBytes(-0.5f).CopyTo(bytes, 4);
        BitConverter.GetBytes(1.0f).CopyTo(bytes, 8);
        BitConverter.GetBytes(0.0f).CopyTo(bytes, 12);
        var outBuf = new float[2];
        int n = AudioFormatConverter.ToMono(bytes, fmt, outBuf);
        Assert.Equal(2, n);
        Assert.Equal(0.0f, outBuf[0], 4);
        Assert.Equal(0.5f, outBuf[1], 4);
    }

    [Fact]
    public void Int16Mono_DecodesCorrectly()
    {
        var fmt = new WaveFormat(48000, 16, 1);
        var bytes = new byte[4];
        short a = 16384, b = -16384;
        bytes[0] = (byte)(a & 0xFF); bytes[1] = (byte)(a >> 8);
        bytes[2] = (byte)(b & 0xFF); bytes[3] = (byte)(b >> 8);
        var outBuf = new float[2];
        int n = AudioFormatConverter.ToMono(bytes, fmt, outBuf);
        Assert.Equal(2, n);
        Assert.Equal(0.5f, outBuf[0], 3);
        Assert.Equal(-0.5f, outBuf[1], 3);
    }

    [Fact]
    public void FloatStereo_NotMisreadAsInt16()
    {
        // A float 0.5 in little-endian is bytes 00 00 00 3F; read as int16 that
        // would be 0 then 16128 -> garbage. Converter must return ~0.5.
        var fmt = WaveFormat.CreateIeeeFloatWaveFormat(44100, 1);
        var bytes = new byte[4];
        BitConverter.GetBytes(0.5f).CopyTo(bytes, 0);
        var outBuf = new float[1];
        AudioFormatConverter.ToMono(bytes, fmt, outBuf);
        Assert.Equal(0.5f, outBuf[0], 4);
    }
}