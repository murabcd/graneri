import type {
	AutomationSchedule,
	AutomationScheduleKind,
} from "@workspace/ai/automation-schedule";
import type { AutomationDeliveryPolicy } from "@workspace/ai/automation-tools";
import type { ChatModelId, ServiceTier } from "@workspace/ai/models";
import type { FunctionReturnType } from "convex/server";
import type { ChatAppSourceProvider } from "@/lib/chat-source-display";
import type { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";

export const AUTOMATION_SCHEDULE_PERIODS = [
	{ value: "once", label: "Once" },
	{ value: "hourly", label: "Hourly" },
	{ value: "daily", label: "Daily" },
	{ value: "weekdays", label: "Weekdays" },
	{ value: "weekly", label: "Weekly" },
	{ value: "custom", label: "Custom" },
] as const;

export type AutomationSchedulePeriod = AutomationScheduleKind;

export type AutomationTarget =
	| {
			kind: "notes";
			label: string;
			noteIds: Array<Id<"notes">>;
	  }
	| {
			kind: "workspace";
			label: string;
	  };

export type AutomationAppSource = {
	id: string;
	label: string;
	provider: ChatAppSourceProvider;
};

export type AutomationDraft = {
	title: string;
	prompt: string;
	projectId: Id<"projects"> | null;
	model: ChatModelId;
	reasoningEffort: "low" | "medium" | "high" | "xhigh";
	serviceTier: ServiceTier;
	authorName?: string;
	appSources: AutomationAppSource[];
	webSearchEnabled: boolean;
	appsEnabled: boolean;
	schedule: AutomationSchedule;
	destination: "current_chat" | "standalone";
	deliveryPolicy: AutomationDeliveryPolicy;
	stopCondition?: string | null;
	target: AutomationTarget;
};

/** List rows omit the full prompt; edit flows load `AutomationRecord`. */
export type AutomationListItem = FunctionReturnType<
	typeof api.automations.list
>[number];

export type AutomationRecord = NonNullable<
	FunctionReturnType<typeof api.automations.get>
>;
