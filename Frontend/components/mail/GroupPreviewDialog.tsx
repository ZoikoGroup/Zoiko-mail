"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Users } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { BrandLoader } from "@/components/ui/BrandLoader";
import { useContactGroupMembers } from "@/lib/contacts-hooks";

export type RecipientField = "to" | "cc" | "bcc";

const FIELDS: { key: RecipientField; label: string }[] = [
  { key: "to", label: "To" },
  { key: "cc", label: "Cc" },
  { key: "bcc", label: "Bcc" },
];

/** The most addresses the server takes in one field. */
const MAX_PER_FIELD = 100;
/** From this many people on, Bcc is suggested. */
const SUGGEST_BCC_FROM = 5;

/**
 * Who a contact group adds to the message, before it does.
 *
 * The group is only a way to pick people: what is confirmed here becomes
 * ordinary addresses, and a later change to the group doesn't touch the
 * message. People already on the message are shown but not added again, and
 * an address on the suppression list can't be picked, because one of those
 * makes the server refuse the whole message.
 */
export function GroupPreviewDialog({
  name,
  initialField,
  recipients,
  sendAsMailboxId,
  onAdd,
  onClose,
}: {
  name: string;
  /** The field the group was picked in. */
  initialField: RecipientField;
  /** Everyone on the message now. */
  recipients: Record<RecipientField, string[]>;
  sendAsMailboxId?: string;
  onAdd: (field: RecipientField, emails: string[]) => void;
  onClose: () => void;
}) {
  const { data, isLoading, isError, refetch } = useContactGroupMembers(name, sendAsMailboxId);
  const [field, setField] = useState<RecipientField>(initialField);
  /** Addresses the person has unticked. */
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const addRef = useRef<HTMLButtonElement>(null);

  const onMessage = useMemo(
    () => new Set([...recipients.to, ...recipients.cc, ...recipients.bcc].map((email) => email.toLowerCase())),
    [recipients]
  );
  const members = data?.members ?? [];
  const available = members.filter((m) => !m.suppressed && !onMessage.has(m.email));
  const picked = available.filter((m) => !skipped.has(m.email));
  const already = members.filter((m) => onMessage.has(m.email)).length;

  // The keyboard moves here from the field behind once there is something to confirm.
  const ready = Boolean(data);
  useEffect(() => {
    if (ready) addRef.current?.focus();
  }, [ready]);

  const room = MAX_PER_FIELD - recipients[field].length;
  const tooMany = picked.length > room;
  const outside = picked.filter((m) => m.external).length;
  const allowance = data?.allowance;
  const overToday = allowance && outside > allowance.externalToday;
  const overWindow = allowance && picked.length + onMessage.size > allowance.thisWindow;

  const toggle = (email: string) =>
    setSkipped((prev) => {
      const next = new Set(prev);
      if (!next.delete(email)) next.add(email);
      return next;
    });

  return (
    <Modal
      open
      onClose={onClose}
      title={`Add “${name}”`}
      footer={
        <>
          <button type="button" className="zoiko-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            ref={addRef}
            type="button"
            className="zoiko-btn pri"
            disabled={picked.length === 0 || tooMany}
            onClick={() => onAdd(field, picked.map((m) => m.email))}
          >
            {picked.length === 0 ? "Add" : `Add ${picked.length} ${picked.length === 1 ? "person" : "people"}`}
          </button>
        </>
      }
    >
      {isLoading ? (
        <BrandLoader variant="compact" label="Loading group" />
      ) : isError || !data ? (
        <div className="text-sm text-[var(--ink2)]">
          Couldn&apos;t load this group.{" "}
          <button type="button" className="font-medium text-[var(--accent-ink)] hover:underline" onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      ) : members.length === 0 ? (
        <p className="text-sm text-[var(--ink2)]">No one else is in this group.</p>
      ) : (
        <div className="space-y-3" data-testid="group-preview">
          <fieldset className="flex flex-wrap items-center gap-4 text-sm text-[var(--ink)]">
            <legend className="sr-only">Add to</legend>
            <span aria-hidden className="text-xs font-medium text-[var(--ink3)]">
              Add to
            </span>
            {FIELDS.map((f) => (
              <label key={f.key} className="flex items-center gap-1.5">
                <input type="radio" name="group-field" checked={field === f.key} onChange={() => setField(f.key)} />
                {f.label}
              </label>
            ))}
          </fieldset>

          {field !== "bcc" && picked.length >= SUGGEST_BCC_FROM && (
            <p className="flex items-start gap-2 text-xs text-[var(--ink3)]">
              <Users className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              Everyone will see each other&apos;s addresses. Choose Bcc to hide them.
            </p>
          )}
          {field === "bcc" && recipients.to.length === 0 && (
            <p className="text-xs text-[var(--ink3)]">A message needs someone in To, so your own address goes there.</p>
          )}
          {(tooMany || overToday || overWindow) && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)]"
            >
              <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>
                {tooMany
                  ? `This field has room for ${Math.max(room, 0)} more (${MAX_PER_FIELD} at most). Untick some people or use another field.`
                  : overToday
                    ? `Your mailbox can write to ${allowance.externalToday} more ${allowance.externalToday === 1 ? "person" : "people"} outside your workspace today, and this adds ${outside}. Over the limit, the whole message is refused.`
                    : `Your mailbox can write to ${allowance!.thisWindow} more ${allowance!.thisWindow === 1 ? "person" : "people"} right now. Over the limit, the whole message is refused.`}
              </span>
            </p>
          )}

          <p className="text-xs text-[var(--ink3)]" data-testid="group-counts">
            {picked.length} to add
            {already > 0 ? ` · ${already} already on this message` : ""}
            {data.total > members.length ? ` · showing the first ${members.length} of ${data.total}` : ""}
          </p>

          <ul className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {members.map((m) => {
              const present = onMessage.has(m.email);
              const off = present || m.suppressed;
              return (
                <li key={m.email}>
                  <label className={`flex items-center gap-3 px-3 py-2 ${off ? "opacity-60" : "cursor-pointer hover:bg-[var(--s2)]"}`}>
                    <input
                      type="checkbox"
                      checked={present || (!m.suppressed && !skipped.has(m.email))}
                      disabled={off}
                      onChange={() => toggle(m.email)}
                      aria-label={m.name ? `${m.name}, ${m.email}` : m.email}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-[var(--ink)]">{m.name ?? m.email}</span>
                      {m.name && <span className="block truncate text-xs text-[var(--ink3)]">{m.email}</span>}
                    </span>
                    {off && (
                      <span className={`shrink-0 text-xs ${present ? "text-[var(--ink3)]" : "text-[var(--crit)]"}`}>
                        {present ? "Already added" : "Blocked for delivery"}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
