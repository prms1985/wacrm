# Meta MCP connections for development

This project configures two official remote Meta MCP servers in
`.codex/config.toml`:

| Codex server name         | Endpoint                                           | Purpose                                               |
| ------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| `devtools`                | `https://mcp.facebook.com/devtools`                | Inspect Meta app settings, webhooks and review status |
| `whatsapp_business_tools` | `https://mcp.facebook.com/whatsapp_business_tools` | Inspect WhatsApp accounts, numbers and templates      |

Codex loads project configuration for trusted projects. The CLI and VS Code
extension share these settings. Restart the Codex extension after adding the
configuration.

## Authenticate

From the repository directory, run these commands one at a time and complete
each Meta browser sign-in with the administrator account for your app/business:

```powershell
codex mcp login devtools
codex mcp login whatsapp_business_tools
```

Select the business that owns your existing Meta app when Meta requests access.
Each server has a separate OAuth connection. The VS Code extension also provides
an **Authenticate** action in its MCP server settings.

Check the configuration with `codex mcp list`. After restarting the extension,
use `/mcp` to check the active connections. Configured servers are usable only
after authentication succeeds and Meta makes the service available to your
account.

No Meta app secret or access token belongs in this project configuration.
Codex manages OAuth credentials separately; the platform's runtime environment
variables remain configured in Cloudflare.

## AiBA coexistence workflow

Use the connected tools to inspect the existing app, review requirements,
webhook callback and subscriptions before changing them. AiBA's customer
onboarding remains the [coexistence Embedded Signup flow](./whatsapp-coexistence.md)
under **Settings > WhatsApp > Connect WhatsApp Business**.

For existing WhatsApp Business app numbers, keep the coexistence flow. Meta's
generic phone onboarding workflow includes phone registration; do not apply
that workflow to AiBA coexistence numbers.

References:

- [Meta's official MCP setup](https://github.com/meta/agentic-tools#codex)
- [Meta's WhatsApp integration workflow](https://github.com/meta/agentic-tools/blob/main/plugins/devtools/skills/whatsapp-business-integration/SKILL.md)
- [Codex MCP configuration and authentication](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
