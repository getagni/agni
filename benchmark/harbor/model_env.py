# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
from collections.abc import Callable


def model_environment(get: Callable[[str], str | None]) -> dict[str, str]:
	url = get("AGNI_LLM_URL")
	key = get("AGNI_LLM_KEY")
	if not url and not key:
		url = get("CUSTOM_LLM_URL")
		key = get("CUSTOM_LLM_TOKEN")
	if not url or not key:
		raise ValueError("Set AGNI_LLM_URL and AGNI_LLM_KEY together")
	# Historical benchmark tarballs still read the legacy names.
	return {"AGNI_LLM_URL": url, "AGNI_LLM_KEY": key, "CUSTOM_LLM_URL": url, "CUSTOM_LLM_TOKEN": key}
