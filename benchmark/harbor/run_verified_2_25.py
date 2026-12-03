# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
"""Run or resume positions 2–25 of the pinned SWE-bench Verified Harbor dataset."""

import argparse
import asyncio
import json
import os
from pathlib import Path

from dotenv import dotenv_values
from model_env import model_environment
from harbor.registry.client.package import PackageDatasetClient
from verified_package import verified_package


ROOT = Path(__file__).resolve().parents[2]
DATASET = "swe-bench/swe-bench-verified"
DATASET_DIGEST = "sha256:b934b0cc3dc800fe945eaf9f1623329db97ee3133c706d20644524c7759fb341"


async def main() -> None:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--package", required=True, type=Path, help="Harness tarball built from this checkout")
	options = parser.parse_args()
	if Path.cwd() != ROOT:
		parser.error(f"Run this script from {ROOT}")

	secrets = dotenv_values(ROOT / ".env.local")
	try:
		package, package_sha256 = verified_package(options.package)
		model_env = model_environment(secrets.get)
	except (OSError, ValueError) as error:
		parser.error(str(error))

	job_name = f"core-agent-verified-2-25-{package_sha256[:12]}"
	job_dir = ROOT / "jobs" / job_name
	selection_path = job_dir.parent / f"{job_name}-selection.json"
	env = os.environ.copy()
	env.update(model_env)
	for key in (
		"AGENTO11Y_ENDPOINT", "AGENTO11Y_PROTOCOL", "AGENTO11Y_AUTH_MODE",
		"AGENTO11Y_AUTH_TENANT_ID", "AGENTO11Y_AUTH_TOKEN", "AGENTO11Y_CAPTURE_CONTENT", "AGNI_JEV_API_KEY",
		"OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_HEADERS",
	):
		if secrets.get(key):
			env[key] = str(secrets[key])
	env["PYTHONPATH"] = str(ROOT / "benchmark" / "harbor")
	env["DOCKER_DEFAULT_PLATFORM"] = "linux/amd64"

	if (job_dir / "config.json").exists():
		selection = json.loads(selection_path.read_text()) if selection_path.is_file() else {}
		if selection.get("package_sha256") != package_sha256 or selection.get("package_path") != str(package):
			parser.error("Resume with the same harness tarball at its original path")
		args = ["harbor", "jobs", "resume", "--job-path", str(job_dir)]
	else:
		metadata = await PackageDatasetClient().get_dataset_metadata(DATASET)
		if metadata.version != DATASET_DIGEST or len(metadata.task_ids) != 500:
			raise SystemExit("Harbor dataset version or size changed; task positions need review")
		tasks = [task.get_name() for task in metadata.task_ids[1:25]]
		selection = {
			"dataset": DATASET,
			"dataset_digest": DATASET_DIGEST,
			"positions": "2-25 (one-based Harbor dataset order)",
			"tasks": tasks,
			"package_path": str(package),
			"package_sha256": package_sha256,
		}
		job_dir.parent.mkdir(parents=True, exist_ok=True)
		selection_path.write_text(
			json.dumps(selection, indent=2) + "\n"
		)
		args = [
			"harbor", "run", "--dataset", DATASET, "--agent", "core_agent:CoreAgent",
			"--model", "z-ai/glm-5.2", "--ak", f"package_path={package}",
			"--job-name", job_name, "--n-concurrent", "2", "--max-retries", "0",
		]
		for task in tasks:
			args.extend(["--include-task-name", task])
		args.extend(["--n-tasks", str(len(tasks))])

	print(f"Harbor job: {job_dir}", flush=True)
	os.execvpe(args[0], args, env)


if __name__ == "__main__":
	asyncio.run(main())
