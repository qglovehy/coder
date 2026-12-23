# Decode a PNG once and close its file before handing it to WPF.
function Read-PetBitmap([string]$Path) {
    $bitmap = New-Object Windows.Media.Imaging.BitmapImage
    $bitmap.BeginInit()
    $bitmap.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $stream = [IO.File]::OpenRead($Path)
    try {
        $bitmap.StreamSource = $stream
        $bitmap.EndInit()
        $bitmap.Freeze()
    } finally { $stream.Dispose() }
    return $bitmap
}

# Return native frame assets only when the selected skin or track has changed.
function Read-PetTrack([string]$Directory, [string]$Skin, [string]$Activity, [string]$Previous, [bool]$Animate, $Bundled) {
    if (-not $Skin) {
        if ($Previous) { return @{ Key = ''; First = $Bundled; Animation = $null } }
        return
    }
    $root = Join-Path $Directory ('desktop-pet-skins\' + $Skin)
    $asset = Read-Snapshot (Join-Path $root 'skin.json')
    if (-not $asset) { throw 'Unable to read the custom skin' }
    $track = if ($asset.frames.$Activity) { $Activity } else { 'idle' }
    $key = $Skin + ':' + $track + ':' + $Animate
    if ($key -eq $Previous) { return }

    $frames = @($asset.frames.$track)
    if ($frames.Count -lt 1 -or $asset.fps -lt 4 -or $asset.fps -gt 24) { throw 'Invalid skin frame list' }
    $animation = if ($frames.Count -gt 1 -and $Animate) { New-Object Windows.Media.Animation.ObjectAnimationUsingKeyFrames }
    for ($index = 0; $index -lt $frames.Count; $index++) {
        if ($frames[$index] -notmatch '^[a-z]+-\d+\.png$') { throw 'Invalid skin frame path' }
        $frame = Read-PetBitmap (Join-Path $root $frames[$index])
        if ($index -eq 0) { $first = $frame }
        if (-not $animation) { break }
        $time = [Windows.Media.Animation.KeyTime]::FromTimeSpan([TimeSpan]::FromSeconds($index / $asset.fps))
        [void]$animation.KeyFrames.Add((New-Object Windows.Media.Animation.DiscreteObjectKeyFrame($frame, $time)))
    }
    if ($animation) {
        $animation.Duration = [Windows.Duration]::new([TimeSpan]::FromSeconds($frames.Count / $asset.fps))
        $animation.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
    }
    return @{ Key = $key; First = $first; Animation = $animation }
}
