---
name: security-threat-model
description: "Threat-models one repository, service or feature from its code: what it protects, where trust changes hands, who could attack and how far they would get, the controls that exist and the ones missing, ranked, in one short Markdown file. Trigger only when asked for a threat model, or for the abuse paths or trust boundaries of a system. Not for reviewing a diff (security-engineer) or hunting vulnerabilities across a codebase (security-audit)."
---

# Security threat model

The output tells someone which few things to worry about in this system. A list of every generic web risk does the opposite. Every claim about the system points at a file, a doc or an answer from the user.

## Steps

1. **Scope.** Name what is in, what is out, and the commit you read. Separate what runs in production from tests, tooling and CI.
2. **Draw the system** from its code: entry points (routes, webhooks, queues, schedules, uploads, admin tools), stores, outside services, and who calls each. Cite a file for each. Read the architecture doc and ADRs first, then check them against the code; where they disagree, that is a finding.
3. **Mark the trust boundaries**, each edge where data or a caller goes from less trusted to more. For each: how the caller proves who it is, what is authorised and where, what is validated, whether it is encrypted, whether it is rate-limited.
4. **List the assets**: what someone would want (credentials, personal data, money, the ability to act as a user, availability) and where each lives.
5. **Describe the attackers who exist here**: an anonymous visitor, a signed-in user after someone else's data, a leaked key, a hostile dependency, a compromised neighbour service, an insider. Say what each can already do. Leave out those the deployment excludes, and say why.
6. **Write abuse paths**, not categories: *attacker, entry point, step, step, asset*. Walk each boundary asking whether the caller can be faked, the data altered, an action denied later, information leaked, the service exhausted, or a privilege gained. Keep the paths that reach an asset.
7. **Rate each** by likelihood and impact, low, medium or high, with a sentence of reasoning that counts the controls already there. Say which assumption would change the rating.
8. **Ask before finalising.** Give the user the assumptions that move a rating (is it reachable from the internet, are tenants separated, how sensitive is the data), three questions at most. Without an answer, go on and mark them as assumptions.
9. **Recommend** for the high and medium paths: the specific control and the file or boundary it belongs to. Prefer one that closes several paths. Say what would detect the attack if prevention fails.

## The file

Write `docs/security/threat-model.md`, or where the repo keeps such docs, with `code:` in the frontmatter listing the files that would make it wrong:

- **Summary**: the top risks in a few sentences.
- **Scope and assumptions**, with what the user confirmed marked.
- **System**: the diagram (`diagrams` skill) and the boundary table.
- **Assets** and **attackers**.
- **Threats**: a table of path, existing controls (cited), gap, likelihood, impact, priority, recommendation.
- **Where to look first**: the files a manual review should start with, and why.

While a gap it describes is open, the file is a guide to the attack: in a public repo keep it out of git and ask the user where it should live.

Never write a secret you came across into the file. Say where it is and that it must be rotated. Before finishing, check that every entry point you found appears in a boundary, and that no claim lacks its source.
