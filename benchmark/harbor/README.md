# Running Core Agent with Harbor

This adapter runs the standalone `@core-agent/harness` CLI in Harbor task containers. Harbor prepares each task workspace and grades the resulting file changes. Do not use the harness's `--swebench-instance` prediction mode inside Harbor.

## Prepare

Install [Harbor](https://github.com/harbor-framework/harbor) and start Docker. Build the harness, then create a local npm tarball outside the repository:

```sh
npm run build -w @core-agent/harness
npm pack --workspace @core-agent/harness --pack-destination /tmp
```

For SWE-bench images on an ARM Mac, set `DOCKER_DEFAULT_PLATFORM=linux/amd64`. The adapter installs Node 22 and the local tarball into each task container. Pin and retain the tarball checksum with any published result.

## Install smoke test

```sh
DOCKER_DEFAULT_PLATFORM=linux/amd64 PYTHONPATH=benchmark/harbor harbor run \
  --dataset swe-bench/swe-bench-verified \
  --include-task-name swe-bench/astropy__astropy-12907 \
  --n-tasks 1 --n-concurrent 1 \
  --agent core_agent:CoreAgent --model z-ai/glm-5.2 \
  --ak package_path=/tmp/core-agent-harness-0.1.0.tgz \
  --install-only --job-name core-agent-install-smoke
```

Read `jobs/core-agent-install-smoke/result.json` and each trial's `exception.txt`; a Harbor process exit code of zero alone does not mean the trial succeeded.

## Terminal-Bench 2.1

The same adapter can run Terminal-Bench because it uses Harbor's task instruction
and configured workdir instead of assuming a SWE-bench layout. The current
Terminal-Bench release is 2.1, published in Harbor as
`terminal-bench/terminal-bench-2-1`. Harbor's official run guide uses this
dataset name and supports custom agents through an import path.

First confirm the dataset and Docker setup with Harbor's oracle on five tasks:

```sh
harbor run --dataset terminal-bench/terminal-bench-2-1 \
  --agent oracle --n-tasks 5 --n-concurrent 1 \
  --job-name core-agent-terminal-bench-oracle-smoke
```

Then run one Core Agent task as an integration smoke test. This validates the
package install, model endpoint, and task workdir without starting the full
benchmark:

```sh
set -a
source .env.local
set +a
PYTHONPATH=benchmark/harbor DOCKER_DEFAULT_PLATFORM=linux/amd64 harbor run \
  --dataset terminal-bench/terminal-bench-2-1 \
  --agent core_agent:CoreAgent --model z-ai/glm-5.2 \
  --ak package_path=/private/tmp/core-agent-harness-0.1.0.tgz \
  --n-tasks 1 --n-concurrent 1 --max-retries 0 \
  --job-name core-agent-terminal-bench-smoke
```

For a full run, use a distinct job name and remove `--n-tasks 1`. Keep
`--n-concurrent 1` on an ARM Mac and while another benchmark is using the same
machine; raise it only when resource capacity permits. `AGNI_LLM_URL` must be
the complete OpenAI-compatible chat completions URL. Credentials are read by
the Harbor host process from `.env.local`; do not pass them via `--ae`, which
persists agent environment values in the Harbor job configuration. The adapter
also forwards the optional Grafana/OTLP variables listed above.

```sh
set -a
source .env.local
set +a
PYTHONPATH=benchmark/harbor DOCKER_DEFAULT_PLATFORM=linux/amd64 harbor run \
  --dataset terminal-bench/terminal-bench-2-1 \
  --agent core_agent:CoreAgent --model z-ai/glm-5.2 \
  --ak package_path=/private/tmp/core-agent-harness-0.1.0.tgz \
  --n-concurrent 1 --max-retries 0 \
  --job-name core-agent-terminal-bench-2-1
```

Harbor stores trial details under `jobs/`. Check each trial's
`exception.txt`/`result.json` and verifier reward; a successful Harbor command
alone does not establish a valid score. Record the Harbor and dataset versions,
model, harness commit, tarball checksum, task count, and job results alongside
any comparison. This is a local Harbor evaluation, not a leaderboard
submission.

## Graded run

Set `AGNI_LLM_URL` to the complete OpenAI-compatible chat completions URL and `AGNI_LLM_KEY` in the **Harbor host process environment**. The adapter passes them only to the agent execution. Avoid `--ae AGNI_LLM_KEY=...` because Harbor records its job configuration. Then repeat the command above without `--install-only`, using a new job name.

To export this run to Grafana Agent Observability, also provide `AGENTO11Y_ENDPOINT`, `AGENTO11Y_PROTOCOL`, `AGENTO11Y_AUTH_MODE`, `AGENTO11Y_AUTH_TENANT_ID`, `AGENTO11Y_AUTH_TOKEN`, `OTEL_EXPORTER_OTLP_ENDPOINT`, and `OTEL_EXPORTER_OTLP_HEADERS` in the Harbor host process environment. The adapter forwards them only to agent execution; do not pass tokens or OTLP headers with Harbor `--ae`, which persists them in the job config. The batch runner below reads these values from the ignored `.env.local`.

The adapter passes Harbor's instruction and task workdir to `core-agent` with `--autopilot --no-web-search`. Harbor enforces the task time limit and runs the verifier. Save the Harbor version, dataset version, model identifier, harness commit, tarball checksum, task inclusion list, and job result when comparing harnesses. Local job outputs and task downloads are ignored by Git.

## Verified tasks 2–25

Set `HARBOR_PYTHON` to the Python interpreter in your Harbor environment and
`HARBOR_PACKAGE` to the tarball built from this checkout. Run the command below
from the repository root. It verifies the dataset digest, records the package
checksum and selected task IDs under `jobs/`, and runs two trials at a time.
Each package checksum gets its own job name. Pass the same tarball at the same
path to resume the job and keep its completed trials.

```sh
HARBOR_PACKAGE=/tmp/core-agent-harness-0.1.0.tgz
"$HARBOR_PYTHON" benchmark/harbor/run_verified_2_25.py --package "$HARBOR_PACKAGE"
```

Progress is saved in `result.json` at the job path printed by the runner and in
each trial directory. A completed trial can contain an exception, so check both
`exception_info` and the verifier reward. The script loads model credentials
from the ignored `.env.local` into the Harbor host process.

## Complete the 500 tasks in small batches

`verified_manifest.json` pins the full 500-task order and every task digest. Use one position range per Harbor job (10 positions is a reasonable starting size), with one concurrent trial on an ARM Mac. The runner omits tasks that already have a selected graded result, verifies the live dataset against the manifest, and records the harness package checksum so the same batch can resume with the same build. It forwards the model and Grafana environment from `.env.local`.

Use a fresh Git worktree when evaluating a different harness build so its
`jobs/` selection and aggregate contain results for a single build.

```sh
HARBOR_PYTHON=/path/to/harbor-environment/bin/python
HARBOR_PACKAGE=/tmp/core-agent-harness-0.1.0.tgz
"$HARBOR_PYTHON" benchmark/harbor/verified_results.py plan --size 10
"$HARBOR_PYTHON" benchmark/harbor/run_verified_batch.py 1 10 --package "$HARBOR_PACKAGE"
```

Repeat with `11 20`, `21 30`, and so on through `491 500`. Running the same range again calls `harbor jobs resume` and keeps completed trials. Harbor's default resume reruns cancelled trials; a setup error needs an explicit `--filter-error-type AgentSetupTimeoutError` on `harbor jobs resume --job-path jobs/<job-name>` if it should be retried. Review failures before retrying them, since a genuine agent failure is part of the score. Do not count install-only runs as graded results.

After a job runs, set `JOB_NAME` to its printed directory name. Select its
graded trials and refresh the combined report:

```sh
"$HARBOR_PYTHON" benchmark/harbor/verified_results.py add-job "$JOB_NAME"
"$HARBOR_PYTHON" benchmark/harbor/verified_results.py report
```

The selected-trial ledger is `jobs/verified-selected-trials.json`; the 500-row report is `jobs/verified-aggregate.json`. Both are local and ignored by Git. Each selected trial records the source job, trial, model, Harbor version, task digest, reward, and timeout setting. The report rejects a changed dataset or task digest and refuses to silently replace an already selected task. An exception or missing verifier reward remains ungraded until reviewed and rerun. A verifier reward of zero is a valid graded failure and counts in the denominator. The report shows coverage separately from the success rate; report a full-benchmark score only once all 500 tasks are graded under a declared configuration.

Three existing graded successes are already selected: Astropy position 142, SymPy position 3, and Django position 2. The Astropy smoke run used a shorter agent timeout, so disclose that difference or rerun it with the common settings for a strict comparison. The stopped positions 2–25 job remains intact; its setup timeouts and cancellations are not selected as graded results. Harbor job `result.json` files remain untouched; `verified-aggregate.json` is our cross-job report, not a native Harbor job or leaderboard submission.
