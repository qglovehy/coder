# Build the chest core and bedding once from the shared vector shapes.
function Initialize-PetAccessories($Window, $Asset) {
    $parts = @{ Energy = $null }
    $layers = @{ Core = 'EnergyCore'; Charging = 'ChargingBolt'; Pillow = 'Pillow'; Blanket = 'Blanket' }
    foreach ($name in $layers.Keys) {
        $container = $Window.FindName($layers[$name])
        $parts[$name] = $container
        foreach ($shape in $Asset.$name) {
            $part = New-Object Windows.Shapes.Path
            $part.Data = [Windows.Media.Geometry]::Parse(($shape.path | ForEach-Object { $_ -join ' ' }) -join ' ')
            if ($shape.color -eq 'energy') {
                $parts.Energy = $part
            } else {
                $part.Fill = [Windows.Media.BrushConverter]::new().ConvertFromString($shape.color)
            }
            [void]$container.Children.Add($part)
        }
    }
    return $parts
}

# Apply a stable battery color independently of the pose animation.
function Set-PetEnergyColor($Accessories, [string]$Color) {
    $Accessories.Energy.Fill = [Windows.Media.BrushConverter]::new().ConvertFromString($Color)
}

# Show the built-in accessories on the matching artwork.
function Set-PetAccessories($Accessories, [bool]$Bundled, [bool]$Resting) {
    $Accessories.Core.Visibility = if ($Bundled) { 'Visible' } else { 'Collapsed' }
    $visibility = if ($Bundled -and $Resting) { 'Visible' } else { 'Collapsed' }
    $Accessories.Pillow.Visibility = $visibility
    $Accessories.Blanket.Visibility = $visibility
}

# Show or hide the lightning without restarting the active pose.
function Set-PetCharging($Accessories, [bool]$Charging) {
    $Accessories.Charging.Visibility = if ($Charging) { 'Visible' } else { 'Collapsed' }
}
