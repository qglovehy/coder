# Prebuild scalable facial paths once from the same commands used on macOS.
function Read-PetFaces([string]$Path) {
    $asset = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw | ConvertFrom-Json
    $faces = @{}
    foreach ($entry in $asset.PSObject.Properties) {
        $expression = $entry.Value
        $eyes = [Windows.Media.Geometry]::Parse(($expression.eyes | ForEach-Object { $_ -join ' ' }) -join ' ')
        $mouth = [Windows.Media.Geometry]::Parse(($expression.mouth | ForEach-Object { $_ -join ' ' }) -join ' ')
        $eyes.Freeze()
        $mouth.Freeze()
        $faces[$entry.Name] = @{
            Eyes = $eyes; Mouth = $mouth; EyeWidth = $expression.eyeWidth
            Blink = [bool]$expression.blink; Filled = [bool]$expression.filled
        }
    }
    return $faces
}

# Switch between expressive visor shapes, with blink playback independent of the body.
function Set-PetFace($Visuals, $Expression, [bool]$Blink, [bool]$Dragging) {
    $Visuals.Eyes.Data = $Expression.Eyes
    $Visuals.Mouth.Data = $Expression.Mouth
    $Visuals.Eyes.StrokeThickness = $Expression.EyeWidth
    $Visuals.Mouth.Fill = if ($Expression.Filled) { $Visuals.Mouth.Stroke } else { [Windows.Media.Brushes]::Transparent }
    $eyeProperty = [Windows.Media.ScaleTransform]::ScaleYProperty
    $Visuals.EyeScale.BeginAnimation($eyeProperty, $null)
    if (-not $Blink -or $Dragging -or -not $Expression.Blink -or -not [Windows.SystemParameters]::ClientAreaAnimation) { return }
    $blinkClock = New-Object Windows.Media.Animation.DoubleAnimationUsingKeyFrames
    $blinkClock.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
    foreach ($key in @(@(4, 1), @(4.1, 0.14), @(4.24, 1))) {
        $time = [Windows.Media.Animation.KeyTime]::FromTimeSpan([TimeSpan]::FromSeconds($key[0]))
        [void]$blinkClock.KeyFrames.Add((New-Object Windows.Media.Animation.LinearDoubleKeyFrame($key[1], $time)))
    }
    $Visuals.EyeScale.BeginAnimation($eyeProperty, $blinkClock)
}
