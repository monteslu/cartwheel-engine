"""Pack a macOS SDK without downloading GNU tar on the release runner."""
import gzip
import os
from pathlib import Path
import sys
import tarfile
import tempfile


def metadata(entry):
    entry.uid = entry.gid = 0
    entry.uname = entry.gname = ""
    entry.mtime = 315619200
    if not (entry.isfile() or entry.isdir() or entry.issym() or entry.islnk()):
        raise ValueError("Unsupported SDK entry " + entry.name)
    return entry


def pack(source, output):
    if not source.is_dir() or source.is_symlink():
        raise ValueError("Expected an SDK directory")
    if source.resolve() in output.resolve().parents:
        raise ValueError("Archive must be outside the SDK")
    with tempfile.TemporaryDirectory(dir=output.parent) as staging:
        tmp = Path(staging) / "sdk.tar.gz"
        with tmp.open("wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as stream:
                with tarfile.open(fileobj=stream, mode="w|", format=tarfile.GNU_FORMAT) as archive:
                    # tarfile traverses directory entries in sorted order.
                    archive.add(source, arcname=source.name, filter=metadata)
        os.replace(tmp, output)


if __name__ == "__main__":
    pack(Path(sys.argv[1]), Path(sys.argv[2]))
