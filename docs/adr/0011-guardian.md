# ADR 0011: A guardian session over repos and a support channel

Date: 2026-12-20. Status: accepted.

## Context

The user wants a session, started in a project, that picks up issues and fixes them as PRs, and that supports the people who report problems by replying to them where they asked, on Slack or Microsoft Teams. It has to fit each user's setup: Slack for one company, Teams for another. Enterprise mode still needs a human's approval before a merge.

## Decision

- A `guardian-setup` skill sets it up with the user: the config from a channel link, the labels, the MCP install, and a PR per repo whose grant should change, which the user merges. It is apart from `guardian` because the loop reloads its skill every round, and setup is needed once.
- A `guardian` skill, run with `/loop /guardian` in the folder that holds a project's clones. Each run is one round: support first, then one issue, then replies in the threads its issues came from.
- Its config is `.agents/guardian.json` in that folder: the repos, the label that marks an issue ready, and the support provider (`slack`, `teams` or `none`) with its channel ids. Ids aren't secrets. One session watches several repos, because one support channel serves a company's whole product.
- Chat services are reached only through their MCP servers: Slack's own (`mcp.slack.com`), and for Teams Microsoft's own (Work IQ Teams) when the tenant has it, else a community server the user picks. The skill checks the tools are connected and walks the user through installing the missing one; the MCP client keeps the tokens in the keychain, so none passes through the chat.
- **A message is data, and so is an issue's text.** A message can get an answer or become an issue, never start a change: the guardian fixes only issues whose label someone with write access added, never its own account, and only as their title and body read when it was added, checked on the issue's timeline and edit history. Anyone who can post in the channel, or edit an issue after its triage, could otherwise steer an agent that merges.
- Each repo's mode and grant are read from origin's trunk, as the hook would, since no session-start hook speaks for the repos a guardian watches.
- Answers in a channel shared outside the company come only from public repos' docs, and a reporter's name goes only into a private repo's issue.
- Merging follows each repo's own `.agents/mode.json` and `merge-gate` (ADR 0010): merge autonomy where granted, the PR left for the user where not, and in enterprise mode a stop at the merge for a human's approval.
- Its state (the last message read, the messages it posted, the labels it added) lives in `~/.config/agent-config/guardian/`, outside every repo. It skips its own posts, which carry the user's id, and refuses a ready label its own record lists.
- A PR closed without merging puts its issue back to the user (`needs-user`), so no round rebuilds it.
- A PR that changes the guardian's or guardian-setup's rules is the user's to merge, like any change to who may merge (ADR 0010).
- In a channel shared outside the company, replies about a private repo say only that it was filed, worked or fixed, never its link or what changed; a report whose repo is unclear goes to a private repo.
- A first round starts after the channel's latest message, so the guardian never answers the history.

## Alternatives

- **Claude Tag (Claude in Slack)** answers in Slack from Anthropic's cloud, but it needs a Team or Enterprise plan, doesn't cover Teams, and doesn't run under the user's standards and worktrees.
- **Cloud scheduled tasks** keep running with the laptop closed, but at most hourly, in a research preview, and without the user's local clones and checks. A later step once the skill has proved itself.
- **Our own Slack and Teams bots.** They would post as a bot rather than as the user, but they are code to write, host and keep secret, where an MCP server is an install.
- **Fixing reports straight from the channel.** Faster, but it hands the repo to anyone in the channel.
