import { z } from "zod";
import { CHAT_EFFORTS } from "@/constants/chat";
export const PermissionSchema = z.enum(["read", "write", "full"]);
export const EffortSchema = z.enum(CHAT_EFFORTS);
export const FileToolsSchema = z.enum(["none", "read", "write"]);
export const FileChangeSchema = z.object({ path: z.string(), status: z.enum(["added", "modified", "deleted"]).optional(), added: z.number(), removed: z.number() });
export const TaskRowSchema = z.object({
  title: z.string(), state: z.string(), attempt: z.number().default(0), check: z.string().nullish(),
  actor: z.string().nullish(), model: z.string().nullish(), kind: z.string().nullish(),
  checker: z.string().nullish(), checker_model: z.string().nullish(), checker_kind: z.string().nullish(),
  reason: z.string().nullish(),
});
export const UndoSchema = z.object({ before: z.string(), after: z.string() });
export const ChecksSchema = z.object({ ok: z.boolean(), unverified: z.boolean().default(false), checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().default("") })) });
export const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]), content: z.string(),
  reasoning: z.string().default(""), logs: z.array(z.string()).default([]), diff: z.string().default(""), files: z.array(FileChangeSchema).default([]),
  log_offsets: z.array(z.number().int().nonnegative()).optional(),
  error: z.string().nullish(), debate_id: z.string().nullish(), plan_id: z.string().nullish(), provider: z.string().default(""),
  model: z.string().default(""),
  tasks: z.array(TaskRowSchema).optional(),
  undo: UndoSchema.nullish(), checks: ChecksSchema.nullish(),
  attachments: z.array(z.object({ id: z.string(), mime: z.string(), name: z.string().default(""), path: z.string().default("") })).default([]),
});
export const ChatSummarySchema = z.object({ id: z.string().uuid(), title: z.string(), updated_at: z.number(), dev_chat: z.boolean().default(false), folder: z.string().default("") });
export const ChatRecordSchema = ChatSummarySchema.extend({
  provider_id: z.string(), model: z.string(), folder: z.string(),
  permission: PermissionSchema.default("write"), effort: EffortSchema.default("default"),
  /** Set when the chat ran at the MutiS source: the effort the user picked there. Absent = a single model. */
  mutis_level: EffortSchema.nullish().catch(null),
  file_tools: FileToolsSchema.default("none"), messages: z.array(ChatMessageSchema),
});
export const ChatRequestSchema = z.object({
  chat_id: z.string().uuid(), provider_id: z.string().min(1), model: z.string(), folder: z.string(),
  permission: PermissionSchema, effort: EffortSchema, file_tools: FileToolsSchema,
  dev_chat: z.boolean(), messages: z.array(ChatMessageSchema),
  earlier_image_ids: z.array(z.string().uuid()).optional(),
  cad_turns: z.array(z.string().uuid()).optional(),
  cad_mode: z.enum(["auto","manual","off"]).optional(),
  cad_space: z.enum(["auto", "manual"]).optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ChatAttachmentInput = Pick<ChatMessage["attachments"][number], "id" | "mime"> & { name?: string };
export type ChatRecord = z.infer<typeof ChatRecordSchema>;
export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type ChatSummary = z.infer<typeof ChatSummarySchema>;
export type TaskRow = z.infer<typeof TaskRowSchema>;
/** Live checker card of one Tester check: start, progress, error or done (done removes the card). */
export const CheckerActivitySchema = z.object({
  id: z.string(), phase: z.enum(["start", "progress", "error", "done"]),
  title: z.string().default(""), attempt: z.number().default(0),
  model: z.string().default(""), provider_name: z.string().default("Người kiểm tra"), text: z.string().default(""),
});
export type CheckerActivity = z.infer<typeof CheckerActivitySchema>;
export const StreamDataSchema = z.object({
  same_message: z.boolean().optional(),
  undo: UndoSchema.optional(), ok: z.boolean().optional(), unverified: z.boolean().optional(), checks: ChecksSchema.shape.checks.optional(),
  tasks: z.array(TaskRowSchema).optional(),
  checker_activity: CheckerActivitySchema.optional(),
  text: z.string().optional(), message: z.string().optional(), provider_name: z.string().optional(), provider_kind: z.string().optional(), model: z.string().optional(),
  effort: z.string().optional(), role: z.string().nullish(), elapsed_s: z.number().optional(),
  idle_s: z.number().optional(), last_activity: z.string().optional(), scope: z.string().optional(),
  action: z.string().optional(), status: z.string().optional(), files: z.array(FileChangeSchema).optional(),
  /** `permission_denied`: the one level up that would let the blocked step run. */
  need: z.enum(["write", "full"]).optional(),
  /** `permission_request`: the run waits for the user to allow or refuse `command`. */
  id: z.string().optional(), command: z.string().optional(),
});
export type StreamData = z.infer<typeof StreamDataSchema>;
