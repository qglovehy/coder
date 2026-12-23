# Build a CodeR menu surface and return the controls that reflect the latest pet state.
# Items defines the menu rows, Target anchors the popup on the pet, and OnAction handles a selection.
function New-PetContextMenu {
    param($Items, $Target, [scriptblock]$OnAction)

    $markup = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'menu.xaml') -Raw -Encoding UTF8
    $popup = [Windows.Markup.XamlReader]::Parse($markup)
    $popup.PlacementTarget = $Target
    $surface = $popup.Child
    [Windows.Automation.AutomationProperties]::SetName($surface, 'CodeR')
    $rows = $surface.Child
    $controls = @{}
    $icons = @{
        pending = 'M2,3 L14,3 14,11 7,11 4,14 4,11 2,11 Z M5,6 L11,6 M5,8.5 L9,8.5'
        workspace = 'M2,3 L14,3 14,11 2,11 Z M8,11 L8,14 M5,14 L11,14'
        knowledge = 'M8,4 L6,2 L2,2 L2,12 L6,12 L8,14 L10,12 L14,12 L14,2 L10,2 Z M8,4 L8,14'
        toggleTop = 'M5,2 L11,2 M6,2 L6,7 4,10 12,10 10,7 10,2 M8,10 L8,14'
        settings = 'M3,4 L13,4 M3,8 L13,8 M3,12 L13,12 M6,2 L6,6 M10,6 L10,10 M7,10 L7,14'
        hide = 'M1,8 Q8,-1 15,8 Q8,17 1,8 M10,8 A2,2 0 1 0 6,8 A2,2 0 0 0 10,8 M2,14 L14,2'
    }
    $click = {
        param($sender, $eventArgs)
        $popup.IsOpen = $false
        & $OnAction ([string]$sender.Tag)
    }.GetNewClosure()

    foreach ($definition in $Items) {
        $row = New-Object Windows.Controls.Button
        $row.Style = $surface.Resources['PetMenuRow']
        $row.Tag = [string]$definition.id
        [Windows.Automation.AutomationProperties]::SetName($row, [string]$definition.label)
        $line = New-Object Windows.Controls.Border
        $line.Height = 1
        $line.Margin = '8,4,8,4'
        $line.Background = '#364050'
        $line.Visibility = if ($definition.separator) { 'Visible' } else { 'Collapsed' }
        [void]$rows.Children.Add($line)

        $layout = New-Object Windows.Controls.DockPanel
        $icon = New-Object Windows.Shapes.Path
        $icon.Data = [Windows.Media.Geometry]::Parse($icons[$row.Tag])
        $icon.Width = $icon.Height = 16
        $icon.Margin = '0,0,10,0'
        $icon.StrokeThickness = 1.35
        $icon.StrokeStartLineCap = $icon.StrokeEndLineCap = $icon.StrokeLineJoin = 'Round'
        $icon.Stroke = if ($row.Tag -eq 'pending') { '#8AE8C9' } else { '#A8B6CB' }
        [void]$layout.Children.Add($icon)

        $indicator = New-Object Windows.Controls.Border
        $indicator.CornerRadius = 9
        $indicator.MinWidth = 20
        $indicator.Padding = '5,0'
        $indicator.VerticalAlignment = 'Center'
        $detail = New-Object Windows.Controls.TextBlock
        $detail.Foreground = '#A0F2D6'
        $detail.FontWeight = 'SemiBold'
        $detail.TextAlignment = 'Center'
        $indicator.Child = $detail
        [Windows.Controls.DockPanel]::SetDock($indicator, 'Right')
        [void]$layout.Children.Add($indicator)

        $label = New-Object Windows.Controls.TextBlock
        $label.Text = [string]$definition.label
        $label.VerticalAlignment = 'Center'
        [void]$layout.Children.Add($label)
        $row.Content = $layout
        $row.Add_Click($click)
        [void]$rows.Children.Add($row)
        $controls[$row.Tag] = @{ Row = $row; Detail = $detail; Indicator = $indicator; Label = [string]$definition.label }
    }

    $popup.Add_PreviewKeyDown({
        param($sender, $eventArgs)
        if ($eventArgs.Key -eq 'Escape') {
            $popup.IsOpen = $false
            $eventArgs.Handled = $true
        }
    }.GetNewClosure())

    return @{ Popup = $popup; Controls = $controls }
}

# Set the count and checked state from the latest snapshots before opening the menu.
# Menu is the constructed popup, Count is the number of pending conversations, and Top is the saved layer.
function Show-PetContextMenu {
    param($Menu, [int]$Count, [bool]$Top)

    $pending = $Menu.Controls.pending
    $pending.Row.Visibility = if ($Count -gt 0) { 'Visible' } else { 'Collapsed' }
    $pending.Indicator.Background = '#24463F'
    $pending.Detail.Text = if ($Count -gt 99) { '99+' } else { [string]$Count }
    [Windows.Automation.AutomationProperties]::SetName($pending.Row, $pending.Label + ' ' + $Count)
    $pinned = $Menu.Controls.toggleTop
    $pinned.Detail.Text = if ($Top) { [string][char]0x2713 } else { '' }
    [Windows.Automation.AutomationProperties]::SetItemStatus($pinned.Row, $(if ($Top) { 'On' } else { 'Off' }))

    $Menu.Popup.IsOpen = $true
    $first = if ($Count -gt 0) { $pending.Row } else { $Menu.Controls.workspace.Row }
    [void]$first.Focus()
}
