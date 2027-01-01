"use client";

import { CheckCheck, Eye } from "lucide-react";
import type { EmailMessage, ReadReceiptSummary } from "@/lib/mail-api";
import { useMe } from "@/lib/auth-hooks";
import { useMyMailbox, useReadReceipts } from "@/lib/mail-hooks";

/** "10:42" today, otherwise with the date. */
export function readTime(iso: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return time;
  const date = at.toLocaleDateString(undefined, {
    day: "numeric", month: "short", ...(at.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${date}, ${time}`;
}

/** The tag on a row in Sent, or null while no read is recorded. */
export function readSummaryLabel(receipt: ReadReceiptSummary | null | undefined, recipientCount: number): string | null {
  if (!receipt?.lastReadAt) return null;
  // One person, and nobody else on the message: no need to count.
  if (receipt.colleagues === 1 && recipientCount === 1) return `Read ${readTime(receipt.lastReadAt)}`;
  return `Read by ${receipt.read} of ${receipt.colleagues} colleague${receipt.colleagues === 1 ? "" : "s"}`;
}

/**
 * Under the header of an open message. To its sender: which colleagues have
 * read it. To a colleague reading it: that the sender can see so. Nothing at
 * all while the workspace has read receipts off.
 */
export function ReadReceipts({ message, shared = false }: { message: EmailMessage; shared?: boolean }) {
  const { data: me } = useMe();
  // RECEIVED is mail from outside, whoever is recorded as its author.
  const sentHere = message.status === "SENT" || message.status === "SENDING" || message.status === "FAILED";
  const mine = Boolean(me) && message.authorUserId === me?.id;
  const toColleagues = message.recipients.some((r) => r.deliveryStatus === "DELIVERED");
  const { data: mailbox } = useMyMailbox();
  const on = Boolean(mailbox?.readReceipts) && Boolean(me) && sentHere;
  const { data: receipts } = useReadReceipts(on && mine && toColleagues ? message.id : null);

  if (!on) return null;
  if (!mine) {
    // Reading in a shared inbox is not recorded.
    if (shared) return null;
    return (
      <p className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--ink3)]">
        <Eye className="h-3 w-3 shrink-0" aria-hidden /> The sender can see when you read this
      </p>
    );
  }
  const readers = receipts?.readers ?? [];
  if (readers.length === 0) return null;
  const status = (readAt: string | null) => (readAt ? `Read ${readTime(readAt)}` : "No read recorded");
  const read = readers.filter((r) => r.readAt).length;
  const icon = <CheckCheck className={`h-3.5 w-3.5 shrink-0 ${read ? "text-[var(--accent)]" : ""}`} aria-hidden />;

  if (readers.length === 1) {
    return (
      <p data-testid="read-receipts" className="mt-1 flex items-center gap-1.5 text-[12px] text-[var(--ink3)]">
        {icon} {readers[0].name ?? readers[0].email}: {status(readers[0].readAt)}
      </p>
    );
  }
  return (
    // The header around it folds the message when clicked; this must not.
    <details
      data-testid="read-receipts"
      className="mt-1 text-[12px] text-[var(--ink3)]"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <summary className="cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
        <span className="inline-flex items-center gap-1.5 align-middle">{icon} Read by {read} of {readers.length} colleagues</span>
      </summary>
      <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto pl-5">
        {readers.map((r) => (
          <li key={r.email} title={r.email}>
            <span className="text-[var(--ink2)]">{r.name ?? r.email}</span>: {status(r.readAt)}
          </li>
        ))}
      </ul>
    </details>
  );
}
