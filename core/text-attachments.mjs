import { readFile } from "node:fs/promises";

/** Text attachments travel in the accepted command, without a separate upload channel. */
export function normalizeTextAttachments(items = []) {
  if (!Array.isArray(items)) throw Error("文本附件格式无效");
  return items.map((item) => {
    if (!item || typeof item.text !== "string" || typeof item.name !== "string") throw Error("文本附件格式无效");
    return { id: String(item.id || ""), name: item.name, text: item.text, mimeType: "text/plain" };
  });
}

export function promptWithAttachments(prompt, attachments = [], { imagePrompts = false, embeddedContext = false } = {}) {
  const text = embeddedContext ? [] : attachments.filter((item) => typeof item.text === "string")
    .map((item) => `\n<text_attachment name=${JSON.stringify(item.name)}>\n${item.text}\n</text_attachment>`);
  const paths = attachments.filter((item) => item.path && !(imagePrompts && item.kind === "image"))
    .map((item) => `附件：${item.path}`);
  return [prompt, ...text, ...paths].filter(Boolean).join("\n");
}

export function nativeAttachmentPrompt(job, capabilities, nativeCommand) {
  const prompt = nativeCommand ?? job.attachmentPrompt;
  return prompt === undefined
    ? job.effectivePrompt || job.prompt || ""
    : promptWithAttachments(prompt, job.attachments, capabilities);
}

export const imageAttachments = (items = []) => items.filter((item) => item.kind === "image");

export async function base64ImageBlocks(items, format) {
  return Promise.all(imageAttachments(items).map(async (item) => {
    const data = await readFile(item.path, "base64"), mimeType = item.mimeType;
    if (format === "anthropic") return { type: "image", source: { type: "base64", media_type: mimeType, data } };
    if (format === "openai-chat") return { type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } };
    if (format === "openai-responses") return { type: "input_image", image_url: `data:${mimeType};base64,${data}`, detail: "auto" };
    return { type: "image", mimeType, data };
  }));
}
