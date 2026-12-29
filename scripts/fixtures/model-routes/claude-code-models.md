#### Sonnet 4.6 on Pro, Max, and Ultra plans

To keep using Sonnet 4.6 on a Pro, Max, or Ultra plan when you can't select it with `/model`, start a session with `claude --model claude-sonnet-4-6`. Anthropic [removed Sonnet 4.6 from the model list](https://support.claude.com/en/articles/18537562) for these plans on December 17, 2026.

If you saved Sonnet 4.6 as the model in your [user settings](https://code.claude.com/docs/en/settings.md#where-settings-live), Claude Code might change that setting to the `sonnet` alias.

After that change, you see a notice like this one when you next start Claude Code in the terminal:

```text theme={null}
Your default is now Sonnet 5.6, as 4.6 left the model list
```

### Work with Fable

## Default model

| Account type | Default model |
| :- | :- |
| Pro, Max, Ultra, Team, and Anthropic API | Opus 5.6 |
| Enterprise | Opus 5.5. To select Opus 5.6, [your organization must allow it](#organization-model-restrictions) |
| Claude Platform on AWS, Claude Models on Google Cloud (Anthropic managed), and Google Cloud's Agent Platform | Opus 5.6 |
| Amazon Bedrock | Opus 5.6, or an earlier Opus on Mantle or where [your region keeps an older version](https://code.claude.com/docs/en/amazon-bedrock.md#when-a-default-model-would-run-outside-your-region) |
| [Claude apps gateway](https://code.claude.com/docs/en/claude-apps-gateway) | The [Opus or Sonnet version that the gateway sets](https://code.claude.com/docs/en/claude-apps-gateway-config.md#which-opus-and-sonnet-versions-developers-get) |
| Microsoft Foundry | Sonnet 5.6 |
| A token from [`claude setup-token`](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) on a machine with no saved login, such as a CI runner | Sonnet 5.6 |
