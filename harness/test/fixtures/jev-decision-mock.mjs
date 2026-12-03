// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
const fetchFixture = globalThis.fetch;
const fixtureOrigin = new URL(process.env.CUSTOM_LLM_URL).origin;

globalThis.fetch = (input, options) => {
	const url = new URL(input instanceof Request ? input.url : input);
	if (url.href === 'https://openrouter.ai/api/alpha/decisions') {
		return fetchFixture(new URL(url.pathname, fixtureOrigin), options);
	}
	if (url.origin !== fixtureOrigin) {
		throw new Error(`Unexpected external fetch in CLI test: ${url.origin}`);
	}
	return fetchFixture(input, options);
};
