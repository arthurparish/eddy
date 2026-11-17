param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$synthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $synthesizer.SelectVoice('Microsoft David Desktop')
  $synthesizer.Rate = -1
  $phrases = @('Welcome to this short guide.', 'Now open the custom collection.', 'Choose a blue label for your project.', 'Save your changes.')
  for ($index = 0; $index -lt $phrases.Length; $index++) {
    $synthesizer.SetOutputToWaveFile((Join-Path $OutputDirectory "phrase-$index.wav"))
    $synthesizer.Speak($phrases[$index])
    $synthesizer.SetOutputToNull()
  }
  $synthesizer.SetOutputToWaveFile((Join-Path $OutputDirectory 'short.wav'))
  $synthesizer.Speak('Custom collection.')
  $synthesizer.SetOutputToNull()
} finally { $synthesizer.Dispose() }
