# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
"""Harbor adapter for the standalone @core-agent/harness CLI."""

import shlex
from pathlib import Path
from typing import override

from pydantic import Field

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.installed.node_install import nvm_node_install_snippet
from harbor.agents.options import InstalledAgentOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


OBSERVABILITY_ENV_KEYS = (
	"AGENTO11Y_ENDPOINT",
	"AGENTO11Y_PROTOCOL",
	"AGENTO11Y_AUTH_MODE",
	"AGENTO11Y_AUTH_TENANT_ID",
	"AGENTO11Y_AUTH_TOKEN",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
	"OTEL_EXPORTER_OTLP_HEADERS",
)


class CoreAgentOptions(InstalledAgentOptions):
	package_path: str = Field(description="Absolute path to a built npm pack tarball on the Harbor host.")


class CoreAgent(BaseInstalledAgent):
	options_model = CoreAgentOptions
	options: CoreAgentOptions

	@staticmethod
	@override
	def name() -> str:
		return "core-agent"

	@override
	def get_version_command(self) -> str | None:
		return '[ -f "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"; core-agent --version'

	@override
	async def install(self, environment: BaseEnvironment) -> None:
		package = Path(self.options.package_path).expanduser().resolve(strict=True)
		if not package.is_file() or package.suffix != ".tgz":
			raise ValueError("package_path must point to an npm pack .tgz file")
		platform = await environment.exec(
			command="if [ -f /etc/alpine-release ] || ldd --version 2>&1 | grep -qi musl; then echo musl; else echo glibc; fi",
			user="root",
		)
		is_musl = (platform.stdout or "").strip() == "musl"
		dependencies = ("curl", "bash", "nodejs", "npm") if is_musl else ("curl", "bash")
		await self.ensure_system_dependencies(environment, dependencies)
		remote_package = "/installed-agent/core-agent-harness.tgz"
		await environment.upload_file(package, remote_package)
		await self.exec_as_agent(
			environment,
			command=(
				"set -e; "
				"if [ -f /etc/alpine-release ] || ldd --version 2>&1 | grep -qi musl; then "
				"node --version; npm --version; "
				"else " + nvm_node_install_snippet(22) + "; fi; "
				f"npm install -g {shlex.quote(remote_package)}; "
				"core-agent --version"
			),
		)

	@override
	@with_prompt_template
	async def run(
		self,
		instruction: str,
		environment: BaseEnvironment,
		context: AgentContext,
	) -> None:
		if not self.model_name:
			raise ValueError("A Harbor --model is required")
		model_url = self._get_env("CUSTOM_LLM_URL")
		model_token = self._get_env("CUSTOM_LLM_TOKEN")
		if not model_url or not model_token:
			raise ValueError("Set CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN in the Harbor host environment")
		observability_env = {
			key: value
			for key in OBSERVABILITY_ENV_KEYS
			if (value := self._get_env(key))
		}
		# Harbor starts the command in the task image's workdir. Resolve it there
		# rather than assuming every benchmark uses /testbed.
		workdir = environment.task_env_config.workdir
		if not workdir:
			result = await self.exec_as_agent(environment, command="pwd")
			workdir = (result.stdout or "").strip()
		if not workdir:
			raise RuntimeError("Could not determine the task workdir")
		await self.exec_as_agent(
			environment,
			command=(
				'[ -f "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"; '
				f"core-agent --cwd {shlex.quote(workdir)} "
				f"--model {shlex.quote(self.model_name)} "
				f"--autopilot --no-web-search --prompt {shlex.quote(instruction)}"
			),
			cwd=workdir,
			env={"CUSTOM_LLM_URL": model_url, "CUSTOM_LLM_TOKEN": model_token, **observability_env},
		)
