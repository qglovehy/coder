# Build one native timeline from normalized keyframes and a shared motion duration.
function New-PetTimeline($Values, [double]$Seconds, [bool]$Once, [double]$Direction = 1) {
    $timeline = New-Object Windows.Media.Animation.DoubleAnimationUsingKeyFrames
    if (-not $Once) { $timeline.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever }
    for ($index = 0; $index -lt $Values.Count; $index++) {
        $time = [TimeSpan]::FromSeconds($Seconds * $index / ($Values.Count - 1))
        $frame = New-Object Windows.Media.Animation.EasingDoubleKeyFrame
        $frame.Value = $Direction * $Values[$index]
        $frame.KeyTime = [Windows.Media.Animation.KeyTime]::FromTimeSpan($time)
        $frame.EasingFunction = New-Object Windows.Media.Animation.SineEase
        $frame.EasingFunction.EasingMode = 'EaseInOut'
        [void]$timeline.KeyFrames.Add($frame)
    }
    return $timeline
}

# Set expression, posture and movement on the WPF clock without per-frame script work.
function Set-PetPose($Visuals, $Options, $Profile) {
    $translate = [Windows.Media.TranslateTransform]
    $angle = [Windows.Media.RotateTransform]::AngleProperty
    $animate = -not $Options.dragging -and [Windows.SystemParameters]::ClientAreaAnimation
    $Visuals.Body.Opacity = if ($Profile.opacity) { $Profile.opacity } else { 1 }
    $Visuals.Lift.BeginAnimation($translate::YProperty, $null)
    $Visuals.Lift.BeginAnimation($translate::XProperty, $null)
    $Visuals.WaterFlow.BeginAnimation($translate::XProperty, $null)
    $Visuals.Tilt.BeginAnimation($angle, $null)
    $Visuals.Tilt.Angle = if ($Profile.bedding -or ($Options.motion -and $animate)) { [double](@($Profile.tilt)[0]) } else { 0 }
    $Visuals.Water.Visibility = if ($Profile.waves -and $Options.motion) { 'Visible' } else { 'Collapsed' }
    if ($animate -and $Options.motion) {
        $Visuals.Lift.BeginAnimation($translate::YProperty, (New-PetTimeline $Profile.lift $Profile.seconds ([bool]$Profile.once) -1))
        if ($Profile.tilt -is [array]) {
            $Visuals.Tilt.BeginAnimation($angle, (New-PetTimeline $Profile.tilt $Profile.seconds ([bool]$Profile.once)))
        }
        if ($Profile.sway) {
            $Visuals.Lift.BeginAnimation($translate::XProperty, (New-PetTimeline $Profile.sway $Profile.seconds ([bool]$Profile.once)))
        }
        if ($Profile.waves) {
            $Visuals.WaterFlow.BeginAnimation($translate::XProperty, (New-PetTimeline @(-3, 3, -3) $Profile.seconds $false))
        }
    }
}

# Move the two built-in sprite joints independently on the native animation clock.
function Set-PetArms($Arms, $Profile, [bool]$Enabled, [bool]$Animate) {
    $angle = [Windows.Media.RotateTransform]::AngleProperty
    foreach ($side in @('left', 'right')) {
        $arm = $Arms[$side]
        $track = $Profile.arms.$side
        $arm.Angle.BeginAnimation($angle, $null)
        $arm.Angle.Angle = 0
        $arm.Image.Visibility = if ($Enabled) { 'Visible' } else { 'Collapsed' }
        if (-not $Enabled) { continue }
        $arm.Angle.Angle = [double]$track.angle[0]
        if ($Animate) {
            $arm.Angle.BeginAnimation($angle, (New-PetTimeline $track.angle $Profile.seconds ([bool]$Profile.once)))
        }
    }
}
