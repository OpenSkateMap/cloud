# Use OpenSkateMap with AI agents

*Ask Claude, ChatGPT, Codex, Cursor or Grok about street spots, and add the ones the map is missing.*

## What it does

The OpenSkateMap connector lets an AI agent search the map and read what's at a spot. Once you allow it, the agent can also add spots, suggest edits and add videos as you. Everything it sends goes to a local curator first, as it does from the app.

## The address

```
https://api.openskatemap.app/mcp
```

Enter it exactly like this. Searching and reading need no account. The first time the agent wants to act as you, it asks you to connect.

## Add it to your agent

**Claude.** Open [Connectors](https://claude.ai/customize/connectors), select Add, then Add custom connector, and paste the address. In Claude Code, run:

```
claude mcp add --transport http openskatemap https://api.openskatemap.app/mcp
```

**ChatGPT.** Open [Plugins](https://chatgpt.com/plugins), select +, then Add custom MCP server, and paste the address under Connection.

**Codex.** Run these two commands:

```
codex mcp add openskatemap --url https://api.openskatemap.app/mcp
codex mcp login openskatemap
```

**Cursor.** Add this to `~/.cursor/mcp.json`:

```
{ "mcpServers": { "openskatemap": { "url": "https://api.openskatemap.app/mcp" } } }
```

**Grok.** In Grok Bot, open Connect apps, select Add a custom connector, choose Remote HTTPS and paste the address. On grok.com, open Connectors, select Add Connector, then Other.

## What the agent can do

These only read, and work without an account:

- **Search spots** by name, by city or around a place.
- **Get a spot**: what's there to skate, its condition, when skaters last checked it, its photos with credits and its videos.

These act as you, after you allow the connection:

- **Add a spot** with photos. A spot within 50 m of one already on the map needs a second look first.
- **Suggest an edit** to a spot's details, condition or photos. The spot's owner or a curator decides.
- **Add a video**: a YouTube video or an Instagram post or reel filmed at a spot.
- **Your contributions**: what you sent, whether curators approved it, the reason when they didn't, and your points.

The agent can't delete spots, change your profile or see private spots you couldn't see in the app.

## Allow it

When the agent asks to connect, your browser opens the OpenSkateMap page for it. Either sign in right there with Apple, Google or your email and tap Allow, or scan the QR code with your iPhone (or open the page on the phone) and tap Allow in [the OpenSkateMap app](/). Signing in on the page opens the same account as the app. The page shows the agent's name and the site it comes from, so you know what you're allowing. There's no password to type.

## Disconnect

In the app, open Profile, then Sign-In Methods. Under Agents, tap the agent's menu and choose Disconnect. It stops working at once. You can also remove OpenSkateMap from the agent's own settings.

## Privacy and help

The agent sees what you'd see in the app, and what you send is kept as if you'd sent it from the app. The [Privacy Policy](/privacy) says what we keep and why. Questions or problems: write to {{contact}}.
