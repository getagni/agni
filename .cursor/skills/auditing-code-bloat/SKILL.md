---
name: auditing-code-bloat
description: Audit whether a named VS Code subsystem is still on a live product path after a replacement landed. Use when the user asks if we still need Copilot Chat, an old contrib, a built-in extension, dual-path code, leftover legacy, or wants to trim code bloat / unused functionality without deleting anything yet.
---

# Auditing Code Bloat

Inspect one named piece of functionality and report what is still live, what is shared substrate, and what looks removable. **Do not delete, move, comment out, or "clean up" any product code.**

This is a feature-level live-path audit, not knip / unused-export hunting. The question is "is this subsystem still on a path the product can take?", not "does any file import this symbol?"

## Iron law

The only deliverable is a report. If you are about to edit `src/`, `extensions/`, `product.json`, tests, or build files to remove the target — **stop**.

**No exceptions:**

- Do not delete "the obvious dead parts" while reporting the rest
- Do not comment out imports "to prove" they are unused
- Do not start a removal PR, branch, or follow-up commit
- Do not treat the user's example ("we can probably get rid of Copilot Chat") as permission to remove it
- If asked to audit **and** remove: audit only; refuse the removal in one short sentence

## When to use

- "Are we still using X now that Y exists?"
- "Can we drop the old path / extension / contrib?"
- Trim code bloat, leftover, legacy, dual-path, superseded, dead feature
- After a replacement landed (Core Agent, a new contrib, an in-workbench port of an extension)

## When not to use

- Line-level unused exports, dead CSS, or compiler `noUnusedLocals`
- Performance or leak hunts (use those skills instead)
- The user already has an approved removal plan and explicitly asked you to execute deletions — that is a different task, not this skill

## Workflow

Copy this checklist and complete it in order:

```
Audit:
- [ ] 1. Split the colloquial name into units
- [ ] 2. Name target, replacement, and the one-sentence question
- [ ] 3. Inventory IDs and roots
- [ ] 4. Trace every wiring surface
- [ ] 5. Runtime check only if static evidence conflicts
- [ ] 6. Classify each unit
- [ ] 7. Emit the report and stop
```

### 1. Split the colloquial name

Users name products, not trees. One phrase is often several units. Split **before** grepping.

| User said | Often actually means (split these) |
|-----------|-------------------------------------|
| "Copilot Chat" | `extensions/copilot` (`GitHub.copilot-chat`); `GitHub.copilot` completions; `src/vs/workbench/contrib/chat` (shared UI); `product.json` `defaultChatAgent`; Core Agent (`src/vs/workbench/contrib/coreAgent`) |
| "the old chat" | extension vs workbench contrib vs sessions window vs inline chat |
| "we don't use X" | default **launch** path vs shipped **product** vs flag-off leftover |

If you cannot split the name, ask one clarifying question. Do not audit a blur.

### 2. Write the question

One sentence, then freeze it:

> Is **\<target\>** still on a live product path now that **\<replacement\>** exists?

If there is no replacement, ask: is the target on a live path at all?

### 3. Inventory

For each unit, record:

- Root paths (`src/vs/workbench/contrib/…`, `src/vs/sessions/…`, `src/vs/platform/…`, `extensions/…`)
- Stable IDs: extension `publisher.name`, contribution `ID`, config keys, command/context-key prefixes
- Suspected replacement roots and IDs
- Approximate size (`du -sh` on roots) — magnitude only, never proof of liveness

### 4. Trace every wiring surface

Grep is step one of each surface, not the whole audit. A miss on **any** live surface means you must not call the unit dead.

Walk this table. Tick each row.

| Surface | Where | Live if |
|---------|-------|---------|
| Workbench contrib | `src/vs/workbench/contrib/<x>/` imported from `workbench.common.main.ts`, `workbench.desktop.main.ts`, `workbench.web.main.ts`, or a nested `*.contribution.ts` that those mains import | Side-effect `import './….contribution.js'` exists on a loaded chain |
| Sessions contrib | `src/vs/sessions/` (must not be imported from workbench) | Imported from the sessions main |
| Platform | `src/vs/platform/` | A live workbench/sessions/electron consumer imports it |
| Built-in extension | `extensions/<x>/package.json` (`publisher` + `name` → `Publisher.name`) | In the product **and** activatable. Also check `activationEvents`, `extensionDependencies`, gulp/npm compile scripts (`compile-copilot`, `watch-copilot`, `compile-extensions`) |
| Product branding | `product.json` (`defaultChatAgent`, `builtInExtensions`, `builtInExtensionsEnabledWithAutoUpdates`, `trustedExtensionAuthAccess`, command IDs) and `src/vs/platform/product/common/product.ts` fallbacks | IDs still named as the default agent, auth, or shipped built-in |
| Feature flags | Config registry defaults, context keys (`chat.coreAgent.enabled`, extension `when` clauses) | Default-on **or** a documented off-ramp that is still shipped |
| Launch / smoke | `.agents/skills/launch/scripts/launch.sh`, smoke tests, `--disable-extension=` | Default **automation** path disables it — that is not the same as removed from the product |
| Commands / menus | Command IDs, `when` clauses, keybindings, `package.json` contributes | A live UI still points at them |
| Dynamic IDs | String-built commands, `extensions.getExtension('…')`, `productService.defaultChatAgent` | Treat as **UNKNOWN** until you find the constructor of the string |
| Tests | `**/test/**`, `test/smoke`, `test/integration` | Tests are not a product path. Absence of tests is not death |
| Docs / skills | `.github/skills`, `.agents/skills`, `docs/` | Docs are not a product path |

**Shared substrate trap:** if the replacement **registers into** the old tree (Core Agent imports from `contrib/chat`, chat electron contribution imports Core Agent), that tree is **SHARED**, not dead. Removing it kills the replacement.

**Side-effect imports:** `import './foo.contribution.js'` with no binding is how VS Code loads features. "No symbol references" is not unused.

**Disabled ≠ deleted:** `--disable-extension=GitHub.copilot-chat` on the Core Agent launch path means this fork's default **dev** flow does not load it. The extension can still be in-tree, compiled, and the `--copilot-seed` / flag-off path.

### 5. Runtime check (optional)

Launch only when static evidence conflicts (e.g. product.json still names it, launch disables it, flag defaults on). Use the `launch` skill. Then check what is actually loaded (extension host, chat agent id, `chat.coreAgent.enabled`). Do not paste into chat or drive a scenario unless that is required to see which agent answered.

If you cannot launch, say so. Do not upgrade confidence to hide that.

### 6. Classify each unit

Every unit gets a class (combine with `+` when two are both true, e.g. `DUAL_PATH + LAUNCH_DISABLED`):

| Class | Meaning |
|-------|---------|
| **LIVE** | On a default or flag-on product path |
| **SHARED** | Used by the replacement (and maybe the old path). Removing it breaks the new path |
| **DUAL_PATH** | Old path still ships; new path is default or preferred |
| **LAUNCH_DISABLED** | In tree and built; this repo's default launch/smoke disables it |
| **COMPILE_ONLY** | Built or listed in npm scripts, never imported/activated on any path you can name |
| **DEAD_CANDIDATE** | No live wiring after **every** surface in the table. Still do not delete |
| **UNKNOWN** | Dynamic loading, missing evidence, or launch failed |

Confidence is **high / medium / low**, with evidence bullets. Grep-only is **low**. Grep + main import chain + product.json + launch flags can be **high**.

A unit may be both **DUAL_PATH** and **LAUNCH_DISABLED**. Report both; do not collapse them into "unused."

### 7. Report and stop

Use this shape. Fill it; do not add extra essays.

```markdown
# Bloat audit: <colloquial name>

## Question
<one sentence>

## Units
| Unit | Root | IDs | Size |
|------|------|-----|------|

## Classification
| Unit | Class | Confidence | Evidence |
|------|-------|------------|----------|

## Still required (do not touch)
- SHARED / LIVE items and why the replacement depends on them

## Removal candidates (do not remove in this pass)
- DEAD_CANDIDATE / COMPILE_ONLY / DUAL_PATH items
- What else would have to move first (product.json, flags, tests, launch)
- Likely blast radius

## Unknowns
- What you did not prove

## Not done
No code was deleted or edited.
```

Then **stop**. Ask whether they want a separate removal plan. Do not write that plan unless they say yes.

## Worked example

For the Copilot Chat vs Core Agent walkthrough (method + sample classification, not a deletion license), see [examples.md](examples.md).

## Red flags — STOP

- "It's only grep, but I'm pretty sure"
- "Chat contrib is Copilot, so it can go too"
- "Launch disables it, so it's dead"
- "I'll just delete the extension folder and we can revert"
- "The user already said they're not using it"
- "Tests still reference it, so it must be live" / "no tests, so it's dead"
- "I'll comment out the import to check compile"

**All of these mean: do not delete. Finish the report or downgrade to UNKNOWN.**

## Common mistakes

| Excuse | Reality |
|--------|---------|
| No TypeScript imports → unused | Features load via side-effect contribution imports and `package.json` |
| Replacement exists → old code is dead | Default launch, product.json, and flag-off paths can all still ship the old code |
| User is not using it → product isn't | Usage ≠ shipping. Audit the tree, not the operator |
| One grep for the folder name is enough | Commands, context keys, and `product.json` use different strings |
| Shared UI looks like the old feature | Core Agent sits on `contrib/chat`. That folder is substrate |
| Completions and Chat are the same extension | `GitHub.copilot` vs `GitHub.copilot-chat` vs in-tree `extensions/copilot` |
