using NAudio.Wave;

namespace Atds.Studio.RVC.Bridge;

/// <summary>
/// Decodes a WASAPI capture buffer (any common PCM/float format, any channel count)
/// into mono float samples. This is the fix for the "crackle" caused by reading
/// 32-bit-float / 44.1k / stereo device data as 16-bit / 48k / mono.
/// </summary>
public static class AudioFormatConverter
{
    /// <summary>Convert interleaved input bytes to mono float in [−1,1]. Returns mono sample count.</summary>
    public static int ToMono(ReadOnlySpan<byte> input, WaveFormat fmt, Span<float> output)
    {
        int bytesPer = fmt.BitsPerSample / 8;
        bool isFloat = fmt.Encoding == WaveFormatEncoding.IeeeFloat;
        int ch = fmt.Channels;
        int frames = input.Length / (bytesPer * ch);
        int framesToWrite = Math.Min(frames, output.Length);
        for (int f = 0; f < framesToWrite; f++)
        {
            float sum = 0f;
            for (int c = 0; c < ch; c++)
            {
                int idx = (f * ch + c) * bytesPer;
                sum += ReadSample(input, idx, bytesPer, isFloat);
            }
            output[f] = sum / ch;
        }
        return framesToWrite;
    }

    private static float ReadSample(ReadOnlySpan<byte> b, int idx, int bytesPer, bool isFloat)
    {
        if (isFloat && bytesPer == 4) return BitConverter.ToSingle(b.Slice(idx, 4));
        if (bytesPer == 2) return (short)(b[idx] | (b[idx + 1] << 8)) / 32768f;
        if (bytesPer == 4) return BitConverter.ToInt32(b.Slice(idx, 4)) / 2147483648f;
        if (bytesPer == 3) // 24-bit signed
        {
            int v = b[idx] | (b[idx + 1] << 8) | (b[idx + 2] << 16);
            if ((v & 0x800000) != 0) v |= unchecked((int)0xFF000000);
            return v / 8388608f;
        }
        return 0f;
    }
}