"""Build an internal Windows bundle from the pinned sibling checkout."""
import hashlib
import json
from pathlib import Path
import subprocess
import zipfile

repo = Path(__file__).resolve().parents[1]
source = repo.parent / "SpaceSift"
spec = Path(__file__).with_name("spacesift.json")
pins = json.loads(spec.read_bytes())
out = repo / "target" / "spacesift"
out.mkdir(parents=True, exist_ok=True)
archive = out / f"spacesift-{pins['version']}-windows-x64.zip"
metadata = json.loads(subprocess.check_output([
    "cargo", "metadata", "--locked", "--offline", "--format-version", "1",
    "--filter-platform", "x86_64-pc-windows-msvc"], cwd=source))
notices = ["Internal test only. Distribution review pending for SpaceSift, DirectML, ONNX Runtime and weights.",
           "Cargo inventory includes build and test dependencies."]
with zipfile.ZipFile(archive.with_suffix(".tmp"), "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as z:
    for name, key in [("spacesift.exe", "exe"), ("DirectML.dll", "dll")]:
        data = (source / "target/release" / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != pins[key]:
            raise ValueError(f"Unexpected SHA-256 for {name}")
        z.writestr(name, data)
    z.write(spec, "spacesift.json")
    for p in metadata["packages"]:
        ident = p["name"] + "-" + p["version"]
        notices.append(ident + " " + (p["license"] or "UNDECLARED"))
        for f in Path(p["manifest_path"]).parent.glob("LICENSE*"):
            if f.is_file():
                z.write(f, f"licenses/{ident}/{f.name}")
    z.writestr("NOTICE.txt", "\n".join(notices))
archive.with_suffix(".tmp").replace(archive)
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
print(archive, digest)
