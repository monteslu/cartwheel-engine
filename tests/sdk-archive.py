"""Exercise the macOS archive path on ordinary CI hosts too."""
from pathlib import Path
import os
import subprocess
import sys
import tarfile
import tempfile

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    sdk = root / "SDK's files"
    sdk.mkdir()
    tool = sdk / ("long-name-" * 12)
    tool.write_bytes(b"tool")
    tool.chmod(0o755)
    (sdk / "alias").symlink_to(tool.name)
    (sdk / "empty").mkdir()
    archive = root / "sdk.tar.gz"
    command = [sys.executable, "tools/sdk-archive.py", sdk, archive]
    subprocess.run(command, check=True)
    before = archive.read_bytes()
    os.utime(tool, (123456789, 123456789))
    subprocess.run(command, check=True)
    assert before == archive.read_bytes()
    with tarfile.open(archive) as packed:
        assert all(m.uid == m.gid == 0 and m.mtime == 315619200 for m in packed)
        assert packed.getmember(sdk.name + "/alias").linkname == tool.name
        assert packed.getmember(sdk.name + "/empty").isdir()
        entry = packed.getmember(sdk.name + "/" + tool.name)
        assert entry.mode == 0o755 and packed.extractfile(entry).read() == b"tool"
    failure = subprocess.run(command[:-1] + [sdk / "bad.tar.gz"], stderr=subprocess.PIPE)
    assert failure.returncode and not (sdk / "bad.tar.gz").exists()
print("ok   deterministic SDK archive, metadata, long paths and links")
