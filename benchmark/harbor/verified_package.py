# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
"""Keep each Verified job tied to the harness package it started with."""

import hashlib
from pathlib import Path


def verified_package(path: Path) -> tuple[Path, str]:
	package = path.expanduser().resolve()
	if not package.is_file() or package.suffix != ".tgz":
		raise ValueError("--package must point to a built npm pack .tgz file")
	with package.open("rb") as stream:
		return package, hashlib.file_digest(stream, "sha256").hexdigest()
