use std::{env, fs, path::Path};

fn main() {
    #[cfg(feature = "native-step")]
    native_step();
    let manifest = env::var("CARGO_MANIFEST_DIR").expect("manifest dir");
    let output = env::var("OUT_DIR").expect("output dir");
    generate(
        &Path::new(&manifest).join("web/out"),
        &Path::new(&output).join("web_assets.rs"),
        "WEB_ASSETS",
    );
    println!("cargo:rerun-if-changed=web/out");
}

#[cfg(feature = "native-step")]
fn native_step() {
    let src = Path::new("web/node_modules/occt-import-js/occt-import-js/src");
    println!("cargo:rerun-if-changed=native");
    println!("cargo:rerun-if-changed={}", src.display());
    for var in ["OCCT_INCLUDE_DIR", "OCCT_LIB_DIR", "CASROOT"] {
        println!("cargo:rerun-if-env-changed={var}");
    }
    let root = env::var_os("CASROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| ".sdk/occt-8.0.2".into());
    let include = env::var_os("OCCT_INCLUDE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| root.join("inc"));
    let lib = env::var_os("OCCT_LIB_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| root.join("win64/vc14/lib"));
    assert!(
        include.join("STEPCAFControl_Reader.hxx").is_file() && lib.is_dir(),
        "Open CASCADE SDK missing: set OCCT_INCLUDE_DIR and OCCT_LIB_DIR"
    );
    let version = include.join("Standard_Version.hxx");
    println!("cargo:rerun-if-changed={}", version.display());
    let header = fs::read_to_string(version).expect("OCCT version header");
    let occt = header.lines().find_map(|line| {
        line.trim().strip_prefix("#define OCC_VERSION_COMPLETE ").map(|v| v.trim_matches('"'))
    }).unwrap_or("8.x");
    println!("cargo:rustc-env=MUTIS_OCCT_VERSION={occt}");
    assert!(
        header
            .lines()
            .any(|line| line.trim() == "#define OCC_VERSION_MAJOR 8"),
        "native-step requires an OCCT 8.x SDK"
    );
    if root == Path::new(".sdk/occt-8.0.2") && env::var_os("OCCT_LIB_DIR").is_none() {
        let runtime = root.join("win64/vc14/bin");
        let out = std::path::PathBuf::from(env::var_os("OUT_DIR").unwrap());
        let profile = out.ancestors().nth(3).unwrap();
        println!("cargo:rerun-if-changed={}", runtime.display());
        for entry in fs::read_dir(runtime).expect("run scripts/setup-occt.ps1") {
            let entry = entry.unwrap();
            let dest = profile.join(entry.file_name());
            if !dest.exists() || fs::read(&dest).unwrap() != fs::read(entry.path()).unwrap() {
                fs::copy(entry.path(), dest).expect("stage OCCT runtime");
            }
        }
    }
    let mut build = cc::Build::new();
    // Keep the mesh traversal optimized when running the desktop development build.
    if std::env::var("OPT_LEVEL").as_deref() == Ok("0") {
        build.opt_level(2);
    }
    build
        .cpp(true)
        .std("c++17")
        .flag_if_supported("/EHsc")
        .include(include)
        .include(src);
    for name in ["importer", "importer-utils", "importer-step"] {
        build.file(src.join(format!("{name}.cpp")));
    }
    build
        .file("native/xcaf.cpp")
        .file("native/step.cpp")
        .compile("mutis_step");
    println!("cargo:rustc-link-search=native={}", lib.display());
    for name in [
        "TKDESTEP",
        "TKXSBase",
        "TKXCAF",
        "TKCAF",
        "TKLCAF",
        "TKCDF",
        "TKMesh",
        "TKPrim",
        "TKBO",
        "TKBool",
        "TKFillet",
        "TKOffset",
        "TKShHealing",
        "TKTopAlgo",
        "TKBRep",
        "TKGeomBase",
        "TKG3d",
        "TKG2d",
        "TKMath",
        "TKernel",
    ] {
        println!("cargo:rustc-link-lib=dylib={name}");
    }
}

fn generate(root: &Path, out: &Path, table: &str) {
    let mut files = Vec::new();
    walk(root, &mut files);
    files.sort();
    let mut generated = format!("static {table}: &[(&str, &[u8])] = &[\n");
    for file in files {
        let name = file
            .strip_prefix(root)
            .expect("asset under root")
            .to_string_lossy()
            .replace('\\', "/");
        let absolute = file
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        generated.push_str(&format!(
            "    (\"{name}\", include_bytes!(\"{absolute}\")),\n"
        ));
    }
    generated.push_str("];\n");
    fs::write(out, generated).expect("write asset table");
}

fn walk(directory: &Path, files: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, files);
        } else if path.is_file() {
            files.push(path);
        }
    }
}
