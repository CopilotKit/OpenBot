# Models

> For the complete documentation index, see [llms.txt](https://learn.chatgpt.com/llms.txt). Markdown versions of documentation pages are available by appending `.md` to the page URL.

Choosing a model is about finding the right balance of speed, cost, and capability
for your task. Sometimes you need a quick first draft. Other times, a complex
problem calls for more careful reasoning. This guide introduces our latest
models, shows where each one shines, and helps you find a starting point for
your work.

See the replacement models for [GPT-5.6 Sol and
  Terra](#gpt-56-sol-and-terra-retirement) and [GPT-5.5](#gpt-55-retirement).

<ContentModeSwitch group="codex-surface" id="app">

## Choose a model

In the desktop app, select **ChatGPT** and open the model control in the
message box. Move the slider to adjust how much time ChatGPT spends reasoning.



> Illustration: The desktop ChatGPT composer’s thinking effort slider with model and effort shown together.



If you use **Codex** in the desktop app, open the model and reasoning control
beneath the composer. If you see the Power slider, open **Advanced** to choose
a specific model or reasoning effort.

In Codex, **Ultra** mode uses [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
to work on different parts of a task in parallel. With GPT-6.3 Astra, use
[Persistent mode](https://learn.chatgpt.com/docs/long-running-work?surface=app#app-use-persistent-mode)
when you want Codex to work through several stages of a task on its own.

</ContentModeSwitch>

<ContentModeSwitch group="codex-surface" id="web">

## Choose a model

On the web, open the model or reasoning control in the message box.



> Illustration: The web ChatGPT composer’s thinking effort slider with a quick reply at the left and higher effort to the right.



</ContentModeSwitch>

<ContentModeSwitch group="codex-surface" id="cli">

## Choose a model

GPT-6.1 Terra requires Codex CLI 0.159.0 or later. To use it, run
`codex -m gpt-6.1-terra`.

In an interactive CLI session, use `/model` to switch models or adjust
reasoning effort. If GPT-6.3 Astra appears in the list, you can start a session
with `codex -m gpt-6.3-astra`. To start Codex with Sol, use `--model` or its `-m` alias:

```bash
codex --model gpt-6.2-sol
```


The same option works with non-interactive runs. For example:

```bash
codex exec -m gpt-6.2-sol "Review the current changes"
```


**Reasoning effort** guides how much work the model puts into thinking through
your request. Higher effort can improve results for complex tasks, but it takes
longer and uses more tokens. Start with the default effort and increase it when
the task needs deeper planning or analysis.

**Ultra** mode goes
beyond a single-agent run. It uses
[subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) to accelerate complex work,
making it useful for larger tasks that can be split across subagents.

</ContentModeSwitch>

<ContentModeSwitch group="codex-surface" id="ide">



  


## Choose a model

Use the model switcher below the composer to choose an available model and
reasoning effort.

**Reasoning effort** guides how much work the model puts into thinking through
your request. Higher effort can improve results for complex tasks, but it takes
longer and uses more tokens. Start with the default effort and increase it when
the task needs deeper planning or analysis.

**Ultra** mode goes
beyond a single-agent run. It uses
[subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) to accelerate complex work,
making it useful for larger tasks that can be split across subagents.

  

  <CodexModelSwitcher client:visible forceDark className="lg:mt-7" />



</ContentModeSwitch>

<ContentModeSwitch group="codex-surface" ids="app,web">

Use **Instant** for quick replies. ChatGPT may use higher reasoning for a
more involved request. You can also choose a setting before you send.

With a range of models selected, moving the slider can change the model as well
as the effort. If you'd like to stay with one model, open the model name in the
picker and choose an available model. The slider then shows the efforts that
model supports. Go back to the range to choose across models again.

The example shows a Pro account with **Light**, **Medium**, and **Pro** for
GPT-6.3 Astra. On Plus, the Astra options are **Light** and **Medium**.
The models and settings you see depend on your plan, workspace, and rollout.
You can adjust the effort again before sending a follow-up.

</ContentModeSwitch>

<a id="recommended-models"></a>
<a id="other-models"></a>
<a id="deprecated-codex-models"></a>
<a id="configure-your-default-local-model"></a>
<a id="choose-a-model-for-cloud-tasks"></a>

<ContentModeSwitch group="codex-surface" ids="app,web,cli,ide">

## Recommended models

If [GPT-6.3 Astra](https://learn.chatgpt.com/docs/whats-new/gpt-63-astra) appears in your model picker,
choose it for demanding work across code, apps, or research. In Codex, try
Astra to trace a bug across services, fix it, and test the change.

Choose GPT-6.2 Sol for everyday coding, writing, and work across several sources.
GPT-6.1 Terra is a fast, efficient choice for writing, visual understanding, and
computer use. Luna suits focused, repeatable tasks.

For more about model availability, see [models in ChatGPT](https://help.openai.com/en/articles/20001354-gpt-6-and-other-models-in-chatgpt) in the Help Center.

<a id="app-compare-models"></a>






<ModelDetails
  client:load
  name="GPT-6.3 Astra"
  slug="gpt-6.3-astra"
  imageLabel="GPT-6.3 Astra"
  wallpaperUrl="/images/api/models/gpt-6.3-astra-block.webp"
  description="Build a screen from a mockup, refine an animation to match a storyboard, or check a study’s assumptions against its data."
  data={{
    features: [
      { title: "ChatGPT", value: "Web, mobile, and desktop" },
      { title: "Codex", value: "App and CLI" },
      { title: "Default context in Codex", value: "272,000 tokens" },
    ],
  }}
/>







<ModelDetails
  client:load
  name="GPT-6.2 Sol"
  slug="gpt-6.2-sol"
  imageLabel="GPT-6.2 Sol"
  wallpaperUrl="/images/api/models/gpt-6.2-sol-block.webp"
  description="Use GPT-6.2 Sol for everyday tasks like editing code, drafting a report, or turning project notes into a plan."
  data={{
    features: [
      { title: "ChatGPT", value: "Web, mobile, and desktop" },
      { title: "Codex", value: "App and CLI" },
      { title: "Default context in Codex", value: "500,000 tokens" },
    ],
  }}
/>







</ContentModeSwitch>

<a id="gpt-61-sol"></a>
<a id="gpt-6.1-sol"></a>

<ContentModeSwitch group="codex-surface" ids="app,web,cli,ide">

### Additional models






<ModelDetails
  client:load
  name="GPT-6.2 Astra"
  slug="gpt-6.2-astra"
  imageLabel="GPT-6.2 Astra"
  wallpaperUrl="/images/api/models/gpt-6.2-astra-block.webp"
  description="An earlier Astra model for complex coding and research tasks."
  data={{
    features: [
      { title: "ChatGPT", value: "Web, mobile, and desktop" },
      { title: "Codex", value: "App and CLI" },
      { title: "Default context in Codex", value: "272,000 tokens" },
    ],
  }}
/>







<ModelDetails
  client:load
  name="gpt-6-astra"
  slug="gpt-6-astra"
  imageLabel="GPT-6 Astra"
  wallpaperUrl="/images/api/models/gpt-6-astra-texture.webp"
  description="Combine reasoning and computer use to tackle complex work across code, apps, and research."
  data={{
    features: [
      {
        title: "Capability",
        value: "",
        icons: [
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
        ],
      },
      {
        title: "Speed",
        value: "",
        icons: ["openai.Flash", "openai.Flash"],
      },
      { title: "ChatGPT desktop app", value: true },
      { title: "ChatGPT web", value: true },
      { title: "Codex CLI", value: true },
      { title: "Codex IDE extension", value: true },
      { title: "ChatGPT Credits", value: true },
      { title: "API Access", value: true },
    ],
  }}
/>




<ModelDetails
  client:load
  name="gpt-6.1-sol"
  slug="gpt-6.1-sol"
  imageLabel="GPT-6.1 Sol"
  wallpaperUrl="/images/api/models/gpt-6.1-sol-texture.webp"
  description="An earlier Sol model with a default context window of 500,000 tokens in Codex and ChatGPT."
  data={{
    features: [
      {
        title: "Capability",
        value: "",
        icons: [
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
        ],
      },
      {
        title: "Speed",
        value: "",
        icons: ["openai.Flash", "openai.Flash", "openai.Flash"],
      },
      { title: "ChatGPT and Codex in the desktop app", value: true },
      { title: "ChatGPT on the web", value: true },
      { title: "Codex CLI", value: true },
      { title: "Codex IDE extension", value: true },
      { title: "ChatGPT Credits", value: true },
      { title: "API Access", value: true },
    ],
  }}
/>




<a
  id="gpt-61-terra"
  data-codex-legacy-anchor
  className="block scroll-mt-24"
></a>

<ModelDetails
  client:load
  name="gpt-6.1-terra"
  slug="gpt-6.1-terra"
  imageLabel="GPT-6.1 Terra"
  wallpaperUrl="/images/api/models/gpt-6.1-terra-block.webp"
  description="A fast, efficient model for clear writing, visual understanding, and computer use. Try it for drafting proposals, interpreting charts, or working with information in an app."
  data={{
    features: [
      {
        title: "Capability",
        value: "",
        icons: [
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
        ],
      },
      {
        title: "Speed",
        value: "",
        icons: ["openai.Flash", "openai.Flash", "openai.Flash", "openai.Flash"],
      },
      { title: "ChatGPT and Codex in the desktop app", value: true },
      { title: "ChatGPT on the web", value: true },
      { title: "Codex CLI", value: true },
      { title: "ChatGPT Credits", value: true },
      { title: "API Access", value: true },
    ],
  }}
/>




<ModelDetails
  client:load
  name="gpt-6-luna"
  slug="gpt-6-luna"
  imageLabel="6 Luna"
  wallpaperUrl="/images/api/models/gpt-5.6-luna.webp"
  description="Our most efficient model for focused, high-volume tasks, including summarization, extraction, and focused coding."
  data={{
    features: [
      {
        title: "Capability",
        value: "",
        icons: [
          "openai.SparklesFilled",
          "openai.SparklesFilled",
          "openai.SparklesFilled",
        ],
      },
      {
        title: "Speed",
        value: "",
        icons: ["openai.Flash", "openai.Flash", "openai.Flash", "openai.Flash"],
      },
      { title: "ChatGPT and Codex in the desktop app", value: true },
      { title: "ChatGPT on the web", value: true },
      { title: "Codex CLI", value: true },
      { title: "Codex IDE extension", value: true },
      { title: "ChatGPT Credits", value: true },
      { title: "API Access", value: true },
    ],
  }}
/>




</ContentModeSwitch>

To increase the context window for GPT-6.3 Astra or GPT-6.2 Sol in Codex,
set `model_context_window` in
[`config.toml`](https://learn.chatgpt.com/docs/config-file/config-advanced#model-reasoning-verbosity-and-limits).
The setting supports up to 872,000 tokens for either model.

See [supported plans and clients](https://learn.chatgpt.com/docs/pricing#feature-availability),
[credit rates](https://learn.chatgpt.com/docs/pricing#token-rates), and [ChatGPT and Codex](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex) in the Help Center.

<ContentModeSwitch group="codex-surface" ids="app,web,cli,ide">

<a id="choosing-sol-terra-and-luna"></a>

<a id="choosing-astra-sol-and-luna"></a>
<a id="app-choosing-astra-sol-and-luna"></a>
<a id="web-choosing-astra-sol-and-luna"></a>
<a id="cli-choosing-astra-sol-and-luna"></a>
<a id="ide-choosing-astra-sol-and-luna"></a>

## Choosing a model

Start with a task you know well and compare the result with what you need.
Consider how long you're willing to wait, how much usage the task requires,
and the level of detail or judgment involved. You can change models as your
work changes.

### Where each model shines

- **GPT-6.3 Astra, for the hardest end-to-end work.** Choose Astra
  for tasks that need sustained reasoning across code,
  apps, or research. Give it the sources, constraints, and checks that define a
  useful result.
- **GPT-6.2 Sol, for everyday work.** Choose Sol to edit code, draft documents,
  or turn several sources into a plan.
- **GPT-6.1 Terra, for everyday writing and visual work.** Choose Terra for clear
  communication, interpreting images and screens, and completing tasks across
  supported apps. Try it for drafting proposals, reviewing visual materials,
  or filling out forms from source documents.
- **Luna, for clear, repeatable tasks.** Choose Luna for specific, high-volume
  tasks when you know what a good result looks like, such as extraction,
  classification, transformation, and structured summaries.

### Try an example

Use your own materials with these prompts, and tell ChatGPT what a useful
result should include.

| Model         | Task                                           | Example prompt                                                                                                                                                                        |
| ------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPT-6.3 Astra | Work through a complex decision.               | "Compare these three vendor proposals against our requirements. Recommend an option, cite the evidence, and explain which assumptions could change your recommendation."              |
| GPT-6.2 Sol   | Bring several sources into a working document. | "Use this project brief, meeting notes, and timeline to draft an implementation plan. Identify dependencies, flag conflicting details, and list the decisions we still need to make." |
| GPT-6.1 Terra | Make sense of visual information.              | "Review these dashboard screenshots and summarize the main changes. Refer to the chart labels and values, and flag anything you can't read confidently."                              |
| Luna          | Organize information into a consistent format. | "Turn these meeting notes into a table of action items, owners, and due dates. Mark any missing owner or date as unspecified."                                                        |

Review the result against your source materials, especially names, numbers,
and details taken from images. For tasks on websites or in desktop apps, check
the [browser use](https://learn.chatgpt.com/docs/browser) and [computer use](https://learn.chatgpt.com/docs/computer-use) setup
requirements first.

### Pick a reasoning effort

For example, you might use a lower effort to rewrite a short email and a higher
effort to compare several proposals with competing requirements.

For GPT-6.3 Astra, try **Light** (`low` in configuration) for a quick first pass.
To generate tokens faster at the same effort, switch from Standard to
[Fast mode](https://learn.chatgpt.com/docs/agent-configuration/speed#fast-mode).

For GPT-6.2 Sol, start with the effort your client selects and adjust it based
on the task. For Luna, start with **High**. For GPT-6
Astra, start with **Light** (`low` in configuration). Increase the effort for
tasks that need more planning, analysis, or checking.

- **Light** in the ChatGPT desktop app, ChatGPT on the web, and IDE extension, or **Low** in the
  CLI, suits quick, well-scoped tasks.
- **Medium** balances speed and depth for tasks that need more planning.
- **High** and **Extra High** suit difficult work with multiple steps, sources,
  or tradeoffs.



  [Learn more in our Model selection guide](https://learn.chatgpt.com/docs/model-selection#how-to-think-about-models-and-reasoning-effort)



### Know when to use Max or Ultra

**Max** gives the selected model more time to reason about a single task. Use it
for the hardest problems, when depth matters more than speed or usage. If you're using Codex and don't see Max in the desktop app, check your app settings.

**Ultra** uses [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents) to handle
separate parts of a complex task in parallel. Choose it when you can divide the
work into meaningful parts. Most tasks do not need Max or Ultra.

GPT-6 Luna supports reasoning efforts up to **Max**, but not **Ultra**.

In the CLI, use `/model`, choose a model, then select **More reasoning…**
to see its supported Max or Ultra options.

In Codex, if your model supports Ultra but it doesn't appear in the desktop app's model
slider, go to **Settings** > **Configuration**, then turn on
**Ultra in model picker slider**.

</ContentModeSwitch>

## GPT-5.6 Sol and Terra retirement

On December 2, 2026, Codex removed GPT-5.6 Sol and GPT-5.6 Terra from the
model picker for most users. Starting December 23, Codex will automatically
switch models the next time you send a message in an affected thread.

- GPT-5.6 Sol → **GPT-6.2 Sol**
- GPT-5.6 Terra → **GPT-6.1 Terra**

The [Model Release Notes](https://help.openai.com/en/articles/9624314-model-release-notes) list exceptions for Daybreak Blue and workspaces with UAE inference residency.

## GPT-5.5 retirement

On October 14, 2026, at noon PDT (19:00 UTC), GPT-5.5 retired from
Codex for users signed in with ChatGPT. The OpenAI API and Codex sessions
authenticated with an API key aren't affected.

For Codex with ChatGPT sign-in, choose an available replacement:

- On Plus, Pro, Business, Enterprise, and Edu plans, choose **GPT-6.2 Sol**
  (`gpt-6.2-sol`) when available.
- On Free and Go plans, choose **GPT-6 Luna** (`gpt-6-luna`) in the desktop app
  when available.

Replace `gpt-5.5` in workspace defaults, saved model settings, managed
configurations, custom agents, scheduled tasks, and scripts that select a model.

See [workspace model availability](https://learn.chatgpt.com/docs/enterprise/workspace-model-availability#prepare-for-the-gpt-55-retirement)
for administrator guidance.

<ContentModeSwitch group="codex-surface" ids="app,cli,ide">

## Other models

With API-key authentication, model availability follows your API organization
and project. GPT-5.5 remains available through the OpenAI API and in Codex
sessions authenticated with an API key. See the [API model catalog](https://developers.openai.com/api/docs/models).

For a custom model provider or gateway, use a compatible Responses API endpoint.
See [Custom model providers](https://learn.chatgpt.com/docs/config-file/config-advanced#custom-model-providers)
for configuration and [Gateway compatibility](https://learn.chatgpt.com/docs/enterprise/gateway-compatibility)
for streaming, tool, and conversation requirements. Current Codex releases don't
support `wire_api = "chat"` or a Chat Completions-only endpoint.

## Deprecated Codex models

GPT-5.3-Codex-Spark retired on September 14, 2026, and is no longer available
in the ChatGPT desktop app, Codex CLI, or IDE extension. Update saved
configurations, custom agents, and scripts that select `gpt-5.3-codex-spark`
to use an [available model](https://learn.chatgpt.com/docs/models#recommended-models). See the
[Spark retirement notice](https://learn.chatgpt.com/docs/changelog#codex-2026-09-14-codex-spark-deprecation).

GPT-5.5 retired from Codex with ChatGPT sign-in on October 14, 2026, at noon
PDT (19:00 UTC). Replace `gpt-5.5` with a model available to your account and
client. API-key sessions aren't affected. See
[GPT-5.5 retirement](https://learn.chatgpt.com/docs/models#gpt-55-retirement) for plan-specific
replacements and the migration checklist.

The `gpt-5.4` and `gpt-5.4-mini` models retired from Codex with ChatGPT sign-in
on August 31, 2026. Replace `gpt-5.4` with `gpt-6-sol` and
`gpt-5.4-mini` with `gpt-6-luna` when available to your plan and client.
In Enterprise and Edu, an administrator must enable Luna first. Update workspace
defaults, saved model settings, managed configurations, custom agents, and
scheduled tasks with an available replacement.

The `gpt-5.2` and `gpt-5.3-codex` models are already deprecated in Codex when
you sign in with ChatGPT. Update scripts, configuration files, and
`codex exec --model` commands that still reference those models.

The OpenAI API and Codex authenticated with your own API key aren't affected
by the GPT-5.4 retirement. For current API model availability, see the
[API models page](https://developers.openai.com/api/docs/models).

## Configure your default local model

The ChatGPT desktop app, Codex CLI, and IDE extension use the same `config.toml`
[configuration file](https://learn.chatgpt.com/docs/config-file/config-basic). To specify a model, add a
`model` entry to your configuration file. If you don't specify a model, the
ChatGPT desktop app, Codex CLI, or IDE extension uses a recommended model.
This example selects GPT-6.2 Sol in the app or CLI. If you share the file with
the IDE extension, choose a model available in every client you use.

```toml
model = "gpt-6.2-sol"
```


</ContentModeSwitch>