# Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
from collections.abc import Callable


def model_environment(get: Callable[[str], str | None]) -> dict[str, str]:
	url = (get("AGNI_LLM_URL") or "").strip()
	key = (get("AGNI_LLM_KEY") or "").strip()
	if not url or not key:
		raise ValueError("Set AGNI_LLM_URL and AGNI_LLM_KEY together")
	return {"AGNI_LLM_URL": url, "AGNI_LLM_KEY": key}
