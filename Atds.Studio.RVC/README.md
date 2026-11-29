# Atds Studio RVC — 无训练实时变声器

高质量、低占用、高自由度、低延迟的实时变声器。**不依赖任何训练模型或音色样本**，全部用一组滑块/选择框控制音色。基于 C# / NAudio / Avalonia + FluentAvalonia。

## 架构（三层）

- **Core** (`src/Core`)：纯 DSP，无音频设备依赖，可单元测试。
  - `Fft` / `StftStream`：radix-2 FFT + 75% 重叠 Hann STFT/ISTFT（COLA）。
  - `YinF0`：YIN 基频估计（CMNDF + 抛物线插值 + 置信度）。
  - `SpectralAnalyzer`：倒谱包络（共振峰）、谱质心（亮度）、谱平坦度（耳语/非周期）。
  - `Biquad`：低/高通、峰值/搁架 EQ、共振峰谐振器（RBJ cookbook）。
  - `SincResampler`：窗函数 sinc 任意比采样率转换。
  - `RingBuffer`：无锁 SPSC 环形缓冲。
  - `VoiceProcessor`：单遍 STFT 变调/共振峰（源-滤波器包络/精细结构分离 + 相位声码器相位传播）、气声、粗糙度、耳语清晰度、谱减降噪、EQ、增益、限幅。
  - `VoiceParameters`：全部滑块参数。
- **Bridge** (`src/Bridge`)：NAudio WASAPI。
  - `RealtimeEngine`：采集 → SPSC 环 → 专用 DSP 线程 → SPSC 环 → 播放。
  - `AudioDeviceEnumerator`：麦克风/扬声器/环回枚举。
  - `FileProcessor`：WAV 文件离线处理（测试/OBS 预渲染）。
- **UI** (`src/UI`)：Avalonia + FluentAvalonia，MVVM (CommunityToolkit)。
  - 设备选择、全部音色滑块、Start/Stop/Reset/Bypass、实时电平/延迟/欠载/回调耗时表。

## 滑块（全部无需训练）

| 滑块 | 范围 | 作用 |
|---|---|---|
| Pitch | ±12 半音 | 变调（独立保共振峰） |
| Formant / VTL | ±12 半音 | 声道长度/共振峰（变音色不变调） |
| Brightness | ±12 dB | 高搁架（闷/亮） |
| Presence | ±12 dB | 3kHz 峰值（清晰度） |
| Warmth | ±12 dB | 200Hz 低搁架（厚度） |
| Breathiness | 0–1 | 气声（噪声注入） |
| Roughness | 0–1 | 沙哑（抖动） |
| Whisper clarity | 0–1 | 耳语/低能量提升 |
| Noise reduction | 0–1 | 谱减降噪 |
| Output gain | ±24 dB | 输出增益 |
| Bypass | 开关 | 干信号旁路 |

## 构建与测试

```
dotnet build Atds.Studio.RVC.slnx -c Release
dotnet test  Atds.Studio.RVC.slnx -c Release
dotnet run   --project src/UI/Atds.Studio.RVC.UI.csproj
```

### 测试证据（本机实测）

- **单元测试 26/26 通过**：FFT 往返、环形缓冲、Biquad、YIN、重采样、STFT 重建、变调升 F0（实测 222Hz ≈ 期望 224.7）、共振峰、耳语提升、实时因子 <1、稳态低分配、限幅。
- **集成测试 4/4 通过（真实 WASAPI 硬件）**：
  - 真麦克风采集到非静音数据（Realtek）。
  - 真扬声器播放静音无异常（渲染路径）。
  - 环回捕获系统输出有数据（OBS 免驱动替代路径）。
  - **30 秒 DSP 压力测试**：5625 块，avg **1.55ms** / p99 **2.05ms** / 块预算 5.33ms（用 ~29% 预算），无持续超时。
- **端到端文件**：2s 输入 → 2s 有效 WAV 输出，RMS 0.179。
- **UI**：启动 12s 无崩溃、无 stderr 输出。

> OBS 虚拟声卡（VB-Cable）需用户自行安装，本机未装；已验证的免驱动替代是 WASAPI 环回捕获。主观音质需实机麦克风试听。

## OBS 路由

1. 安装 VB-Audio Virtual Cable。
2. 本应用输出选 Virtual Cable。
3. OBS 麦克风选 Virtual Cable。

## 许可

NAudio MIT、Avalonia MIT、FluentAvalonia MIT、CommunityToolkit.Mvvm MIT。纯 DSP 自实现，无传染性依赖。

## 已知限制（shortcut）

- 单声道盲源分离不可实时高质量；本产品默认不分离已混合馈送，建议捕获目标麦克风。
- 耳语“还原”为模板无关的混合激励近似（非忠实恢复原语调），会有机器人染色。
- 相位声码器变调在极端移调下有 phasiness；默认范围干净。
- `SincResampler` 为块处理，设备路径用 WASAPI AutoConvertPcm 做速率转换。