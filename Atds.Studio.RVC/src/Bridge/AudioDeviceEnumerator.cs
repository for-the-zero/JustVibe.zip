using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace Atds.Studio.RVC.Bridge;

/// <summary>Information about an audio endpoint for the UI.</summary>
public sealed record AudioDevice(string Id, string Name, bool IsDefault, bool IsLoopback);

/// <summary>Enumerates WASAPI capture/render endpoints via NAudio.</summary>
public static class AudioDeviceEnumerator
{
    public static AudioDevice[] GetMicrophones()
    {
        using var devEnum = new MMDeviceEnumerator();
        var list = new List<AudioDevice>();
        foreach (var d in devEnum.EnumerateAudioEndPoints(DataFlow.Capture, DeviceState.Active))
        {
            list.Add(new AudioDevice(d.ID, d.FriendlyName, d == devEnum.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Multimedia), false));
        }
        return list.ToArray();
    }

    public static AudioDevice[] GetSpeakers()
    {
        using var devEnum = new MMDeviceEnumerator();
        var list = new List<AudioDevice>();
        foreach (var d in devEnum.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            list.Add(new AudioDevice(d.ID, d.FriendlyName, d == devEnum.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia), false));
        }
        return list.ToArray();
    }

    /// <summary>Render endpoints usable as loopback capture (system output / "what you hear").</summary>
    public static AudioDevice[] GetLoopbacks()
    {
        using var devEnum = new MMDeviceEnumerator();
        var list = new List<AudioDevice>();
        foreach (var d in devEnum.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            list.Add(new AudioDevice(d.ID, d.FriendlyName + " (loopback)", d == devEnum.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia), true));
        }
        return list.ToArray();
    }
}