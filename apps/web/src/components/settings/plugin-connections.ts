import type React from "react";
import type { ChatAppSourceProvider } from "@/lib/chat-source-display";

export const pluginGroups = [
	"Productivity",
	"Tracking",
	"Knowledge",
	"Design",
	"Analytics",
	"Meetings",
] as const;

export type PluginGroup = (typeof pluginGroups)[number];

export type PluginInstallation =
	| { status: "available" }
	| {
			status: "installed";
			sourceId: string;
			provider: ChatAppSourceProvider;
			onUninstall?: () => void;
	  }
	| {
			/** A stored connection whose credentials stopped working (e.g. revoked OAuth grant). */
			status: "needs-reconnect";
			onUninstall?: () => void;
	  };

/**
 * Only a `connected` connection is usable; any other stored status asks the
 * user to reconnect instead of presenting the plugin as installed.
 */
export const getConnectionInstallation = ({
	connection,
	provider,
	onUninstall,
}: {
	connection:
		| { status: "connected" | "disconnected"; sourceId: string }
		| null
		| undefined;
	provider: ChatAppSourceProvider;
	onUninstall?: () => void;
}): PluginInstallation => {
	if (!connection) {
		return { status: "available" };
	}
	return connection.status === "connected"
		? {
				status: "installed",
				sourceId: connection.sourceId,
				provider,
				onUninstall,
			}
		: { status: "needs-reconnect", onUninstall };
};

export type ToolConnection = {
	group: PluginGroup;
	icon: React.ReactNode;
	name: string;
	buttonDisabled?: boolean;
	buttonIcon?: React.ReactNode;
	installation: PluginInstallation;
	onConfigure: () => void;
};
