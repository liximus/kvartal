"""Windows GUI launcher without a console window (double-click or run with pythonw)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parent
    os.chdir(root)
    venv_pythonw = root / ".venv" / "Scripts" / "pythonw.exe"
    if venv_pythonw.exists() and Path(sys.executable).resolve() != venv_pythonw.resolve():
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.Popen([str(venv_pythonw), str(root / "play.py"), *sys.argv[1:]], cwd=root, creationflags=flags)
        return
    import play
    play.main()


if __name__ == "__main__":
    main()
