> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md
> - Step-by-step agent setup instructions: https://aistudio.google.com/docs/agent-setup-prompt.md

# Gemini deprecations

This page lists the known deprecation schedules for [stable
(GA)](/docs/models#stable) and [preview](/docs/models#preview) models and for
managed agents in the Gemini API. A "**deprecation**" is the announcement that
we no longer provide support for a model, and that it will be "**shut down**" in
the near future. Once a model is "**shutdown**", it is completely turned off, and
the endpoint is no longer available.

Deprecation announcements are made on the [Release notes](/docs/changelog) page,
and the announced earliest shutdown dates are tracked on this page. To pick an upgrade target for your workload, see [Choosing a model](/docs/choosing-a-model#upgrade-paths).
Already-shutdown models and agents are listed under the **Deprecated models**
and **Deprecated agents** sections.

> Note: The **shutdown dates listed in the table indicate the *earliest possible
> dates* on which a model might be retired**. We will communicate the exact
> shutdown date to users with advance notice to ensure a smooth transition to a
> replacement model.

## Gemini 4 models {#gemini-4-models}

> **Caution:**
> 
> `gemini-4-argon` is deprecated. Effective December 15, 2026, it will no longer
> be available to select in Google AI Studio. API requests to `gemini-4-argon`
> will automatically route to [`gemini-4-carbon`](/docs/models/gemini-4-carbon) at
> [Gemini 4 Carbon rates](/docs/pricing#gemini-4-carbon). Update your model string
> to `gemini-4-carbon`, or use [`gemini-4-neon`](/docs/models/gemini-4-neon) for
> faster responses. Review the
> [Gemini 4 Carbon migration guide](/docs/whats-new-gemini-4-carbon#migrate-from-gemini-4-argon)
> or the
> [Gemini 4 Neon migration guide](/docs/whats-new-gemini-4-neon#migrate-from-gemini-4)
> before December 15, 2026.

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-4-live`

</th>
<th>

December 2, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-4-live-translate`

</td>
<td>

December 2, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-4-neon`

</td>
<td>

November 18, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-4-hydrogen`

</td>
<td>

November 12, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-4-carbon`

</td>
<td>

November 10, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-4-argon`

</td>
<td>

October 13, 2026

</td>
<td>

December 15, 2026

</td>
<td>

`gemini-4-carbon` (`gemini-4-argon` is deprecated. Effective December 15, 2026, API requests will automatically route to `gemini-4-carbon`. Consider `gemini-4-neon` for faster responses.)

</td>
</tr>
</tbody>
</table>

## Gemini 3 models {#gemini-3-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-3.8-flash-tts`

</th>
<th>

September 22, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-3.8-flash-lite-tts`

</td>
<td>

September 22, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.8-live`

</td>
<td>

September 15, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-4-live`

</td>
</tr>
<tr>
<td>

`gemini-3.8-live-extended-thinking`

</td>
<td>

September 15, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-4-live`

</td>
</tr>
<tr>
<td>

`gemini-3.8-flash`

</td>
<td>

September 2, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.7-flash`

</td>
<td>

August 13, 2026

</td>
<td>

N/A

</td>
<td>

`gemini-3.8-flash` (`gemini-3.7-flash` is no longer available in Google AI Studio; the endpoint is not shutting down and automatically routes API requests to `gemini-3.8-flash`)

</td>
</tr>
<tr>
<td>

`gemini-3.6-flash`

</td>
<td>

July 21, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.5-flash-lite`

</td>
<td>

July 21, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.5-flash`

</td>
<td>

May 19, 2026

</td>
<td>

N/A

</td>
<td>

`gemini-3.6-flash` (`gemini-3.5-flash` is no longer available in Google AI Studio; the endpoint is not shutting down and automatically routes API requests to `gemini-3.6-flash`)

</td>
</tr>
<tr>
<td>

`gemini-3.1-flash-lite`

</td>
<td>

May 7, 2026

</td>
<td>

May 7, 2027

</td>
<td>

`gemini-3.5-flash-lite`

</td>
</tr>
</tbody>
</table>

### Preview models {#gemini-3-preview-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-3.1-flash-tts-preview`

</th>
<th>

February 26, 2026

</th>
<th>

December 18, 2026

</th>
<th>

`gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`

</th>
</tr>
<tr>
<td>

`gemini-3.1-pro-preview`

</td>
<td>

February 19, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3-flash-preview`

</td>
<td>

December 17, 2025

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-3.6-flash`

</td>
</tr>
</tbody>
</table>

### Deprecated models {#gemini-3-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-3-pro-preview`

</th>
<th>

November 18, 2025

</th>
<th>

March 9, 2026

</th>
<th>

`gemini-3.1-pro-preview`

</th>
</tr>
<tr>
<td>

`gemini-3.1-flash-lite-preview`

</td>
<td>

March 3, 2026

</td>
<td>

May 25, 2026

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
</tbody>
</table>

## Gemini 2.5 Pro models {#gemini-2.5-pro-models}

> **Caution:**
> 
> `gemini-2.5-pro` is deprecated and is no longer available to select in Google AI
> Studio. API requests to `gemini-2.5-pro` automatically route to the replacement
> model, [`gemini-3.8-flash`](/docs/models/gemini-3.8-flash), at
> [Gemini 3.8 Flash rates](/docs/pricing#gemini-3.8-flash). Update your model
> string to `gemini-3.8-flash` and review the breaking API changes in the
> [Gemini 3.8 Flash migration guide](/docs/whats-new-gemini-3.8#migrate-to-gemini-3-8-flash).

### Deprecated models {#gemini-2.5-pro-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-2.5-pro`

</th>
<th>

June 17, 2025

</th>
<th>

December 1, 2026

</th>
<th>

`gemini-3.8-flash` (`gemini-2.5-pro` is deprecated and is no longer available in Google AI Studio. Effective December 1, 2026, the endpoint automatically routes API requests to `gemini-3.8-flash`.)

</th>
</tr>
<tr>
<td>

`gemini-2.5-computer-use-preview-10-2025`

</td>
<td>

October 7, 2025

</td>
<td>

July 28, 2026

</td>
<td>

`gemini-3.8-flash`

</td>
</tr>
<tr>
<td>

`gemini-2.5-pro-preview-03-25`

</td>
<td>

March 3, 2025

</td>
<td>

December 2, 2025

</td>
<td>

`gemini-3.8-flash`

</td>
</tr>
<tr>
<td>

`gemini-2.5-pro-preview-05-06`

</td>
<td>

May 6, 2025

</td>
<td>

December 2, 2025

</td>
<td>

`gemini-3.8-flash`

</td>
</tr>
<tr>
<td>

`gemini-2.5-pro-preview-06-05`

</td>
<td>

June 5, 2025

</td>
<td>

December 2, 2025

</td>
<td>

`gemini-3.8-flash`

</td>
</tr>
</tbody>
</table>

## Gemini 2.5 Flash models {#gemini-2.5-flash-models}

> **Caution:**
> 
> `gemini-2.5-flash` is deprecated and is no longer available to select in Google
> AI Studio. API requests to `gemini-2.5-flash` automatically route to the
> replacement model, [`gemini-3.5-flash-lite`](/docs/models/gemini-3.5-flash-lite),
> at [Gemini 3.5 Flash-Lite rates](/docs/pricing#gemini-3.5-flash-lite). Update
> your model string to `gemini-3.5-flash-lite` and review the breaking API changes
> in the
> [Gemini 3.5 Flash-Lite migration guide](/docs/whats-new-gemini-3.6#migrate-to-gemini-3-5-flash-lite).
> Access to `gemini-2.5-flash-lite` requires prior Gemini 2.5 model usage.
> `gemini-2.5-flash-lite` is not deprecated and remains available through the API
> until further notice.

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-2.5-flash-lite`

</th>
<th>

July 22, 2025

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
</tbody>
</table>

### Deprecated models {#gemini-2.5-flash-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-2.5-flash`

</th>
<th>

June 17, 2025

</th>
<th>

December 1, 2026

</th>
<th>

`gemini-3.5-flash-lite` (`gemini-2.5-flash` is deprecated and is no longer available in Google AI Studio. Effective December 1, 2026, the endpoint automatically routes API requests to `gemini-3.5-flash-lite`.)

</th>
</tr>
<tr>
<td>

`gemini-2.5-flash-lite-preview-09-2025`

</td>
<td>

September 25, 2025

</td>
<td>

March 31, 2026

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
<tr>
<td>

`gemini-2.5-flash-preview-05-20`

</td>
<td>

May 20, 2025

</td>
<td>

November 18, 2025

</td>
<td>

`gemini-3.6-flash`

</td>
</tr>
<tr>
<td>

`gemini-2.5-flash-preview-09-2025`

</td>
<td>

September 25, 2025

</td>
<td>

February 17, 2026

</td>
<td>

`gemini-3.5-flash-lite`

</td>
</tr>
</tbody>
</table>

## Gemini 2.0 models {#gemini-2.0-models}

### Deprecated models {#gemini-2.0-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-2.0-flash`

</th>
<th>

February 5, 2025

</th>
<th>

June 1, 2026

</th>
<th>

`gemini-3.6-flash`

</th>
</tr>
<tr>
<td>

`gemini-2.0-flash-001`

</td>
<td>

February 5, 2025

</td>
<td>

June 1, 2026

</td>
<td>

`gemini-3.6-flash`

</td>
</tr>
<tr>
<td>

`gemini-2.0-flash-lite`

</td>
<td>

February 25, 2025

</td>
<td>

June 1, 2026

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
<tr>
<td>

`gemini-2.0-flash-lite-001`

</td>
<td>

February 25, 2025

</td>
<td>

June 1, 2026

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
<tr>
<td>

`gemini-2.0-flash-lite-preview`

</td>
<td>

February 5, 2025

</td>
<td>

December 9, 2025

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
<tr>
<td>

`gemini-2.0-flash-lite-preview-02-05`

</td>
<td>

February 5, 2025

</td>
<td>

December 9, 2025

</td>
<td>

`gemini-3.1-flash-lite`

</td>
</tr>
</tbody>
</table>

## Live API models {#live-api-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-transcribe-live-1`

</th>
<th>

December 10, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-4-live`

</td>
<td>

December 2, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-4-live-translate`

</td>
<td>

December 2, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.8-live`

</td>
<td>

September 15, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-4-live`

</td>
</tr>
<tr>
<td>

`gemini-3.8-live-extended-thinking`

</td>
<td>

September 15, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-4-live`

</td>
</tr>
<tr>
<td>

`gemini-3.5-transcribe-live`

</td>
<td>

August 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-transcribe-live-1`

</td>
</tr>
</tbody>
</table>

### Preview models {#live-api-preview-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-3.5-live-translate-preview`

</th>
<th>

June 2026

</th>
<th>

No shutdown date announced

</th>
<th>

`gemini-4-live-translate`

</th>
</tr>
<tr>
<td>

`gemini-3.1-flash-live-preview`

</td>
<td>

March 11, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-4-live`

</td>
</tr>
<tr>
<td>

`gemini-2.5-flash-native-audio-preview-12-2025`

</td>
<td>

December 12, 2025

</td>
<td>

March 31, 2027

</td>
<td>

`gemini-4-live`

</td>
</tr>
</tbody>
</table>

### Deprecated models {#live-api-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-live-2.5-flash-preview`

</th>
<th>

June 17, 2025

</th>
<th>

December 9, 2025

</th>
<th>

`gemini-4-live`

</th>
</tr>
<tr>
<td>

`gemini-2.0-flash-live-001`

</td>
<td>

April 9, 2025

</td>
<td>

December 9, 2025

</td>
<td>

`gemini-4-live`

</td>
</tr>
</tbody>
</table>

## Audio models {#audio-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-transcribe-1`

</th>
<th>

December 10, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-3.5-transcribe`

</td>
<td>

August 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-transcribe-1`

</td>
</tr>
</tbody>
</table>

### Preview models {#audio-preview-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-2.5-flash-preview-tts`

</th>
<th>

May 20, 2025

</th>
<th>

December 18, 2026

</th>
<th>

`gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`

</th>
</tr>
<tr>
<td>

`gemini-2.5-pro-preview-tts`

</td>
<td>

May 20, 2025

</td>
<td>

December 18, 2026

</td>
<td>

`gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`

</td>
</tr>
</tbody>
</table>

## Embedding models {#embedding-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-embedding-2`

</th>
<th>

April 22, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-embedding-001`

</td>
<td>

July 14, 2025

</td>
<td>

May 14, 2028

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
</tbody>
</table>

### Deprecated models {#embedding-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-embedding-2-preview`

</th>
<th>

March 10, 2026

</th>
<th>

November 6, 2026

</th>
<th>

`gemini-embedding-2` (effective November 6, 2026, API requests to `gemini-embedding-2-preview` route to `gemini-embedding-2`)

</th>
</tr>
<tr>
<td>

`text-embedding-004`

</td>
<td>

April 9, 2024

</td>
<td>

January 14, 2026

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
<tr>
<td>

`embedding-001`

</td>
<td>

April 9, 2024

</td>
<td>

October 30, 2025

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
<tr>
<td>

`embedding-gecko-001`

</td>
<td></td>
<td>

October 30, 2025

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
<tr>
<td>

`gemini-embedding-exp`

</td>
<td></td>
<td>

October 30, 2025

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
<tr>
<td>

`gemini-embedding-exp-03-07`

</td>
<td></td>
<td>

October 30, 2025

</td>
<td>

`gemini-embedding-2`

</td>
</tr>
</tbody>
</table>

## Nano Banana models {#nano-banana-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-nano-banana-3`

</th>
<th>

December 8, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-nano-banana-2.1`

</td>
<td>

October 6, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.1-flash-lite-image`

</td>
<td>

June 30, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-3.1-flash-image`

</td>
<td>

May 28, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`gemini-3-pro-image`

</td>
<td>

May 28, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`gemini-2.5-flash-image`

</td>
<td>

October 2, 2025

</td>
<td>

March 15, 2027

</td>
<td>

`gemini-3.1-flash-lite-image`

</td>
</tr>
</tbody>
</table>

### Deprecated models {#nano-banana-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-3.1-flash-image-preview`

</th>
<th>

February 26, 2026

</th>
<th>

June 25, 2026

</th>
<th>

`gemini-nano-banana-3`

</th>
</tr>
<tr>
<td>

`gemini-3-pro-image-preview`

</td>
<td>

November 20, 2025

</td>
<td>

June 25, 2026

</td>
<td>

`gemini-3-pro-image`

</td>
</tr>
<tr>
<td>

`gemini-2.5-flash-image-preview`

</td>
<td>

May 7, 2025

</td>
<td>

January 15, 2026

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`gemini-2.0-flash-preview-image-generation`

</td>
<td>

May 7, 2025

</td>
<td>

November 14, 2025

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
</tbody>
</table>

## Imagen models {#imagen-models}

### Deprecated models {#imagen-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`imagen-4.0-generate-001`

</th>
<th>

June 24, 2025

</th>
<th>

August 17, 2026

</th>
<th>

`gemini-nano-banana-3`

</th>
</tr>
<tr>
<td>

`imagen-4.0-ultra-generate-001`

</td>
<td>

June 24, 2025

</td>
<td>

August 17, 2026

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`imagen-4.0-fast-generate-001`

</td>
<td>

June 24, 2025

</td>
<td>

August 17, 2026

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`imagen-4.0-generate-preview-06-06`

</td>
<td>

June 24, 2025

</td>
<td>

February 17, 2026

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`imagen-4.0-ultra-generate-preview-06-06`

</td>
<td>

June 24, 2025

</td>
<td>

February 17, 2026

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
<tr>
<td>

`imagen-3.0-generate-002`

</td>
<td>

February 6, 2025

</td>
<td>

November 10, 2025

</td>
<td>

`gemini-nano-banana-3`

</td>
</tr>
</tbody>
</table>

## Veo models {#veo-models}

### Deprecated models {#veo-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`veo-3.1-lite-generate-preview`

</th>
<th>

March 31, 2026

</th>
<th>

October 22, 2026

</th>
<th>

`gemini-omni-1.2-flash`

</th>
</tr>
<tr>
<td>

`veo-3.1-generate-preview`

</td>
<td>

October 15, 2025

</td>
<td>

October 22, 2026

</td>
<td>

`gemini-omni-1.2-flash`

</td>
</tr>
<tr>
<td>

`veo-3.1-fast-generate-preview`

</td>
<td>

October 15, 2025

</td>
<td>

October 22, 2026

</td>
<td>

`gemini-omni-1.2-flash`

</td>
</tr>
<tr>
<td>

`veo-3.0-generate-001`

</td>
<td>

September 9, 2025

</td>
<td>

June 30, 2026

</td>
<td>

`gemini-omni-1.2-flash` or the GA models on the [Gemini Enterprise Agent
Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate)

</td>
</tr>
<tr>
<td>

`veo-3.0-fast-generate-001`

</td>
<td>

September 9, 2025

</td>
<td>

June 30, 2026

</td>
<td>

`gemini-omni-1.2-flash` or the GA models on the [Gemini Enterprise
Agent
Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate)

</td>
</tr>
<tr>
<td>

`veo-2.0-generate-001`

</td>
<td>

April 9, 2025

</td>
<td>

June 30, 2026

</td>
<td>

`gemini-omni-1.2-flash` or the GA models on the [Gemini Enterprise Agent
Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate)

</td>
</tr>
<tr>
<td>

`veo-3.0-generate-preview`

</td>
<td>

July 31, 2025

</td>
<td>

November 12, 2025

</td>
<td>

`gemini-omni-1.2-flash`

</td>
</tr>
<tr>
<td>

`veo-3.0-fast-generate-preview`

</td>
<td>

July 31, 2025

</td>
<td>

November 12, 2025

</td>
<td>

`gemini-omni-1.2-flash`

</td>
</tr>
</tbody>
</table>

## Gemini Omni Flash models {#gemini-omni-flash-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-omni-1.2-flash`

</th>
<th>

November 5, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
</tbody>
</table>

### Deprecated models {#gemini-omni-flash-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-omni-1.1-flash`

</th>
<th>

August 27, 2026

</th>
<th>

December 10, 2026

</th>
<th>

`gemini-omni-1.2-flash` (`gemini-omni-1.1-flash` is no longer available in
Google AI Studio. Effective December 10, 2026, API requests to
`gemini-omni-1.1-flash` route to `gemini-omni-1.2-flash`.)

</th>
</tr>
<tr>
<td>

`gemini-omni-flash-preview`

</td>
<td>

June 30, 2026

</td>
<td>

October 22, 2026

</td>
<td>

`gemini-omni-1.2-flash`

</td>
</tr>
</tbody>
</table>

## Genie models {#genie-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

[`genie-4`](/docs/models/genie-4)

</th>
<th>

November 19, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
</tbody>
</table>

## Lyria models {#lyria-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

[`lyria-4`](/docs/models/lyria-4)

</th>
<th>

December 15, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`lyria-3.5`

</td>
<td>

September 3, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
</tbody>
</table>

### Preview models {#lyria-preview-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`lyria-3-clip-preview`

</th>
<th>

March 25, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`lyria-3-pro-preview`

</td>
<td>

March 25, 2026

</td>
<td>

No shutdown date announced

</td>
<td>

`lyria-3.5`

</td>
</tr>
</tbody>
</table>

### Deprecated models {#lyria-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`lyria-realtime-exp`

</th>
<th>

May 20, 2025

</th>
<th>

December 15, 2026

</th>
<th>

None (`lyria-realtime-exp` and the [Live Music API](/api-reference/live-music) `BidiGenerateMusic` endpoint were shut down on December 15, 2026, with no automatic rerouting. For non-real-time music generation, see [`lyria-4`](/docs/models/lyria-4), [`lyria-3.5`](/docs/models/lyria-3.5), and [`lyria-3-clip-preview`](/docs/models/lyria-3-clip-preview).)

</th>
</tr>
</tbody>
</table>

## Robotics models {#robotics-models}

### Preview models {#robotics-preview-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-robotics-er-2-preview`

</th>
<th>

July 30, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`gemini-robotics-er-2-streaming-preview`

</td>
<td>

July 30, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
</tbody>
</table>

### Deprecated models {#robotics-deprecated-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`gemini-robotics-er-1.6-preview`

</th>
<th>

April 14, 2026

</th>
<th>

August 31, 2026

</th>
<th>

`gemini-robotics-er-2-preview`

</th>
</tr>
<tr>
<td>

`gemini-robotics-er-1.5-preview`

</td>
<td>

September 25, 2025

</td>
<td>

April 30, 2026

</td>
<td>

`gemini-robotics-er-2-preview`

</td>
</tr>
</tbody>
</table>

## Gemini Decision models {#gemini-decision-models}

<table>
<thead>
<tr>
<th>

Model

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

[`gemini-decision-2`](/docs/models/gemini-decision-2)

</th>
<th>

December 15, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

[`gemini-decision-1`](/docs/models/gemini-decision-1)

</td>
<td>

November 11, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
</tbody>
</table>

## Managed agents {#managed-agents}

### Preview agents {#managed-agents-preview-agents}

<table>
<thead>
<tr>
<th>

Agent

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`antigravity-preview-09-2026`

</th>
<th>

September 17, 2026

</th>
<th>

No shutdown date announced

</th>
<th></th>
</tr>
<tr>
<td>

`deep-research-preview-04-2026`

</td>
<td>

April 21, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
<tr>
<td>

`deep-research-max-preview-04-2026`

</td>
<td>

April 21, 2026

</td>
<td>

No shutdown date announced

</td>
<td></td>
</tr>
</tbody>
</table>

### Deprecated agents {#managed-agents-deprecated-agents}

<table>
<thead>
<tr>
<th>

Agent

</th>
<th>

Release date

</th>
<th>

Shutdown date

</th>
<th>

Recommended replacement

</th>
</tr>
</thead>
<tbody>
<tr>
<th>

`deep-research-pro-preview-12-2025`

</th>
<th>

December 11, 2025

</th>
<th>

October 23, 2026

</th>
<th>

`deep-research-preview-04-2026`

</th>
</tr>
<tr>
<td>

`antigravity-preview-05-2026`

</td>
<td>

May 19, 2026

</td>
<td>

October 5, 2026

</td>
<td>

`antigravity-preview-09-2026`

</td>
</tr>
</tbody>
</table>

