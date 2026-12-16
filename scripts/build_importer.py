from __future__ import annotations

import platform
import shutil
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "src-tauri" / "binaries"
BASE_NAME = "pw-musicxml-importer"


def target_triple() -> str:
    system = platform.system().lower()
    machine = platform.machine().lower()
    if system == "windows":
        return "x86_64-pc-windows-msvc"
    if system == "linux":
        arch = "aarch64" if machine in {"arm64", "aarch64"} else "x86_64"
        return f"{arch}-unknown-linux-gnu"
    arch = "aarch64" if machine in {"arm64", "aarch64"} else "x86_64"
    return f"{arch}-apple-darwin"


def main() -> int:
    DIST.mkdir(parents=True, exist_ok=True)
    target = target_triple()
    suffix = ".exe" if platform.system().lower() == "windows" else ""
    work = ROOT / "build" / "pyinstaller"
    output = ROOT / "dist" / "importer"
    subprocess.run([
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--clean",
        "--name",
        BASE_NAME,
        "--workpath",
        str(work),
        "--distpath",
        str(output),
        str(ROOT / "importer" / "musicxml_importer.py"),
    ], check=True)
    source = output / f"{BASE_NAME}{suffix}"
    destination = DIST / f"{BASE_NAME}-{target}{suffix}"
    if destination.exists():
        destination.unlink()
    shutil.move(str(source), str(destination))
    print(destination)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
