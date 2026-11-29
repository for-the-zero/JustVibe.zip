using System.Collections.ObjectModel;
using System.Timers;
using Atds.Studio.RVC.Bridge;
using Atds.Studio.RVC.Core;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Timer = System.Timers.Timer;

namespace Atds.Studio.RVC.UI.ViewModels;

public sealed partial class MainViewModel : ObservableObject
{
    private readonly RealtimeEngine _engine = new();
    private readonly Timer _timer;
    private VoiceParameters _params = VoiceParameters.Default;

    public ObservableCollection<AudioDevice> Microphones { get; } = new();
    public ObservableCollection<AudioDevice> Speakers { get; } = new();
    public ObservableCollection<AudioDevice> Loopbacks { get; } = new();

    [ObservableProperty] private AudioDevice? _selectedMic;
    [ObservableProperty] private AudioDevice? _selectedSpeaker;
    [ObservableProperty] private bool _useLoopback;
    [ObservableProperty] private bool _isRunning;
    [ObservableProperty] private string _status = "待机中";

    // sliders
    [ObservableProperty] private double _pitch;
    [ObservableProperty] private double _formant;
    [ObservableProperty] private double _brightness;
    [ObservableProperty] private double _presence;
    [ObservableProperty] private double _warmth;
    [ObservableProperty] private double _breathiness;
    [ObservableProperty] private double _roughness;
    [ObservableProperty] private double _whisper;
    [ObservableProperty] private double _noiseReduction;
    [ObservableProperty] private bool _enableNoiseReduction = true;
    [ObservableProperty] private double _outputGain;
    [ObservableProperty] private bool _bypass;

    // stats
    [ObservableProperty] private double _outputRms;
    [ObservableProperty] private double _latencyMs;
    [ObservableProperty] private long _underruns;
    [ObservableProperty] private long _dropped;
    [ObservableProperty] private double _maxCallbackMs;

    public MainViewModel()
    {
        LoadDevices();
        _timer = new Timer(250) { AutoReset = true };
        _timer.Elapsed += (_, _) => RefreshStats();
        _timer.Start();
        SelectedMic = Microphones.FirstOrDefault();
        SelectedSpeaker = Speakers.FirstOrDefault();
    }

    private void LoadDevices()
    {
        try
        {
            foreach (var d in AudioDeviceEnumerator.GetMicrophones()) Microphones.Add(d);
            foreach (var d in AudioDeviceEnumerator.GetSpeakers()) Speakers.Add(d);
            foreach (var d in AudioDeviceEnumerator.GetLoopbacks()) Loopbacks.Add(d);
        }
        catch (Exception ex) { Status = "设备枚举失败：" + ex.Message; }
    }

    partial void OnSelectedMicChanged(AudioDevice? value) => Reconfigure();
    partial void OnSelectedSpeakerChanged(AudioDevice? value) => Reconfigure();
    partial void OnUseLoopbackChanged(bool value) => Reconfigure();

    private void Reconfigure()
    {
        if (_engine.IsRunning) return;
        _engine.Configure(SelectedMic?.Id, SelectedSpeaker?.Id, UseLoopback);
    }

    [RelayCommand]
    private void Start()
    {
        try
        {
            _engine.Configure(SelectedMic?.Id, SelectedSpeaker?.Id, UseLoopback);
            ApplyParameters();
            _engine.Start();
            IsRunning = true;
            Status = "运行中 — 对着麦克风说话即可";
        }
        catch (Exception ex) { Status = "启动失败：" + ex.Message; }
    }

    [RelayCommand]
    private void Stop()
    {
        _engine.Stop();
        IsRunning = false;
        Status = "已停止";
    }

    [RelayCommand]
    private void ResetParams() => ApplyPreset("原声");

    // ---- 预设 ----
    [RelayCommand] private void PresetNatural() => ApplyPreset("自然");
    [RelayCommand] private void PresetDeep()    => ApplyPreset("低沉");
    [RelayCommand] private void PresetBright()  => ApplyPreset("明亮");
    [RelayCommand] private void PresetWhisper() => ApplyPreset("耳语");
    [RelayCommand] private void PresetRobot()   => ApplyPreset("机器人");
    [RelayCommand] private void PresetOriginal()=> ApplyPreset("原声");

    private void ApplyPreset(string name)
    {
        // 先全部归零
        Pitch = Formant = Brightness = Presence = Warmth = 0;
        Breathiness = Roughness = Whisper = NoiseReduction = 0;
        OutputGain = 0; Bypass = false;

        switch (name)
        {
            case "低沉":   Pitch = -3; Formant = -2; Warmth = 4; break;
            case "明亮":   Pitch = 2;  Formant = 2;  Brightness = 5; Presence = 3; break;
            case "耳语":   Whisper = 0.8; Breathiness = 0.5; NoiseReduction = 0.5; OutputGain = 6; break;
            case "机器人": Roughness = 0.7; Formant = 3; Brightness = 2; break;
            case "原声":   /* all zero */ break;
            default:       /* 自然: subtle */ Pitch = 1; Formant = -1; Warmth = 1; break;
        }
        Status = "已应用预设：" + name;
    }

    private void ApplyParameters()
    {
        _params.PitchSemitones = (float)Pitch;
        _params.FormantSemitones = (float)Formant;
        _params.BrightnessDb = (float)Brightness;
        _params.PresenceDb = (float)Presence;
        _params.WarmthDb = (float)Warmth;
        _params.Breathiness = (float)Breathiness;
        _params.Roughness = (float)Roughness;
        _params.WhisperClarity = (float)Whisper;
        _params.NoiseReduction = EnableNoiseReduction ? (float)NoiseReduction : 0f;
        _params.OutputGainDb = (float)OutputGain;
        _params.Bypass = Bypass;
        _engine.Parameters = _params;
    }

    partial void OnPitchChanged(double value) => ApplyParameters();
    partial void OnFormantChanged(double value) => ApplyParameters();
    partial void OnBrightnessChanged(double value) => ApplyParameters();
    partial void OnPresenceChanged(double value) => ApplyParameters();
    partial void OnWarmthChanged(double value) => ApplyParameters();
    partial void OnBreathinessChanged(double value) => ApplyParameters();
    partial void OnRoughnessChanged(double value) => ApplyParameters();
    partial void OnWhisperChanged(double value) => ApplyParameters();
    partial void OnNoiseReductionChanged(double value) => ApplyParameters();
    partial void OnEnableNoiseReductionChanged(bool value) => ApplyParameters();
    partial void OnOutputGainChanged(double value) => ApplyParameters();
    partial void OnBypassChanged(bool value) => ApplyParameters();

    private void RefreshStats()
    {
        var s = _engine.Stats;
        OutputRms = s.OutputRms;
        LatencyMs = s.LatencyMs;
        Underruns = s.UnderrunCount;
        Dropped = s.DroppedFrames;
        MaxCallbackMs = s.MaxCallbackMs;
    }
}