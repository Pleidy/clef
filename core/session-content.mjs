/** Shared, filesystem-free content projection. Image reads still go through /api/image. */
import { normalize, resolve } from "node:path";

export const isImagePath = (value) => /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(String(value || ""));
export function localImagePaths(text = "") {
  const paths = [];
  const add = (value) => {
    let path = value.replace(/^file:\/\//, "");
    try { path = decodeURIComponent(path); } catch {}
    if (isImagePath(path) && !/^(?:https?:|data:)/i.test(path)) paths.push(path);
  };
  // Quoted/Markdown paths can contain spaces; unquoted paths end at prose punctuation.
  for (const match of text.matchAll(/!?(?:\[[^\]]*\])\((?:<([^>]+)>|([^\s)]+))\)|`([^`\n]+)`/g)) add(match[1] || match[2] || match[3]);
  for (const match of text.matchAll(/(?:^|[\s(（])((?:file:\/\/|\/|\.\.?\/)?[^\s`<>"'，。；：！？()（）]+\.(?:png|jpe?g|webp|gif|bmp|avif))(?=$|[\s,，。；：！？)）])/gim)) add(match[1]);
  return [...new Set(paths)];
}

export function contentImages(content = []) {
  return content.flatMap((block) => {
    if (block?.type === "resource" && block.resource?.uri?.startsWith("file://")) return isImagePath(block.resource.uri) ? [{ path: block.resource.uri.slice(7) }] : [];
    if (block?.type !== "image" && block?.type !== "image_url") return [];
    const source = block.source || block;
    const data = source.data, mime = source.media_type || source.mimeType || "image/png";
    if (data && /^image\/(?:png|jpeg|webp|gif|bmp|avif)$/.test(mime)) return [{ dataUrl: `data:${mime};base64,${data}` }];
    const path = block.path || source.path || block.image_url?.url || source.url;
    return path && (isImagePath(path) || /^data:image\//.test(path)) ? [path.startsWith("data:") ? { dataUrl: path } : { path }] : [];
  });
}

export function collectTurnImages(turn, cwd = "") {
  const images = [], seen = new Set();
  const add = (image) => {
    if (!image || !image.dataUrl && !isImagePath(image.path)) return;
    const key = image.dataUrl || (cwd ? resolve(cwd, image.path) : normalize(image.path));
    if (seen.has(key)) { const previous = images.find((item) => item._key === key); if (image.revisedPrompt && previous) previous.revisedPrompt = image.revisedPrompt; return; }
    seen.add(key); images.push({ ...image, _key: key });
  };
  for (const step of turn.steps || []) {
    if (step.imagePath) add({ path: step.imagePath, revisedPrompt: step.revisedPrompt });
    if (step.image) add({ ...step.image, revisedPrompt: step.revisedPrompt });
    for (const image of step.images || []) add(image);
  }
  for (const file of turn.changes?.files || []) if (!file.deleted && file.status !== "D") add({ path: file.path });
  for (const path of localImagePaths(turn.finalMessage || turn.latestMessage || "")) add({ path });
  return images.map(({ _key, ...image }) => cwd && image.path && !/^(?:https?:|data:)/i.test(image.path) ? { ...image, path: resolve(cwd, image.path) } : image);
}

export function finishThinking(turn, ts, all = false) {
  turn.thinkingBoundary = true;
  for (const step of turn.steps || []) if (step.kind === "reasoning" && step.status === "running" && (all || step.anonymous)) {
    step.status = "completed"; step.completedAtMs = Math.max(step.startedAtMs, ts);
    step.durationMs = step.completedAtMs - step.startedAtMs;
  }
}

export function projectThinking(turn, event, ts) {
  let step = event.id && turn.steps.find((item) => item.kind === "reasoning" && item.id === event.id);
  const last = turn.steps.at(-1);
  if (!step && last?.kind === "reasoning" && !turn.thinkingBoundary && (!event.id || last.anonymous)) {
    step = last;
    if (event.id) { step.id = event.id; step.anonymous = false; }
  }
  if (!step) {
    finishThinking(turn, ts);
    step = { id: event.id || `thinking-${turn.steps.length}`, anonymous: !event.id, kind: "reasoning", label: "思考分析", detail: "", status: "running", startedAtMs: event.startedAtMs ?? ts };
    step.viewId = step.id;
    turn.steps.push(step);
  }
  turn.thinkingBoundary = false;
  step.startedAtMs = Math.min(step.startedAtMs, event.startedAtMs ?? ts);
  if (event.delta !== undefined) {
    // Protocol sequence ids, when supplied, make replayed deltas idempotent.
    if (event.sequence === undefined || !(step.sequences || []).includes(event.sequence)) {
      if (event.sequence !== undefined) (step.sequences ||= []).push(event.sequence);
      if (step.snapshotAtMs === undefined || ts >= step.snapshotAtMs) step.detail = (step.detail + event.delta).slice(-24000);
    }
  } else if (event.text && (step.snapshotAtMs === undefined || ts >= step.snapshotAtMs)) {
    step.detail = String(event.text).slice(-24000); step.snapshotAtMs = ts;
  }
  if (event.status === "completed") {
    step.status = "completed"; step.completedAtMs = Math.min(step.completedAtMs ?? ts, ts);
    step.durationMs = event.durationMs ?? Math.max(0, step.completedAtMs - step.startedAtMs);
  } else if (!step.completedAtMs) step.status = "running";
  if (step.completedAtMs && event.durationMs === undefined) step.durationMs = Math.max(0, step.completedAtMs - step.startedAtMs);
  return step;
}
