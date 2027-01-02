---
name: "guardian-setup"
description: "Sets up or changes a guardian session with the user, step by step: which repos it watches, the label that marks an issue ready, the Slack or Microsoft Teams support channel (from a link the user pastes), whether that channel is shared outside the company; writes .agents/guardian.json, creates the labels, walks the user through installing the chat service's MCP server, and opens a PR per repo that should grant merge autonomy, for the user to merge. Trigger when the user asks to set up, configure or change the guardian, or when a guardian round finds its setup incomplete. Not for running the rounds (guardian), changing a project's mode (the user edits .agents/mode.json) or reviewing a PR (merge-gate)."
---

# Guardian setup

Run it from the main session, in the folder that holds the project's clones; it asks the user at each step, so it never runs unattended. Run again, it reads what is there and asks only about what the user wants to change. The config it writes is the one the `guardian` skill describes.

## Steps

1. **The folder.** The session's folder must hold the clones (each a git repo with an `origin` `gh` can reach). If it doesn't, ask the user for the folder and work there. Read `.agents/guardian.json` if it exists and show it.
2. **The repos.** List the clones in the folder and ask which ones the guardian watches (all, by default).
3. **The ready label.** `agent-ready` unless the user names another.
4. **The support channel.** Ask for `slack`, `teams` or `none`, then for the channel's link, and read the ids from it rather than asking for them:
   - Slack: `https://app.slack.com/client/<workspace id>/<channel id>`, both starting with a capital letter (`T…`, `C…`); a link copied from a message (`<team>.slack.com/archives/<channel id>/p…`) gives the channel id, and the workspace id comes from the same link opened in the browser.
   - Teams: a channel link (`https://teams.microsoft.com/l/channel/<channel id>/<name>?groupId=<team id>&tenantId=…`) gives the channel id (URL-decoded) and the team id.
   Ids aren't secrets; anything in the link after them (a token, a session parameter) is dropped.
5. **Shared outside the company?** Ask whether the channel has guests or is shared with another organization (Slack Connect, a Teams shared channel). That is `support.external`.
6. **Write the config.** Show the user the whole `.agents/guardian.json` and write it once they confirm:

   ```json
   {
     "repos": ["shop-api", "shop-web"],
     "issues": { "label": "agent-ready" },
     "support": { "provider": "slack", "workspace": "T0123", "channel": "C0456", "external": false }
   }
   ```

   For Teams, `"team"` takes the place of `"workspace"`. The folder holding the clones is usually no repo: the file lives on this machine only, so say where.
7. **The labels.** In each repo, create those missing: the ready label, `guardian:working`, `needs-user`, `needs-triage` (`gh label create <name> --repo <owner/repo>`). Tell the user which were created.
8. **Merge autonomy, repo by repo.** Show each repo's grant as committed on origin's trunk (`AGENTS.md`, Modes; ADR 0010), and ask in which ones the guardian should merge its own PRs. Explain the cost: a PR it reviewed merges with no person looking. For each repo whose answer changes, open a PR that sets `"autonomy"` in its `.agents/mode.json`, keeping its `mode` (or writing `{ "autonomy": "merge" }` alone, which leaves the mode to the machine), through `open-pr`. Never merge it: a PR that changes who may merge is always the user's. In an enterprise repo, say a human's approval is still needed for every merge. In a repo where merging deploys to production, say that those merges wait for the user unless its `AGENTS.md` says merges may go live (ADR 0014).
9. **The MCP server.** Check that its tools are in this session's tool list. When they are not, walk the user through installing it (below) and stop there: tools load when a session starts, so the test read waits for a new one, which runs this skill again.
10. **A test read.** Read the channel's latest message once. A permission error means a scope is missing: say which.
11. **Start it.** Offer to start it now, and on a yes do it yourself: `/loop /guardian` from this folder (on Claude Code; the session has to stay open). Tell the user to type it only when a new session is needed first. Name what is still waiting: an MCP sign-in, the autonomy PRs to merge.

## Installing the Slack MCP server

Slack's own server, `https://mcp.slack.com/mcp`, works through an app of the workspace's own (internal), with OAuth: <https://docs.slack.dev/ai/slack-mcp-server>.

1. The user creates the app in the workspace (api.slack.com/apps), with the redirect URL and user scopes Slack's page lists for the MCP server (reading channels and threads, sending messages, reactions); a workspace admin approves it where the workspace requires that.
2. The user runs, in their own terminal (Claude Code; other tools add a remote MCP server in their own settings): `claude mcp add --transport http --callback-port 8080 --client-id <the app's client id> --client-secret slack https://mcp.slack.com/mcp`. The client secret is asked for with hidden input and kept in the system keychain.
3. `/mcp` (or `claude mcp login slack`) signs in through the browser; then a new session.

The server acts with the user's own token: the guardian's replies appear in Slack as the user. Say so.

## Installing a Teams MCP server

1. **Microsoft's own first**: Work IQ Teams, in preview, which the tenant enables and which depends on its Copilot licensing: <https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-teams-tools>. The tenant admin turns it on; the user adds it to their tool and signs in.
2. **Otherwise a community server over Microsoft Graph, chosen by the user**, never by you: it holds a token that reads channel messages (`ChannelMessage.Read.All`, which needs an admin's consent) and sends them (`ChannelMessage.Send`). Name what it would be able to read, and let the user decide.
3. A new session loads the tools.

## Never

- Ask for a token, client secret or password in the chat, or write one into the config: a secret goes where the MCP client keeps it (`AGENTS.md`, the secrets rule).
- Merge an autonomy PR, or change a repo's `mode` while setting its autonomy.
- Write the config before the user has seen it.

## Done when

- `.agents/guardian.json` holds what the user confirmed, and the user knows where it lives.
- Every watched repo has the four labels.
- The MCP server's tools answer a test read, or the user has the install steps and knows to start a new session.
- Each repo whose grant should change has a PR open for the user, linked in the report.
