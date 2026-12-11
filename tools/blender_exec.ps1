# Send a Python file to the Blender MCP add-on (port 9876) and print the JSON reply.
# Usage: powershell -File tools\blender_exec.ps1 -File blender\make_train.py
# Protocol (official Blender MCP add-on): JSON {"type":"execute","code":"...","strict_json":false} + "\0".
# Code must put its return value in a dict named `result`.
param([Parameter(Mandatory = $true)][string]$File, [int]$Port = 9876, [int]$TimeoutMs = 120000)
$code = [string][IO.File]::ReadAllText((Resolve-Path $File), [Text.Encoding]::UTF8)
$payload = @{ type = 'execute'; code = $code; strict_json = $false } | ConvertTo-Json -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($payload) + [byte]0
$c = New-Object Net.Sockets.TcpClient('127.0.0.1', $Port)
$s = $c.GetStream(); $s.ReadTimeout = $TimeoutMs
$s.Write($bytes, 0, $bytes.Length); $s.Flush()
$ms = New-Object IO.MemoryStream; $buf = New-Object byte[] 65536
while ($true) {
  $n = $s.Read($buf, 0, $buf.Length); if ($n -le 0) { break }
  $ms.Write($buf, 0, $n)
  if ($buf[$n - 1] -eq 0) { break }
}
$c.Close()
[Text.Encoding]::UTF8.GetString($ms.ToArray()).TrimEnd([char]0)

