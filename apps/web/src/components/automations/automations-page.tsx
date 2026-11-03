"use client";

import { Button } from "@workspace/ui/components/button";
import { Card, CardContent } from "@workspace/ui/components/card";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@workspace/ui/components/empty";
import { cn } from "cn";
import { Clock, Pause } from "lucide-react";
import type * as React from "react";
import { PageTitle } from "@/components/layout/page-title";
import {
	groupItemsByRelativeDate,
	RELATIVE_DATE_GROUP_SECTIONS,
} from "@/lib/group-by-relative-date";
import { AutomationActionsMenu } from "./automation-actions-menu";
import { AutomationDetailsSheet } from "./automation-details-sheet";
import type { AutomationListItem } from "./automation-types";
import { getAutomationSchedulePeriodLabel } from "./automation-utils";

export type AutomationsPageProps = {
	automations: AutomationListItem[] | undefined;
	projects: React.ComponentProps<typeof AutomationDetailsSheet>["projects"];
	isDesktopMac: boolean;
	onCreateAutomation: () => void;
	onDeleteAutomation: (automationId: AutomationListItem["id"]) => void;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
	onOpenChat: (chatId: string) => void;
	onRunAutomationNow: (automationId: AutomationListItem["id"]) => Promise<void>;
	onToggleAutomationPaused: (automationId: AutomationListItem["id"]) => void;
};

export function AutomationsPage({
	automations,
	projects,
	isDesktopMac,
	onCreateAutomation,
	onDeleteAutomation,
	onEditAutomation,
	onOpenChat,
	onRunAutomationNow,
	onToggleAutomationPaused,
}: AutomationsPageProps) {
	return (
		<div className="flex flex-1 justify-center px-4 pb-6 md:px-6">
			<div
				className={cn(
					"flex w-full max-w-5xl flex-col gap-6",
					isDesktopMac ? "pt-2 md:pt-4" : "pt-0",
				)}
			>
				<section className="mx-auto w-full max-w-xl space-y-6">
					<PageTitle isDesktopMac={isDesktopMac}>Automated work</PageTitle>
					<Card className="overflow-hidden rounded-lg border-border py-0 shadow-sm">
						<CardContent
							aria-busy={automations === undefined}
							className="flex items-start justify-between gap-4 p-5"
						>
							<div>
								{automations !== undefined ? (
									<p className="text-5xl leading-none tracking-tight tabular-nums">
										{automations.length}
									</p>
								) : null}
							</div>
						</CardContent>
					</Card>
				</section>
				<section className="flex justify-center py-4">
					{automations === undefined ? null : automations.length > 0 ? (
						<AutomationsList
							automations={automations}
							projects={projects}
							onDeleteAutomation={onDeleteAutomation}
							onEditAutomation={onEditAutomation}
							onOpenChat={onOpenChat}
							onRunAutomationNow={onRunAutomationNow}
							onToggleAutomationPaused={onToggleAutomationPaused}
						/>
					) : (
						<Empty className="max-w-xl">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<Clock className="size-4" />
								</EmptyMedia>
								<EmptyTitle>No automations yet</EmptyTitle>
								<EmptyDescription>
									Create a scheduled prompt and it will show up here
								</EmptyDescription>
							</EmptyHeader>
							<EmptyContent>
								<Button type="button" onClick={onCreateAutomation}>
									New automation
								</Button>
							</EmptyContent>
						</Empty>
					)}
				</section>
			</div>
		</div>
	);
}

function AutomationsList({
	automations,
	projects,
	onDeleteAutomation,
	onEditAutomation,
	onOpenChat,
	onRunAutomationNow,
	onToggleAutomationPaused,
}: {
	automations: AutomationListItem[];
	projects: AutomationsPageProps["projects"];
	onDeleteAutomation: (automationId: AutomationListItem["id"]) => void;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
	onOpenChat: (chatId: string) => void;
	onRunAutomationNow: (automationId: AutomationListItem["id"]) => Promise<void>;
	onToggleAutomationPaused: (automationId: AutomationListItem["id"]) => void;
}) {
	const groupedAutomations = groupItemsByRelativeDate(
		automations,
		(automation) => automation.createdAt,
	);
	const sections = RELATIVE_DATE_GROUP_SECTIONS.map((section) => ({
		...section,
		automations: groupedAutomations[section.key],
	}));

	return (
		<div className="w-full max-w-xl space-y-1">
			{sections.map((section) => {
				if (section.automations.length === 0) {
					return null;
				}

				return (
					<div key={section.key} className="space-y-2">
						<div className="flex h-6 shrink-0 items-center rounded-md px-2 text-xs font-medium text-foreground/70">
							{section.label}
						</div>
						<div className="space-y-2">
							{section.automations.map((automation) => (
								<AutomationListItemRow
									key={automation.id}
									automation={automation}
									projects={projects}
									onDeleteAutomation={onDeleteAutomation}
									onEditAutomation={onEditAutomation}
									onOpenChat={onOpenChat}
									onRunAutomationNow={onRunAutomationNow}
									onToggleAutomationPaused={onToggleAutomationPaused}
								/>
							))}
						</div>
					</div>
				);
			})}
		</div>
	);
}

function AutomationListItemRow({
	automation,
	projects,
	onDeleteAutomation,
	onEditAutomation,
	onOpenChat,
	onRunAutomationNow,
	onToggleAutomationPaused,
}: {
	automation: AutomationListItem;
	projects: AutomationsPageProps["projects"];
	onDeleteAutomation: (automationId: AutomationListItem["id"]) => void;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
	onOpenChat: (chatId: string) => void;
	onRunAutomationNow: (automationId: AutomationListItem["id"]) => Promise<void>;
	onToggleAutomationPaused: (automationId: AutomationListItem["id"]) => void;
}) {
	const authorName = automation.authorName?.trim() || "Unknown user";

	return (
		<div className="group flex items-center rounded-lg p-1 transition-colors hover:bg-accent has-[[data-automation-actions]:focus-visible]:bg-transparent has-[[data-automation-actions]:hover]:bg-transparent">
			<AutomationDetailsSheet
				automation={automation}
				projects={projects}
				onEditAutomation={onEditAutomation}
				onOpenChat={onOpenChat}
			>
				<button
					type="button"
					className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg p-1 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
				>
					<div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
						{automation.isPaused ? (
							<Pause className="size-4" />
						) : (
							<Clock className="size-4" />
						)}
					</div>
					<div className="min-w-0 flex-1">
						<div className="truncate text-sm font-medium">
							{automation.title}
						</div>
						<div className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
							<span className="truncate">{authorName}</span>
							<span aria-hidden="true">·</span>
							<span className="truncate">
								{getAutomationSchedulePeriodLabel(automation)}
							</span>
						</div>
					</div>
				</button>
			</AutomationDetailsSheet>
			<AutomationActionsMenu
				automation={automation}
				onDeleteAutomation={onDeleteAutomation}
				onEditAutomation={onEditAutomation}
				onRunAutomationNow={onRunAutomationNow}
				onToggleAutomationPaused={onToggleAutomationPaused}
			/>
		</div>
	);
}
