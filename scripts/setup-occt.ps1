param([Parameter(Mandatory)][string]$Combined)
$ErrorActionPreference = 'Stop'
$root = Join-Path $Combined 'opencascade-8.0.2-vc14-64'
$deps = Join-Path $Combined '3rdparty-vc14-64'
$dest = Join-Path (Split-Path -Parent $PSScriptRoot) '.sdk/occt-8.0.2'
$runtime = Join-Path $dest 'win64/vc14/bin'
if (!(Test-Path "$root/inc/STEPCAFControl_Reader.hxx") -or !(Test-Path "$root/win64/vc14/lib/TKDESTEP.lib")) {
  throw 'Expected the extracted OCCT 8.0.2 combined x64 SDK'
}
New-Item -ItemType Directory -Force $runtime | Out-Null
Copy-Item "$root/inc" $dest -Recurse -Force
Copy-Item "$root/win64/vc14/lib" "$dest/win64/vc14" -Recurse -Force
Copy-Item "$root/LICENSE_LGPL_21.txt","$root/OCCT_LGPL_EXCEPTION.txt" $runtime -Force
$modules = 'TKBO TKBool TKFillet TKOffset TKBRep TKCAF TKCDF TKDE TKDESTEP TKernel TKG2d TKG3d TKGeomAlgo TKGeomBase TKHLR TKLCAF TKMath TKMesh TKPrim TKService TKShHealing TKTopAlgo TKV3d TKVCAF TKXCAF TKXSBase'
foreach ($name in $modules.Split(' ')) {
  Copy-Item -LiteralPath "$root/win64/vc14/bin/$name.dll" -Destination $runtime -Force
}
$libraries = 'avcodec-57 avformat-57 avutil-55 swscale-4 FreeImage freetype jemalloc openvr_api tbb12 tbbmalloc msvcp140 msvcp140_2 vcomp140 vcruntime140 vcruntime140_1'
$files = Get-ChildItem $deps -Recurse -File -Filter '*.dll' | Where-Object { $_.FullName -notmatch '\\debug\\' }
foreach ($name in $libraries.Split(' ')) {
  $dll = @($files | Where-Object BaseName -eq $name)
  if ($dll.Count -ne 1) { throw "Missing or ambiguous runtime: $name.dll" }
  Copy-Item -LiteralPath $dll[0].FullName -Destination $runtime -Force
}
Write-Host "OCCT SDK ready: $dest"
