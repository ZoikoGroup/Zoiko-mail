# Running, approving and embedding the public chatbot

The chatbot is off unless `PUBLIC_ALET_ENABLED=true` is set for the API.

## Try it on your computer

1. Add `PUBLIC_ALET_ENABLED=true` to `Backend/.env`.
2. In `Backend`, run `npx prisma migrate deploy`.
3. In `Backend`, run `npm run alet:import -- --demo`. This shows the draft wording without review, and works on a local database only.
4. Start the API and the web app as usual, then open `http://localhost:3000/login`.

The button appears on `/login`, `/help`, `/privacy`, `/terms` and `/accessibility`. On a phone's sign-in page it sits below the form.

## Approve the wording

1. On the server, run `npm run alet:import`. It adds the wording as drafts, which visitors cannot see.
2. In the staff console, open **Public Chatbot**.
3. Check each draft against production, edit it if needed, and send it for review.
4. A super admin who neither wrote nor submitted it approves it, then publishes it.

**Withdraw** removes one item at once. **Stop chatbot** hides the whole chat without a restart. Only a super admin can restart it.

## Settings

| Setting | Where | Meaning |
|---|---|---|
| `PUBLIC_ALET_ENABLED` | API | Turns the chatbot on |
| `PUBLIC_ALET_NAME` | API | Public name, "Alet™" by default |
| `PUBLIC_ALET_SUPPORT_EMAIL` | API | Support address, support@zoikomail.com by default |
| `PUBLIC_ALET_SALES_EMAIL` | API | Optional. Without it, the chat says no sales contact is published |
| `PUBLIC_ALET_PRICING_URL` | API | Optional https page. Without it, the chat says prices are not published |
| `ALET_EMBED_ORIGINS` | Web app, **when it is built** | Websites allowed to show the chat, separated by commas |

## Add it to the website

1. Build the web app with the website's exact addresses, for example `ALET_EMBED_ORIGINS=https://www.example.com,https://example.com`.
2. Add this before `</body>` on the website, with the app's own address in place of `APP-ADDRESS`:

```html
<script async src="https://APP-ADDRESS/alet-widget.js" data-contact="mailto:support@zoikomail.com"></script>
<noscript><a href="mailto:support@zoikomail.com">Contact Zoiko Mail</a></noscript>
```

3. If the website has a content security policy, allow `https://APP-ADDRESS` in `script-src` and `frame-src`.

The chat runs in a frame on the app's address, so the website's scripts cannot read it. If it cannot load within 15 seconds, or is switched off, the website shows the contact link instead.
