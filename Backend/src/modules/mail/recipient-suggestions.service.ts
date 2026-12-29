import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";

/**
 * Address suggestions for the composer's To, Cc and Bcc fields, from the
 * signed-in person's own mail.
 *
 * Whom to suggest is a question about one account's history, so it is
 * answered from one mailbox only: the caller's personal mailbox in the
 * workspace they are signed in to. Not a shared or delegated inbox they can
 * read, not another workspace they belong to, and not the workspace's shared
 * contacts — a new account with no mail gets no suggestions at all, rather
 * than addresses it has never dealt with.
 *
 * Within that mailbox:
 *   - the folders where correspondence lives: Inbox (snoozed included), Sent
 *     and Archive. Drafts were never sent, Trash was thrown away, and Spam and
 *     Quarantine are exactly the senders not to suggest. The folder decides,
 *     so mail the caller rescued from Spam ("Not spam") counts again; only a
 *     phishing or malware verdict keeps a message out wherever it now sits;
 *   - who sent each received message, and who each message was addressed to.
 *     A Bcc recipient only on messages the caller wrote: someone else's Bcc
 *     list is hidden from the caller in the reading pane, and a suggestion
 *     must not reveal it either;
 *   - not the caller's own addresses (sign-in, mailbox, aliases, and the Gmail
 *     or Microsoft 365 accounts they connected), and not machine senders
 *     (no-reply, mailer-daemon…), which nobody writes to.
 *
 * Each address appears once, however many times and however cased it was
 * seen. What is typed matches the address, the name it sent mail under, the
 * name the caller saved it as in their own contacts, or — for a colleague —
 * the name the workspace directory shows. Names only ever narrow addresses
 * already in the caller's history; they never add one. Ranking: a match at
 * the start of the address, its domain or a word of a name first; then how
 * many messages the caller has written to the address, how many involve it
 * at all, and how recently.
 *
 * History is the newest 10,000 placements of each folder — by when each was
 * filed there — so a busy Inbox never pushes Sent or Archive out of reach.
 * "How recently" uses a received message's date only when it isn't later
 * than the message's arrival: that date is written by the sender.
 */

/** Placements read from each history folder (Inbox, Sent, Archive), newest first, through the folder index. */
const HISTORY_WINDOW = 10_000;

/** Local parts that belong to software, not people: no-reply, bounces, mailer-daemon, postmaster. */
const MACHINE_LOCAL_PART = "^(no-?reply|no_reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?)([+._-].*)?$";

export interface RecipientSuggestion {
  email: string;
  /** The name the address goes by: the caller's own contact, the name it sent mail under, or the workspace directory. */
  name: string | null;
  /** Messages in the caller's history that involve this address. */
  timesSeen: number;
  /** Of those, messages the caller wrote to it. */
  timesWritten: number;
  lastSeenAt: string;
}

interface SuggestionContext {
  tenantId: string;
  userId: string;
  membershipId: string;
  /** The caller's sign-in email. */
  email: string;
}

interface CandidateRow {
  email: string;
  contact_name: string | null;
  history_name: string | null;
  directory_name: string | null;
  seen: number;
  written: number;
  last_at: Date;
  starts: boolean;
}

/** `%`, `_` and `\` typed into the field are matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function suggestRecipients(query: string, limit: number, context: SuggestionContext): Promise<RecipientSuggestion[]> {
  const term = query.trim().toLowerCase();
  if (!term) return [];

  // The caller's own mailbox, looked up rather than created: asking for
  // suggestions is a read, and a person with no mailbox has no history.
  const mailbox = await prisma.mailbox.findFirst({
    where: { tenantId: context.tenantId, membershipId: context.membershipId },
    select: { id: true, address: true, aliases: { select: { address: true } } },
  });
  if (!mailbox) return [];

  // The caller's own addresses, never suggested back to them — including the
  // Gmail or Microsoft 365 accounts they connected, whose mail is imported
  // into this mailbox with that address on every message.
  const connected = await prisma.connectedAccount.findMany({
    where: { tenantId: context.tenantId, userId: context.userId },
    select: { email: true },
  });
  const own = [...new Set([context.email, mailbox.address, ...mailbox.aliases.map((alias) => alias.address), ...connected.map((account) => account.email)]
    .filter(Boolean)
    .map((address) => address.trim().toLowerCase()))];
  const contains = `%${escapeLike(term)}%`;
  const prefix = `${escapeLike(term)}%`;
  const wordPrefix = `% ${escapeLike(term)}%`;

  // Newest placements per history folder, each read in order from the
  // (tenant, mailbox, folder, created_at) index and cut there, so a keystroke
  // costs the same in a mailbox of a thousand messages or a million.
  const recentIn = (folder: "INBOX" | "SENT" | "ARCHIVE") => Prisma.sql`(
    SELECT mm.message_id, mm.created_at
    FROM mailbox_messages mm
    WHERE mm.tenant_id = ${context.tenantId}::uuid
      AND mm.mailbox_id = ${mailbox.id}::uuid
      AND mm.folder = ${Prisma.raw(`'${folder}'`)}
    ORDER BY mm.created_at DESC
    LIMIT ${HISTORY_WINDOW}
  )`;

  const rows = await prisma.$queryRaw<CandidateRow[]>(Prisma.sql`
    WITH recent AS (
      -- Each folder's own window, up to three times HISTORY_WINDOW in all:
      -- one folder never crowds out the others.
      ${recentIn("INBOX")} UNION ALL ${recentIn("SENT")} UNION ALL ${recentIn("ARCHIVE")}
    ),
    placed AS (
      -- Mail from outside is stored with the mailbox's owner as its author,
      -- so "the caller wrote it" is the author check and not a received message.
      SELECT m.id, m.author_user_id, m.from_address, m.from_name,
             (m.author_user_id = ${context.userId}::uuid AND m.status::text <> 'RECEIVED') AS written_by_caller,
             -- A received message's date comes from its sender, who can put
             -- any date there; it is never taken as later than its arrival.
             CASE WHEN m.status::text = 'RECEIVED'
                  THEN LEAST(COALESCE(m.sent_at, r.created_at), r.created_at)
                  ELSE COALESCE(m.sent_at, r.created_at)
             END AS at
      FROM recent r
      JOIN email_messages m ON m.id = r.message_id AND m.tenant_id = ${context.tenantId}::uuid
      WHERE m.status::text NOT IN ('DRAFT', 'SCHEDULED')
        -- Spam is a folder, and the caller can take mail out of it; a
        -- phishing or malware verdict holds wherever the message now sits.
        AND m.spam_status::text <> 'PHISHING'
        AND m.malware_status::text <> 'DETECTED'
    ),
    -- One row per role an address has on a message: sender, To, Cc, Bcc. A
    -- message can list one address in several, or be filed in two folders
    -- (mail to oneself), so counts are of distinct messages, not rows.
    appearances AS (
      SELECT p.id AS message_id,
             lower(btrim(p.from_address)) AS email,
             NULLIF(btrim(p.from_name), '') AS name,
             p.at,
             0 AS written
      FROM placed p
      WHERE p.from_address IS NOT NULL
      UNION ALL
      SELECT p.id,
             lower(btrim(r.email)),
             NULL,
             p.at,
             CASE WHEN p.written_by_caller THEN 1 ELSE 0 END
      FROM placed p
      JOIN message_recipients r ON r.message_id = p.id AND r.tenant_id = ${context.tenantId}::uuid
      -- The same rule as the reading pane: a Bcc list is shown only to the
      -- message's author.
      WHERE r.type::text <> 'BCC' OR p.author_user_id = ${context.userId}::uuid
    ),
    -- The caller's own saved names for these people, so "stone" finds the
    -- address they saved as Sam Stone. Never another person's contacts.
    own_contacts AS (
      SELECT DISTINCT ON (lower(btrim(c.email)))
             lower(btrim(c.email)) AS email,
             NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name
      FROM contacts c
      WHERE c.tenant_id = ${context.tenantId}::uuid AND c.membership_id = ${context.membershipId}::uuid
      ORDER BY lower(btrim(c.email)), c.created_at DESC
    ),
    -- Colleagues by the name the workspace directory shows, which every
    -- member already sees: keyed by their sign-in address and their mailbox's.
    directory AS (
      SELECT DISTINCT ON (email) email, name FROM (
        SELECT lower(btrim(u.email)) AS email, NULLIF(btrim(u.display_name), '') AS name, 1 AS rank
        FROM tenant_memberships tm
        JOIN app_users u ON u.id = tm.user_id
        WHERE tm.tenant_id = ${context.tenantId}::uuid AND tm.status::text = 'ACTIVE'
        UNION ALL
        SELECT lower(btrim(mb.address)), COALESCE(NULLIF(btrim(mb.display_name), ''), NULLIF(btrim(u.display_name), '')), 0
        FROM mailboxes mb
        JOIN tenant_memberships tm ON tm.id = mb.membership_id
        JOIN app_users u ON u.id = tm.user_id
        WHERE mb.tenant_id = ${context.tenantId}::uuid AND tm.tenant_id = ${context.tenantId}::uuid AND tm.status::text = 'ACTIVE'
      ) people
      WHERE name IS NOT NULL
      ORDER BY email, rank
    )
    SELECT a.email,
           max(k.name) AS contact_name,
           (array_agg(a.name ORDER BY a.at DESC) FILTER (WHERE a.name IS NOT NULL))[1] AS history_name,
           max(d.name) AS directory_name,
           count(DISTINCT a.message_id)::int AS seen,
           (count(DISTINCT a.message_id) FILTER (WHERE a.written = 1))::int AS written,
           max(a.at) AS last_at,
           -- COALESCE: with no name, "name ILIKE …" is NULL, and a NULL flag
           -- would sort first under DESC.
           bool_or(COALESCE(
             a.email LIKE ${prefix} ESCAPE '\\'
             OR split_part(a.email, '@', 2) LIKE ${prefix} ESCAPE '\\'
             OR a.name ILIKE ${prefix} ESCAPE '\\'
             OR a.name ILIKE ${wordPrefix} ESCAPE '\\'
             OR k.name ILIKE ${prefix} ESCAPE '\\'
             OR k.name ILIKE ${wordPrefix} ESCAPE '\\'
             OR d.name ILIKE ${prefix} ESCAPE '\\'
             OR d.name ILIKE ${wordPrefix} ESCAPE '\\',
             false
           )) AS starts
    FROM appearances a
    LEFT JOIN own_contacts k ON k.email = a.email
    LEFT JOIN directory d ON d.email = a.email
    WHERE a.email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
      AND NOT (a.email = ANY(${own}::text[]))
      AND split_part(a.email, '@', 1) !~ ${MACHINE_LOCAL_PART}
    GROUP BY a.email
    HAVING bool_or(COALESCE(
      a.email LIKE ${contains} ESCAPE '\\'
      OR a.name ILIKE ${contains} ESCAPE '\\'
      OR k.name ILIKE ${contains} ESCAPE '\\'
      OR d.name ILIKE ${contains} ESCAPE '\\',
      false
    ))
    ORDER BY starts DESC, written DESC, seen DESC, last_at DESC, a.email ASC
    LIMIT ${limit}
  `);

  // The name shown: the caller's own saved contact — the name they chose —
  // then the name the address sent mail under, then the workspace directory.
  return rows.map((row) => ({
    email: row.email,
    name: row.contact_name || row.history_name || row.directory_name || null,
    timesSeen: row.seen,
    timesWritten: row.written,
    lastSeenAt: new Date(row.last_at).toISOString(),
  }));
}
