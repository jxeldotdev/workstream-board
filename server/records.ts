// Reads the parts of one transcript record: who wrote it, what a tool call was for, and its pictures.
import { createHash } from "node:crypto";
import { brief } from "./mask.ts";

export type Rec = Record<string, any>;

// A message to a running subagent is stored as harness text that opens with this line.
const FROM_LEAD = /^\s*(?:<system-reminder\b[^>]*>\s*)?The coordinator sent a message[^\n]*\n/;
// The note that a background task has ended.
export const NOTICE = /^\s*<task-notification>/;

export function blocks(content: unknown): Rec[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter((b) => b && typeof b === "object") : [];
}

export const imageId = (agentId: string, data: string) => createHash("sha256").update(`${agentId}\n`).update(data).digest("hex").slice(0, 20);

// The text that a person or a lead wrote in this record. Text from Claude Code itself gives "", except a task notice.
export function promptIn(r: Rec): string {
  if (r.type === "attachment") {
    const a = r.attachment;
    if (a?.type !== "queued_command" || (a.isMeta && a.origin?.kind !== "coordinator")) return "";
    return blocks(a.prompt).map((b) => b.text ?? "").join("\n");
  }
  if (r.isCompactSummary || r.isVisibleInTranscriptOnly) return "";
  const text = blocks(r.message?.content).filter((p) => p.type === "text").map((p) => p.text).join("\n");
  return r.isMeta ? (FROM_LEAD.test(text) ? text.replace(FROM_LEAD, "") : "") : text;
}

// The words of a prompt, without the wrappers that Claude Code adds.
export function promptText(text: string): string {
  if (NOTICE.test(text)) return "";
  const command = text.match(/<command-name>([^<]*)<\/command-name>/)?.[1];
  if (command) return `${command.trim()} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? ""}`.trim();
  return text
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>/g, "")
    .replace(/<local-command-[\s\S]*$/, "")
    .trim();
}

export function toolLabel(name: string): string {
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  return brief(mcp ? `${mcp[1]}: ${mcp[2]}`.replaceAll("_", " ") : name, 60);
}

export function toolTitle(name: string, input: Rec): string {
  return typeof input.description === "string" && input.description ? input.description : `${toolLabel(name)} ${toolDetail(name, input)}`.trim();
}

const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

// A short description of a tool call. The command itself and all output stay out.
export function toolDetail(name: string, input: Rec): string {
  if (typeof input.description === "string") return brief(input.description, 120);
  const path = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof path === "string") return brief(fileName(path), 80);
  if (name === "Skill") return brief(input.skill, 80);
  if (typeof input.url === "string") return URL.canParse(input.url) ? new URL(input.url).hostname : "";
  if (typeof input.command === "string") {
    const words = input.command.replace(/^\s*(?:(?:cd\s+\S+|\w+=\S*)\s*(?:&&|;|\n)?\s*)*/, "").match(/^[\w./-]+/);
    return words ? brief(fileName(words[0]), 40) : "";
  }
  return "";
}
