namespace Atds.Studio.RVC.Core;

/// <summary>
/// All user-facing "sliders" for timbre control. None require training or samples.
/// Ranges are clamped by the processor.
/// </summary>
public sealed class VoiceParameters
{
    // Pitch in semitones (-12..12). 0 = unchanged.
    public float PitchSemitones { get; set; }

    // Formant / vocal-tract shift in semitones (-12..12). Changes perceived size without pitch.
    public float FormantSemitones { get; set; }

    // Brightness: high-shelf boost/cut in dB (-12..12). 0 = neutral.
    public float BrightnessDb { get; set; }

    // Presence: peaking boost around 3 kHz in dB (-12..12).
    public float PresenceDb { get; set; }

    // Warmth: low-shelf boost around 200 Hz in dB (-12..12).
    public float WarmthDb { get; set; }

    // Breathiness 0..1: adds filtered noise proportional to (1 - harmonicity).
    public float Breathiness { get; set; }

    // Roughness 0..1: adds small random pitch/amplitude jitter for a hoarse quality.
    public float Roughness { get; set; }

    // Whisper clarity 0..1: AGC + excitation to lift low-energy / whispered frames.
    public float WhisperClarity { get; set; }

    // Noise reduction 0..1: spectral-subtraction strength.
    public float NoiseReduction { get; set; }

    // Output gain in dB (-24..24).
    public float OutputGainDb { get; set; }

    // Bypass all processing (true = dry signal).
    public bool Bypass { get; set; }

    public static VoiceParameters Default => new();

    public VoiceParameters Clone() => (VoiceParameters)MemberwiseClone();

    internal void Clamp()
    {
        PitchSemitones = Math.Clamp(PitchSemitones, -24f, 24f);
        FormantSemitones = Math.Clamp(FormantSemitones, -24f, 24f);
        BrightnessDb = Math.Clamp(BrightnessDb, -24f, 24f);
        PresenceDb = Math.Clamp(PresenceDb, -24f, 24f);
        WarmthDb = Math.Clamp(WarmthDb, -24f, 24f);
        Breathiness = Math.Clamp(Breathiness, 0f, 1f);
        Roughness = Math.Clamp(Roughness, 0f, 1f);
        WhisperClarity = Math.Clamp(WhisperClarity, 0f, 1f);
        NoiseReduction = Math.Clamp(NoiseReduction, 0f, 1f);
        OutputGainDb = Math.Clamp(OutputGainDb, -36f, 36f);
    }
}

internal static class MathExt
{
    public static float Clamp01(this float v) => v < 0 ? 0 : v > 1 ? 1 : v;
}
