# Offline Windows speech synthesis only. No microphone, sound output or API access.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$dir = Join-Path $PSScriptRoot '../output/synthetic'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voice = $speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
  if (-not $voice) { throw 'A local Chinese speech voice is required.' }
  $speaker.SelectVoice($voice.VoiceInfo.Name)
  $fmt = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  foreach ($row in @(@('month','看本月每日销售走势'),@('last7','只看最近七天'))) {
    $path = Join-Path $dir ($row[0]+'.wav')
    $speaker.SetOutputToWaveFile($path,$fmt)
    $speaker.Speak($row[1])
    $speaker.SetOutputToNull()
    Write-Output ($voice.VoiceInfo.Name+' '+$row[0]+' bytes '+(Get-Item -LiteralPath $path).Length)
  }
} finally { $speaker.Dispose() }
