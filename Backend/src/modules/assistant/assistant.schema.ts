import { z } from "zod";

export const ASSISTANT_MAX_QUESTION_CHARS = 4000;

export const sendMessageSchema = z
  .object({
    // Absent starts a new conversation.
    conversationId: z.string().uuid().optional(),
    content: z
      .string()
      .trim()
      .max(ASSISTANT_MAX_QUESTION_CHARS, `Keep a question under ${ASSISTANT_MAX_QUESTION_CHARS.toLocaleString("en")} characters`)
      .optional(),
    // Files uploaded first (POST /assistant/attachments), sent with the question.
    attachmentIds: z.array(z.string().uuid()).max(4, "Attach up to 4 files to one question").optional(),
  })
  .refine((v) => Boolean(v.content) || Boolean(v.attachmentIds?.length), {
    message: "Type a question first",
    path: ["content"],
  });
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** The longest email Alet checks or Sketch rewrites, counted in the editor's HTML (about 2,000 words). */
export const MAX_DRAFT_CHARS = 12_000;

const hasText = (html: string) => html.replace(/<[^<>]*>/g, "").replace(/&nbsp;/g, " ").trim().length > 0;
/** The shared inbox the email goes out as; absent for one's own mailbox. */
const mailboxId = z.string().uuid().optional();
/** The version on screen when Regenerate asks for a different one. It can be longer than the draft it came from. */
const previousHtml = z.string().trim().min(1).max(MAX_DRAFT_CHARS * 2);

/** The Alet button in the composer: correct the email the member has written. */
export const checkDraftSchema = z.object({
  // As the composer's editor holds it; without the signature and any quoted
  // mail, which the composer leaves out.
  draft: z
    .string()
    .trim()
    .max(MAX_DRAFT_CHARS, `Alet can check up to about ${MAX_DRAFT_CHARS.toLocaleString("en")} characters at a time`)
    .refine(hasText, "Write your message first"),
  previous: previousHtml.optional(),
  mailboxId,
});
export type CheckDraftInput = z.infer<typeof checkDraftSchema>;

/** Sketch: write an email from a description of it. */
export const sketchSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(3, "Describe the email you want")
    .max(2_000, "Describe the email in up to 2,000 characters"),
  previous: z.object({ subject: z.string().trim().min(1).max(200), html: previousHtml }).optional(),
  mailboxId,
});
export type SketchInput = z.infer<typeof sketchSchema>;

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1, "Give it a name").max(120),
});

export const attachEmailSchema = z.object({
  messageId: z.string().uuid(),
  // A shared inbox the message was read in; absent for one's own mailbox.
  mailboxId: z.string().uuid().optional(),
});

export const attachmentIdParamsSchema = z.object({
  attachmentId: z.string().uuid(),
});

export const conversationIdParamsSchema = z.object({
  conversationId: z.string().uuid(),
});
