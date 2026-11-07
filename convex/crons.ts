import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.cron(
	"cleanup expired trash",
	"0 2 * * *",
	internal.trash.cleanupExpiredItems,
	{},
);

crons.interval(
	"reconcile due automations",
	{ minutes: 5 },
	internal.automations.reconcileDueAutomations,
	{},
);

crons.interval(
	"reconcile stale automation runs",
	{ minutes: 10 },
	internal.automationRuns.reconcileStaleRuns,
	{},
);

crons.interval(
	"finalize stale transcript sessions",
	{ minutes: 30 },
	internal.transcriptSessions.finalizeStaleSessions,
	{},
);

crons.interval(
	"cleanup expired assistant runs",
	{ minutes: 5 },
	internal.assistantRuns.cleanupExpiredAssistantRuns,
	{},
);

export default crons;
