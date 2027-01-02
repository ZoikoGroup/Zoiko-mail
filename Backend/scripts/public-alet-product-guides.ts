/**
 * How to use Zoiko Mail, for the public chatbot.
 *
 * The same product knowledge as the signed-in Alet's guide
 * (src/modules/assistant/assistant.knowledge.ts) and the Help centre
 * (Frontend/lib/help-content.ts), checked against the screens as they are now.
 * It is a copy on purpose: the two assistants share no index, session or
 * customer data, and each item here is approved for the public by itself.
 * Administrative addresses and internal settings are left out.
 *
 * `from` names the Help centre articles an item covers. A test fails when an
 * article has no item here, so that new help reaches this chatbot too.
 */
interface ProductGuide {
  key: string;
  topic: "mail" | "calendar" | "work" | "workspace" | "account" | "connections";
  title: string;
  summary: string;
  paragraphs?: string[];
  steps?: string[];
  aliases: string[];
  from: string[];
  screens: string;
}

const GUIDES: ProductGuide[] = [
  {
    key: "find-your-way", topic: "mail", title: "Find your way around Zoiko Mail",
    summary: "Where each part of Zoiko Mail is.",
    paragraphs: [
      "The narrow column on the left switches between Mail, Calendar, Tasks, Contacts, Work Graph and Alet. Each has its own menu beside it.",
      "The question mark at the foot of that column opens the Help centre. The storage bar opens your Storage page.",
      "On a phone or tablet, open your web browser and sign in as usual.",
      "On a phone, the sections are along the bottom and the folders open from the menu button at the top.",
    ],
    aliases: ["navigation", "get around", "getting around", "menu", "sidebar", "sections", "help centre", "help center", "mobile", "mobile app", "phone app", "android", "iphone", "phone", "tablet", "where is", "use zoiko mail", "how the app is laid out", "where is the menu"],
    from: ["find-your-way"], screens: "AppRail, BottomNav, FolderRail",
  },
  {
    key: "write-and-send", topic: "mail", title: "Write, reply to and forward an email",
    summary: "How to write a message, answer one and find your drafts.",
    steps: [
      "Choose Compose in Mail to start a new message.",
      "Add people in To, Cc or Bcc, type a subject and write your message.",
      "Choose Send. A message you have not sent is saved in Drafts, so you can come back to it.",
      "To answer a message, open it and choose Reply, Reply all or Forward.",
    ],
    paragraphs: ["People you add in Bcc are not shown to the others."],
    aliases: ["compose", "write email", "write a mail", "send a mail", "how to send mail", "new message", "send email", "reply all", "reply to all", "forward", "draft", "drafts", "cc", "bcc", "carbon copy", "compose button", "email more than one person", "email several people"],
    from: ["compose"], screens: "ComposeModal, MailClient",
  },
  {
    key: "schedule-and-snooze", topic: "mail", title: "Send an email later, or snooze one",
    summary: "Choose when a message goes out or comes back.",
    paragraphs: ["Snooze takes a message out of your Inbox until the time you pick, then returns it as unread. Until then it is in Snoozed."],
    steps: [
      "To send later, write your message, choose the arrow beside Send and pick a time under Schedule send.",
      "The message waits in Scheduled. Open it there to change the time with Reschedule, or stop it with Cancel send.",
      "To snooze a message, open it, choose the clock and pick when it should come back.",
    ],
    aliases: ["schedule send", "send later", "schedule email", "delay", "remind me", "snoozed", "scheduled", "clock", "delay sending", "bring back to my inbox"],
    from: ["schedule-snooze"], screens: "SendMenu, SnoozeMenu, folder-views (Scheduled)",
  },
  {
    key: "attach-files", topic: "mail", title: "Attachments: size, file types and previews",
    summary: "How to attach a file, and what you can attach.",
    steps: [
      "While you write an email, choose Attach at the bottom of the window.",
      "Choose one or more files from your device.",
      "Wait until each file is listed on the email, then send it.",
    ],
    paragraphs: [
      "Each attached file can normally be up to 10 MB. A bigger file cannot be attached.",
      "You can attach PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV, image, audio, video and archive files.",
      "For safety, programs, scripts, HTML files and SVG images are refused.",
      "PDFs, Word documents, images and plain text open in Zoiko Mail without a download. If a file does not open, choose Download and open it on your device. Download all saves every attachment on a message.",
      "Attachments count towards your mailbox storage.",
    ],
    aliases: ["attachment", "attach", "file", "upload", "download", "maximum size", "max size", "limit", "size limit", "file types", "file type", "formats", "preview", "docx", "image", "photo", "send a file"],
    from: ["attachments"], screens: "attachment-types.ts, attachment.middleware.ts, AttachmentPreview",
  },
  {
    key: "search-mail", topic: "mail", title: "Search your mail",
    summary: "Find a message by its words, sender, date or attachment.",
    paragraphs: [
      "Press Ctrl+K, or Cmd+K on a Mac, to go to the search box. Search looks in the folder you are viewing.",
      "Type words from the subject, the sender or the message. To find messages with a file, type has:attachment.",
      "You can narrow a search with from:, to:, has:attachment, is:unread, is:starred, after: and before:. For example, from:hr has:attachment finds messages from hr with a file.",
    ],
    aliases: ["find email", "find a message", "look for", "filter", "operators", "keyboard shortcut", "shortcuts", "ctrl k", "search for an email with an attachment"],
    from: ["shortcuts"], screens: "MailClient parseMailQuery, TopBar",
  },
  {
    key: "labels-archive-trash", topic: "mail", title: "Labels, stars, archive, trash and spam",
    summary: "How to keep your mail in order, and where messages go.",
    paragraphs: [
      "Labels are coloured tags. Under Labels in the sidebar, choose Manage labels to make one, then add it to a message from the label button. Choose a label in the sidebar to see every message that has it.",
      "Deleted messages go to Trash. You can restore a message from there to your Inbox. Emptying Trash deletes its messages permanently.",
      "Suspicious mail is held in Spam or Quarantine. Choose Not spam to return a message to your Inbox.",
    ],
    aliases: ["organize", "organise", "folder", "folders", "tag", "create label", "junk", "report spam", "star", "archived", "new label", "make a label", "quarantine"],
    from: ["labels-folders"], screens: "MailClient (LabelManager, Trash, Not spam), FolderRail",
  },
  {
    key: "print-an-email", topic: "mail", title: "Print an email or save it as a PDF",
    summary: "Print one message or a whole conversation.",
    steps: ["Open the message.", "Choose the printer button above it.", "Pick your printer, or choose to save as a PDF. A conversation prints with all its messages."],
    aliases: ["print", "printer", "pdf", "save email", "paper copy", "printout"],
    from: [], screens: "MailClient Print mail",
  },
  {
    key: "use-a-shared-inbox", topic: "mail", title: "Use a shared inbox",
    summary: "Read and send from an address that belongs to a team.",
    steps: [
      "Look under Shared inboxes in the Mail sidebar. The ones you can read are listed there with their unread count.",
      "Choose one to read its messages.",
      "To send from it, choose its address in From when you write. You see it there only if you are allowed to send from it.",
      "If a shared inbox is missing, ask your workspace administrator for access.",
    ],
    aliases: ["team inbox", "shared mailbox", "group inbox", "send as", "from address", "support address"],
    from: ["shared-inboxes"], screens: "FolderRail, ComposeModal (From)",
  },
  {
    key: "mail-settings-and-signature", topic: "mail", title: "Add a signature and change how Mail looks",
    summary: "Signature, reading pane, density and time zone.",
    paragraphs: [
      "Open Mailbox Preferences under Settings in the Mail sidebar. Add or change your signature there under Compose and signature, then save.",
      "The same page has the default inbox view, the reading pane position, message density, your time zone and when a message counts as read.",
      "Your mailbox has one signature, so you cannot save a second one. You can edit or remove the signature in each message before you send it.",
      "The Layout button at the top changes the size of the panes.",
      "There is no setting for larger text yet. To make everything on the screen bigger, use the zoom of your browser: press Ctrl and +, or Cmd and + on a Mac.",
      "You cannot change the language of the screens yet. Zoiko Mail is shown in English for now.",
    ],
    aliases: ["signature", "email signature", "sign off", "preferences", "settings", "language", "change language", "hindi", "spanish", "time zone", "density", "compact", "layout", "reading pane", "footer", "email footer", "two signatures", "text size", "bigger text", "larger text", "zoom"],
    from: ["signature-signin"], screens: "MailboxPreferences, TopBar ThemeToggle, LayoutMenu",
  },
  {
    key: "storage-and-space", topic: "account", title: "Your storage and how to free up space",
    summary: "See how much space you have, and get some back.",
    paragraphs: [
      "The Storage page shows how much you have used, your limit, and your largest messages. Open it from the storage bar at the foot of the sidebar.",
      "A mailbox normally starts with 5 GB. Your administrator can give it a different limit, so check the Storage page for yours.",
      "A full mailbox cannot take new mail or attachments.",
    ],
    steps: [
      "Empty Trash.",
      "Delete large messages and attachments you no longer need.",
      "Choose Recalculate on the Storage page to refresh the total.",
      "If you still need more, ask your workspace administrator to raise your limit.",
    ],
    aliases: ["storage", "quota", "space", "free space", "free up space", "full", "mailbox full", "gb", "limit"],
    from: ["storage"], screens: "StoragePage, mailbox-provisioning.service.ts (DEFAULT_QUOTA_GIB)",
  },
  {
    key: "change-password", topic: "account", title: "Change your password",
    summary: "Change it while you are signed in, and what to do if somebody knows it.",
    steps: [
      "Sign in and open Profile under Settings.",
      "Choose Change password.",
      "Enter your current password and your new one, then save.",
      "If you think somebody else knows your password, change it straight away and tell your administrator.",
    ],
    aliases: ["new password", "update password", "password change", "profile"],
    from: ["signature-signin"], screens: "ProfileSettings",
  },
  {
    key: "create-calendar-events", topic: "calendar", title: "Create an event or a meeting",
    summary: "Add an event, invite people and find a time.",
    steps: [
      "Open Calendar and choose Create event, or click a time on the calendar.",
      "Give it a title, a date and a time.",
      "Add the people to invite by email address. They receive an invitation.",
      "Choose Create event to save it.",
    ],
    paragraphs: [
      "Find a time looks for a time when everybody is free.",
      "Meeting Templates keeps the title, length and agenda of meetings you hold often, so a new event starts filled in.",
    ],
    aliases: ["calendar", "calendar event", "new event", "meeting", "schedule a meeting", "invite", "attendees", "appointment", "template", "find a time"],
    from: ["calendar-basics"], screens: "CalendarSidebar, EventDialog, FindTimeDialog, TemplatesPage",
  },
  {
    key: "answer-invitations", topic: "calendar", title: "Answer a meeting invitation",
    summary: "Accept, decline or say maybe.",
    paragraphs: [
      "In Calendar, open Invitations and RSVP, choose the invitation, then choose Accept, Maybe or Decline.",
      "You can change your answer until the meeting ends. After that the invitation is locked.",
    ],
    aliases: ["rsvp", "accept meeting", "decline meeting", "maybe", "tentative", "calendar invitation", "respond"],
    from: ["calendar-invitations"], screens: "InvitationsPage",
  },
  {
    key: "booking-links", topic: "calendar", title: "Let people book time with you",
    summary: "Make a booking page and share its link.",
    steps: [
      "In Calendar, open Scheduling Links and choose New booking link.",
      "Choose the meeting type, its length and the hours people can book.",
      "Set the link to Published. A draft or paused link is closed to guests.",
      "Copy the link and send it to the person who wants to book.",
    ],
    aliases: ["booking link", "booking page", "scheduling link", "share a booking link", "appointment booking", "share availability", "book a meeting", "calendly", "stop a booking link", "pause a booking link"],
    from: [], screens: "SchedulingPage, PublicBookingPage",
  },
  {
    key: "calendar-settings-and-sharing", topic: "calendar", title: "Calendar settings, shared calendars and rooms",
    summary: "Working hours, colleagues' calendars and meeting rooms.",
    paragraphs: [
      "Calendar Settings has your time zone, working hours, usual meeting length and which changes you are told about.",
      "Team Calendar shows your team's events. Shared Calendars shows calendars that colleagues share with you, and lets you share yours.",
      "To book a meeting room or equipment, open Rooms and Resources, find a free time and choose New booking. Some rooms need approval.",
    ],
    aliases: ["working hours", "share calendar", "shared calendar", "team calendar", "room", "meeting room", "book a room", "resources", "calendar notifications"],
    from: ["calendar-settings"], screens: "SettingsPage, TeamCalendarPage, SharedCalendarsPage, RoomsPage",
  },
  {
    key: "tasks-from-email", topic: "work", title: "Create and follow tasks",
    summary: "Turn an email into a task, and keep up with your work.",
    steps: [
      "Open an email and choose Create task. The task keeps a link to that email.",
      "Give it a due date and choose who will do it.",
      "Open Tasks to see your work under Today, Upcoming, Overdue and Completed.",
      "To keep up with somebody else's task, open it and choose Follow.",
    ],
    aliases: ["task", "to do", "todo", "create a task from an email", "due date", "assign", "follow up", "overdue"],
    from: ["tasks"], screens: "MailClient Create task, TasksSidebar, TasksPage",
  },
  {
    key: "manage-contacts", topic: "work", title: "Add, share and import contacts",
    summary: "Keep people's details, and bring contacts in from a file.",
    steps: [
      "Open Contacts and choose New Contact. Only the email address is required.",
      "Choose Personal to keep it to yourself, or Shared with workspace to let your colleagues see it.",
      "To bring contacts in, open Import and Export and choose a CSV file. Files exported from Google Contacts and Outlook work.",
      "To take your contacts out, open Import and Export and export them as a CSV file.",
    ],
    paragraphs: ["Your colleagues are listed in Organization Directory. Review Duplicates finds contacts you have twice and merges them."],
    aliases: ["contact", "address book", "import contacts", "csv", "export contacts", "directory", "favourites", "favorites", "contact group", "duplicates", "merge contacts", "people", "save an email address"],
    from: ["contacts"], screens: "ContactsPage, ContactDialog, ContactTools",
  },
  {
    key: "what-the-work-graph-is", topic: "work", title: "What the Work Graph is for",
    summary: "Promises, decisions and blocked work in one place.",
    paragraphs: [
      "The Work Graph keeps track of what people have promised, what was decided and what is waiting on something else, with the emails and meetings behind each one.",
      "Commitments are things somebody owes, with an owner and a due date.",
      "Decisions wait for the person who approves them. That person can approve, defer or replace a decision.",
      "Dependencies show what is blocked and what is blocking it.",
      "Private items are visible only to the people involved. Shared items are visible to the workspace.",
    ],
    aliases: ["work graph", "workgraph", "commitment", "commitments", "decision", "decisions", "dependency", "dependencies", "promises"],
    from: ["work-graph"], screens: "components/workgraph",
  },
  {
    key: "what-alet-ai-does", topic: "work", title: "What Alet AI does in the mail app",
    summary: "The signed-in assistant, and what it can see.",
    paragraphs: [
      "Alet AI is the assistant inside the mail app, for people who are signed in. It can explain, write, summarize and translate text, and read a file you attach.",
      "Alet AI cannot look through your mailbox, calendar or contacts.",
      "It reads one of your emails only when you open that email and choose Summarize with Alet.",
      "It cannot send email or change settings. What it writes is a draft for you to check.",
      "Your chats with Alet AI are private to you. You can rename or delete them.",
      "This public chat is a separate assistant. It cannot access your inbox.",
    ],
    aliases: ["alet", "ai", "ai assistant", "assistant", "read my mail", "summarize", "summarise", "summary", "draft reply", "what can alet do", "privacy of ai"],
    from: ["alet"], screens: "AssistantPage, assistant.service.ts, assistant.email.ts",
  },
  {
    key: "roles-and-privacy", topic: "workspace", title: "Workspace roles, and who can read your mail",
    summary: "Owner, Admin, Member and Support, and what each may see.",
    paragraphs: [
      "A workspace belongs to one organization. Each person in it has one role: Owner, Admin, Member or Support.",
      "Members use mail, calendar, tasks and contacts. Owners and Admins also manage people, mailboxes and domains.",
      "The Support role has no mailbox. It can see the list of users, but not change it.",
      "Being an Owner or Admin does not let somebody read other people's mail.",
      "Somebody can read a mailbox that is not theirs only if they were given access to it, such as a shared or delegated mailbox.",
    ],
    aliases: ["role", "roles", "permissions", "owner", "admin", "administrator", "member", "can admins read my email", "who can read my email", "boss", "privacy", "delegate", "other people see my messages", "who can see my messages"],
    from: [], screens: "assistant.knowledge.ts (Workspaces and roles); admin-api.ts (role table); shared-mailbox.service.ts. Security must confirm.",
  },
  {
    key: "invite-people", topic: "workspace", title: "Invite people to your workspace",
    summary: "For owners and administrators.",
    steps: [
      "Sign in as an owner or administrator and open the admin area.",
      "Choose Invite people.",
      "Enter the person's email address and choose their role.",
      "Choose Send invitation. They join by opening the link in the email they receive.",
    ],
    aliases: ["invite", "add user", "add people", "add a colleague", "new user", "add member", "team member", "invite people to my workspace"],
    from: [], screens: "InviteMemberDialog, app/admin/users",
  },
  {
    key: "create-an-email-address", topic: "workspace", title: "Create a new email address for somebody",
    summary: "For owners and administrators.",
    steps: [
      "Sign in as an owner or administrator, open the admin area and choose Mailboxes.",
      "Choose Create Email.",
      "Choose a verified domain, then enter the username, the display name and the mailbox quota.",
      "Choose Review, check the details, then choose Confirm & create.",
      "Copy the setup link and give it to the person. They open it to choose a password. It is not emailed to them.",
    ],
    paragraphs: ["The address needs a domain that your workspace has verified."],
    aliases: ["create email", "new mailbox", "create a mailbox", "new email address", "new email account", "email for an employee", "add a mailbox", "company email address", "setup link"],
    from: [], screens: "MailboxesManager, CreateEmailWizard",
  },
  {
    key: "create-a-shared-inbox", topic: "workspace", title: "Create a shared mailbox and choose who can use it",
    summary: "For administrators: an address such as support that a team shares.",
    steps: [
      "Sign in as an administrator, open the admin area and choose Groups.",
      "Choose New group.",
      "Enter the address, choose Shared mailbox as the kind, then choose Create.",
      "Choose Manage beside the new address and pick a person under Add someone.",
      "Tick Send if that person may also send from it. People are added as read-only at first.",
    ],
    paragraphs: ["Nobody can open a shared mailbox until somebody is added to it."],
    aliases: ["create shared mailbox", "create shared inbox", "new group", "team address", "distribution list", "distribution group", "group email", "create a group", "give access to a shared inbox"],
    from: [], screens: "app/admin/groups (CreateGroup, Assignees)",
  },
  {
    key: "change-somebodys-role", topic: "workspace", title: "Change a person's role",
    summary: "For owners and administrators.",
    steps: [
      "Sign in as an owner or administrator, open the admin area and choose Users.",
      "Choose Manage beside the person.",
      "Choose their new role, then choose Save role.",
    ],
    paragraphs: ["An administrator cannot change an owner."],
    aliases: ["change role", "make admin", "make someone an admin", "make administrator", "promote", "someone's role", "user role", "permissions", "demote", "downgrade", "admin to member", "give admin access"],
    from: [], screens: "app/admin/users, ManageMemberDialog",
  },
  {
    key: "remove-or-suspend-a-person", topic: "workspace", title: "Remove or suspend a person",
    summary: "For owners and administrators, when somebody leaves the team.",
    steps: [
      "Sign in as an owner or administrator, open the admin area and choose Users.",
      "Choose Manage beside the person.",
      "To take them out of the workspace, choose Remove, then confirm with Remove member. They lose access immediately.",
      "To stop them signing in for now, choose Suspend instead. While a person is suspended, their mailbox keeps receiving mail and nothing is deleted.",
      "If you may need a person's mail later, ask the support team before you remove that person.",
    ],
    paragraphs: ["Removing a person does not delete their mailbox or the emails in it. The emails go only when an administrator deletes the mailbox itself, which cannot be undone, or when your workspace's own clean-up of old mail reaches them."],
    aliases: ["remove user", "delete user", "remove a member", "remove someone from the workspace", "suspend user", "deactivate user", "employee left", "left the company", "offboard", "block a user from signing in", "take away access", "remove access"],
    from: [], screens: "app/admin/users, ManageMemberDialog",
  },
  {
    key: "delete-an-account-or-workspace", topic: "workspace", title: "Delete an account or a workspace",
    summary: "Who can close one person's account, and how a whole workspace is deleted.",
    paragraphs: [
      "There is no button to delete only your own account. Ask an owner or administrator of your workspace to remove you.",
      "Asking for a workspace to be deleted does not delete anything. The workspace keeps working until an owner has approved and confirmed the request.",
      "Administrators can ask for a workspace to be deleted only if its owner allows that.",
      "If Confirm Deletion does not work, contact the support team.",
    ],
    steps: [
      "Download a copy of anything you want to keep first.",
      "To ask for the workspace to be deleted, open Data in the admin area, write the reason, and choose Request deletion.",
      "Choose Raise the request, and enter your password again if you are asked.",
      "The owner opens Organization Settings, then Deletion Requests, and chooses Process beside the request. Cancel stops it instead.",
      "The owner chooses Approve Deletion, types the name of the workspace, and chooses Confirm Deletion, which permanently deletes all of the workspace's data and cannot be undone.",
    ],
    aliases: ["delete my account", "delete account", "close my account", "close account", "remove my account", "deactivate my account", "delete workspace", "delete our workspace", "close the workspace", "delete organization", "delete the company account", "deletion request", "permanently delete account"],
    from: [], screens: "app/admin/data, app/owner/deletion-requests",
  },
  {
    key: "set-up-two-step-verification", topic: "account", title: "Turn on two-step verification",
    summary: "Add a code from an authenticator app to your sign-in.",
    steps: [
      "Open Profile under Settings and find Two-factor authentication.",
      "Choose Set up.",
      "Scan the code with your authenticator app, or enter the key by hand.",
      "Enter the code the app shows, then choose Confirm.",
      "Save your recovery codes somewhere safe. Each one works once, if you lose the app.",
    ],
    paragraphs: ["To turn it off, choose Turn off in the same place. It cannot be turned off where your role requires it."],
    aliases: ["2fa", "mfa", "two factor", "two-factor authentication", "enable two step", "turn on two step verification", "authenticator", "authenticator app", "qr code", "recovery codes", "turn off two factor"],
    from: [], screens: "MfaSettings, ProfileSettings",
  },
  {
    key: "use-on-a-phone", topic: "mail", title: "Use Zoiko Mail on a phone or computer",
    summary: "It runs in your web browser.",
    paragraphs: [
      "You can use Zoiko Mail in the web browser on a phone, a tablet or a computer.",
      "On a phone, open the folders with the menu button at the top.",
    ],
    aliases: ["phone", "mobile", "my phone", "android", "iphone", "ios", "mobile app", "download the app", "install", "tablet", "desktop app", "work in a browser", "work on a tablet", "browser", "devices"],
    from: [], screens: "app/mail at phone sizes; no app package or web manifest in the repository",
  },
  {
    key: "sent-starred-and-other-folders", topic: "mail", title: "See your sent mail, drafts and other folders",
    summary: "Where to find Sent, Drafts, Starred, Snoozed, Scheduled, Archive, Spam and Trash.",
    paragraphs: [
      "Open Mail. The folders are in the sidebar under Mail: Inbox, Starred, Drafts, Sent and Snoozed.",
      "To see the emails you have sent, choose Sent.",
      "To see Scheduled, Archive, Spam and Trash, choose More mail under those folders.",
      "On a phone, open the folders with the menu button at the top.",
      "You cannot create your own folders yet. Use labels to group messages.",
    ],
    aliases: ["sent mail", "sent mails", "sent emails", "sent items", "emails i sent", "outbox", "draft folder", "drafts", "starred mail", "archive folder", "spam folder", "junk folder", "trash folder", "bin", "folders", "more mail", "see all mails", "create a folder", "make a folder", "new folder"],
    from: ["find-your-way"], screens: "FolderRail (MAIN, MORE), MobileHeader",
  },
  {
    key: "delete-and-restore-mail", topic: "mail", title: "Delete an email, or get one back",
    summary: "Move messages to Trash, restore them and empty Trash.",
    paragraphs: [
      "To delete an email, open it and choose the bin button, Move to Trash.",
      "To delete several, tick the box beside each message and choose the bin button above the list.",
      "To delete all the messages on a page, such as in Spam, open the folder, tick Select all and choose the bin button.",
      "To restore a deleted email, choose More mail in the sidebar, open Trash, open the message and choose Restore to Inbox.",
      "To delete an email permanently, open it in Trash, choose More and then Delete forever, which cannot be undone.",
      "To clear everything, open Trash and choose Empty trash in the menu above the list, which cannot be undone.",
    ],
    aliases: ["delete mail", "delete email", "delete emails", "delete all", "delete all spam", "empty spam", "clear spam", "delete all mails", "remove email", "trash", "bin", "undelete", "recover deleted email", "deleted by mistake", "restore", "empty trash", "delete permanently", "delete draft", "select all"],
    from: ["labels-folders"], screens: "MailClient (toolbar, bulk bar, Restore to Inbox, Empty trash)",
  },
  {
    key: "read-star-and-move-mail", topic: "mail", title: "Mark, star, archive or move emails",
    summary: "Mark mail as read or unread, star it, archive it or report spam.",
    paragraphs: [
      "To mark an email as unread, open it, choose More and then Mark as unread.",
      "To star an email, open it and choose the star button. Starred emails are listed in Starred.",
      "To archive an email, open it and choose the Archive button, which moves it from your Inbox to Archive.",
      "To move an email or report spam, open it, choose Move to and pick Inbox, Archive, Spam or Trash.",
      "To change several at once, tick the box beside each message and use the buttons above the list, such as Mark read, Archive or Spam.",
      "The Unread tab above the Inbox shows the messages you have not read.",
    ],
    aliases: ["mark as read", "mark as unread", "unread emails", "star", "important", "archive", "move email", "report spam", "junk", "not spam", "block spam", "bulk", "select many", "multiple emails", "all read", "remove from inbox without deleting", "move to another folder"],
    from: ["labels-folders"], screens: "MailClient (toolbar, Move to, bulk bar, tabs)",
  },
  {
    key: "format-an-email", topic: "mail", title: "Format the text of an email",
    summary: "Bold, lists, links and other formatting.",
    paragraphs: [
      "In the compose window, select your text and use the buttons on the formatting bar.",
      "The bar has bold, italic, underline, strikethrough, heading, bullet list, numbered list, quote, code and link. Clear formatting makes the text plain again.",
      "There is no button for the size of the letters in an email. To make a line bigger, use Heading.",
    ],
    aliases: ["bold", "italic", "underline", "bullet points", "numbered list", "insert link", "hyperlink", "heading", "font", "formatting", "add a list", "add a numbered list"],
    from: ["compose"], screens: "RichTextEditor",
  },
  {
    key: "profile-name-and-photo", topic: "account", title: "Change your name, phone number or profile photo",
    summary: "What you can change on your Profile page.",
    steps: [
      "Choose your account button at the top right, then Profile. It is also under Settings in the Mail sidebar.",
      "Change your Display name or Phone number under Personal details.",
      "Choose Save.",
    ],
    paragraphs: [
      "You cannot upload a profile photo yet. Zoiko Mail shows your initials instead.",
      "Your display name is shown on mail you send and across the workspace.",
      "Your role and your sign-in address are set by your workspace administrator. Ask them if your email address has to change.",
    ],
    aliases: ["profile photo", "profile picture", "avatar", "change my photo", "upload picture", "display name", "change my name", "edit profile", "phone number", "change my email address", "personal details", "name spelled wrong"],
    from: [], screens: "ProfileSettings, TopBar account menu",
  },
  {
    key: "sign-out", topic: "account", title: "Sign out, or switch workspace",
    summary: "End your session here or on every device.",
    steps: [
      "Choose your account button at the top right.",
      "Choose Sign out to leave on this device.",
      "If you left yourself signed in on another device, choose Sign out everywhere. It ends every session on every browser and device.",
      "If you belong to more than one workspace, choose Switch workspace in the same menu.",
    ],
    aliases: ["log out", "logout", "logoff", "sign off", "sign out of all devices", "lost phone", "switch workspace", "change workspace", "change account"],
    from: ["signature-signin"], screens: "TopBar account menu, ProfileSettings",
  },
  {
    key: "notifications-and-digest", topic: "account", title: "Notifications and the daily digest",
    summary: "See what is new, and turn the daily summary on or off.",
    paragraphs: [
      "The bell at the top of the page lists your notifications.",
      "To turn the daily digest on or off, open Mailbox Preferences under Settings and find Notifications. Send a digest now makes one straight away.",
      "Calendar Settings has which calendar changes you are told about.",
      "Desktop notifications in the browser are not available yet.",
    ],
    aliases: ["notification", "alerts", "bell", "daily digest", "digest", "turn off notifications", "mute", "push notifications", "desktop notifications"],
    from: [], screens: "TopBar bell, MailboxPreferences (Notifications)",
  },
  {
    key: "send-from-another-address", topic: "mail", title: "Send from another address",
    summary: "Choose which address a message comes from.",
    steps: [
      "Open Compose.",
      "Choose the address in From. The list has the addresses you are allowed to send from.",
      "To see all of them, open Sender Identities under Settings in the Mail sidebar.",
    ],
    paragraphs: ["You cannot add an address yourself. Ask your workspace administrator for permission to send from one."],
    aliases: ["sender identity", "sender identities", "from address", "alias", "send as", "different email address", "change sender"],
    from: [], screens: "ComposeModal (From), SenderIdentities",
  },
  {
    key: "share-your-calendar", topic: "calendar", title: "Share your calendar",
    summary: "Choose who can see one of your calendars.",
    steps: [
      "Open Calendar, then Shared Calendars.",
      "Choose Share a calendar.",
      "Pick the calendar and choose who can see it.",
    ],
    paragraphs: ["Calendars that colleagues share with you are listed on the same page."],
    aliases: ["share calendar", "share my calendar", "shared calendar", "give access to my calendar", "see a colleague's calendar", "access to my calendar"],
    from: ["calendar-settings"], screens: "SharedCalendarsPage, SharingDialogs",
  },
  {
    key: "change-or-delete-an-event", topic: "calendar", title: "Change or delete a calendar event",
    summary: "Edit an event you made, or remove it.",
    steps: [
      "Open Calendar and choose the event.",
      "To change it, edit the title, the time or the people, then choose Save changes.",
      "To remove it, choose Delete and then Yes, delete. Invited people who are in your workspace are told that it is cancelled. Tell anybody outside your workspace yourself.",
    ],
    aliases: ["edit event", "edit meeting", "reschedule meeting", "move meeting", "cancel meeting", "cancel event", "delete event", "delete meeting", "add people to a meeting", "add another person to a meeting"],
    from: [], screens: "EventDialog",
  },
  {
    key: "add-and-finish-tasks", topic: "work", title: "Add, change and finish a task",
    summary: "Make a task without an email, and mark it complete.",
    steps: [
      "Open Tasks and choose New task.",
      "Type a title, then set the person, the due date and the priority.",
      "Choose Create task.",
      "When the work is done, open the task and choose Mark complete. Reopen brings it back.",
      "To remove a task, open it and choose Delete task.",
    ],
    aliases: ["new task", "add task", "create task", "to do", "complete task", "finish task", "mark as done", "close task", "delete task", "edit task", "task priority", "assign a task"],
    from: ["tasks"], screens: "TasksPage, TaskDialogs, TaskDetailPanel",
  },
  {
    key: "change-or-delete-a-contact", topic: "work", title: "Edit, delete or favourite a contact",
    summary: "Change a contact's details, remove it, or put it in a group.",
    steps: [
      "Open Contacts and choose the person.",
      "To change the details, choose Edit.",
      "To remove the contact, choose More and then Delete contact.",
      "To keep somebody close at hand, choose More and then Add to Favourites.",
      "To put a contact in a group such as Clients, choose Edit and add the group there.",
    ],
    aliases: ["edit contact", "update contact", "delete contact", "remove contact", "favourite", "favorite", "contact group", "group of contacts", "make contact shared"],
    from: ["contacts"], screens: "ContactDetails, ContactsPage, ContactDialog",
  },
  {
    key: "add-to-the-work-graph", topic: "work", title: "Add a commitment, decision or dependency",
    summary: "Record something in the Work Graph.",
    steps: [
      "Open Work Graph and choose Commitments, Decisions or Dependencies.",
      "For something somebody owes, choose New commitment.",
      "For something that was decided, choose Record decision.",
      "For something that is waiting on something else, choose Add dependency.",
      "Fill in the details and save.",
    ],
    aliases: ["new commitment", "create commitment", "record decision", "add decision", "add dependency", "blocked", "work graph item", "track a promise", "something a person promised"],
    from: ["work-graph"], screens: "components/workgraph",
  },
  {
    key: "dark-mode", topic: "mail", title: "Turn dark mode on or off",
    summary: "Switch between the light and dark look.",
    paragraphs: [
      "Use the Dark or Light button at the top of the page to change how Zoiko Mail looks.",
      "The choice is remembered in that browser.",
    ],
    aliases: ["dark mode", "dark theme", "light mode", "light theme", "night mode", "theme", "appearance", "black background", "change colour", "change color", "screen too bright"],
    from: [], screens: "TopBar ThemeToggle, MailboxPreferences (Appearance)",
  },
  {
    key: "stop-unwanted-mail", topic: "mail", title: "Stop unwanted email, or block a sender",
    summary: "What you can do about spam today.",
    paragraphs: [
      "You cannot block a sender in Zoiko Mail yet, and there is no unsubscribe button.",
      "To deal with an unwanted email, open it, choose Move to and pick Spam.",
      "If a message landed in Spam by mistake, open Spam, tick the message and choose Not spam.",
      "Do not reply to a suspicious message or open its links.",
    ],
    aliases: ["block", "block sender", "block someone", "block an email address", "unsubscribe", "unwanted mail", "too many spam mails", "stop spam", "not spam", "junk mail", "keep getting junk"],
    from: [], screens: "MailClient (Move to, bulk Spam, Not spam)",
  },
  {
    key: "disconnect-a-mailbox", topic: "connections", title: "Disconnect a Gmail or Microsoft 365 mailbox",
    summary: "Stop Zoiko Mail reading a mailbox you connected.",
    steps: [
      "Under Settings, open Connected Mailboxes.",
      "Choose the mailbox you want to disconnect.",
      "Choose Disconnect, then confirm with Disconnect.",
    ],
    paragraphs: [
      "Zoiko Mail stops reading new mail from that mailbox straight away. Nothing in your Gmail or Microsoft 365 mailbox is changed or deleted.",
      "You can connect the mailbox again at any time.",
    ],
    aliases: ["disconnect", "disconnect gmail", "disconnect outlook", "unlink gmail", "unlink my mailbox", "remove connected mailbox", "stop syncing", "revoke access"],
    from: [], screens: "ConnectedMailboxes; connector.service disconnect",
  },
  {
    key: "not-available-yet", topic: "mail", title: "Features that are not available yet",
    summary: "Features people ask for that are not in the app today.",
    paragraphs: [
      "You cannot set an automatic reply, such as an out of office or vacation message, yet.",
      "You cannot undo or recall an email after it has been sent. To give yourself time, use Schedule send.",
      "You cannot make mail rules or automatic filters yet.",
      "You cannot import or export mail from Settings yet.",
      "You cannot forward all your mail to another address automatically yet. You can forward one message at a time.",
      "Read receipts are not available.",
      "Zoiko Mail does not show who is online.",
      "Events that repeat cannot be created in Calendar yet.",
    ],
    aliases: ["out of office", "auto reply", "automatic reply", "vacation", "undo send", "unsend", "recall email", "rules", "filters", "export mail", "read receipt", "has my email been read", "recurring event", "repeat event", "weekly meeting", "missing features", "coming soon", "did someone read my email", "unsend a message", "recurring meeting", "repeating meeting", "automatic forwarding", "forward all mail"],
    from: [], screens: "Searched the screens and the API for each; SHOW_COMING_SOON is off",
  },
];

export const PRODUCT_GUIDES = GUIDES.map(({ key, topic, title, summary, paragraphs = [], steps = [], aliases, from, screens }, i) => ({
  key,
  kind: "GUIDE" as const,
  topic,
  displayRank: (i + 1) * 10,
  title,
  summary,
  body: { paragraphs, steps, aliases, linkKeys: ["sign_in" as const] },
  evidence: `${from.length ? `Help centre: ${from.join(", ")}. ` : ""}Screens: ${screens}.`,
}));

/** Help centre articles covered elsewhere in the starter wording. */
export const COVERED_ELSEWHERE = { "not-arriving": "cannot-receive" };
