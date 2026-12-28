$port = 8080
Write-Host "Serving JESKO web showcase at http://localhost:$port"
Start-Process "http://localhost:$port"
python -m http.server $port --directory $PSScriptRoot
