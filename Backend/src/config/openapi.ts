const jsonBody = (schema: Record<string, unknown>) => ({ required: true, content: { "application/json": { schema } } });
const bearer = [{ bearerAuth: [] }];
const ok = (description: string) => ({ description });

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Zoiko Mail API",
    version: "1.0.0",
    description:
      "Multi-tenant Zoiko Mail API. Tenant context is always derived from the verified access token. " +
      "**Idempotency (section 7).** Every side-effecting request to a tenant-scoped endpoint must carry an " +
      "`Idempotency-Key` header. Records are scoped to tenant + actor + endpoint family + key and held for " +
      "24 hours: repeating a request with the same key and the same payload returns the original response " +
      "(with `Idempotent-Replay: true`), while the same key with a different payload is refused with 409 " +
      "`IDEMPOTENCY_PAYLOAD_MISMATCH`. A request that fails releases its key, so the same key may be retried. " +
      "Unauthenticated endpoints, the platform support console and signature-verified provider callbacks are " +
      "outside the contract: the first two have no tenant to scope a record to, and callbacks deduplicate on " +
      "the provider's own event id.",
  },
  servers: [{ url: "http://localhost:5000", description: "Local development" }],
  tags: ["System", "Authentication", "Users", "Tenants", "Memberships", "Policies", "Mail", "Messages", "Threads", "Participants", "Domains", "AI", "Actions", "Tasks", "Notifications", "Integrations", "Connectors", "Delivery Protection", "Lifecycle", "Support", "Audit", "Billing", "Public Alet"].map((name) => ({ name })),
  paths: {
    "/api/health": {
      get: { tags: ["System"], summary: "Health check", responses: { "200": ok("API is healthy") } },
    },
    "/api/ready": {
      get: { tags: ["System"], summary: "Database and local-storage readiness check", responses: { "200": ok("API dependencies are ready"), "500": ok("A required dependency is unavailable") } },
    },
    "/api/metrics": {
      get: {
        tags: ["System"], summary: "Prometheus metrics protected by x-operations-key",
        responses: { "200": { description: "Prometheus text exposition" }, "401": { description: "Operations authentication required" } },
      },
    },
    "/api/provider-mail/health": {
      get: {
        tags: ["System"], summary: "Inspect or probe IMAP/SMTP connectivity using x-operations-key",
        parameters: [
          { name: "x-operations-key", in: "header", required: true, schema: { type: "string" } },
          { name: "probe", in: "query", schema: { type: "boolean", default: false } },
        ],
        responses: { "200": ok("Safe provider status returned"), "401": { description: "Operations authentication required" }, "503": { description: "Provider is unconfigured or unavailable" } },
      },
    },
    "/api/provider-mail/sync": {
      post: {
        tags: ["System"], summary: "Queue an idempotent IMAP metadata sync for the configured tenant",
        parameters: [{ in: "header", name: "x-operations-key", required: true, schema: { type: "string" } }],
        responses: { "202": { description: "Sync queued" }, "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/auth/register": {
      post: {
        tags: ["Authentication"], summary: "Register a user and tenant",
        requestBody: jsonBody({ $ref: "#/components/schemas/RegisterRequest" }),
        responses: { "201": ok("User, tenant, OWNER membership and session created"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/auth/create-workspace": {
      post: {
        tags: ["Authentication"], summary: "Create a workspace for a pending (identity-only) user", security: bearer,
        description: "Send the pendingToken returned by POST /register as a Bearer token. Creates the Tenant + OWNER membership and returns a full session.",
        requestBody: jsonBody({
          type: "object",
          required: ["tenantName", "planCode"],
          properties: {
            tenantName: { type: "string", example: "Acme Inc" },
            planCode: { type: "string", example: "free" },
          },
        }),
        responses: {
          "201": ok("Tenant, OWNER membership and session created"),
          "401": { $ref: "#/components/responses/Unauthorized" },
          "409": { $ref: "#/components/responses/Conflict" },
        },
      },
    },

    "/api/v1/auth/verify-otp": {
      post: {
        tags: ["Authentication"], summary: "Verify the email OTP for a pending user", security: bearer,
        description: "Send the pendingToken from POST /register as a Bearer token. On success the user becomes ACTIVE and emailVerifiedAt is set; a refreshed pending token is returned.",
        requestBody: jsonBody({ type: "object", required: ["code"], properties: { code: { type: "string", example: "123456" } } }),
        responses: { "200": ok("Email verified; refreshed pending token returned"), "400": { $ref: "#/components/responses/ValidationError" }, "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/auth/resend-otp": {
      post: {
        tags: ["Authentication"], summary: "Resend the email OTP for a pending user", security: bearer,
        description: "Send the pendingToken from POST /register as a Bearer token. Rate-limited by cooldown and hourly cap.",
        responses: { "200": ok("Code resent"), "401": { $ref: "#/components/responses/Unauthorized" }, "429": ok("Cooldown or hourly limit reached") },
      },
    },

    "/api/v1/auth/login": {
      post: {
        tags: ["Authentication"], summary: "Login or request tenant selection",
        requestBody: jsonBody({ $ref: "#/components/schemas/LoginRequest" }),
        responses: { "200": ok("Session or tenant selection returned"), "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },

    "/api/v1/auth/select-workspace": {
      post: {
        tags: ["Authentication"], summary: "Complete login by selecting a workspace",
        description: "Second half of the split login flow. Called after POST /auth/login returned state WORKSPACE_SELECTION with a selectionToken. Client passes back the selectionToken plus the chosen tenantId; the server issues a full session without asking for the password again. The selection token expires in ~15 minutes. Response state mirrors the second half of /auth/login: typically SIGNED_IN, but MEMBERSHIP_SUSPENDED / WORKSPACE_SUSPENDED / WORKSPACE_DELETING are also possible depending on the picked workspace's status.",
        requestBody: jsonBody({
          type: "object",
          required: ["selectionToken", "tenantId"],
          properties: {
            selectionToken: { type: "string", description: "Short-lived JWT from the /auth/login WORKSPACE_SELECTION response" },
            tenantId: { type: "string", format: "uuid", description: "One of the workspace IDs returned in the login response" },
          },
        }),
        responses: {
          "200": ok("Session issued, or another auth state returned based on the picked workspace"),
          "400": { $ref: "#/components/responses/ValidationError" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
        },
      },
    },

    "/api/v1/auth/step-up": {
      post: {
        tags: ["Authentication"],
        summary: "Re-authenticate for a high-risk action",
        description:
          "Security §5 / AC-003. Verifies the password again and returns a short-lived token; send it back as the x-step-up-token header on the privileged request. Bound to the caller and the workspace, so a step-up taken in one cannot authorise an action in another. Both success and failure are audited.",
        operationId: "stepUp",
        security: bearer,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["password"], properties: { password: { type: "string" } } },
              example: { password: "CorrectHorseBattery1!" },
            },
          },
        },
        responses: {
          "200": ok("Step-up token issued"),
          "401": { $ref: "#/components/responses/Unauthorized" },
          "409": ok("The account signs in with Google and has no password to confirm"),
          "429": ok("Too many attempts"),
        },
      },
    },
    "/api/v1/auth/forgot-password": {
      post: {
        tags: ["Authentication"], summary: "Request a password reset code",
        description: "Always returns 200 with a generic message regardless of whether the email exists (no user enumeration). If the account exists, a single-use reset code is emailed. Rate-limited by cooldown and hourly cap.",
        requestBody: jsonBody({
          type: "object", required: ["email"],
          properties: { email: { type: "string", format: "email" } },
        }),
        responses: { "200": ok("Generic acceptance message returned"), "429": ok("Too many requests") },
      },
    },
    "/api/v1/auth/reset-password": {
      post: {
        tags: ["Authentication"], summary: "Reset the password using the emailed code",
        description: "Verifies the single-use PASSWORD_RESET code, sets the new password, and revokes all of the user's refresh tokens across every tenant. Errors are generic to avoid email enumeration.",
        requestBody: jsonBody({
          type: "object", required: ["email", "code", "newPassword"],
          properties: {
            email: { type: "string", format: "email" },
            code: { type: "string", example: "123456" },
            newPassword: { type: "string", format: "password", minLength: 8 },
          },
        }),
        responses: { "200": ok("Password reset; existing sessions revoked"), "400": { $ref: "#/components/responses/ValidationError" }, "409": { $ref: "#/components/responses/Conflict" }, "429": ok("Too many requests") },
      },
    },
    "/api/v1/auth/refresh": {
      post: {
        tags: ["Authentication"], summary: "Rotate refresh token",
        requestBody: jsonBody({ $ref: "#/components/schemas/RefreshTokenRequest" }),
        responses: { "200": ok("New access and refresh tokens"), "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/auth/logout": {
      post: {
        tags: ["Authentication"], summary: "Revoke one refresh token",
        requestBody: jsonBody({ $ref: "#/components/schemas/RefreshTokenRequest" }),
        responses: { "200": ok("Logged out") },
      },
    },
    "/api/v1/auth/me": {
      get: { tags: ["Authentication"], summary: "Get current session", security: bearer, responses: { "200": ok("Current session data") } },
    },
    "/api/v1/auth/change-password": {
      post: {
        tags: ["Authentication"], summary: "Change password and revoke refresh sessions", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/ChangePasswordRequest" }),
        responses: { "200": ok("Password changed"), "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/auth/logout-all": {
      post: { tags: ["Authentication"], summary: "Revoke all refresh sessions in this tenant", security: bearer, responses: { "200": ok("Sessions revoked") } },
    },
    "/api/v1/users/me": {
      get: { tags: ["Users"], summary: "Get own profile", security: bearer, responses: { "200": ok("Profile returned") } },
      patch: {
        tags: ["Users"], summary: "Update own profile", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/UpdateProfileRequest" }),
        responses: { "200": ok("Profile updated"), "400": { $ref: "#/components/responses/ValidationError" } },
      },
    },
    "/api/v1/tenants/current": {
      get: { tags: ["Tenants"], summary: "Get JWT tenant settings", security: bearer, responses: { "200": ok("Tenant returned") } },
      patch: {
        tags: ["Tenants"], summary: "Update tenant settings (OWNER/ADMIN)", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/UpdateTenantRequest" }),
        responses: { "200": ok("Tenant updated"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/tenants/usage": {
      get: {
        tags: ["Tenants"], summary: "Workspace usage analytics (OWNER/ADMIN)", security: bearer,
        parameters: [
          { name: "days", in: "query", schema: { type: "integer", minimum: 1, maximum: 365, default: 30 } },
        ],
        responses: { "200": ok("Usage metrics returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/tenants/settings/general": {
      get: {
        tags: ["Tenants"], summary: "Get general workspace settings with defaults (OWNER/ADMIN)", security: bearer,
        responses: { "200": ok("General settings returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
      patch: {
        tags: ["Tenants"], summary: "Update general workspace settings (merged; OWNER/ADMIN)", security: bearer,
        requestBody: jsonBody({
          type: "object",
          properties: {
            emailNotifications: { type: "boolean" },
            digestFrequency: { type: "string", enum: ["daily", "weekly", "none"] },
            theme: { type: "string", enum: ["light", "dark", "system"] },
          },
          anyOf: [{ required: ["emailNotifications"] }, { required: ["digestFrequency"] }, { required: ["theme"] }],
        }),
        responses: {
          "200": ok("General settings updated"),
          "400": { $ref: "#/components/responses/ValidationError" },
          "403": { $ref: "#/components/responses/Forbidden" },
        },
      },
    },
    "/api/v1/membership/members": {
      get: { tags: ["Memberships"], summary: "List members (OWNER/ADMIN)", security: bearer, responses: { "200": ok("Members returned") } },
      post: {
        tags: ["Memberships"], summary: "Add an existing registered user", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/AddMemberRequest" }),
        responses: { "201": ok("Membership created"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/membership/members/{membershipId}": {
      parameters: [{ $ref: "#/components/parameters/MembershipId" }],
      patch: {
        tags: ["Memberships"], summary: "Update role or status", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/UpdateMemberRequest" }),
        responses: { "200": ok("Membership updated"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: { tags: ["Memberships"], summary: "Soft-remove a member", security: bearer, responses: { "200": ok("Membership removed"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/membership/invitations": {
      post: {
        tags: ["Memberships"], summary: "Create or rotate a time-limited invitation", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/AddMemberRequest" }),
        responses: { "201": ok("Invitation created; raw token is returned once"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/membership/invitations/lookup": {
      post: {
        tags: ["Memberships"], summary: "Look up an invitation by its token (public, rate limited)",
        description: "Sent with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The token travels in the body so it stays out of URLs and logs.",
        requestBody: jsonBody({ type: "object", required: ["token"], properties: { token: { type: "string", minLength: 16, maxLength: 512 } } }),
        responses: {
          "200": {
            description: "Invitation found",
            content: { "application/json": { schema: { type: "object", properties: { email: { type: "string", format: "email" }, tenantName: { type: "string" }, role: { $ref: "#/components/schemas/MembershipRole" }, needsPassword: { type: "boolean" }, alreadyAccepted: { type: "boolean" } } } } },
          },
          "401": ok("Invalid invitation"),
          "410": ok("Invitation expired"),
          "429": ok("Too many requests"),
        },
      },
      get: {
        tags: ["Memberships"], summary: "Look up an invitation by its token in the query (kept for old clients; prefer POST)",
        parameters: [{ name: "token", in: "query", required: true, schema: { type: "string", minLength: 16, maxLength: 512 } }],
        responses: { "200": ok("Invitation found"), "401": ok("Invalid invitation"), "410": ok("Invitation expired"), "429": ok("Too many requests") },
      },
    },
    "/api/v1/membership/invitations/claim": {
      post: {
        tags: ["Memberships"], summary: "Set the password for an invited account and accept the invitation (public, rate limited)",
        requestBody: jsonBody({
          type: "object", required: ["invitationToken", "password"],
          properties: {
            invitationToken: { type: "string", minLength: 16, maxLength: 512 },
            password: { type: "string", minLength: 12, maxLength: 200, description: "At least 12 characters, with an uppercase letter, a lowercase letter and a number" },
          },
        }),
        responses: {
          "200": {
            description: "Password set and membership activated",
            content: { "application/json": { schema: { type: "object", properties: { email: { type: "string", format: "email" }, membership: { type: "object" } } } } },
          },
          "400": { $ref: "#/components/responses/ValidationError" },
          "401": ok("Invalid invitation"),
          "409": ok("Already accepted (ALREADY_ACCEPTED) or the email already has an account, which must sign in and accept instead (ACCOUNT_ALREADY_EXISTS)"),
          "410": ok("Invitation expired"),
          "429": ok("Too many requests"),
        },
      },
    },
    "/api/v1/membership/invitations/accept": {
      post: {
        tags: ["Memberships"], summary: "Accept an invitation as its intended authenticated user", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/AcceptInvitationRequest" }),
        responses: { "200": ok("Membership activated"), "401": { $ref: "#/components/responses/Unauthorized" }, "410": ok("Invitation expired") },
      },
    },
    "/api/v1/membership/invitations/{membershipId}": {
      delete: {
        tags: ["Memberships"], summary: "Cancel a pending invitation", security: bearer,
        parameters: [{ $ref: "#/components/parameters/MembershipId" }],
        responses: { "200": ok("Invitation cancelled"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/audit/events": {
      get: {
        tags: ["Audit"], summary: "List audit events (OWNER/ADMIN)", security: bearer,
        parameters: [
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
          { name: "eventType", in: "query", schema: { type: "string" } },
          { name: "actorUserId", in: "query", schema: { type: "string", format: "uuid" } },
          { name: "targetType", in: "query", schema: { type: "string" } },
          { name: "targetId", in: "query", schema: { type: "string" } },
          { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "to", in: "query", schema: { type: "string", format: "date-time" } },
        ],
        responses: { "200": ok("Paginated events returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/policies": {
      get: { tags: ["Policies"], summary: "List versioned tenant policies (OWNER/ADMIN)", security: bearer, responses: { "200": ok("Policies returned") } },
      post: {
        tags: ["Policies"], summary: "Create a new draft policy version (OWNER/ADMIN)", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/CreatePolicyRequest" }),
        responses: { "201": ok("Draft policy created") },
      },
    },
    "/api/v1/policies/evaluate": {
      post: {
        tags: ["Policies"], summary: "Evaluate the active tenant policy; fails closed if none exists", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/EvaluatePolicyRequest" }),
        responses: { "200": ok("ALLOW or DENY decision returned") },
      },
    },
    "/api/v1/policies/retention/preview": {
      post: {
        tags: ["Policies"], summary: "Preview messages eligible under the active retention policy (OWNER)", security: bearer,
        responses: { "200": ok("Retention preview returned"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/policies/retention/execute": {
      post: {
        tags: ["Policies"], summary: "Delete one preview-sized batch of retention-eligible messages (OWNER)", security: bearer,
        responses: { "200": ok("Retention cleanup completed"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/policies/{policyId}": {
      get: {
        tags: ["Policies"], summary: "Get one tenant policy", security: bearer,
        parameters: [{ name: "policyId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Policy returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/policies/{policyId}/activate": {
      post: {
        tags: ["Policies"], summary: "Activate a policy and archive the previous active version", security: bearer,
        parameters: [{ name: "policyId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Policy activated") },
      },
    },
    "/api/v1/mail": {
      get: {
        tags: ["Mail"], summary: "List the current user's mailbox folder", security: bearer,
        parameters: [
          { name: "folder", in: "query", schema: { type: "string", enum: ["DRAFTS", "INBOX", "ARCHIVE", "SENT", "TRASH", "QUARANTINE"], default: "INBOX" } },
          { name: "starredOnly", in: "query", schema: { type: "boolean", default: false } },
          { name: "labelId", in: "query", schema: { type: "string", format: "uuid" } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Mailbox items returned") },
      },
    },
    "/api/v1/participants": {
      get: {
        tags: ["Participants"],
        summary: "List participants the workspace has corresponded with",
        description:
          "API §12. A participant is a normalized person or address inside one workspace, derived from the mail that mentions them. Supports search by address or name, and filtering by kind — INTERNAL_USER for a colleague, GROUP_ADDRESS for a shared mailbox or distribution address, SYSTEM for a no-reply, EXTERNAL_PERSON for everybody else. Merged and deleted rows are history and are not listed.",
        security: bearer,
        parameters: [
          { name: "q", in: "query", schema: { type: "string", maxLength: 200 }, description: "Matches address or display name." },
          {
            name: "type", in: "query",
            schema: { type: "string", enum: ["INTERNAL_USER", "EXTERNAL_PERSON", "GROUP_ADDRESS", "SYSTEM", "UNKNOWN"] },
          },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Participants returned") },
      },
    },
    "/api/v1/participants/{participantId}": {
      get: {
        tags: ["Participants"],
        summary: "Resolve one participant",
        description:
          "The resolution path §12 requires, so a commitment or thread never has to expose an id a client cannot turn into a person. A merged id still resolves: it answers with the surviving row and names the id it was asked about, because that id may be sitting in a client cache and a 404 would make a successful deduplication look like data loss.",
        security: bearer,
        parameters: [{ name: "participantId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("Participant resolved"),
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/participants/{participantId}/threads": {
      get: {
        tags: ["Participants"],
        summary: "Threads this participant appears in (metadata only)",
        description:
          "Metadata only, and that is load-bearing rather than a style note: this read is keyed by somebody else's address, so returning bodies would make it a way to read mail by asking about the person instead of the message (AC-011).",
        security: bearer,
        parameters: [
          { name: "participantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Threads returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/participants/{participantId}/commitments": {
      get: {
        tags: ["Participants"],
        summary: "Commitments owed by or to this participant",
        description:
          "Either side may be somebody outside the workspace, which is what participants exist for: before them a commitment could only be owned by an internal user, so an obligation owed to a customer had nowhere to point.",
        security: bearer,
        parameters: [
          { name: "participantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Commitments returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/threads/{threadId}/participants": {
      get: {
        tags: ["Participants"],
        summary: "Participants on a thread, with the roles they held",
        description:
          "Roles accumulate across the thread — sender, recipient, cc, bcc — so somebody who sent the first message and was copied on the third is both.",
        security: bearer,
        parameters: [{ name: "threadId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Thread participants returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/messages": {
      get: {
        tags: ["Messages"], summary: "List and search messages accessible to the current mailbox", security: bearer,
        parameters: [
          { name: "folder", in: "query", schema: { type: "string", enum: ["DRAFTS", "INBOX", "ARCHIVE", "SENT", "TRASH"] } },
          { name: "q", in: "query", schema: { type: "string", maxLength: 200 } },
          { name: "unreadOnly", in: "query", schema: { type: "boolean", default: false } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Messages returned") },
      },
    },
    "/api/v1/messages/{messageId}": {
      get: {
        tags: ["Messages"], summary: "Get one accessible normalized message", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Message returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/threads": {
      get: {
        tags: ["Threads"], summary: "List normalized conversation threads", security: bearer,
        parameters: [
          { name: "q", in: "query", schema: { type: "string", maxLength: 200 } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
        ],
        responses: { "200": ok("Threads returned") },
      },
    },
    "/api/v1/threads/{threadId}": {
      get: {
        tags: ["Threads"], summary: "Get an authorized thread timeline", security: bearer,
        parameters: [{ name: "threadId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Thread timeline returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/domains": {
      get: { tags: ["Domains"], summary: "List tenant domains with their generated DNS records and readiness", security: bearer, responses: { "200": ok("Domains returned") } },
      post: {
        tags: ["Domains"], summary: "Add a custom domain",
        description: "Generates the ownership token, a DKIM key pair (private half in the secret store) and every required DNS record. With a DNS provider credential the records are published immediately; the first verification is scheduled at once either way.",
        security: bearer,
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["domainName"], properties: {
          domainName: { type: "string", example: "acme.com" },
          dnsProvider: { type: "string", enum: ["MANUAL", "CLOUDFLARE", "GODADDY"] },
          dnsCredentialId: { type: ["string", "null"], format: "uuid" },
          receivingEnabled: { type: "boolean" },
          replaceExistingMx: { type: "boolean" },
          autoActivateSending: { type: "boolean" },
          dmarcPolicy: { type: "string", enum: ["NONE", "QUARANTINE", "REJECT"] },
          dmarcReportEmail: { type: ["string", "null"], format: "email" },
        } } } } },
        responses: { "201": ok("Domain and its DNS records created"), "400": { $ref: "#/components/responses/ValidationError" }, "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/domains/dns-providers": {
      get: { tags: ["Domains"], summary: "List DNS provider credentials (never the secret)", security: bearer, responses: { "200": ok("Credentials returned") } },
      post: {
        tags: ["Domains"], summary: "Connect a DNS provider (step-up)",
        description: "Proves the credential against the provider, then stores it in the secret store. Requires connector.credentials.rotate, which is step-up.",
        security: bearer,
        responses: { "201": ok("Credential connected"), "403": { $ref: "#/components/responses/Forbidden" }, "422": ok("The provider rejected the credential") },
      },
    },
    "/api/v1/domains/dns-providers/{credentialId}/verify": {
      post: { tags: ["Domains"], summary: "Re-verify a stored DNS provider credential", security: bearer, responses: { "200": ok("Credential status updated") } },
    },
    "/api/v1/domains/dns-providers/{credentialId}": {
      delete: { tags: ["Domains"], summary: "Remove a DNS provider credential (step-up)", security: bearer, responses: { "200": ok("Credential removed"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/domains/{domainId}/records": {
      get: { tags: ["Domains"], summary: "The domain's expected DNS records, each with its verification state", security: bearer, responses: { "200": ok("Records returned"), "404": { $ref: "#/components/responses/NotFound" } } },
    },
    "/api/v1/domains/{domainId}/zone-file": {
      get: { tags: ["Domains"], summary: "Download the records as a BIND zone file for import into a DNS host", security: bearer, responses: { "200": { description: "Zone file", content: { "text/plain": { schema: { type: "string" } } } } } },
    },
    "/api/v1/domains/{domainId}/diagnostics": {
      post: { tags: ["Domains"], summary: "Reconcile, publish and verify the domain's records now, and store the check", security: bearer, responses: { "200": ok("DNS diagnostics returned"), "429": ok("Checked a moment ago") } },
    },
    "/api/v1/domains/{domainId}/publish": {
      post: { tags: ["Domains"], summary: "Re-publish every record through the domain's DNS provider", security: bearer, responses: { "200": ok("Publish result returned"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/domains/{domainId}/dkim/rotate": {
      post: { tags: ["Domains"], summary: "Start a DKIM key rotation; the new key signs once its record verifies", security: bearer, responses: { "200": ok("Rotation started"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/domains/{domainId}/checks": {
      get: { tags: ["Domains"], summary: "List tenant-scoped DNS check history", security: bearer, responses: { "200": ok("DNS check history returned"), "404": { $ref: "#/components/responses/NotFound" } } },
    },
    "/api/v1/domains/{domainId}/activate": {
      post: { tags: ["Domains"], summary: "Enable sending after TXT, SPF, DKIM and DMARC pass", security: bearer, responses: { "200": ok("Domain sending activated"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/domains/{domainId}/deactivate": {
      post: { tags: ["Domains"], summary: "Disable sending (and automatic re-activation) for a domain", security: bearer, responses: { "200": ok("Domain sending disabled"), "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/domains/{domainId}": {
      parameters: [{ name: "domainId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      get: { tags: ["Domains"], summary: "One domain with its records, DKIM keys and readiness", security: bearer, responses: { "200": ok("Domain returned"), "404": { $ref: "#/components/responses/NotFound" } } },
      patch: { tags: ["Domains"], summary: "Change the configuration the records are generated from", security: bearer, responses: { "200": ok("Domain updated; records regenerated"), "400": { $ref: "#/components/responses/ValidationError" } } },
      delete: { tags: ["Domains"], summary: "Delete a domain that is not active for sending; removes its published records", security: bearer, responses: { "200": ok("Domain removed"), "404": { $ref: "#/components/responses/NotFound" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/ai/actions": {
      get: { tags: ["AI"], summary: "List the user's governed AI actions", security: bearer, responses: { "200": ok("AI actions returned") } },
      post: { tags: ["AI"], summary: "Request a policy-checked AI action without invoking a provider", security: bearer, responses: { "202": ok("AI action queued") } },
    },
    "/api/v1/ai/actions/{aiActionId}/result": {
      parameters: [{ name: "aiActionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      patch: {
        tags: ["AI"], summary: "Record an AI extraction/draft result on a pending action (OWNER/ADMIN)",
        security: bearer, requestBody: jsonBody({ type: "object", properties: { output: { type: "object" }, confidenceScore: { type: "number" }, sourceExcerpt: { type: "string" } }, required: ["output", "confidenceScore", "sourceExcerpt"] }),
        responses: { "200": ok("Action completed"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/ai/actions/{aiActionId}/review": {
      parameters: [{ name: "aiActionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
      patch: {
        tags: ["AI"], summary: "Confirm or dismiss a completed AI action; confirming materializes a Commitment",
        security: bearer, requestBody: jsonBody({ type: "object", properties: { status: { type: "string", enum: ["CONFIRMED", "DISMISSED"] } }, required: ["status"] }),
        responses: { "200": ok("Action reviewed"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/actions": {
      get: { tags: ["Actions"], summary: "List owned commitments", security: bearer, responses: { "200": ok("Actions returned") } },
      post: { tags: ["Actions"], summary: "Create or assign a source-linked commitment", security: bearer, responses: { "201": ok("Action created") } },
    },
    "/api/v1/tasks": {
      get: {
        tags: ["Tasks"], summary: "List tasks for a view", security: bearer,
        description: "view = all | today | upcoming | overdue | completed | from_email | assigned. Day boundaries follow `tz`, else the user's then the workspace's time zone.",
        parameters: [
          { in: "query", name: "view", schema: { type: "string", enum: ["all", "today", "upcoming", "overdue", "completed", "from_email", "assigned", "team", "following"] } },
          { in: "query", name: "q", schema: { type: "string" } },
          { in: "query", name: "priority", schema: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] } },
          { in: "query", name: "sort", schema: { type: "string", enum: ["due_asc", "due_desc", "priority", "created_desc", "completed_desc"] } },
          { in: "query", name: "days", schema: { type: "integer", minimum: 1, maximum: 365 } },
          { in: "query", name: "tz", schema: { type: "string", example: "Europe/London" } },
          { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 200 } },
          { in: "query", name: "cursor", schema: { type: "string" } },
        ],
        responses: { "200": ok("Page of tasks"), "400": ok("Invalid filter") },
      },
      post: { tags: ["Tasks"], summary: "Create a task", security: bearer, responses: { "201": ok("Task created"), "400": ok("Invalid task"), "404": ok("Linked email not found") } },
    },
    "/api/v1/tasks/summary": {
      get: { tags: ["Tasks"], summary: "Counts for the task summary cards and menu", security: bearer, responses: { "200": ok("Task counts") } },
    },
    "/api/v1/tasks/teams": {
      get: { tags: ["Tasks"], summary: "My team workspaces (shared mailboxes) with their open work", security: bearer, responses: { "200": ok("Teams returned") } },
    },
    "/api/v1/tasks/assignees": {
      get: {
        tags: ["Tasks"], summary: "People a task can be assigned to", security: bearer,
        parameters: [
          { in: "query", name: "teamId", schema: { type: "string", format: "uuid" } },
          { in: "query", name: "q", schema: { type: "string" } },
        ],
        responses: { "200": ok("Assignees returned"), "404": ok("Team not found") },
      },
    },
    "/api/v1/tasks/export": {
      get: {
        tags: ["Tasks"], summary: "Export completed tasks as CSV", security: bearer,
        parameters: [
          { in: "query", name: "scope", schema: { type: "string", enum: ["mine", "team"] } },
          { in: "query", name: "days", schema: { type: "integer", minimum: 1, maximum: 365 } },
          { in: "query", name: "tz", schema: { type: "string" } },
        ],
        responses: { "200": ok("CSV file") },
      },
    },
    "/api/v1/tasks/search": {
      get: {
        tags: ["Tasks"], summary: "Find tasks I can see by title or description", security: bearer,
        parameters: [
          { in: "query", name: "q", required: true, schema: { type: "string" } },
          { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 20 } },
        ],
        responses: { "200": ok("Matching tasks"), "400": ok("Missing search phrase") },
      },
    },
    "/api/v1/tasks/{taskId}/activity": {
      get: { tags: ["Tasks"], summary: "A task's history, from the audit log", security: bearer, responses: { "200": ok("Activity returned"), "404": ok("Task not found") } },
    },
    "/api/v1/tasks/{taskId}/follow": {
      post: { tags: ["Tasks"], summary: "Follow a task", security: bearer, responses: { "200": ok("Following"), "404": ok("Task not found") } },
      delete: { tags: ["Tasks"], summary: "Stop following a task", security: bearer, responses: { "200": ok("Not following"), "404": ok("Task not found") } },
    },
    "/api/v1/tasks/from-message/{messageId}": {
      post: { tags: ["Tasks"], summary: "Create a task from an email", security: bearer, responses: { "201": ok("Task created"), "404": ok("Message not found") } },
    },
    "/api/v1/tasks/{taskId}": {
      get: { tags: ["Tasks"], summary: "Task details, checklist and linked email", security: bearer, responses: { "200": ok("Task returned"), "404": ok("Task not found") } },
      patch: { tags: ["Tasks"], summary: "Edit a task", security: bearer, responses: { "200": ok("Task updated"), "404": ok("Task not found"), "409": ok("Task is completed") } },
      delete: { tags: ["Tasks"], summary: "Delete (dismiss) a task", security: bearer, responses: { "204": ok("Task deleted"), "403": ok("Not the creator"), "404": ok("Task not found") } },
    },
    "/api/v1/tasks/{taskId}/complete": {
      post: { tags: ["Tasks"], summary: "Mark a task complete", security: bearer, responses: { "200": ok("Task completed"), "404": ok("Task not found") } },
    },
    "/api/v1/tasks/{taskId}/reopen": {
      post: { tags: ["Tasks"], summary: "Reopen a completed task with a reason", security: bearer, responses: { "200": ok("Task reopened"), "409": ok("Task is not completed") } },
    },
    "/api/v1/tasks/{taskId}/reschedule": {
      post: { tags: ["Tasks"], summary: "Move a task's due date, keeping the original", security: bearer, responses: { "200": ok("Task rescheduled"), "409": ok("Task is completed") } },
    },
    "/api/v1/tasks/{taskId}/checklist": {
      post: { tags: ["Tasks"], summary: "Add a checklist item", security: bearer, responses: { "201": ok("Item added"), "409": ok("Task is completed") } },
    },
    "/api/v1/tasks/{taskId}/checklist/order": {
      put: { tags: ["Tasks"], summary: "Reorder the checklist", security: bearer, responses: { "200": ok("Checklist reordered"), "400": ok("Order must list every item once") } },
    },
    "/api/v1/tasks/{taskId}/checklist/{itemId}": {
      patch: { tags: ["Tasks"], summary: "Edit or tick a checklist item", security: bearer, responses: { "200": ok("Item updated"), "404": ok("Item not found") } },
      delete: { tags: ["Tasks"], summary: "Remove a checklist item", security: bearer, responses: { "200": ok("Item removed"), "404": ok("Item not found") } },
    },
    "/api/v1/notifications": {
      get: { tags: ["Notifications"], summary: "List in-app notifications", security: bearer, responses: { "200": ok("Notifications returned") } },
    },
    "/api/v1/notifications/digests": {
      post: {
        tags: ["Notifications"], summary: "Queue an idempotent notification digest for the current user", security: bearer,
        responses: { "202": ok("Digest job queued") },
      },
    },
    "/api/v1/auth/mfa": {
      get: {
        tags: ["Authentication"],
        summary: "Whether this account holds a second factor, and whether it must",
        description:
          "AC-002 requires MFA for Owners, Admins and Support actors. `required` says whether this account is one of them, `requiredBecause` names the role, and `remainingRecoveryCodes` is what a settings screen warns on.",
        security: bearer,
        responses: { "200": ok("MFA status returned") },
      },
    },
    "/api/v1/auth/mfa/enroll": {
      post: {
        tags: ["Authentication"],
        summary: "Begin enrolment, returning a secret and an otpauth URI",
        description:
          "The secret is stored immediately, encrypted, but the factor is not active until a code confirms the authenticator holds it. An account that is already enrolled must remove the old authenticator first: enrolling silently over it would strand whichever device held the previous secret.",
        security: bearer,
        responses: {
          "201": ok("Enrolment started"),
          "409": { $ref: "#/components/responses/Conflict" },
        },
      },
    },
    "/api/v1/auth/mfa/confirm": {
      post: {
        tags: ["Authentication"],
        summary: "Confirm enrolment and receive the recovery codes",
        description:
          "The recovery codes are returned exactly once; only their hashes are kept, so a second look is impossible by construction rather than by policy.",
        security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["code"],
          properties: { code: { type: "string", minLength: 6, maxLength: 20 } },
        }),
        responses: { "200": ok("MFA enabled"), "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/auth/mfa/disable": {
      post: {
        tags: ["Authentication"],
        summary: "Remove the second factor, where the role permits it",
        description:
          "Refused while the account holds a role AC-002 requires MFA for, which is what makes the requirement an enforcement rather than a default. A valid code is still required otherwise, so a stolen session cannot quietly strip the factor.",
        security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["code"],
          properties: { code: { type: "string", minLength: 6, maxLength: 20 } },
        }),
        responses: {
          "200": ok("MFA removed"),
          "403": { $ref: "#/components/responses/Forbidden" },
        },
      },
    },
    "/api/v1/auth/mfa/recovery-codes": {
      post: {
        tags: ["Authentication"],
        summary: "Replace the recovery codes, voiding the previous set",
        security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["code"],
          properties: { code: { type: "string", minLength: 6, maxLength: 20 } },
        }),
        responses: { "200": ok("New recovery codes returned") },
      },
    },
    "/api/v1/auth/mfa/challenge/verify": {
      post: {
        tags: ["Authentication"],
        summary: "Answer an MFA challenge and complete the sign-in",
        description:
          "Bearer token is the short-lived `mfaToken` from an MFA_REQUIRED sign-in, not an access token. Accepts a six-digit code or a single-use recovery code in the same field. Returns the auth state the password already earned: SIGNED_IN for a workspace, STAFF_CONSOLE for platform staff. A code is accepted once (RFC 6238 section 5.2), and repeated wrong codes lock the account out briefly.",
        requestBody: jsonBody({
          type: "object", required: ["code"],
          properties: { code: { type: "string", minLength: 6, maxLength: 20 } },
        }),
        responses: {
          "200": ok("Sign-in completed"),
          "401": { $ref: "#/components/responses/Unauthorized" },
          "429": ok("Too many incorrect codes"),
        },
      },
    },
    "/api/v1/auth/mfa/challenge/enroll": {
      post: {
        tags: ["Authentication"],
        summary: "Enrol while holding only an MFA challenge token",
        description:
          "Reachable from an MFA_ENROLLMENT_REQUIRED sign-in, where no session exists yet. Without it a newly privileged account would be locked out by the very control meant to protect it.",
        responses: { "201": ok("Enrolment started") },
      },
    },
    "/api/v1/auth/mfa/challenge/confirm": {
      post: {
        tags: ["Authentication"],
        summary: "Confirm that enrolment and complete the sign-in",
        description:
          "Returns the recovery codes and the auth state together: the code that proved the authenticator also completes the sign-in, rather than asking for a second code seconds later.",
        requestBody: jsonBody({
          type: "object", required: ["code"],
          properties: { code: { type: "string", minLength: 6, maxLength: 20 } },
        }),
        responses: {
          "200": ok("MFA enabled and signed in"),
          "401": { $ref: "#/components/responses/Unauthorized" },
        },
      },
    },
    "/api/v1/lifecycle/exports": {
      post: {
        tags: ["Lifecycle"], summary: "Queue an idempotent tenant data export (OWNER)", security: bearer,
        responses: { "202": ok("Export job queued") },
      },
    },
    "/api/v1/lifecycle/exports/{requestId}/download": {
      get: {
        tags: ["Lifecycle"], summary: "Download a completed tenant export (OWNER)", security: bearer,
        parameters: [{ name: "requestId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Tenant export JSON file" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/lifecycle/deletions": {
      post: {
        tags: ["Lifecycle"],
        summary: "Request an approval-gated deletion (OWNER)",
        description:
          "Approval is also verification, which starts the 30-day hard-delete clock required by AC-012. TENANT targets keep their second, name-typed confirmation; USER targets are confirmed by the approval itself and are anonymized irreversibly rather than deleted, because audit records must survive the erasure. Target types with no executor are refused rather than queued against an SLA that cannot be met.",
        security: bearer,
        requestBody: jsonBody({
          type: "object",
          properties: {
            targetType: {
              type: "string",
              enum: ["TENANT", "MAILBOX", "CONNECTED_ACCOUNT", "USER", "AI_OUTPUTS", "SYNCED_DATA"],
              default: "TENANT",
              description: "Only TENANT and USER can be executed today.",
            },
            targetId: { type: "string", format: "uuid", description: "Required for any target narrower than the workspace." },
            reason: { type: "string", minLength: 3, maxLength: 500 },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 120, description: "Optional; the Idempotency-Key header is the contract." },
          },
        }),
        responses: {
          "202": ok("Deletion requested"),
          "422": ok("Target type has no executor, target id missing, or the requester is the target"),
        },
      },
    },
    "/api/v1/lifecycle/sla": {
      get: {
        tags: ["Lifecycle"],
        summary: "Hard-delete SLA position for the workspace (OWNER)",
        description:
          "AC-012 monitoring: deletions past their deadline, deletions due inside a week, and deletions lawfully held. Overdue and blocked are reported separately on purpose — one is an incident, the other is a decision.",
        security: bearer,
        responses: { "200": ok("SLA position returned") },
      },
    },
    "/api/v1/lifecycle/{requestId}/block": {
      post: {
        tags: ["Lifecycle"],
        summary: "Place a legal or security hold on a deletion (OWNER)",
        description:
          "Suspends the SLA clock rather than extending it: the deadline is cleared, so monitoring stops counting down instead of reporting a permanent breach for data the workspace is required to keep. Any pending deletion job is cancelled. The stated basis is mandatory — a hold with no reason is indistinguishable from a missed deadline.",
        security: bearer,
        parameters: [{ name: "requestId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: jsonBody({
          type: "object", required: ["reason"],
          properties: { reason: { type: "string", minLength: 10, maxLength: 500 } },
        }),
        responses: { "200": ok("Deletion blocked"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/lifecycle/{requestId}/unblock": {
      post: {
        tags: ["Lifecycle"],
        summary: "Lift a hold, returning the request for re-approval (OWNER)",
        description:
          "Starts a fresh 30 days rather than resuming an expired countdown: the data was lawfully retained while held, and the SLA is measured from verification, so the request returns to REQUESTED and must be approved again.",
        security: bearer,
        parameters: [{ name: "requestId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Hold lifted"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/lifecycle/{requestId}/schedule": {
      post: {
        tags: ["Lifecycle"],
        summary: "Defer execution to a time inside the SLA window (OWNER)",
        description:
          "Moves the queued job as well as the record, since the worker only claims jobs whose run time has arrived. A time after the hard-delete deadline is refused here and by a CHECK constraint, because a scheduling bug that pushed execution past the deadline would breach the SLA silently.",
        security: bearer,
        parameters: [{ name: "requestId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: jsonBody({
          type: "object", required: ["scheduledFor"],
          properties: { scheduledFor: { type: "string", format: "date-time" } },
        }),
        responses: {
          "200": ok("Execution scheduled"),
          "422": ok("Time is in the past or after the hard-delete deadline"),
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/lifecycle/{requestId}/confirm-deletion": {
      post: {
        tags: ["Lifecycle"], summary: "Finally confirm permanent tenant deletion using the exact tenant name (OWNER)", security: bearer,
        responses: { "202": ok("Deletion confirmed"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/lifecycle/{requestId}/cancel": {
      post: {
        tags: ["Lifecycle"], summary: "Cancel an unconfirmed tenant deletion request (OWNER)", security: bearer,
        responses: { "200": ok("Deletion cancelled"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/integrations": {
      get: { tags: ["Integrations"], summary: "List source-linked integration records", security: bearer, responses: { "200": ok("Integration links returned") } },
      post: { tags: ["Integrations"], summary: "Create a pending Zoiko integration link without external calls", security: bearer, responses: { "201": ok("Integration link created") } },
    },
    "/api/v1/connectors": {
      get: {
        tags: ["Connectors"], summary: "List the current member's read-only provider accounts",
        security: bearer, responses: { "200": ok("Connected accounts returned") },
      },
      post: {
        tags: ["Connectors"], summary: "Register a provider account mapping with approved read-only scopes",
        security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["provider", "providerAccountId", "email", "scopes"],
          properties: {
            provider: { type: "string", enum: ["GMAIL", "MICROSOFT_365"] },
            providerAccountId: { type: "string", maxLength: 255 },
            email: { type: "string", format: "email" },
            scopes: { type: "array", minItems: 1, maxItems: 10, items: { type: "string" } },
          },
        }),
        responses: { "201": ok("Connected account mapping created"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/connectors/{accountId}": {
      delete: {
        tags: ["Connectors"], summary: "Disconnect the current member's provider account",
        security: bearer,
        parameters: [{ name: "accountId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Account disconnected"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/connectors/{accountId}/sync": {
      post: {
        tags: ["Connectors"], summary: "Trigger an on-demand sync for the current member's provider account",
        security: bearer,
        parameters: [{ name: "accountId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Sync completed"), "404": { $ref: "#/components/responses/NotFound" }, "502": { $ref: "#/components/responses/BadGateway" } },
      },
    },
    "/api/v1/connectors/{accountId}/events": {
      get: {
        tags: ["Connectors"], summary: "List sanitized normalized events for an owned account",
        security: bearer,
        parameters: [{ name: "accountId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Provider events returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/connectors/health": {
      get: {
        tags: ["Connectors"], summary: "Get tenant provider account and event health (OWNER/ADMIN)",
        security: bearer, responses: { "200": ok("Provider health returned") },
      },
    },
    "/api/v1/connectors/dead-letter": {
      get: {
        tags: ["Connectors"], summary: "List failed provider events requiring intervention (OWNER/ADMIN)",
        security: bearer, responses: { "200": ok("Dead-letter events returned") },
      },
    },
    "/api/v1/connectors/provider-events": {
      get: {
        tags: ["Connectors"], summary: "Tenant-wide provider event feed, metadata only (OWNER/ADMIN)",
        security: bearer,
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["RECEIVED", "RETRY", "PROCESSED", "FAILED", "DEAD_LETTER"] } },
          { name: "provider", in: "query", schema: { type: "string", enum: ["GMAIL", "MICROSOFT_365", "IMAP_SMTP"] } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
        ],
        responses: { "200": ok("Provider events returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/connectors/dead-letter/{eventId}/replay": {
      post: {
        tags: ["Connectors"], summary: "Replay a dead-letter provider event (OWNER/ADMIN)",
        security: bearer,
        parameters: [{ name: "eventId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Event queued for replay"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/connectors/callbacks/{provider}": {
      post: {
        tags: ["Connectors"], summary: "Receive a signed, rate-limited provider event callback",
        parameters: [
          { name: "provider", in: "path", required: true, schema: { type: "string", enum: ["GMAIL", "MICROSOFT_365"] } },
          { name: "x-provider-signature", in: "header", required: true, schema: { type: "string" } },
        ],
        responses: { "202": ok("Sanitized event accepted"), "200": ok("Duplicate event acknowledged"), "401": { $ref: "#/components/responses/Unauthorized" } },
      },
    },
    "/api/v1/delivery-protection/suppressions": {
      get: {
        tags: ["Delivery Protection"], summary: "List active hashed recipient suppressions (OWNER/ADMIN)",
        security: bearer, responses: { "200": ok("Suppressions returned") },
      },
      post: {
        tags: ["Delivery Protection"], summary: "Add an administrative recipient suppression (OWNER/ADMIN)",
        security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["email"],
          properties: { email: { type: "string", format: "email" }, reason: { type: "string", enum: ["ADMIN"], default: "ADMIN" } },
        }),
        responses: { "201": ok("Hashed suppression created") },
      },
    },
    "/api/v1/delivery-protection/suppressions/{suppressionId}": {
      delete: {
        tags: ["Delivery Protection"], summary: "Deactivate a recipient suppression (OWNER/ADMIN)",
        security: bearer,
        parameters: [{ name: "suppressionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Suppression deactivated"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/delivery-protection/mailboxes/{mailboxId}/warmup": {
      get: {
        tags: ["Delivery Protection"], summary: "Get mailbox warm-up stage, cap and reputation rates",
        security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Warm-up status returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/delivery-protection/mailboxes/{mailboxId}/warmup/evaluate": {
      post: {
        tags: ["Delivery Protection"], summary: "Promote a mailbox that meets clean-sending thresholds",
        security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Mailbox promoted"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/support/access-grants": {
      get: { tags: ["Support"], summary: "List support access grants (OWNER)", security: bearer, responses: { "200": ok("Grants returned") } },
      post: { tags: ["Support"], summary: "Create a time-limited support grant (OWNER)", security: bearer, responses: { "201": ok("Grant created") } },
    },
    "/api/v1/support/diagnostics": {
      get: { tags: ["Support"], summary: "Access scoped diagnostics using x-support-grant-id", security: bearer, responses: { "200": ok("Scoped diagnostics returned"), "403": { $ref: "#/components/responses/Forbidden" } } },
    },
    "/api/v1/support/platform/{section}": {
      get: {
        tags: ["Support"], summary: "Platform support console read-only feeds (staff/SUPPORT-role only)",
        description: "Read-only operational endpoints mounted under /support/platform: overview, tenants, tenants/{tenantId}, tenants/{tenantId}/domains/{domainId}, tenants/{tenantId}/mailboxes/{mailboxId}, mailboxes, domains, provider-events, delivery-events, jobs, suppressions, audit, grants, diagnostics. Access requires a SUPPORT workspace role or a staff platform token (requireSupportAccess); OWNER/ADMIN/MEMBER tenant roles are rejected.",
        parameters: [
          { name: "section", in: "path", required: true, schema: { type: "string", enum: ["overview", "tenants", "mailboxes", "domains", "provider-events", "delivery-events", "jobs", "suppressions", "audit", "grants", "diagnostics"] } },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          { name: "grantId", in: "query", schema: { type: "string" }, description: "Required for diagnostics; also accepted via x-support-grant-id header" },
        ],
        responses: {
          "200": ok("Feed returned"),
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
        },
      },
    },
    "/api/v1/support/platform/grants/{grantId}": {
      delete: {
        tags: ["Support"], summary: "Revoke a support access grant (SUPER_ADMIN or assigned support member)",
        security: bearer,
        parameters: [{ name: "grantId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Grant revoked"), "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/send-as": {
      get: {
        tags: ["Mail"],
        summary: "Addresses the caller may compose from",
        description:
          "The caller's own mailbox plus every shared mailbox they hold canSend on. A shared mailbox they can only read is deliberately absent: read access is not permission to know the workspace can send from that address (Security §10).",
        operationId: "listSendableMailboxes", security: bearer,
        responses: { "200": ok("Sendable mailboxes returned") },
      },
    },
    "/api/v1/mail/drafts": {
      post: {
        tags: ["Mail"], summary: "Create a draft", security: bearer,
        requestBody: jsonBody({ $ref: "#/components/schemas/CreateDraftRequest" }),
        responses: { "201": ok("Draft created") },
      },
    },
    "/api/v1/mail/drafts/{messageId}": {
      patch: {
        tags: ["Mail"], summary: "Update an owned draft", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: jsonBody({ $ref: "#/components/schemas/CreateDraftRequest" }),
        responses: { "200": ok("Draft updated"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: {
        tags: ["Mail"], summary: "Delete an owned draft and its stored attachments", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Draft deleted"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/trash": {
      delete: {
        tags: ["Mail"], summary: "Permanently remove all messages from the current mailbox Trash", security: bearer,
        responses: { "200": ok("Trash emptied") },
      },
    },
    "/api/v1/mail/bulk": {
      patch: {
        tags: ["Mail"], summary: "Apply a mailbox action to up to 100 authorized messages", security: bearer,
        requestBody: jsonBody({
          type: "object",
          required: ["messageIds", "action"],
          properties: {
            messageIds: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", format: "uuid" } },
            action: { type: "string", enum: ["MARK_READ", "MARK_UNREAD", "STAR", "UNSTAR", "ARCHIVE", "TRASH", "RESTORE"] },
          },
        }),
        responses: { "200": ok("Bulk action completed"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/labels": {
      get: {
        tags: ["Mail"], summary: "List labels belonging to the current mailbox", security: bearer,
        responses: { "200": ok("Labels returned") },
      },
      post: {
        tags: ["Mail"], summary: "Create a custom mailbox label", security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["name", "color"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 50 },
            color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          },
        }),
        responses: { "201": ok("Label created"), "409": { $ref: "#/components/responses/Conflict" } },
      },
    },
    "/api/v1/mail/labels/{labelId}": {
      patch: {
        tags: ["Mail"], summary: "Update a label belonging to the current mailbox", security: bearer,
        parameters: [{ name: "labelId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Label updated"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: {
        tags: ["Mail"], summary: "Delete a label and remove its message assignments", security: bearer,
        parameters: [{ name: "labelId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Label deleted"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/{messageId}/labels/{labelId}": {
      put: {
        tags: ["Mail"], summary: "Assign a mailbox label to an authorized message", security: bearer,
        responses: { "200": ok("Label assigned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: {
        tags: ["Mail"], summary: "Remove a mailbox label from an authorized message", security: bearer,
        responses: { "200": ok("Label removed"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/drafts/{messageId}/send": {
      post: {
        tags: ["Mail"], summary: "Send a draft after tenant policy evaluation", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Internal recipients delivered and external recipients queued"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/mail/drafts/{messageId}/schedule": {
      post: {
        tags: ["Mail"], summary: "Schedule an owned draft for policy-checked delivery", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: jsonBody({
          type: "object", required: ["scheduledAt"],
          properties: { scheduledAt: { type: "string", format: "date-time" } },
        }),
        responses: { "202": ok("Draft scheduled"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      delete: {
        tags: ["Mail"], summary: "Cancel scheduled delivery and return the message to draft state", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Schedule cancelled"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/drafts/{messageId}/attachments": {
      post: {
        tags: ["Mail"], summary: "Upload one attachment to an owned draft", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object", required: ["file"],
                properties: { file: { type: "string", contentMediaType: "application/octet-stream" } },
              },
            },
          },
        },
        responses: {
          "201": ok("Attachment uploaded"),
          "413": { description: "File over the size limit (code VALIDATION_ERROR, details.maxBytes), or no room left in the mailbox (code VALIDATION_ERROR, details.reason MAILBOX_STORAGE_FULL) — the file is fine; space must be freed" },
          "415": { description: "File type not allowed" },
          "422": {
            description:
              "The file is empty (code VALIDATION_ERROR), or its content was refused (code ATTACHMENT_BLOCKED): a program under any name, or a ZIP (by name or by its bytes) that is not really one or is damaged, unpacks to more than it declares or to too much, has entries that share data or that its directory doesn't list, has unsafe paths or links, holds a program or a file type that runs code under any name Windows would write, or uses a compression method that can't be checked. details.check names the check and details.entry the file inside the archive.",
          },
        },
      },
    },
    "/api/v1/mail/{messageId}/attachments/{attachmentId}": {
      get: {
        tags: ["Mail"], summary: "Download an authorized message attachment", security: bearer,
        parameters: [
          { name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "attachmentId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Attachment bytes" },
          "403": { description: "Code ATTACHMENT_BLOCKED: the file is blocked (scanStatus BLOCKED, or a stored archive that fails the content checks when opened, which marks it BLOCKED); details.check names the check. Code FORBIDDEN: its message is quarantined and the caller is not its author, or the caller lacks access to the mailbox" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/recipient-suggestions": {
      get: {
        tags: ["Mail"],
        summary: "To/Cc/Bcc autocomplete from the caller's own mail",
        description:
          "Addresses from the caller's own mailbox in this workspace — the newest 10,000 placements in each of Inbox, Sent and Archive; not drafts, Trash, Spam or Quarantine, nor mail with a phishing or malware verdict wherever it sits — each once, ranked by a match at the start of the address, domain or a word of a name, then how many messages the caller wrote to them, then how many involve them, then recency (a received message's date never later than its arrival). Control characters in q are dropped. q matches the address, a name it sent mail under, the caller's own contact name, or a colleague's directory name; names only narrow addresses already in the caller's history. A Bcc recipient counts only on messages the caller wrote. The caller's own addresses (sign-in, mailbox, aliases, connected accounts) and machine senders are left out. An account with no mail gets an empty list.",
        operationId: "suggestRecipients", security: bearer,
        parameters: [
          { name: "q", in: "query", required: true, description: "Trimmed first; then 1–100 characters. % _ and \\ match literally.", schema: { type: "string", minLength: 1, maxLength: 100 } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 20, default: 8 } },
        ],
        responses: {
          "200": ok("Suggestions returned: [{ email, name, timesSeen, timesWritten, lastSeenAt }]"),
          "400": { $ref: "#/components/responses/ValidationError" },
          "401": { $ref: "#/components/responses/Unauthorized" },
        },
      },
    },
    "/api/v1/mail/{messageId}/delivery-events": {
      get: {
        tags: ["Mail"], summary: "List delivery events for a message authored by the current user", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Delivery events returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/admin/dashboard": {
      get: {
        tags: ["Tenants"],
        summary: "Admin console dashboard aggregate (OWNER/ADMIN)",
        description:
          "One read for the admin console's opening screen. Sections resolve independently: a section that fails is named in `degraded` and returned null rather than failing the request. `auditWithheld` is true when the caller does not hold audit.read.",
        operationId: "adminDashboardSummary",
        security: bearer,
        parameters: [
          {
            name: "windowHours",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 168, default: 24 },
            description: "Trailing window for the delivery-failure count.",
          },
        ],
        responses: {
          "200": ok("Dashboard summary returned"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "503": ok("Workspace could not be read"),
        },
      },
    },
    "/api/v1/mail/admin/delivery-events/summary": {
      get: {
        tags: ["Mail"],
        summary: "Failed-send counts over a trailing window (OWNER/ADMIN)",
        operationId: "adminDeliveryFailureSummary",
        security: bearer,
        parameters: [
          {
            name: "windowHours",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 168, default: 24 },
            description: "Trailing window in hours. Defaults to the last 24 hours.",
          },
        ],
        responses: {
          "200": ok("Failure counts returned"),
          "403": { $ref: "#/components/responses/Forbidden" },
        },
      },
    },
    "/api/v1/mail/admin/delivery-events": {
      get: {
        tags: ["Mail"], summary: "Tenant-wide delivery event feed (OWNER/ADMIN)", security: bearer,
        parameters: [
          { name: "type", in: "query", schema: { type: "string", enum: ["ACCEPTED", "QUEUED", "DELIVERED", "DEFERRED", "FAILED", "BOUNCED", "COMPLAINED", "REJECTED", "BLOCKED", "SUPPRESSED", "RATE_LIMITED", "PROVIDER_ERROR"] } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
        ],
        responses: { "200": ok("Delivery events returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/routing": {
      get: {
        tags: ["Mail"], summary: "Aliases and forwarding for a mailbox (OWNER/ADMIN)",
        operationId: "listMailboxRouting", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("Aliases and forwarding rules returned"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/aliases": {
      post: {
        tags: ["Mail"],
        summary: "Add an alias address to a mailbox (OWNER/ADMIN)",
        description:
          "Alias addresses are unique globally, not per tenant (Data Model §6.17): an address has to route somewhere unambiguous. A conflict does not disclose which workspace holds it.",
        operationId: "createAlias", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["address"], properties: { address: { type: "string", format: "email" } } },
              example: { address: "sales@acme.test" },
            },
          },
        },
        responses: {
          "201": ok("Alias created"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": { $ref: "#/components/responses/Conflict" },
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/aliases/{aliasId}": {
      delete: {
        tags: ["Mail"], summary: "Remove an alias (OWNER/ADMIN)",
        operationId: "deleteAlias", security: bearer,
        parameters: [
          { name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "aliasId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": ok("Alias removed"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/forwarding": {
      post: {
        tags: ["Mail"],
        summary: "Forward a mailbox to another address (OWNER/ADMIN)",
        description:
          "Creation is audited by name, per Security §9. keepCopy defaults true; false redirects without leaving a copy behind. A mailbox cannot forward to itself.",
        operationId: "createForwarding", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["forwardToAddress"],
                properties: {
                  forwardToAddress: { type: "string", format: "email" },
                  keepCopy: { type: "boolean", default: true },
                },
              },
              example: { forwardToAddress: "archive@example.test", keepCopy: true },
            },
          },
        },
        responses: {
          "201": ok("Forwarding rule created"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": { $ref: "#/components/responses/Conflict" },
          "422": ok("A mailbox cannot forward to itself"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/forwarding/{ruleId}": {
      delete: {
        tags: ["Mail"], summary: "Remove a forwarding rule (OWNER/ADMIN)",
        operationId: "deleteForwarding", security: bearer,
        parameters: [
          { name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "ruleId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": ok("Forwarding rule removed"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/admin/shared-mailboxes": {
      get: {
        tags: ["Mail"], summary: "List shared mailboxes and distribution addresses (OWNER/ADMIN)",
        operationId: "listSharedMailboxes", security: bearer,
        responses: { "200": ok("Shared mailboxes returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
      post: {
        tags: ["Mail"],
        summary: "Create a shared mailbox or distribution address (OWNER/ADMIN)",
        description:
          "The mailbox has no owning membership: it belongs to the workspace. Nobody can reach it until they are assigned (Security §10).",
        operationId: "createSharedMailbox", security: bearer,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["address"],
                properties: {
                  address: { type: "string", format: "email" },
                  type: { type: "string", enum: ["SHARED", "DISTRIBUTION"], default: "SHARED" },
                },
              },
              example: { address: "support@acme.test", type: "SHARED" },
            },
          },
        },
        responses: {
          "201": ok("Shared mailbox created"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "409": { $ref: "#/components/responses/Conflict" },
        },
      },
    },
    "/api/v1/mail/admin/shared-mailboxes/{mailboxId}/assignees": {
      get: {
        tags: ["Mail"], summary: "Who is assigned to a shared mailbox (OWNER/ADMIN)",
        operationId: "listMailboxAssignees", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("Assignees returned"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
      post: {
        tags: ["Mail"],
        summary: "Assign a member, or change their permissions (OWNER/ADMIN)",
        description:
          "Read, send, manage and assign are separable per Security §10. Omitted permissions default closed, and re-posting for an existing assignee updates rather than duplicating. Audited with the previous and new permissions.",
        operationId: "assignMailbox", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["membershipId"],
                properties: {
                  membershipId: { type: "string", format: "uuid" },
                  canRead: { type: "boolean", default: true },
                  canSend: { type: "boolean", default: false },
                  canManage: { type: "boolean", default: false },
                  canAssign: { type: "boolean", default: false },
                },
              },
              example: { membershipId: "0f8f2b1e-6c1a-4a5e-9a2b-6d3c1f0a7e44", canRead: true, canSend: true },
            },
          },
        },
        responses: {
          "200": ok("Assignment created or updated"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/admin/shared-mailboxes/{mailboxId}/assignees/{membershipId}": {
      delete: {
        tags: ["Mail"],
        summary: "Revoke a member's access to a shared mailbox (OWNER/ADMIN)",
        description:
          "Takes effect on the caller's next request: access is read per request rather than cached, which is what makes Security §10's session-invalidation requirement hold.",
        operationId: "unassignMailbox", security: bearer,
        parameters: [
          { name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "membershipId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": ok("Access revoked"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
    },
    "/api/v1/mail/admin/mailboxes": {
      get: {
        tags: ["Mail"], summary: "List every mailbox in the workspace (OWNER/ADMIN)",
        operationId: "adminListMailboxes", security: bearer,
        responses: { "200": ok("Mailboxes returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
      post: {
        tags: ["Mail"], summary: "Provision a mailbox for a member (OWNER/ADMIN)",
        operationId: "adminCreateMailbox", security: bearer,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["membershipId"],
                properties: { membershipId: { type: "string", format: "uuid" } },
              },
              example: { membershipId: "0f8f2b1e-6c1a-4a5e-9a2b-6d3c1f0a7e44" },
            },
          },
        },
        responses: {
          "201": ok("Mailbox created"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "409": ok("Mailbox already exists, or the plan mailbox limit is reached"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/provisioning-options": {
      get: {
        tags: ["Mail"], summary: "Domains, quota choices and host readiness for the Create Email form (OWNER/ADMIN)",
        operationId: "mailboxProvisioningOptions", security: bearer,
        responses: { "200": ok("Provisioning options returned"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/mail/admin/mailboxes/provision": {
      post: {
        tags: ["Mail"],
        summary: "Create a hosted mailbox on the mail server and issue its setup link (OWNER/ADMIN)",
        description: "Requires an Idempotency-Key header. 201 when the mail server confirmed the account; 202 when the record exists but provisioning failed or was interrupted — retry it with the retry endpoint, which never creates a second account. The new address is the person's sign-in. The response always carries `invitationLink` for the admin to copy and share; nothing is emailed.",
        operationId: "provisionMailbox", security: bearer,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["domainId", "localPart", "displayName", "quotaBytes", "initialAccess"],
                properties: {
                  domainId: { type: "string", format: "uuid" },
                  localPart: { type: "string", maxLength: 64 },
                  displayName: { type: "string", maxLength: 120 },
                  quotaBytes: { type: "integer" },
                  initialAccess: { type: "string", enum: ["INVITE"] },
                  firstName: { type: "string" },
                  lastName: { type: "string" },
                },
              },
              example: {
                domainId: "0f8f2b1e-6c1a-4a5e-9a2b-6d3c1f0a7e44",
                localPart: "john",
                displayName: "Support Team",
                quotaBytes: 5368709120,
                initialAccess: "INVITE",
              },
            },
          },
        },
        responses: {
          "201": ok("Mailbox provisioned on the mail server"),
          "202": ok("Mailbox recorded; provisioning failed or did not finish — see provisioningStatus"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("Address taken, domain not verified, member already has a mailbox, or plan limit reached"),
          "422": ok("Invalid or reserved address, or a quota the plan does not allow"),
          "503": ok("Mailbox hosting is not configured on this deployment"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/provisioning": {
      get: {
        tags: ["Mail"], summary: "Provisioning and invitation status of one mailbox (OWNER/ADMIN)",
        operationId: "getMailboxProvisioning", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Status returned"), "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/provisioning/retry": {
      post: {
        tags: ["Mail"], summary: "Finish a failed or interrupted provisioning, reconciling with the mail server first (OWNER/ADMIN)",
        operationId: "retryMailboxProvisioning", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("Retry finished; see provisioningStatus"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("Already being provisioned, or not a hosted mailbox"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/invitation/resend": {
      post: {
        tags: ["Mail"], summary: "Generate a new setup link for a mailbox whose setup is pending (OWNER/ADMIN)",
        description: "Returns a new `invitationLink` for the admin to copy and share. The previous link stops working. Nothing is emailed.",
        operationId: "resendMailboxInvitation", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("New setup link issued; returned as invitationLink"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("Not provisioned yet, or setup was already completed"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}": {
      patch: {
        tags: ["Mail"],
        summary: "Update mailbox quota, warm-up cap or AI access (OWNER/ADMIN)",
        description:
          "aiEnabled false is what the security spec calls a restricted mailbox: the AI service refuses to process it (AC-008). Every change is audited with the previous and new value.",
        operationId: "adminUpdateMailbox", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", minProperties: 1,
                properties: {
                  storageLimit: { type: "integer", minimum: 1048576, maximum: 1099511627776, description: "Bytes." },
                  customWarmupCap: { type: ["integer", "null"], minimum: 1, maximum: 100000 },
                  aiEnabled: { type: "boolean" },
                },
              },
              example: { aiEnabled: false },
            },
          },
        },
        responses: {
          "200": ok("Mailbox updated"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("Quota is below current usage"),
        },
      },
      delete: {
        tags: ["Mail"], summary: "Delete a mailbox (OWNER/ADMIN, step-up)",
        description:
          "A mailbox that was never hosted is deleted at once (200). A hosted mailbox is not: it is marked, and the account on the mail server is removed first by a background task (202, status DELETING); the Zoiko record is deleted only once the server confirms. Refused with nothing deleted when the mailbox holds mail here or on the server (409), when the server cannot confirm it is empty (503 MAIL_HOSTING_UNAVAILABLE), or when hosted deletion is not enabled on the deployment (503 MAILBOX_DELETE_DISABLED).",
        operationId: "adminDeleteMailbox", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("Mailbox deleted"),
          "202": ok("Hosted mailbox deletion accepted; see status DELETING"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("The mailbox still holds mail, or is still being provisioned"),
          "503": ok("Deletion is not enabled, or the mail server could not confirm the mailbox is empty"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/deletion/retry": {
      post: {
        tags: ["Mail"], summary: "Retry a hosted mailbox deletion that ran out of attempts (OWNER/ADMIN, step-up)",
        operationId: "retryMailboxDeletion", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: {
          "200": ok("The deletion is queued again"),
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "409": ok("There is no failed deletion to retry"),
          "503": ok("Deletion is not enabled on this deployment"),
        },
      },
    },
    "/api/v1/mail/admin/mailboxes/{mailboxId}/sending": {
      patch: {
        tags: ["Mail"], summary: "Suspend or resume mailbox sending (OWNER/ADMIN)", security: bearer,
        parameters: [{ name: "mailboxId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["suspended"],
                properties: {
                  suspended: { type: "boolean" },
                  reason: { type: "string", minLength: 3, maxLength: 500 },
                },
              },
            },
          },
        },
        responses: { "200": ok("Mailbox sending status updated"), "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/mail/drafts/{messageId}/attachments/{attachmentId}": {
      delete: {
        tags: ["Mail"], summary: "Delete an attachment from an owned draft", security: bearer,
        parameters: [
          { name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "attachmentId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: { "200": ok("Attachment deleted"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/{messageId}": {
      get: {
        tags: ["Mail"], summary: "Get a message from the current user's mailbox, or a shared one", security: bearer,
        parameters: [
          { name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          {
            name: "mailboxId", in: "query", required: false,
            schema: { type: "string", format: "uuid" },
            description:
              "Read the message out of a shared mailbox the caller holds canRead on, matching the same parameter on the list endpoint. Absent means their own mailbox.",
          },
        ],
        responses: { "200": ok("Message returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
      patch: {
        tags: ["Mail"], summary: "Mark read/starred, archive, trash, or restore a mailbox message", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        requestBody: jsonBody({ $ref: "#/components/schemas/UpdateMailboxItemRequest" }),
        responses: { "200": ok("Mailbox item updated") },
      },
      delete: {
        tags: ["Mail"], summary: "Permanently remove a trashed message from the current mailbox", security: bearer,
        parameters: [{ name: "messageId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Trashed message deleted"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/mail/{messageId}/reply": {
      post: { tags: ["Mail"], summary: "Create a reply draft in the existing thread", security: bearer, requestBody: jsonBody({
        type: "object",
        properties: {
          textBody: { type: ["string", "null"] },
          htmlBody: { type: ["string", "null"] },
          sendAsMailboxId: {
            type: "string", format: "uuid",
            description:
              "Answer as a shared mailbox. Needs canSend on it to compose and canRead on it to read the message being answered — the two permissions are separable, so both are checked (Security §10).",
          },
        },
      }), responses: { "201": ok("Reply draft created"), "404": { $ref: "#/components/responses/NotFound" } } },
    },
    "/api/v1/mail/{messageId}/reply-all": {
      post: { tags: ["Mail"], summary: "Create a reply-all draft without BCC disclosure", security: bearer, requestBody: jsonBody({
        type: "object",
        properties: {
          textBody: { type: ["string", "null"] },
          htmlBody: { type: ["string", "null"] },
          sendAsMailboxId: {
            type: "string", format: "uuid",
            description:
              "Answer as a shared mailbox. Needs canSend on it to compose and canRead on it to read the message being answered — the two permissions are separable, so both are checked (Security §10).",
          },
        },
      }), responses: { "201": ok("Reply-all draft created"), "404": { $ref: "#/components/responses/NotFound" } } },
    },
    "/api/v1/mail/{messageId}/forward": {
      post: {
        tags: ["Mail"], summary: "Create a forwarded-message draft in a new thread", security: bearer,
        requestBody: jsonBody({
          type: "object", required: ["recipients"],
          properties: {
            recipients: {
              type: "object", required: ["to"],
              properties: {
                to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", format: "email" } },
                cc: { type: "array", maxItems: 100, items: { type: "string", format: "email" } },
                bcc: { type: "array", maxItems: 100, items: { type: "string", format: "email" } },
              },
            },
            textBody: { type: ["string", "null"] },
            htmlBody: { type: ["string", "null"] },
            sendAsMailboxId: {
              type: "string", format: "uuid",
              description: "Forward from a shared mailbox, on the same terms as a reply.",
            },
          },
        }),
        responses: { "201": ok("Forward draft created"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/audit/events/{eventId}": {
      get: {
        tags: ["Audit"], summary: "Get one audit event", security: bearer,
        parameters: [{ name: "eventId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": ok("Event returned"), "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    // The anonymous visitor chatbot. No sign-in, and nothing private is reachable.
    "/api/v1/public/alet/config": {
      get: { tags: ["Public Alet"], summary: "Whether the chatbot is on, its name, languages and contact links", operationId: "publicAletConfig", responses: { "200": ok("Returned, with enabled=false when it is off"), "429": ok("Too many requests") } },
    },
    "/api/v1/public/alet/sessions": {
      post: {
        tags: ["Public Alet"], summary: "Start an anonymous guest session", operationId: "publicAletSessionStart",
        description: "Returns a random token to send as X-Alet-Session. It holds nothing about the visitor and is not accepted by any other part of the API. Unavailable until a session length is set.",
        requestBody: jsonBody({ type: "object", additionalProperties: false, properties: { locale: { type: "string", example: "en-US" } } }),
        responses: { "201": ok("Token and expiry"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests"), "503": ok("Switched off or unavailable") },
      },
    },
    "/api/v1/public/alet/sessions/current": {
      delete: {
        tags: ["Public Alet"], summary: "End a guest session and delete its record", operationId: "publicAletSessionEnd",
        description: "Safe to repeat. Gives the same answer whether or not the session existed.",
        parameters: [{ name: "X-Alet-Session", in: "header", required: false, schema: { type: "string" } }],
        responses: { "200": ok("Ended"), "429": ok("Too many requests") },
      },
    },
    "/api/v1/public/alet/help/topics": {
      get: { tags: ["Public Alet"], summary: "Help topics that have published guides", operationId: "publicAletTopics", responses: { "200": ok("Returned"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/help/topics/{topic}": {
      get: { tags: ["Public Alet"], summary: "Published guides in a topic", operationId: "publicAletTopicGuides", parameters: [{ name: "topic", in: "path", required: true, schema: { type: "string" } }], responses: { "200": ok("Returned"), "404": ok("Unknown topic"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/help/search": {
      post: {
        tags: ["Public Alet"], summary: "Search published guides", operationId: "publicAletSearch",
        description: "A POST so that what a visitor types stays out of addresses and logs. Nothing is stored.",
        requestBody: jsonBody({ type: "object", additionalProperties: false, required: ["query"], properties: { query: { type: "string", minLength: 2, maxLength: 200 }, topic: { type: "string" }, page: { type: "integer", minimum: 1, maximum: 20, default: 1 } } }),
        responses: { "200": ok("Matching guides, possibly none"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests"), "503": ok("Switched off or unavailable") },
      },
    },
    "/api/v1/public/alet/help/current": {
      post: { tags: ["Public Alet"], summary: "Which kept items may still be shown", operationId: "publicAletCurrent", requestBody: jsonBody({ type: "object", additionalProperties: false, required: ["refs"], properties: { refs: { type: "array", minItems: 1, maxItems: 200, items: { type: "string", example: "cannot-send@2" } } } }), responses: { "200": ok("The ones still published at that version"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/help/articles/{key}": {
      get: { tags: ["Public Alet"], summary: "Read one published guide", operationId: "publicAletArticle", parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }], responses: { "200": ok("Returned"), "404": ok("SOURCE_UNVERIFIED: nothing approved is published under this key"), "410": ok("SOURCE_WITHDRAWN: it was published and no longer is. Names the replacement if there is one"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/claims": {
      get: { tags: ["Public Alet"], summary: "Approved security and trust statements by topic", operationId: "publicAletClaims", responses: { "200": ok("Returned"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/capabilities": {
      get: { tags: ["Public Alet"], summary: "Getting-started routes and whether each can be started here", operationId: "publicAletCapabilities", responses: { "200": ok("Returned"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/links/{key}": {
      get: { tags: ["Public Alet"], summary: "Resolve an approved destination", operationId: "publicAletLink", parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }], responses: { "200": ok("Returned"), "404": ok("Not available"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/problems": {
      get: { tags: ["Public Alet"], summary: "Guided help for common problems", operationId: "publicAletProblems", responses: { "200": ok("Returned"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/plans": {
      get: { tags: ["Public Alet"], summary: "Approved plans now in effect", operationId: "publicAletPlans", responses: { "200": ok("Plans and a revision. A null amount means contact sales, never free"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/status": {
      get: { tags: ["Public Alet"], summary: "Published service status, notices and maintenance", operationId: "publicAletStatus", responses: { "200": ok("Returned. verified=false when nobody has confirmed the current state"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/moving": {
      get: { tags: ["Public Alet"], summary: "What is published about connecting, moving and hosting, by provider", operationId: "publicAletMoving", responses: { "200": ok("Returned. NOT_VERIFIED where nothing is approved"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/answers": {
      post: { tags: ["Public Alet"], summary: "Ask a question and get an AI answer checked against published sources", operationId: "publicAletAnswer", parameters: [{ name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], requestBody: jsonBody({ type: "object", additionalProperties: false, required: ["question"], properties: { question: { type: "string", minLength: 2, maxLength: 2000 }, earlier: { type: ["string", "null"], maxLength: 2000, description: "The question before this one, for a follow-up. Not stored" }, helper: { type: "boolean", description: "Also help with writing and everyday questions. Sent by the mail app" }, draft: { type: ["string", "null"], maxLength: 4000, description: "The last HELP reply, so that it can be changed. Not stored" }, guide: { type: ["object", "null"], description: "Answer from this guide only", properties: { key: { type: "string" }, version: { type: "integer" } } } } }), responses: { "200": ok("ANSWER (with `also`, a screen for the other half of a two-part question), CLARIFY, ROUTE, UNVERIFIED (with `outside` when it is not about Zoiko Mail, or `writing` when it asked for the text of an email) or HELP"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/answers/by-key/{key}": {
      get: { tags: ["Public Alet"], summary: "What became of a question whose answer never arrived", operationId: "publicAletAnswerOutcome", parameters: [{ name: "key", in: "path", required: true, schema: { type: "string", format: "uuid" } }, { name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], responses: { "200": ok("RUNNING, NOT_RECEIVED, or DONE with the answer. Known for five minutes"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "429": ok("Too many requests") } },
      delete: { tags: ["Public Alet"], summary: "Stop writing an answer nobody is waiting for", operationId: "publicAletAnswerStop", parameters: [{ name: "key", in: "path", required: true, schema: { type: "string", format: "uuid" } }, { name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], responses: { "200": ok("Stopped, if it was still being written"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests") } },
    },
    "/api/v1/public/alet/usage": {
      post: { tags: ["Public Alet"], summary: "Add one to a daily total of use. Accepts only names from a fixed list", operationId: "publicAletUsage", requestBody: jsonBody({ type: "object", additionalProperties: false, required: ["event"], properties: { event: { type: "string", description: "Such as widget_open or answer_grounded" } } }), responses: { "204": ok("Counted, or ignored while counting is off"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests") } },
    },
    "/api/v1/public/alet/speech": {
      post: { tags: ["Public Alet"], summary: "Read one sentence of an answer aloud", operationId: "publicAletSpeech", requestBody: jsonBody({ type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string", maxLength: 400, description: "Left empty, the voice only gets ready. Not stored" } } }), responses: { "200": { description: "The sound", content: { "audio/wav": { schema: { type: "string", format: "binary" } } } }, "204": ok("Getting ready"), "400": { $ref: "#/components/responses/ValidationError" }, "429": ok("Too many requests"), "503": ok("Switched off or unavailable. The browser's own voice can be used") } },
    },
    "/api/v1/public/alet/requests/preview": {
      post: { tags: ["Public Alet"], summary: "Check a request and show exactly what would be sent. Saves nothing", operationId: "publicAletRequestPreview", parameters: [{ name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], requestBody: jsonBody({ type: "object", required: ["kind", "category", "email"], properties: { kind: { type: "string", enum: ["SUPPORT", "SECURITY", "SALES", "PRIVACY"] }, category: { type: "string" }, email: { type: "string", format: "email" }, name: { type: "string" }, organization: { type: "string" }, teamSize: { type: "string" }, message: { type: "string", maxLength: 2000 } } }), responses: { "200": ok("Details, recipient and a review token"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "409": ok("The form is off, has changed since it was reviewed, or the key was used for something else"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/requests": {
      post: { tags: ["Public Alet"], summary: "Send a reviewed request", operationId: "publicAletRequest", parameters: [{ name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }, { name: "Idempotency-Key", in: "header", required: true, description: "A UUID, reused for every retry", schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["request", "reviewToken", "consent", "marketingOptIn"], properties: { request: { type: "object", required: ["kind", "category", "email"], properties: { kind: { type: "string", enum: ["SUPPORT", "SECURITY", "SALES", "PRIVACY"] }, category: { type: "string" }, email: { type: "string", format: "email" }, name: { type: "string" }, organization: { type: "string" }, teamSize: { type: "string" }, message: { type: "string", maxLength: 2000 } } }, reviewToken: { type: "string" }, consent: { type: "boolean", enum: [true] }, marketingOptIn: { type: "boolean" } } }), responses: { "201": ok("Saved, with its reference"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "409": ok("The form is off, has changed since it was reviewed, or the key was used for something else"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/requests/by-key/{key}": {
      get: { tags: ["Public Alet"], summary: "Whether a request from this session was saved", operationId: "publicAletRequestOutcome", parameters: [{ name: "key", in: "path", required: true, schema: { type: "string", format: "uuid" } }, { name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], responses: { "200": ok("saved, and the reference and progress if so"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/reports": {
      post: { tags: ["Public Alet"], summary: "Report a problem with a guide or answer", operationId: "publicAletReport", parameters: [{ name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }, { name: "Idempotency-Key", in: "header", required: true, description: "A UUID, reused for every retry", schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["subject", "category", "reportVersion"], properties: { reportVersion: { type: "string", description: "From /config" }, subject: { type: "object", required: ["type"], properties: { type: { type: "string", enum: ["guide", "answer"] }, key: { type: "string" }, version: { type: "integer" }, ref: { type: "string" } } }, category: { type: "string" }, note: { type: "string", maxLength: 1000 }, excerpt: { type: "object", properties: { question: { type: "string" }, answer: { type: "string" } } } } }), responses: { "201": ok("Saved, with its reference"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "404": ok("Not an answer given to this session"), "409": ok("The form is off, has changed since it was reviewed, or the key was used for something else"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/public/alet/ratings": {
      post: { tags: ["Public Alet"], summary: "Say whether a guide or answer helped", operationId: "publicAletRating", parameters: [{ name: "X-Alet-Session", in: "header", required: true, schema: { type: "string" } }], requestBody: jsonBody({ type: "object", required: ["subject", "helpful"], properties: { subject: { type: "object", required: ["type"], properties: { type: { type: "string", enum: ["guide", "answer"] }, key: { type: "string" }, version: { type: "integer" }, ref: { type: "string" } } }, helpful: { type: "boolean" } } }), responses: { "200": ok("Recorded. Sending again changes the rating"), "400": { $ref: "#/components/responses/ValidationError" }, "401": ok("GUEST_SESSION_ENDED"), "404": ok("Not an answer given to this session"), "409": ok("Feedback is off"), "429": ok("Too many requests"), "503": ok("Switched off or unavailable") } },
    },
    "/api/v1/support/platform/public-alet/submissions": {
      get: { tags: ["Public Alet"], summary: "Requests and reports from the public chatbot", operationId: "staffAletSubmissions", security: bearer, parameters: [{ name: "status", in: "query", required: false, schema: { type: "string", enum: ["NEW", "IN_PROGRESS", "CLOSED"] } }, { name: "page", in: "query", required: false, schema: { type: "integer", minimum: 1 } }], responses: { "200": ok("Returned, with restricted ones counted but not listed unless you are a super admin") } },
    },
    "/api/v1/support/platform/public-alet/submissions/{submissionId}": {
      get: { tags: ["Public Alet"], summary: "Read one request; recorded in the change history", operationId: "staffAletSubmissionOpen", security: bearer, parameters: [{ name: "submissionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], responses: { "200": ok("Returned"), "404": ok("Not found, or restricted") } },
      put: { tags: ["Public Alet"], summary: "Move a request on, or close it with an outcome", operationId: "staffAletSubmissionUpdate", security: bearer, parameters: [{ name: "submissionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["status"], properties: { status: { type: "string", enum: ["NEW", "IN_PROGRESS", "CLOSED"] }, outcome: { type: "string" }, result: { type: "string", enum: ["FIXED", "ANSWERED", "NO_CHANGE", "DUPLICATE", "INVALID"], description: "Needed to close it" } } }), responses: { "200": ok("Updated"), "400": { $ref: "#/components/responses/ValidationError" }, "404": ok("Not found, or restricted") } },
    },
    "/api/v1/support/platform/public-alet/submissions/{submissionId}/delete": {
      post: { tags: ["Public Alet"], summary: "Delete one request and its details for good; super admins only", operationId: "staffAletSubmissionDelete", security: bearer, parameters: [{ name: "submissionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 5, maxLength: 500 } } }), responses: { "200": ok("Deleted; the change history keeps the reference and reason"), "403": { $ref: "#/components/responses/Forbidden" }, "404": ok("Not found") } },
    },
    "/api/v1/support/platform/public-alet": {
      get: { tags: ["Public Alet"], summary: "All content versions, switches and recent changes (Zoiko staff)", operationId: "staffAletOverview", security: bearer, responses: { "200": ok("Returned"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" } } },
    },
    "/api/v1/support/platform/public-alet/content": {
      post: { tags: ["Public Alet"], summary: "Draft a new guide or claim", operationId: "staffAletCreate", security: bearer, requestBody: jsonBody({ type: "object", required: ["key", "kind", "topic", "title", "summary", "body", "evidence"], properties: { key: { type: "string" }, kind: { type: "string", enum: ["GUIDE", "CLAIM"] }, topic: { type: "string" }, title: { type: "string" }, summary: { type: "string" }, body: { type: "object" }, evidence: { type: "string" } } }), responses: { "201": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}": {
      put: { tags: ["Public Alet"], summary: "Edit a draft", operationId: "staffAletEdit", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["title", "summary", "body", "evidence"], properties: { title: { type: "string", maxLength: 140 }, summary: { type: "string", maxLength: 300 }, body: { type: "object" }, evidence: { type: "string" }, expiresAt: { type: ["string", "null"], format: "date-time" } } }), responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/revise": {
      post: { tags: ["Public Alet"], summary: "Start the next version of an item", operationId: "staffAletRevise", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["title", "summary", "body", "evidence"], properties: { title: { type: "string", maxLength: 140 }, summary: { type: "string", maxLength: 300 }, body: { type: "object" }, evidence: { type: "string" }, expiresAt: { type: ["string", "null"], format: "date-time" } } }), responses: { "201": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/submit": {
      post: { tags: ["Public Alet"], summary: "Send a draft for review", operationId: "staffAletSubmit", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/send-back": {
      post: { tags: ["Public Alet"], summary: "Return a version to its author", operationId: "staffAletSendBack", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 5, maxLength: 500 } } }), responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/approve": {
      post: { tags: ["Public Alet"], summary: "Approve; must be a super admin who did not write or submit it", operationId: "staffAletApprove", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/publish": {
      post: { tags: ["Public Alet"], summary: "Publish an approved version", operationId: "staffAletPublish", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/versions/{versionId}/withdraw": {
      post: { tags: ["Public Alet"], summary: "Take a version down immediately", operationId: "staffAletWithdraw", security: bearer, parameters: [{ name: "versionId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody({ type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 5, maxLength: 500 }, replacementKey: { type: ["string", "null"] } } }), responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/support/platform/public-alet/switches": {
      put: { tags: ["Public Alet"], summary: "Stop or restore the chatbot or one link without a restart", operationId: "staffAletSwitch", security: bearer, requestBody: jsonBody({ type: "object", required: ["key", "disabled", "reason"], properties: { key: { type: "string", example: "chat" }, disabled: { type: "boolean" }, reason: { type: "string" } } }), responses: { "200": ok("Done"), "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "409": { $ref: "#/components/responses/Conflict" } } },
    },
    "/api/v1/billing/plans": {
      get: {
        tags: ["Billing"], summary: "List active workspace plans", security: bearer,
        description: "Plans are loaded from the database (source of truth for name, price and limits). Any OWNER/ADMIN may view.",
        responses: { "200": { description: "Active plans returned" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/billing/subscription": {
      get: {
        tags: ["Billing"], summary: "Get the tenant's current subscription and workspace info", security: bearer, description: "Read-only; the tenant (not the user) owns the subscription.", responses: { "200": { description: "Current subscription or null state returned" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/billing/checkout": {
      post: {
        tags: ["Billing"], summary: "Start a Stripe Checkout session for the tenant", security: bearer, description: "Owner-only. Accepts only planCode; the Stripe Price, price and limits are always resolved from the DB.",
        requestBody: jsonBody({ $ref: "#/components/schemas/CheckoutRequest" }),
        responses: { "200": { description: "Checkout URL returned" }, "400": { $ref: "#/components/responses/ValidationError" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/billing/portal": {
      get: {
        tags: ["Billing"], summary: "Create a Stripe Customer Portal session for the tenant", security: bearer, description: "Owner-only. Opens Stripe-hosted billing management for the tenant's Stripe Customer.", responses: { "200": { description: "Portal URL returned" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/billing/cancel": {
      post: {
        tags: ["Billing"], summary: "Cancel the tenant's subscription at period end", security: bearer, description: "Owner-only. Sets cancel_at_period_end=true in Stripe (status is not immediately canceled).", responses: { "200": { description: "Cancel scheduled" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/billing/reactivate": {
      patch: {
        tags: ["Billing"], summary: "Reactivate a subscription pending cancellation", security: bearer, description: "Owner-only. Clears cancel_at_period_end in Stripe.", responses: { "200": { description: "Reactivated" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" }, "404": { $ref: "#/components/responses/NotFound" } },
      },
    },
    "/api/v1/billing/invoices": {
      get: {
        tags: ["Billing"], summary: "List the tenant's invoices", security: bearer, description: "Real invoices stored from Stripe webhooks; any OWNER/ADMIN may view.", responses: { "200": { description: "Invoices returned" }, "401": { $ref: "#/components/responses/Unauthorized" }, "403": { $ref: "#/components/responses/Forbidden" } },
      },
    },
    "/api/v1/billing/webhook": {
      post: {
        tags: ["Billing"], summary: "Receive Stripe webhook events", description: "Public. Requires the Stripe-Signature header; signature-verified using STRIPE_WEBHOOK_SECRET. Idempotent per Stripe event id.",
        responses: { "200": ok("Webhook accepted") }, security: [],
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    parameters: {
      MembershipId: { name: "membershipId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
      IdempotencyKey: {
        name: "Idempotency-Key", in: "header", required: true,
        schema: { type: "string", minLength: 8, maxLength: 200 },
        description:
          "Client-generated key identifying this operation, per API §7. One key per intent: a retry of the same intent must reuse it.",
      },
    },
    responses: {
      ValidationError: { description: "Request validation failed" }, Unauthorized: { description: "Authentication failed" },
      Forbidden: { description: "Tenant or role access denied" }, NotFound: { description: "Tenant-scoped resource not found" }, Conflict: { description: "Resource state conflict" },
      IdempotencyKeyRequired: { description: "The Idempotency-Key header is missing (IDEMPOTENCY_KEY_REQUIRED)" },
      IdempotencyConflict: {
        description:
          "The key was already used with a different payload (IDEMPOTENCY_PAYLOAD_MISMATCH), or a request using it is still in flight (IDEMPOTENCY_REQUEST_IN_PROGRESS)",
      },
      BadGateway: { description: "Upstream provider call failed" },
    },
    schemas: {
      RegisterRequest: {
        type: "object", required: ["email", "password", "displayName", "tenantName"],
        properties: { email: { type: "string", format: "email" }, password: { type: "string", format: "password", minLength: 8 }, displayName: { type: "string" }, tenantName: { type: "string" }, planCode: { type: "string", default: "free" } },
      },
      LoginRequest: {
        type: "object", required: ["email", "password"],
        properties: { email: { type: "string", format: "email" }, password: { type: "string", format: "password" }, tenantId: { type: "string", format: "uuid" } },
      },
      RefreshTokenRequest: { type: "object", required: ["refreshToken"], properties: { refreshToken: { type: "string" } } },
      ChangePasswordRequest: {
        type: "object", required: ["currentPassword", "newPassword"],
        properties: { currentPassword: { type: "string", format: "password" }, newPassword: { type: "string", format: "password", minLength: 8 } },
      },
      UpdateProfileRequest: {
        type: "object", minProperties: 1,
        properties: { displayName: { type: "string" }, avatarUrl: { type: ["string", "null"], format: "uri" }, phoneNumber: { type: ["string", "null"] }, timezone: { type: "string", example: "Asia/Kolkata" }, language: { type: "string", example: "en-IN" } },
      },
      UpdateTenantRequest: {
        type: "object", minProperties: 1,
        properties: { name: { type: "string" }, timezone: { type: "string" }, language: { type: "string" }, logoUrl: { type: ["string", "null"], format: "uri" }, allowedDomains: { type: "array", items: { type: "string" } }, settings: { type: ["object", "null"], additionalProperties: true } },
      },
      AddMemberRequest: {
        type: "object", required: ["email", "role"], properties: { email: { type: "string", format: "email" }, role: { $ref: "#/components/schemas/MembershipRole" } },
      },
      UpdateMemberRequest: {
        type: "object", minProperties: 1, properties: { role: { $ref: "#/components/schemas/MembershipRole" }, status: { type: "string", enum: ["ACTIVE", "SUSPENDED"] } },
      },
      AcceptInvitationRequest: {
        type: "object", required: ["invitationToken"], properties: { invitationToken: { type: "string", minLength: 32 } },
      },
      MembershipRole: { type: "string", enum: ["OWNER", "ADMIN", "MEMBER", "SUPPORT"] },
      CreatePolicyRequest: {
        type: "object", required: ["type", "name", "rules"],
        properties: {
          type: { type: "string", enum: ["AI", "SENDING", "RETENTION", "DELETION", "ABUSE"] },
          name: { type: "string" }, description: { type: ["string", "null"] },
          rules: { $ref: "#/components/schemas/PolicyRules" },
        },
      },
      EvaluatePolicyRequest: {
        type: "object", required: ["type", "context"],
        properties: { type: { type: "string", enum: ["AI", "SENDING", "RETENTION", "DELETION", "ABUSE"] }, context: { type: "object", additionalProperties: true } },
      },
      PolicyRules: {
        type: "object", required: ["defaultEffect"],
        properties: {
          defaultEffect: { type: "string", enum: ["ALLOW", "DENY"] },
          conditions: { type: "array", items: { type: "object", required: ["field", "operator", "value", "effect"], properties: { field: { type: "string" }, operator: { type: "string", enum: ["EQUALS", "NOT_EQUALS", "IN", "GREATER_THAN", "GREATER_THAN_OR_EQUAL", "LESS_THAN", "LESS_THAN_OR_EQUAL"] }, value: {}, effect: { type: "string", enum: ["ALLOW", "DENY"] } } } },
        },
      },
      CreateDraftRequest: {
        type: "object", required: ["recipients"],
        properties: {
          subject: { type: "string", maxLength: 998 },
          textBody: { type: ["string", "null"] },
          htmlBody: { type: ["string", "null"] },
          recipients: {
            type: "object", required: ["to"],
            properties: {
              to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", format: "email" } },
              cc: { type: "array", maxItems: 100, items: { type: "string", format: "email" } },
              bcc: { type: "array", maxItems: 100, items: { type: "string", format: "email" } },
            },
          },
          sendAsMailboxId: {
            type: "string", format: "uuid",
            description:
              "Compose as a shared mailbox. Requires canSend on it, re-checked when the draft is sent; the draft and the sent copy live in that mailbox, its send caps and warm-up ladder apply, and the mailbox is recorded on the message and in the MAIL_SENT audit event (Security §10). Omit for an ordinary personal send.",
          },
        },
      },
      UpdateMailboxItemRequest: {
        type: "object", minProperties: 1,
        properties: { isRead: { type: "boolean" }, folder: { type: "string", enum: ["INBOX", "TRASH"] } },
      },
      CheckoutRequest: {
        type: "object", required: ["planCode"],
        properties: { planCode: { type: "string", enum: ["free", "professional", "team", "business"], example: "business" } },
      },
      Plan: {
        type: "object",
        properties: { id: { type: "string" }, code: { type: "string" }, name: { type: "string" }, tagline: { type: ["string", "null"] }, priceMonthly: { type: "integer", description: "Price in cents, per user / month" }, userLimit: { type: "integer" }, mailboxLimit: { type: "integer" }, storageLimitGb: { type: "integer" }, features: { type: "array", items: { type: "string" } } },
      },
      SubscriptionInfo: {
        type: "object",
        properties: {
          workspace: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } },
          id: { type: ["string", "null"] }, status: { type: ["string", "null"] },
          currentPeriodEnd: { type: ["string", "null"], format: "date-time" }, trialEnd: { type: ["string", "null"], format: "date-time" },
          cancelAtPeriodEnd: { type: "boolean" }, stripeCustomerId: { type: ["string", "null"] }, plan: { $ref: "#/components/schemas/Plan" },
        },
      },
      InvoiceInfo: {
        type: "object",
        properties: {
          id: { type: "string" }, number: { type: ["string", "null"] }, amountDue: { type: "integer" }, currency: { type: "string" },
          status: { type: "string" }, periodStart: { type: ["string", "null"] }, periodEnd: { type: ["string", "null"] },
          hostedInvoiceUrl: { type: ["string", "null"] }, invoicePdfUrl: { type: ["string", "null"] }, createdAt: { type: "string" },
        },
      },
      CheckoutUrl: { type: "object", properties: { url: { type: "string", format: "uri" } } },
    },
  },
} as const;

/**
 * The idempotency header, applied to the operations that actually require it.
 *
 * Written as a pass over the document rather than by hand on each of the
 * hundred-odd write operations: the middleware is mounted per router, so the
 * rule really is "every tenant-scoped write", and stating it once here keeps
 * the document from drifting away from the code the next time an endpoint is
 * added.
 */
const IDEMPOTENCY_EXEMPT = [
  // No tenant to scope a record to.
  "/api/v1/auth/",
  // Staff sessions, which carry no tenant context.
  "/api/v1/support/platform",
  // Anonymous, with no tenant. Its own requests carry a key per session.
  "/api/v1/public/alet",
  // Deduplicated on the provider's own event id instead (§7).
  "/api/v1/connectors/callbacks/",
  "/api/v1/billing/webhook",
];

const WRITE_METHODS = ["post", "patch", "put", "delete"] as const;

type Operation = {
  parameters?: unknown[];
  responses?: Record<string, unknown>;
};

function applyIdempotencyContract(document: typeof openApiDocument) {
  const paths = document.paths as unknown as Record<string, Record<string, Operation>>;
  for (const [path, item] of Object.entries(paths)) {
    // Only tenant-scoped API endpoints; /api/health and friends are neither
    // versioned nor tenant-scoped.
    if (!path.startsWith("/api/v1/")) continue;
    if (IDEMPOTENCY_EXEMPT.some((prefix) => path.startsWith(prefix))) continue;

    for (const method of WRITE_METHODS) {
      const operation = item[method];
      if (!operation) continue;
      operation.parameters = [
        ...(operation.parameters ?? []),
        { $ref: "#/components/parameters/IdempotencyKey" },
      ];
      operation.responses = {
        ...(operation.responses ?? {}),
        "400": { $ref: "#/components/responses/IdempotencyKeyRequired" },
        "409": operation.responses?.["409"] ?? {
          $ref: "#/components/responses/IdempotencyConflict",
        },
      };
    }
  }
  return document;
}

export const openApiSpec = applyIdempotencyContract(
  // Cloned so the `as const` document above stays the literal it reads as.
  JSON.parse(JSON.stringify(openApiDocument)) as typeof openApiDocument
);
