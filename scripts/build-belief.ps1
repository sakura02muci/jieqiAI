param([switch]$Offline)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (Test-Path 'external/cargo/bin/cargo.exe') {
        $env:CARGO_HOME = (Resolve-Path 'external/cargo').Path
        $env:RUSTUP_HOME = (Resolve-Path 'external/rustup').Path
        $env:PATH = "$env:CARGO_HOME\bin;D:\mingw64\bin;$env:PATH"
    }
    $env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'external/target'
    # MinGW ld cannot open non-ASCII object or runtime paths on some Windows installations.
    if ($env:CARGO_TARGET_DIR -match '[^\x00-\x7F]') {
        $env:CARGO_TARGET_DIR = Join-Path $env:TEMP 'fish-belief-target'
    }
    $env:RUSTFLAGS = '-C target-cpu=native'
    if ($env:RUSTUP_HOME -match '[^\x00-\x7F]') {
        $name = 'stable-x86_64-pc-windows-gnu'
        $toolchain = Join-Path $env:RUSTUP_HOME "toolchains\$name"
        $runtime = Join-Path $env:CARGO_TARGET_DIR 'sysroot'
        if (Test-Path "$toolchain\lib\rustlib\x86_64-pc-windows-gnu") {
            New-Item -ItemType Directory -Force "$runtime\lib\rustlib" | Out-Null
            Copy-Item "$toolchain\lib\rustlib\x86_64-pc-windows-gnu" -Destination "$runtime\lib\rustlib" -Recurse -Force
            $env:RUSTFLAGS += " --sysroot=$runtime"
        }
    }
    $flags = @('--manifest-path','research/fish/Cargo.toml','--locked')
    if ($Offline) { $flags += '--offline' }
    cargo test @flags
    if ($LASTEXITCODE) { throw 'Rust tests failed' }
    cargo build --release @flags
    if ($LASTEXITCODE) { throw 'Rust build failed' }
    Copy-Item "$env:CARGO_TARGET_DIR\release\fish-belief.exe" 'external/fish-belief.exe' -Force
} finally {
    Pop-Location
}
