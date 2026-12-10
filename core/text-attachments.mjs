/** Text attachments travel in the accepted command, without a separate upload channel. */
export function normalizeTextAttachments(items = []) {
  if (!Array.isArray(items)) throw Error("文本附件格式无效");
  return items.map((item) => {
    if (!item || typeof item.text !== "string" || typeof item.name !== "string") throw Error("文本附件格式无效");
    return { id: String(item.id || ""), name: item.name, text: item.text, mimeType: "text/plain" };
  });
}
export function promptWithAttachments(prompt, attachments = []) {
  return [prompt, ...attachments.map((item) => `\n<text_attachment name=${JSON.stringify(item.name)}>\n${item.text}\n</text_attachment>`)].filter(Boolean).join("\n");
}
