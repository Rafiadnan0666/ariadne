$files = @(
  "src/main/security.ts",
  "src/main/ai/registry.ts",
  "src/main/ai/index.ts",
  "src/main/index.ts",
  "src/main/tabs.ts",
  "src/main/capture.ts",
  "src/main/ai/agent-state.ts",
  "src/main/ai/context/PageExtractor.ts",
  "src/main/ai/context/EmbeddingStore.ts",
  "src/main/e2e-agent.ts"
)

foreach ($file in $files) {
  $content = Get-Content $file -Raw
  
  # Skip if already has safe-logger import
  if ($content -match "from '.\/safe-logger'") {
    # Already has import
  } else {
    # Add import after other imports
    $content = $content -replace "import \{([^}]+)\} from 'electron'", "import {`$1} from 'electron'`nimport { log } from './safe-logger'"
  }
  
  # Replace console.log -> log.log
  $content = $content -replace '\bconsole\.log\(', 'log.log('
  # Replace console.warn -> log.warn
  $content = $content -replace '\bconsole\.warn\(', 'log.warn('
  # Replace console.error -> log.error
  $content = $content -replace '\bconsole\.error\(', 'log.error('
  
  # Fix any double replacements
  $content = $content -replace 'log\.log\.log\(', 'log.log('
  $content = $content -replace 'log\.warn\.warn\(', 'log.warn('
  $content = $content -replace 'log\.error\.error\(', 'log.error('
  $content = $content -replace 'warn\.error\(', 'error('
  $content = $content -replace 'error\.error\(', 'error('
  
  Set-Content $file $content
  Write-Host "Fixed $file"
}