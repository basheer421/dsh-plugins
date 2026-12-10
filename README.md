# dsh-plugins

![Pocket theme, empty session](docs/pocket.gif)

Plugins for DeepSeek Harness Desktop (macOS), plus cc-brain memory.

## Plugins

| Plugin | What it does |
|---|---|
| `hq` | One HQ chat per workspace; opens and tracks a chat per topic |
| `answer-mode` | Answer length chip: Auto / Short / Medium / Explain |
| `themes` | Themes; click the logo at the top of the sidebar |
| `taskman` | "Tasks" tab: CPU and memory of DSH |
| `tldr` | Spoken TL;DR of answers (needs OpenRouter key or Meridian) |
| `speech-openrouter` | Voice input (needs OpenRouter key or Handy.app) |
| `firefox-links` | Links open in Firefox |
| `tailnet-access`, `mobile` | Use DSH from your phone over Tailscale (setup notes in `tailnet-access/cordis.patch.yml`) |
| `agentd-policy` | Bachir only, skip |

## Install (for your AI)

1. `git clone https://github.com/basheer421/dsh-plugins.git ~/code/dsh-plugins`
2. In `~/.dsh/profiles/desktop/package.json`, for each plugin you want, add it to `dependencies` and to
   `dsh.profile.bundles` (keep existing entries):
   ```json
   "dsh-hq": "link:/Users/<you>/code/dsh-plugins/packages/hq"
   ```
   The name is always `dsh-<folder>`.
3. `cd ~/.dsh/profiles/desktop && pnpm install`, then quit and reopen DSH.

Update later: `git pull`, restart DSH.

## cc-brain (memory)

1. `curl -sSL cc-brain.bachir.me | bash`
2. Add to `~/.dsh/profiles/desktop/cordis.patch.yml` (path from `which cc-brain`):
   ```yaml
   - insert:
       - id: mcp-cc-brain
         name: "@deepseek-ai/dsh-mcp-client"
         config: { serverName: cc-brain, transport: stdio, command: /Users/<you>/.local/bin/cc-brain, args: [ mcp ] }
   ```
3. Add the "Memory (cc-brain)" snippet that the installer prints to `~/.dsh/AGENTS.md`, then restart DSH.

## API keys (all optional)

| Key | Put it in | For |
|---|---|---|
| OpenRouter | `~/.config/transcribe/env` as `OPENROUTER_API_KEY=...` | tldr, voice input |
| OpenRouter | asked by the cc-brain installer | cc-brain, if you have no Meridian |

## License

MIT, see [LICENSE](LICENSE).
