# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
"""Run or resume one position range from the pinned Verified dataset."""

import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path

from dotenv import dotenv_values
from model_env import model_environment
from harbor.registry.client.package import PackageDatasetClient


ROOT = Path(__file__).resolve().parents[2]
JOBS = ROOT / "jobs"
MANIFEST = Path(__file__).with_name("verified_manifest.json")
SELECTION = JOBS / "verified-selected-trials.json"
PACKAGE = Path("/private/tmp/core-agent-harness-0.1.0.tgz")
PACKAGE_SHA256 = "87994a452481d0189675d59c29c898a0dc8268b89242104c0b866ad9f492321d"


async def main() -> None:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("start", type=int, help="First one-based dataset position")
	parser.add_argument("end", type=int, help="Last one-based dataset position, inclusive")
	args = parser.parse_args()
	if Path.cwd() != ROOT:
		parser.error(f"Run from {ROOT}")
	if not 1 <= args.start <= args.end <= 500:
		parser.error("Choose a range within positions 1–500")
	if not PACKAGE.is_file() or hashlib.sha256(PACKAGE.read_bytes()).hexdigest() != PACKAGE_SHA256:
		parser.error("Pinned harness tarball is missing or has a different checksum")

	secrets = dotenv_values(ROOT / ".env.local")
	try:
		model_env = model_environment(secrets.get)
	except ValueError as error:
		parser.error(str(error))

	manifest = json.loads(MANIFEST.read_text())
	job_name = f"core-agent-verified-batch-{args.start:03d}-{args.end:03d}"
	job_dir = JOBS / job_name
	if (job_dir / "config.json").exists():
		command = ["harbor", "jobs", "resume", "--job-path", str(job_dir)]
	else:
		metadata = await PackageDatasetClient().get_dataset_metadata(manifest["dataset"])
		if metadata.version != manifest["digest"] or len(metadata.task_ids) != 500:
			parser.error("Live dataset differs from pinned 500-task manifest")
		live = [(task.get_name(), task.ref) for task in metadata.task_ids]
		pinned = [(task["name"], task["digest"]) for task in manifest["tasks"]]
		if live != pinned:
			parser.error("Live task order or digests differ from pinned manifest")
		selected = json.loads(SELECTION.read_text()) if SELECTION.exists() else {}
		tasks = [task["name"] for task in manifest["tasks"][args.start - 1:args.end]
			if task["name"] not in selected]
		if not tasks:
			parser.error("Every task in this range already has a selected graded result")
		selection = {
			"dataset_digest": manifest["digest"],
			"positions": [args.start, args.end],
			"tasks": tasks,
			"package_sha256": PACKAGE_SHA256,
		}
		JOBS.mkdir(parents=True, exist_ok=True)
		(JOBS / f"{job_name}-selection.json").write_text(json.dumps(selection, indent=2) + "\n")
		command = [
			"harbor", "run", "--dataset", manifest["dataset"],
			"--agent", "core_agent:CoreAgent", "--model", "z-ai/glm-5.2",
			"--ak", f"package_path={PACKAGE}", "--job-name", job_name,
			"--n-concurrent", "1", "--max-retries", "0",
		]
		for task in tasks:
			command.extend(["--include-task-name", task])
		command.extend(["--n-tasks", str(len(tasks))])

	env = os.environ.copy()
	env.update(model_env)
	for key in (
		"AGNI_JEV_API_KEY", "AGENTO11Y_ENDPOINT", "AGENTO11Y_CAPTURE_CONTENT",
		"AGENTO11Y_PROTOCOL", "AGENTO11Y_AUTH_MODE", "AGENTO11Y_AUTH_TENANT_ID",
		"AGENTO11Y_AUTH_TOKEN", "OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_HEADERS",
	):
		if secrets.get(key):
			env[key] = str(secrets[key])
	env["PYTHONPATH"] = str(ROOT / "benchmark" / "harbor")
	env["DOCKER_DEFAULT_PLATFORM"] = "linux/amd64"
	print(f"Harbor job: {job_dir}", flush=True)
	os.execvpe(command[0], command, env)


if __name__ == "__main__":
	asyncio.run(main())
