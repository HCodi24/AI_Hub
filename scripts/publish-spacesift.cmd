@echo off
setlocal
cd /d "%~dp0" || exit /b 1
python -u -c "import sys,pathlib; f=pathlib.Path(sys.argv[1]); sys.argv=sys.argv[1:]; exec(compile(f.read_text(encoding='utf-8').split('\n# PYTHON\n',1)[1],str(f),'exec'))" "%~f0" %*
set "rc=%errorlevel%"
if "%~1"=="" pause
exit /b %rc%
# PYTHON
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, tomllib, zipfile
from pathlib import Path

cli = argparse.ArgumentParser(description="Build and publish HCodi24/SpaceSift Windows x64")
cli.add_argument("--check", action="store_true", help="Build and verify locally without pushing or changing project files")
args = cli.parse_args()
root = Path(sys.argv[0]).resolve().parents[1]
src = root.parent / "SpaceSift"
out = root / "target/spacesift"
out.mkdir(parents=True, exist_ok=True)
repo = "HCodi24/SpaceSift"
spec = root / "scripts/spacesift.json"
sha = lambda data: hashlib.sha256(data).hexdigest()

def require(ok, msg):
    if not ok:
        raise SystemExit("ERROR: " + msg)

def run(*cmd, cwd=src):
    return subprocess.check_output(cmd, cwd=cwd).decode("utf-8").strip()

def git(*cmd):
    return run("git", "-c", "safe.directory="+src.as_posix(), *cmd)

def api(path):
    return json.loads(run("gh", "api", "repos/"+repo+"/"+path))

def clean():
    require(git("branch","--show-current") == "main" and not git("status","--porcelain"),
            "Commit changes in SpaceSift on main first. No automatic staging of user files.")

clean()
head = git("rev-parse","HEAD")
original = spec.read_bytes()
pins = json.loads(original)
version = tomllib.loads((src/"Cargo.toml").read_text("utf-8-sig"))["package"]["version"]
def semver(v):
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",v), "Expected a stable version: "+v)
    return tuple(map(int,v.split(".")))

latest = pins["version"]
if not args.check:
    for flag in ([], ["--push"]):
        url = git("remote","get-url",*flag,"origin").removesuffix(".git").lower()
        require(url in ("https://github.com/hcodi24/spacesift","git@github.com:hcodi24/spacesift"),"Unexpected origin")
    latest = api("releases/latest")["tag_name"].removeprefix("v")
    require(api("commits/main")["sha"] == head, "Sync main with GitHub before publishing.")
    require(api("commits/v"+latest)["sha"] != head, "This commit is already released.")
    require(semver(latest) >= semver(pins["version"]), "MutiS already references a newer release.")
require(semver(version) >= semver(latest), "Source version is behind the release.")
if version == latest:
    major, minor, patch = semver(version)
    version = f"{major}.{minor}.{patch+1}"
tag = "v"+version
print("CHECK" if args.check else "PUBLISH", repo, head[:10], "->", tag)
if not args.check:
    require(not git("ls-remote","--tags","origin","refs/tags/"+tag), "Tag exists. Inspect GitHub releases before retrying.")

# Reuse only the checked runtime and third-party notices from the published Windows package.
base = "spacesift-0.2.0-windows-x64.zip"
baseline = out/"public"/base
if not baseline.exists():
    baseline = out/("verified-"+base)
if not baseline.exists():
    subprocess.run(["gh","release","download","v0.2.0","-R",repo,"-p",base,"-O",baseline],check=True)
require(sha(baseline.read_bytes())=="8f1f459c73e91f444f96a0a07bcbc9f1058348dd1d7244d540ce3167b493f143","Unexpected runtime archive")
with zipfile.ZipFile(baseline) as z:
    dll = z.read("DirectML.dll")
    notices = {n:z.read(n) for n in z.namelist() if n.startswith(("licenses/DirectML/","licenses/ORT-","licenses/Apache-"))}
require(sha(dll)==pins["dll"] and len(notices)>=5,"Runtime or licenses changed")

with tempfile.TemporaryDirectory(dir=out) as temp:
    work = Path(temp)
    for name in ("Cargo.toml","Cargo.lock"):
        shutil.copyfile(src/name,work/name)
    for name in ("src","tests","examples","eval/images"):
        shutil.copytree(src/name,work/name)
    shutil.copyfile(src/"eval/manifest.csv",work/"eval/manifest.csv")
    cargo = work/"Cargo.toml"
    lock = work/"Cargo.lock"
    package = tomllib.loads(cargo.read_text("utf-8-sig"))["package"]
    require(package["name"]=="spacesift","Unexpected Cargo project")
    old = ('version = "'+package["version"]+'"').encode()
    new = ('version = "'+version+'"').encode()
    cargo.write_bytes(cargo.read_bytes().replace(old,new,1))
    lock.write_bytes(re.sub(rb'(name = "spacesift"\r?\n)'+re.escape(old),rb'\g<1>'+new,lock.read_bytes(),count=1))
    meta = json.loads(run("cargo","metadata","--locked","--format-version","1","--filter-platform","x86_64-pc-windows-msvc",cwd=work))
    require(any(p["name"]=="ort-sys" and p["version"]=="2.0.0-rc.12" for p in meta["packages"]),"Refresh ONNX Runtime notices")
    target = out/"publish-target"
    binary = target/"release/spacesift.exe"
    binary.parent.mkdir(parents=True,exist_ok=True)
    (binary.parent/"DirectML.dll").write_bytes(dll)
    # Use a regular directory for test grants. Redirected Windows temp paths may be junctions.
    test_env = dict(os.environ, TEMP=str(work), TMP=str(work))
    flags = ["--locked","--release","--target-dir",target]
    subprocess.run(["cargo","test",*flags],cwd=work,env=test_env,check=True)
    subprocess.run(["cargo","build",*flags],cwd=work,check=True)
    require(run(binary,"--version",cwd=work)=="spacesift "+version,"Wrong executable version")
    pins.update(version=version,exe=sha(binary.read_bytes()))
    manifest = (json.dumps(pins,indent=2)+"\n").encode()
    archive = work/f"spacesift-{version}-windows-x64.zip"
    inventory = [f"SpaceSift {version} for Windows x64. No model weights included.",
                 "DirectML and ONNX Runtime notices in licenses/. Cargo inventory includes build and test dependencies."]
    with zipfile.ZipFile(archive,"w",zipfile.ZIP_DEFLATED,strict_timestamps=False) as z:
        z.write(binary,"spacesift.exe")
        z.writestr("DirectML.dll",dll)
        z.writestr("spacesift.json",manifest)
        for name,data in notices.items():
            z.writestr(name,data)
        for p in meta["packages"]:
            ident = p["name"]+"-"+p["version"]
            inventory.append(ident+" "+(p["license"] or "UNDECLARED"))
            for f in Path(p["manifest_path"]).parent.glob("LICENSE*"):
                if f.is_file():
                    z.write(f,"licenses/"+ident+"/"+f.name)
        z.writestr("NOTICE.txt","\n".join(inventory))
    with zipfile.ZipFile(archive) as z:
        require(z.testzip() is None and sha(z.read("spacesift.exe"))==pins["exe"] and sha(z.read("DirectML.dll"))==pins["dll"] and z.read("spacesift.json")==manifest,"Bad ZIP")
    checksum = archive.with_suffix(".zip.sha256")
    checksum.write_text(sha(archive.read_bytes())+"  "+archive.name+"\n",encoding="ascii")
    dest = out/("check" if args.check else "public")
    dest.mkdir(exist_ok=True)
    assets = [dest/f.name for f in (archive,checksum)]
    for f in (archive,checksum):
        shutil.copyfile(f,dest/f.name)
    print("Verified:",assets[0])
    if args.check:
        print("CHECK OK. No Git push, GitHub release or MutiS pin change.")
        sys.exit(0)
    clean()
    require(git("rev-parse","HEAD")==head and spec.read_bytes()==original,"Source changed during build")
    if version != package["version"]:
        for f in (cargo,lock):
            shutil.copyfile(f,src/f.name)
        git("commit","-m","Release SpaceSift "+tag,"--","Cargo.toml","Cargo.lock")
    commit = git("rev-parse","HEAD")
    git("push","--atomic","origin",commit+":refs/heads/main",commit+":refs/tags/"+tag)
    run("gh","release","create",tag,*assets,"-R",repo,"--draft","--verify-tag","--title","SpaceSift "+tag,"--generate-notes")
    release = next(r for r in api("releases?per_page=100") if r["tag_name"]==tag)
    uploaded = {f["name"]:f.get("digest") for f in release["assets"]}
    require(release["draft"] and all(uploaded.get(f.name)=="sha256:"+sha(f.read_bytes()) for f in assets),"Unverified draft. Inspect GitHub before publishing.")
    run("gh","release","edit",tag,"-R",repo,"--draft=false","--latest")
    require(api("releases/latest")["tag_name"]==tag and spec.read_bytes()==original,"Check GitHub release and local MutiS pins")
    for f in assets:
        shutil.copyfile(f,out/f.name)
    spec.write_bytes(manifest)
    print("Published https://github.com/"+repo+"/releases/tag/"+tag)
    print("MutiS scripts/spacesift.json updated locally. MutiS was not published.")
