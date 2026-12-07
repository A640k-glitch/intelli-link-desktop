use std::{env, fs, path::Path};

// Every runtime file in ../companion is embedded in the app and written next to
// the bundled Node runtime at startup. The list is generated here so a new
// companion module can never be left out of the installed build.
fn main() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../companion");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut names: Vec<String> = fs::read_dir(&dir)
        .expect("companion folder")
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|kind| kind.is_file()).unwrap_or(false))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| {
            let runtime = [".mjs", ".ps1", ".py", ".cmd", ".txt", ".json", ".md"]
                .iter()
                .any(|ext| name.ends_with(ext));
            runtime && !name.contains(".test.")
        })
        .collect();
    names.sort();
    for name in &names {
        println!("cargo:rerun-if-changed={}", dir.join(name).display());
    }
    let entries: String = names
        .iter()
        .map(|name| {
            let path = dir.join(name).canonicalize().expect("companion file");
            format!("    ({name:?}, include_str!({:?})),\n", path.display().to_string())
        })
        .collect();
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("companion_files.rs");
    fs::write(out, format!("const COMPANION_FILES: &[(&str, &str)] = &[\n{entries}];\n"))
        .expect("write companion file list");
    tauri_build::build()
}
