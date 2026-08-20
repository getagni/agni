# Worked example: Copilot Chat after Core Agent

This is a **method** example. It shows how to split a colloquial name, walk wiring surfaces, and classify. It is **not** permission to delete Copilot Chat or anything else.

Question to freeze:

> Is the Copilot Chat extension still on a live product path now that in-workbench Core Agent exists?

## 1. Split the name

"Copilot Chat" is at least five units:

| Unit | Root / ID |
|------|-----------|
| Copilot Chat extension | `extensions/copilot` → `GitHub.copilot-chat` |
| Copilot completions | `GitHub.copilot` (separate from chat; do not fold in) |
| Chat workbench UI | `src/vs/workbench/contrib/chat` |
| Core Agent | `src/vs/workbench/contrib/coreAgent`, `chat.coreAgent.enabled` |
| Product default agent | `product.json` → `defaultChatAgent.chatExtensionId` |

## 2. Trace (illustrative evidence, not a live re-audit)

Walk the table in SKILL.md. For this target, the interesting rows are:

**Workbench contrib (Core Agent + Chat UI) — LIVE / SHARED**

- `workbench.common.main.ts` imports `contrib/chat/browser/chat.shared.contribution.js` and `chat.contribution.js`.
- `chat.shared.contribution.ts` registers Core Agent configuration and agents.
- `chat/electron-browser/chat.contribution.ts` imports `registerCoreAgentContribution` from `contrib/coreAgent`.
- Core Agent description: use the in-workbench agent with `CUSTOM_LLM_*` **instead of** the Copilot chat extension.
- `chat.coreAgent.enabled` defaults to **true**.

So `contrib/chat` is **SHARED**. Core Agent does not replace the chat workbench; it plugs into it. `contrib/coreAgent` is **LIVE**.

**Built-in extension — DUAL_PATH + LAUNCH_DISABLED**

- `extensions/copilot/package.json`: `publisher` GitHub, `name` copilot-chat → `GitHub.copilot-chat`.
- Root `package.json` still has `compile-copilot` / `watch-copilot`.
- Default launch (`launch.sh`) passes `--disable-extension=GitHub.copilot-chat` and `--disable-extension=GitHub.copilot`, and sets `chat.coreAgent.enabled`.
- Legacy launch: `--copilot-seed` still exists.

Dev automation in this repo does **not** load the extension. That is **LAUNCH_DISABLED**, not deleted.

**product.json — still names Copilot**

- `defaultChatAgent.extensionId` = `GitHub.copilot`
- `defaultChatAgent.chatExtensionId` = `GitHub.copilot-chat`
- `builtInExtensionsEnabledWithAutoUpdates` includes `GitHub.copilot-chat`
- Many command IDs under `github.copilot.*`

The shipped product still **brands and wires** Copilot Chat as the default chat agent even when Core Agent is the preferred in-tree path. That keeps the extension in **DUAL_PATH**, not **DEAD_CANDIDATE**.

**Do not confuse**

- Completions (`GitHub.copilot`) with Chat (`GitHub.copilot-chat`).
- Chat UI (`contrib/chat`) with the extension (`extensions/copilot`).
- "I launch with Core Agent" with "the tree no longer ships Copilot."

## 3. Sample classification

| Unit | Class | Confidence | Why |
|------|-------|------------|-----|
| `contrib/coreAgent` | LIVE | high | Imported from chat electron/shared contributions; default config on |
| `contrib/chat` | SHARED | high | Core Agent registers into it; mains still import it |
| `extensions/copilot` / `GitHub.copilot-chat` | DUAL_PATH + LAUNCH_DISABLED | high | In tree, compiled, named by `product.json`; default launch disables it; `--copilot-seed` and flag-off remain |
| `GitHub.copilot` completions | UNKNOWN / separate audit | medium | Different ID; launch also disables it; not answered by the chat question |
| `product.json` `defaultChatAgent` | LIVE (legacy branding) | high | Still points at Copilot extension IDs |

## 4. What a report should say (and not do)

**Still required:** `contrib/chat`, `contrib/coreAgent`, chat services. Removing any of those to "drop Copilot" breaks Core Agent.

**Removal candidates (do not remove in the audit pass):** `extensions/copilot` is the bloat target people mean, but it is **DUAL_PATH**. A real removal would also need `product.json` `defaultChatAgent`, compile/watch scripts, smoke tests that read `exthost/GitHub.copilot-chat` logs, and the `--copilot-seed` launch path. That is a project, not a folder delete.

**Not done:** no files deleted.

## How to reuse this example on a different target

Replace the five-unit split with whatever the user named. Keep the same surfaces: mains → contributions → `product.json` → flags → launch disable list → tests/docs last. If the replacement **imports** the old tree, classify SHARED and stop wishing it away.
