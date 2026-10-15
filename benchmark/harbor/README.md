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

## Graded run

Set `CUSTOM_LLM_URL` to the complete OpenAI-compatible chat completions URL and `CUSTOM_LLM_TOKEN` in the **Harbor host process environment**. The adapter passes them only to the agent execution. Avoid `--ae CUSTOM_LLM_TOKEN=...` because Harbor records its job configuration. Then repeat the command above without `--install-only`, using a new job name.

The adapter passes Harbor's instruction and task workdir to `core-agent` with `--autopilot --no-web-search`. Harbor enforces the task time limit and runs the verifier. Save the Harbor version, dataset version, model identifier, harness commit, tarball checksum, task inclusion list, and job result when comparing harnesses. Local job outputs and task downloads are ignored by Git.
