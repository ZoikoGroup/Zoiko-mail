# Running, approving and embedding the public chatbot

The chatbot is off unless `PUBLIC_ALET_ENABLED=true` is set for the API.

## Try it on your computer

1. Add `PUBLIC_ALET_ENABLED=true` to `Backend/.env`.
2. In `Backend`, run `npx prisma migrate deploy`.
3. In `Backend`, run `npm run alet:import -- --demo`. This shows the draft wording without review, and works on a local database only. With `NODE_ENV=production` the API never shows wording that nobody approved, however it got into the database.
4. In `Backend`, run `npm run alet:model` once. It downloads the search model (about 35 MB) and the voice that reads answers aloud (about 95 MB).
5. Start the API and the web app as usual, then open `http://localhost:3000` while signed out.

The button appears on the welcome page (`/`, for visitors who are not signed in), `/help`, `/privacy`, `/terms`, `/accessibility` and the sign-in pages (`/login`, `/login/admin`). On a phone's sign-in page it sits below the form, so it never covers it. After sign-in it is on the dashboard and the mail, owner and admin pages, also on `/mail/alet` beside Alet AI's own chat. It is the same public chat there: it is given no sign-in token and cannot open a mailbox. Each person's history is kept apart in their browser. The open window is 360 to 440 pixels wide and at most 760 high, and ends below the page's own top bar; on a phone it fills the screen.

## Approve the wording

1. On the server, run `npm run alet:import`. It adds the wording as drafts, which visitors cannot see.
2. In the staff console, open **Public Chatbot**.
3. Check each draft against production and edit it if needed. Name the team or person responsible, then send it for review. It also needs a review-by date before it can be approved.
4. A super admin who neither wrote nor submitted it approves it, then publishes it.

**Withdraw** removes one item at once. You can name another published item to send visitors to instead. **Stop chatbot** hides the whole chat without a restart. Only a super admin can restart it.

## Settings

| Setting | Where | Meaning |
|---|---|---|
| `PUBLIC_ALET_ENABLED` | API | Turns the chatbot on |
| `PUBLIC_ALET_NAME` | API | Public name, "Alet™" by default |
| `PUBLIC_ALET_SUPPORT_EMAIL` | API | Support address, support@zoikomail.com by default |
| `PUBLIC_ALET_SALES_EMAIL` | API | Optional. Without it, the chat says no sales contact is published |
| `PUBLIC_ALET_PRICING_URL` | API | Optional https page. Without it, the chat says prices are not published |
| `PUBLIC_ALET_PRIVACY_EMAIL` | API | Optional. Privacy contact shown in the chat. Without it, the support address is shown |
| `PUBLIC_ALET_STATUS_URL` | API | Optional https address of a public status page. Without it, no link is shown |
| `PUBLIC_ALET_PRODUCT_URL` | API | Optional https address of the official product page. Without it, no link is shown |
| `PUBLIC_ALET_CONTACT_URL` | API | Optional https address of the official contact page. Without it, no link is shown |
| `PUBLIC_ALET_ABUSE_URL` | API | Optional https address for reporting abuse or a security weakness. Without it, no link is shown |
| `PUBLIC_ALET_SESSION_MINUTES` | API | How long a guest session lasts, from 5 to 1440. **No default:** Privacy decides it. Without it, no session is created and the chat works as normal |
| `PUBLIC_ALET_FORMS` | API | Request forms to show: any of `support,security,sales,privacy`. The sales form also needs `PUBLIC_ALET_SALES_EMAIL` |
| `PUBLIC_ALET_FEEDBACK_ENABLED` | API | Ratings and problem reports |
| `PUBLIC_ALET_MARKETING_OPT_IN` | API | Adds a separate, unticked product-updates choice to the sales form |
| `PUBLIC_ALET_NOTICE_VERSION` | API | Version of the privacy notice a visitor agrees under. Saved with each request |
| `PUBLIC_ALET_NOTICE_DATE` | API | Optional. The day that notice took effect, such as 2027-01-31 |
| `PUBLIC_ALET_RECORD_DAYS` | API | Days a request is kept after it is closed. **No default:** Privacy decides it |
| `PUBLIC_ALET_AI_ENABLED` | API | AI answers, written by Groq only. Needs `GROQ_API_KEY`; nothing is ever sent to OpenAI |
| `GROQ_API_KEY` | API | Used only by this chatbot. Groq's free plan is enough |
| `GROQ_MODEL` | API | `openai/gpt-oss-120b` by default, an open model that runs on Groq, not on OpenAI. It must support strict structured output: `openai/gpt-oss-20b` does, the Llama models do not |
| `GROQ_SPARE_MODEL` | API | `qwen/qwen3.8-27b,openai/gpt-oss-20b` by default. Tried in this order while `GROQ_MODEL` is over its limit, because Groq counts each model by itself |
| `PUBLIC_ALET_VOICE_ENABLED` | API | Speaking a question and having answers read aloud. Left out, it is on for development and off in production. Set it to `true` there once Privacy has approved the wording: the browser turns speech into text and may send the sound to its maker, while Zoiko Mail receives only the words. Firefox has no microphone button. Answers are read by one female voice (Kokoro, `af_heart`) that runs on this server in a process of its own, so their text goes to no one. It uses about 500 MB of memory while in use, given back after 15 quiet minutes. Without its files the visitor's browser reads with the clearest female voice it has |
| `PUBLIC_ALET_USAGE_COUNTS` | API | Daily totals of which parts of the chat are used, from a fixed list of names. They hold no words, session or address. Left out, they are on for development and off in production. Set it to `true` there once Privacy has approved them. Totals are deleted after 400 days |
| `PUBLIC_ALET_SPEECH_RATE_LIMIT_MAX` | API | Sentences read aloud per address in each window, 60 if left out |
| `PUBLIC_ALET_WRITING_HELP` | API | Off, and never available in production. No page uses it. It lets the API write emails and answer everyday questions from the AI's own knowledge, without a published source, which the chat inside the mail app did before it was removed |
| `PUBLIC_ALET_AI_DAILY_LIMIT` | API | Most AI questions a day for all visitors, 500 by default |
| `PUBLIC_ALET_AI_SESSION_LIMIT` | API | Most questions in one chat, 20 by default |
| `PUBLIC_ALET_AI_ADDRESS_LIMIT` | API | Most AI questions a day from one address, 60 by default |
| `PUBLIC_ALET_SUBMIT_DAILY_LIMIT` | API | Most a day for all visitors, 300 by default. Counted separately for each form, and for reports |
| `PUBLIC_ALET_SUBMIT_RATE_LIMIT_MAX` | API | Most submissions a minute from one address, 10 by default |
| `ALET_EMBED_ORIGINS` | Web app, **when it is built** | Websites allowed to show the chat, separated by commas. In development every port of this computer is allowed as well |

Forms, ratings and AI answers all need `PUBLIC_ALET_SESSION_MINUTES` and `PUBLIC_ALET_NOTICE_VERSION`. Forms and ratings also need `PUBLIC_ALET_RECORD_DAYS` and `ENCRYPTION_KEY`. The API refuses to start if one is missing.

The staff page's **What is on and what is missing** table shows the state of each part. Staff can stop AI answers, ratings, one screen or one form there, without a restart. **Links visitors can be given** does the same for a single link that is wrong or broken.

## Guest sessions

When a session length is set, opening the chat creates a random code. The database keeps a hash of the code, the language, two times and a count of questions, and nothing about the visitor. Clearing the chat deletes the record. Expired records are deleted within about a minute.

Conversations are kept in the visitor's own browser (`zoiko-alet-history` in local storage, followed by the person's id after sign-in) for one year after their last question, at most 200 of them. The API never receives them to keep. Forms, unsent words, searches and session codes are not written down. An older answer is shown only if the guides it came from are still published. **End and clear** deletes them all. The privacy notice must be approved with this in it before launch. The length is `HISTORY_DAYS` in `Frontend/components/public-alet/history.ts`.

A question whose connection is lost is still answered. For five minutes, the same session can ask what became of it, and the chat does that before it sends the question again. Pressing Stop does end it. Nothing is written to the database for this.

## Requests and reports

Turn a form on only when a team has agreed to answer it. The visitor reviews exactly what will be sent and ticks a box before anything is saved. Contact details and messages are encrypted. However often a request is sent, it is saved once.

- Requests appear under **Requests and reports** in the staff console. Opening one is recorded.
- Only a super admin can open privacy requests and safety reports.
- Closing a request needs a short outcome. The kept period starts then, so **open requests are never deleted**. The change history records how many old ones were deleted, not which.
- A super admin can delete a request for good, with a reason. The change history keeps the reference and the reason only.
- The team is also told by email that something arrived, without its contents, if system mail is on.

## Plans, provider support and service status

These are records in the staff console, approved by two people like any guide. AI never writes them. An item can also name a feature it depends on, and is hidden while that feature is off.

- **Plan and price:** one item for each plan, market and billing period. A blank price shows "Contact sales". A price of zero needs its terms.
- **Provider support:** one item for each goal and provider. Without one, visitors see "Not verified".
- **Service status:** confirms how each part is working, for up to 24 hours. When it runs out, visitors see that the status cannot be verified, so somebody has to renew it. Mark a part that this service does not have as "Not offered", and it is hidden.
- **Incident or maintenance:** publish a new version of the same item for each update, so visitors see its history. It lasts up to 60 days.

Nothing here watches the service. A person must publish each change.

## AI answers

The AI sees only published guides and trust statements. Each sentence is checked against the source it names, including limits such as "planned", "in beta" or a plan name. If one fails, none are shown. General background is labelled as not being about Zoiko Mail. Questions about prices, status, accounts, people and personal data go to a fixed screen without using AI.

Before turning it on:

1. Get the provider and its data terms approved, and update the privacy notice.
2. Revise and approve the `public-chat-privacy` trust statement. Its draft says that the chat only searches guides, which stops being true with AI answers or forms.
3. Set the key in a test environment with the approved wording, and run `npm run alet:eval -- --live`. It costs a little money. Read every answer it prints.
4. Set a spending limit at the provider too.

A question that was already answered in the last day, by anybody, gets the same answer without asking the provider again. These answers are in memory only, at most 500. The question is not kept: its place is a code made with a secret that is new each time the API starts. Publishing, withdrawing or switching off anything makes every kept answer unused, and replies from the mail app's writing helper are never kept.

`npm run alet:eval` without `--live` is free and checks the routing rules only.

### How an answer is made (RAG)

1. **Route.** Prices, status, accounts, people and data requests go to their own screen, without AI.
2. **Find.** The question is searched for in two ways: by its words, and by its meaning. The two lists are combined and the best four items are kept.
3. **Write.** The AI sees only those published items and must name its source for each sentence.
4. **Check.** Each sentence is compared with its source. One that is only too loose is replaced by the published sentence it was about. If any other fails, none is shown and the visitor gets the guides instead.
5. **Check again.** A source withdrawn in the meantime cancels the answer.

Searching by meaning uses a small model that runs inside the API, so no question is sent anywhere to be searched for. Its index, `public_alet_search_passages`, holds published guides and trust statements only: the database refuses anything else, and removes passages when an item is withdrawn or replaced. The API updates it when something is published, at start-up and every minute. Without the model files, search works by words only. The Docker image already contains them. Allow about 200 MB more memory for the API.

`npm run alet:eval` shows, without using AI, whether reworded questions find the right guide. `npm run alet:eval -- --wide` does the same for every example question in `public-alet.examples.ts` (about 1,250), each with a typing mistake. Those examples help to choose a guide or a fixed screen; they are never shown, never sent to the AI and never a source of a fact. Add the questions visitors really ask there. To see how the chatbot does on questions it has not seen, add the path of a text file of new ones to the command.

When no model can answer, the chat replies with the matching part of the closest published guide, word for word.

## Pilot and rollback

1. Start on one page or website, with AI and forms off.
2. Turn on one part at a time. Check the staff page every day: requests waiting, ratings, and items about to expire.
3. Before launch, practise each failure: stop AI answers, withdraw a guide, let the service status run out, and stop the whole chatbot. Each should leave the contact link.

To roll back, use **Stop** beside the part, or **Stop chatbot**. It takes effect at once. If the staff console is unavailable, set `PUBLIC_ALET_ENABLED=false` and restart the API. Neither deletes any requests.

## Change what the chat says

- **Guides, trust statements, plans and status:** in the staff console, with approval.
- **How to use the product:** `Backend/scripts/public-alet-product-guides.ts`, a public copy of the Help centre and the signed-in Alet's guide. The two assistants share no data. A test fails when a Help centre article has no guide there. An import adds new guides only; change an existing one in the staff console. On your own computer, `--demo` also updates demo wording that nobody has reviewed.
- **Buttons, headings and messages:** `Frontend/components/public-alet/text.ts`.

## Run the checks

```
cd Backend
npx vitest run tests/public-alet.test.ts tests/public-alet-features.test.ts
```

```
cd Frontend
npx playwright test e2e/public-alet.spec.ts e2e/public-alet-features.spec.ts
```

The second needs the web app built and running with `ALET_EMBED_ORIGINS=http://localhost:3300`, and Playwright's browser installed. It includes an accessibility check of the main screens on desktop and at 320px. These checks do not run on GitHub, because automated checks are turned off for this project.

## Add it to the website

1. Build the web app with the website's exact addresses, for example `ALET_EMBED_ORIGINS=https://www.example.com,https://example.com`.
2. Add this before `</body>` on the website, with the app's own address in place of `APP-ADDRESS`:

```html
<script async src="https://APP-ADDRESS/alet-widget.js" data-contact="mailto:support@zoikomail.com"></script>
<noscript><a href="mailto:support@zoikomail.com">Contact Zoiko Mail</a></noscript>
```

3. If the website has a content security policy, allow `https://APP-ADDRESS` in `script-src` and `frame-src`.

The chat runs in a frame on the app's address, so the website's scripts cannot read it. If it cannot load within 15 seconds, or is switched off, even while open, the website shows the contact link instead.
