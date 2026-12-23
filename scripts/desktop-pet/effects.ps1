# Build brushes once when the chosen light color changes.
function Set-PetGlowColor($Visuals, [string]$Color) {
    $accent = [Windows.Media.ColorConverter]::ConvertFromString($Color)
    $statusBrush = New-Object Windows.Media.SolidColorBrush($accent)
    $statusBrush.Freeze()
    $Visuals.Light.Fill = $statusBrush
    $core = [Windows.Media.Color]::FromRgb(
        [byte][Math]::Round($accent.R + (255 - $accent.R) * 0.68),
        [byte][Math]::Round($accent.G + (255 - $accent.G) * 0.68),
        [byte][Math]::Round($accent.B + (255 - $accent.B) * 0.68))
    $coreBrush = [Windows.Media.SolidColorBrush]::new($core)
    $coreBrush.Freeze()
    foreach ($group in $Visuals.Groups) {
        for ($index = 0; $index -lt $group.Children.Count; $index++) {
            $group.Children[$index].Stroke = if ($index -eq $group.Children.Count - 1) { $coreBrush } else { $statusBrush }
        }
    }
}

# Draw a bright center and outward falloff, projecting body coordinates into the given container.
function Set-PetLightPaths($Container, $Lines, [double]$Left = 0, [double]$Top = 0) {
    $path = New-Object Windows.Media.StreamGeometry
    $pen = $path.Open()
    try {
        foreach ($line in $Lines) {
            $pen.BeginFigure([Windows.Point]::new($line[0][0] - $Left, $line[0][1] - $Top), $false, $false)
            for ($index = 1; $index -lt $line.Count; $index++) {
                $pen.LineTo([Windows.Point]::new($line[$index][0] - $Left, $line[$index][1] - $Top), $true, $false)
            }
        }
    } finally { $pen.Dispose() }
    $path.Freeze()
    foreach ($layer in @(@(4.4, 0.09), @(3.35, 0.15), @(2.6, 0.25), @(1.9, 0.83), @(0.95, 1))) {
        $line = [Windows.Shapes.Path]::new()
        $line.Data = $path
        $line.StrokeThickness = $layer[0]
        $line.Opacity = $layer[1]
        $line.StrokeStartLineCap = 'Round'
        $line.StrokeEndLineCap = 'Round'
        $line.StrokeLineJoin = 'Round'
        [void]$Container.Children.Add($line)
    }
}

# Mount the body lights and the two arm strips within their respective transforms.
function Initialize-PetLights($Window, $Paths) {
    $bodyLights = $Window.FindName('BodyLights')
    Set-PetLightPaths $bodyLights $Paths.body
    $groups = @($bodyLights)
    foreach ($side in @('Left', 'Right')) {
        $arm = $Window.FindName($side + 'Arm')
        $lights = $Window.FindName($side + 'ArmLights')
        Set-PetLightPaths $lights $Paths.($side + 'Arm') ([Windows.Controls.Canvas]::GetLeft($arm)) ([Windows.Controls.Canvas]::GetTop($arm))
        $groups += $lights
    }
    return @{ Groups = $groups; Light = $Window.FindName('StatusLight') }
}

# Blend from the currently displayed brightness to the next state.
function Set-PetLightLevel($Layer, [double]$Level, [bool]$Animate) {
    $opacity = [Windows.UIElement]::OpacityProperty
    $current = $Layer.Opacity
    $Layer.BeginAnimation($opacity, $null)
    $Layer.Opacity = $Level
    if (-not $Animate -or [Math]::Abs($current - $Level) -lt 0.001) { return }
    $fade = New-Object Windows.Media.Animation.DoubleAnimation
    $fade.From = $current
    $fade.To = $Level
    $fade.Duration = [Windows.Duration]::new([TimeSpan]::FromMilliseconds(450))
    $fade.EasingFunction = New-Object Windows.Media.Animation.SineEase
    $fade.EasingFunction.EasingMode = 'EaseInOut'
    $fade.FillBehavior = 'Stop'
    $clock = $fade.CreateClock($true)
    $Layer.ApplyAnimationClock($opacity, $clock)
    $clock.Controller.Begin()
    $clock.Controller.SeekAlignedToLastTick([TimeSpan]::Zero, 'BeginTime')
}

# Keep the built-in armor seams lit and fade only when the state changes.
function Set-PetGlow($Visuals, $Profile, [bool]$Enabled, [bool]$Animate, [bool]$Bundled) {
    $level = if ($Enabled) { [double]$Profile.glow } else { 0 }
    $seamLevel = if ($Enabled -and $Bundled) { 0.87 + $level * 0.13 } else { 0 }
    foreach ($group in $Visuals.Groups) {
        Set-PetLightLevel $group $seamLevel $Animate
    }
}

# Build the reusable flame layers from the shared vector shapes.
function Initialize-PetFire($Container, $Asset) {
    foreach ($shape in $Asset.shapes) {
        $part = New-Object Windows.Shapes.Path
        $part.Data = [Windows.Media.Geometry]::Parse(($shape.path | ForEach-Object { $_ -join ' ' }) -join ' ')
        $part.Fill = New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($shape.color))
        [void]$Container.Children.Add($part)
    }
}

# Play one short burst from the mouth using opacity and scale keyframes.
function Set-PetFire($Visuals, $Asset, $Profile, [bool]$Animate) {
    $opacity = [Windows.UIElement]::OpacityProperty
    $x = [Windows.Media.ScaleTransform]::ScaleXProperty
    $y = [Windows.Media.ScaleTransform]::ScaleYProperty
    $Visuals.Fire.BeginAnimation($opacity, $null)
    $Visuals.FireScale.BeginAnimation($x, $null)
    $Visuals.FireScale.BeginAnimation($y, $null)
    if ($Profile.fire -and $Animate) {
        $Visuals.Fire.BeginAnimation($opacity, (New-PetTimeline $Asset.opacity $Profile.seconds $true))
        $Visuals.FireScale.BeginAnimation($x, (New-PetTimeline $Asset.scale $Profile.seconds $true))
        $Visuals.FireScale.BeginAnimation($y, (New-PetTimeline $Asset.scale $Profile.seconds $true))
    }
}
