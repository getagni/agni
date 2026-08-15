# DRAFT — do not file yet

**Status:** local notes only. Not submitted to GitHub.  
**Date:** 2026-08-15  
**Type:** privacy / unexpected data sharing (not an unauthenticated-access CVE)

## Correction first

This is **not** an unauthenticated GitHub API.

Session-title generation in this tree calls **GitHub Copilot CAPI** with a real credential:

- Agent Host: `CopilotApiService.utilityChatCompletion(githubToken, …)`  
  mints a Copilot session token from the GitHub user token, then `POST`s  
  `api.githubcopilot.com` (or the enterprise host) `/chat/completions`  
  with `Authorization: Bearer <copilot-session-token>` and model family  
  `gpt-4o-mini` (`copilot-utility-small`).
- Copilot Chat extension: `ChatTitleProvider.provideChatTitle` uses the same  
  `copilot-utility-small` endpoint.

CAPI rejecting missing/invalid tokens is expected. Shipping the client in the  
open-source vscode repo does **not** make Copilot’s API public.

Do **not** file this to GitHub as “unauthenticated API access.” That report  
would be incorrect and would be closed.

## What *is* the issue

Background title generation **sends the user’s chat text to GitHub** without a  
dedicated, obvious consent step for that call.

Payload includes:

- the first user prompt (always, for seed titles)
- sometimes the agent’s first-turn response (title refine)
- sometimes inherited fork history (forked-session titles)

This happens as a `conversation-background` utility request. It is not the  
user’s chosen chat model. On a Core Agent / `CUSTOM_LLM_*` path, people can  
reasonably assume prompts stay on their configured endpoint. If an Agent Host  
session still has a Copilot token, titles were still shipped to CAPI.

That is a **privacy / unexpected-exfiltration** concern, not an auth bypass.

## Where

| Path | File |
|---|---|
| Agent Host titles | `src/vs/platform/agentHost/node/agentHostSessionTitleController.ts` (`_generateTitleFromPrompt`) |
| Copilot Chat titles | `extensions/copilot/src/extension/prompt/node/title.ts` (`ChatTitleProvider`) |
| CAPI client | `src/vs/platform/agentHost/node/shared/copilotApiService.ts` (`utilityChatCompletion`) |

Related (same CAPI utility helper, out of scope for this note):

- branch-name generation (`agentBranchNameGenerator.ts`)
- commit-message generation (`agentHostCommitOperationHandler.ts`)
- PR title generation (`agentHostPullRequestOperationHandler.ts`)

## Local mitigation (this checkout)

Agent Host session titles no longer call CAPI. Titles are the local first-line  
fallback from the user prompt (or a provisional / manual title). Copilot Chat’s  
`provideChatTitle` is a separate extension path and is unchanged unless that  
extension is loaded.

## If filing later (privacy report, not CVE-auth)

Suggested framing for GitHub/Copilot:

> Copilot CAPI is used in the background to generate chat/session titles. The  
> request includes user prompt text (and sometimes the agent reply). This is  
> authenticated, but it is easy to miss: it is not the model the user picked,  
> and it is not called out next to the chat input. Please disclose this  
> utility traffic, gate it on an explicit setting, and do not send Core  
> Agent / BYOK conversation text to CAPI for titles.
