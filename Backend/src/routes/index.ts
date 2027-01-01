import { Router } from "express";
import { authRouter } from "../modules/auth/auth.routes.js";
import { membershipRouter } from "../modules/membership/membership.routes.js";
import { tenantRouter } from "../modules/tenant/tenant.routes.js";
import { userRouter } from "../modules/user/user.routes.js";
import { auditRouter } from "../modules/audit/audit.routes.js";
import { securityAlertRouter } from "../modules/security-alert/security-alert.routes.js";
import { policyRouter } from "../modules/policy/policy.routes.js";
import { mailRouter } from "../modules/mail/mail.routes.js";
import { messageRouter, threadRouter } from "../modules/message/message.routes.js";
import { domainRouter } from "../modules/domain/domain.routes.js";
import { aiRouter } from "../modules/ai/ai.routes.js";
import { actionRouter } from "../modules/action/action.routes.js";
import { taskRouter } from "../modules/task/task.routes.js";
import { notificationRouter } from "../modules/notification/notification.routes.js";
import { integrationRouter } from "../modules/integration/integration.routes.js";
import { jobRouter } from "../modules/job/job.routes.js";
import { lifecycleRouter } from "../modules/lifecycle/lifecycle.routes.js";
import { supportPlatformRouter, supportRouter } from "../modules/support/support.routes.js";
import { ticketPlatformRouter, ticketRouter } from "../modules/ticket/ticket.routes.js";
import { connectorRouter } from "../modules/connector/connector.routes.js";
import { deliveryProtectionRouter } from "../modules/delivery-protection/delivery-protection.routes.js";
import { accountSecurityRouter } from "../modules/account-security/account-security.routes.js";
import { billingRouter } from "../modules/billing/billing.routes.js";
import { contactRouter } from "../modules/contact/contact.routes.js";
import { assistantRouter } from "../modules/assistant/assistant.routes.js";
import { authenticate } from "../common/middleware/authenticate.js";
import { tenantContext } from "../common/middleware/tenantContext.js";
import { dashboardRouter } from "../modules/dashboard/dashboard.routes.js";
import { participantRouter } from "../modules/participant/participant.routes.js";
import { eventsRouter } from "../modules/events/events.routes.js";
import { calendarRouter } from "../modules/calendar/calendar.routes.js";
import { workGraphRouter } from "../modules/workgraph/workgraph.routes.js";
import { publicAletStaffRouter } from "../modules/public-alet/public-alet.staff.routes.js";
import { bookingPublicRouter } from "../modules/calendar/booking-public.routes.js";
import { serviceRouter } from "../modules/service/service.routes.js";

const apiRouter = Router();

apiRouter.use("/auth", authRouter);
// Machine surface for the ZoikoDomains integration. Dark unless
// SERVICE_API_ENABLED is set (see service.routes.ts) — mounting is a no-op
// while the flag is off.
apiRouter.use("/service", serviceRouter);
// Admin-console aggregates. Mounted at /admin so the console's own reads are
// grouped, rather than hanging a dashboard off /tenants alongside the tenant
// resource itself.
apiRouter.use("/admin", dashboardRouter);
apiRouter.use("/membership", membershipRouter);
apiRouter.use("/users", userRouter);
apiRouter.use("/tenants", tenantRouter);
apiRouter.use("/audit", auditRouter);
apiRouter.use("/security-alerts", securityAlertRouter);
apiRouter.use("/policies", policyRouter);
apiRouter.use("/mail", mailRouter);
apiRouter.use("/participants", participantRouter);
apiRouter.use("/messages", messageRouter);
apiRouter.use("/threads", threadRouter);
apiRouter.use("/domains", domainRouter);
apiRouter.use("/ai", aiRouter);
apiRouter.use("/actions", actionRouter);
apiRouter.use("/tasks", taskRouter);
apiRouter.use("/notifications", notificationRouter);
apiRouter.use("/integrations", integrationRouter);
apiRouter.use("/jobs", jobRouter);
apiRouter.use("/lifecycle", lifecycleRouter);
// Mount ticket routers before the generic support routers: /support/tickets
// and /support/platform/tickets are more specific and must win the match.
apiRouter.use("/support/platform/tickets", ticketPlatformRouter);
apiRouter.use("/support/tickets", ticketRouter);
// What the public chatbot may say. Zoiko staff only; no workspace data.
apiRouter.use("/support/platform/public-alet", publicAletStaffRouter);
// Mount the platform support console before the tenant-scoped /support router:
// supportRouter runs tenantContext (ACTIVE membership required), which would
// otherwise reject staff sessions that lack a tenant context.
apiRouter.use("/support/platform", supportPlatformRouter);
apiRouter.use("/support", supportRouter);
apiRouter.use("/connectors", connectorRouter);
apiRouter.use("/contacts", authenticate, tenantContext, contactRouter);
apiRouter.use("/assistant", authenticate, tenantContext, assistantRouter);
apiRouter.use("/calendar", authenticate, tenantContext, calendarRouter);
apiRouter.use("/workgraph", authenticate, tenantContext, workGraphRouter);
// Public booking pages: no sign-in (see booking-public.routes.ts).
apiRouter.use("/public/booking", bookingPublicRouter);
apiRouter.use("/delivery-protection", deliveryProtectionRouter);
apiRouter.use("/account-security", accountSecurityRouter);
apiRouter.use("/billing", billingRouter);
apiRouter.use("/events", eventsRouter);

export { apiRouter };