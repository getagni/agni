# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
"""Select graded Harbor trials and report coverage of pinned SWE-bench Verified."""

import argparse
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
JOBS = ROOT / "jobs"
MANIFEST = Path(__file__).with_name("verified_manifest.json")
SELECTION = JOBS / "verified-selected-trials.json"
REPORT = JOBS / "verified-aggregate.json"


def read_json(path: Path) -> dict:
	return json.loads(path.read_text())


def manifest() -> dict:
	data = read_json(MANIFEST)
	assert len(data["tasks"]) == 500
	assert len({task["name"] for task in data["tasks"]}) == 500
	return data


def selected() -> dict[str, str]:
	if not SELECTION.exists():
		return {}
	return read_json(SELECTION)


def validate_trial(path: Path, expected: dict, dataset: dict) -> dict:
	if not path.is_relative_to(JOBS) or path.parent == JOBS:
		raise ValueError(f"Trial must be inside one job directory: {path}")
	job = path.parent
	config = read_json(job / "config.json")
	if len(config["datasets"]) != 1 or config["datasets"][0]["ref"] != dataset["digest"]:
		raise ValueError(f"Dataset digest mismatch: {job}")
	if config["datasets"][0]["name"] != dataset["dataset"]:
		raise ValueError(f"Dataset name mismatch: {job}")
	lock = read_json(path / "lock.json")
	task = lock["task"]
	if task["name"] != expected["name"] or task["digest"] != expected["digest"]:
		raise ValueError(f"Task name or digest mismatch: {path}")
	if lock["install_only"] or lock["verifier"]["disable"]:
		raise ValueError(f"Trial was not graded: {path}")
	result = read_json(path / "result.json")
	if result["task_name"] != expected["name"] or result["task_id"]["ref"] != expected["digest"]:
		raise ValueError(f"Trial result does not match lock: {path}")
	if result.get("exception_info") is not None:
		raise ValueError(f"Trial ended with {result['exception_info'].get('exception_type')}: {path}")
	rewards = (result.get("verifier_result") or {}).get("rewards") or {}
	if "reward" not in rewards:
		raise ValueError(f"No verifier reward: {path}")
	return {
		"reward": rewards["reward"],
		"job": job.name,
		"trial": path.name,
		"model": lock["agent"]["model_name"],
		"agent_timeout_multiplier": lock.get("agent_timeout_multiplier"),
		"harbor_version": read_json(job / "lock.json")["harbor"]["version"],
	}


def main() -> None:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("command", choices=("add-job", "report", "plan"))
	parser.add_argument("job", nargs="?", help="Job directory name for add-job")
	parser.add_argument("--size", type=int, default=10, help="Number of uncovered tasks to plan")
	args = parser.parse_args()
	dataset = manifest()
	tasks = {task["name"]: task for task in dataset["tasks"]}
	choices = selected()

	if args.command == "add-job":
		if not args.job or Path(args.job).name != args.job:
			parser.error("add-job needs a job directory name")
		job = JOBS / args.job
		if not (job / "config.json").exists():
			parser.error(f"No Harbor job: {job}")
		added = 0
		for path in sorted(job.glob("*/result.json")):
			trial = read_json(path)
			name = trial["task_name"]
			if name not in tasks:
				raise ValueError(f"Unknown task: {name}")
			try:
				validate_trial(path.parent, tasks[name], dataset)
			except ValueError as error:
				print(f"Skipped {name}: {error}")
				continue
			if name in choices:
				if choices[name] == str(path.parent.relative_to(JOBS)):
					continue
				raise ValueError(f"Duplicate task {name}; selected {choices[name]}. Review attempts before changing selection.")
			choices[name] = str(path.parent.relative_to(JOBS))
			added += 1
		SELECTION.parent.mkdir(parents=True, exist_ok=True)
		SELECTION.write_text(json.dumps(choices, indent=2, sort_keys=True) + "\n")
		print(f"Selected {added} new graded trials; {len(choices)} total")
		return

	if args.command == "plan":
		if args.size < 1:
			parser.error("--size must be positive")
		for position, task in enumerate(dataset["tasks"], 1):
			if task["name"] not in choices:
				print(f"{position}: {task['name']}")
				args.size -= 1
				if args.size == 0:
					break
		return

	rows = []
	for position, task in enumerate(dataset["tasks"], 1):
		row = {"position": position, "task": task["name"], "task_digest": task["digest"]}
		if task["name"] in choices:
			row.update(validate_trial(JOBS / choices[task["name"]], task, dataset))
		rows.append(row)
	graded = [row for row in rows if "reward" in row]
	resolved = sum(row["reward"] == 1 for row in graded)
	report = {
		"dataset": dataset["dataset"],
		"dataset_digest": dataset["digest"],
		"total": len(rows),
		"graded": len(graded),
		"resolved": resolved,
		"ungraded": len(rows) - len(graded),
		"resolved_over_graded": resolved / len(graded) if graded else None,
		"rows": rows,
	}
	REPORT.parent.mkdir(parents=True, exist_ok=True)
	REPORT.write_text(json.dumps(report, indent=2) + "\n")
	print(f"{resolved} resolved / {len(graded)} graded; {len(rows) - len(graded)} ungraded. {REPORT}")


if __name__ == "__main__":
	main()
