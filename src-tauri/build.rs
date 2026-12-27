use std::path::Path;
use std::process::Command;

fn maybe_compile_native_helper() {
    let cs = Path::new("resources/RobloxNative.cs");
    let exe = Path::new("resources/RobloxNative.exe");
    if !cs.exists() {
        return;
    }

    let need_build = match (cs.metadata().and_then(|m| m.modified()), exe.metadata().and_then(|m| m.modified())) {
        (Ok(cs_m), Ok(exe_m)) => cs_m > exe_m,
        (_, Err(_)) => true,
        _ => false,
    };

    if !need_build {
        return;
    }

    let csc = Path::new(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe");
    if !csc.exists() {
        return;
    }

    let status = Command::new(csc)
        .args([
            "/nologo",
            "/optimize+",
            "/platform:x64",
            "/target:exe",
            "/r:System.Drawing.dll",
            "/out:resources/RobloxNative.exe",
            "resources/RobloxNative.cs",
        ])
        .status();

    if let Ok(s) = status {
        if !s.success() {
            println!("cargo:warning=csc.exe failed to rebuild resources/RobloxNative.exe");
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=resources/RobloxNative.cs");
    println!("cargo:rerun-if-changed=resources/RobloxNative.exe");
    maybe_compile_native_helper();
    tauri_build::build()
}
