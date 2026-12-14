# 0269 · Generative interfaces in conversations

Status: accepted, December 2026.

## Contract

The text and layout come from the validated `show_block` spec (ADR 0113). TALOS owns the components, typography and approval paths. Agents can compose the existing simulators, charts, editable drafts and storyboard parts alongside the new `diagram` part.

The diagram has up to 12 nodes and 24 edges. Each node saves its position independently in the shared block state. The web loads Konva when the person opens the diagram and offers movement controls beside the canvas. Both apps show the nodes and connections as text.

The run pane shows tool status, elapsed time, summaries and live work handed from one agent to another. Motion runs when a result is opened and follows the person's reduced-motion setting. The pane uses the same streaming events as the conversation.

The WhatsApp draft's button returns the person's edits to the agent for review. A proposed outgoing WhatsApp message goes through the existing suggestion and approval workflow.

## Dashboards and storyboard previews

Pinning takes a chart's artifact ID, version, part path and shared-state revision. The engine reads the authorized source and computes its data before it writes the widget. The existing dashboard edit rules and optional refresh schedule apply.

When the person requests a preview, the engine reads the stored storyboard within its conversation, validates the part and checks upload permissions. FFmpeg composes a portrait MP4 or GIF from up to 12 scenes and 60 seconds. Text is read as a literal caption, and the output is saved in the source conversation and thread. Renders have a time limit and a size limit. Both apps open the saved preview in the existing file viewer.

The UI uses disclosure and tool-result patterns documented by affectUI. FFmpeg is the media runtime for this release. Remotion Skills can guide authoring a dedicated template library when the product needs custom motion graphics.
