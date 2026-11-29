using Avalonia;
using Avalonia.Controls;
using Avalonia.Data;

namespace Atds.Studio.RVC.UI.Views;

public partial class SliderRow : UserControl
{
    public static readonly StyledProperty<string> TitleProperty =
        AvaloniaProperty.Register<SliderRow, string>(nameof(Title));
    public static readonly StyledProperty<string> HintProperty =
        AvaloniaProperty.Register<SliderRow, string>(nameof(Hint));
    public static readonly StyledProperty<double> MinProperty =
        AvaloniaProperty.Register<SliderRow, double>(nameof(Min), 0);
    public static readonly StyledProperty<double> MaxProperty =
        AvaloniaProperty.Register<SliderRow, double>(nameof(Max), 1);
    public static readonly StyledProperty<double> ValueProperty =
        AvaloniaProperty.Register<SliderRow, double>(nameof(Value), 0, defaultBindingMode: BindingMode.TwoWay);

    public string Title { get => GetValue(TitleProperty); set => SetValue(TitleProperty, value); }
    public string Hint { get => GetValue(HintProperty); set => SetValue(HintProperty, value); }
    public double Min { get => GetValue(MinProperty); set => SetValue(MinProperty, value); }
    public double Max { get => GetValue(MaxProperty); set => SetValue(MaxProperty, value); }
    public double Value { get => GetValue(ValueProperty); set => SetValue(ValueProperty, value); }

    public SliderRow() => InitializeComponent();
}