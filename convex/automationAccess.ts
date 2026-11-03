import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const requireOwnedAutomation = async (
	ctx: QueryCtx | MutationCtx,
	ownerTokenIdentifier: string,
	automationId: Id<"automations">,
) => {
	const automation = await ctx.db.get(automationId);

	if (!automation || automation.ownerTokenIdentifier !== ownerTokenIdentifier) {
		throw new ConvexError({
			code: "AUTOMATION_NOT_FOUND",
			message: "Automation not found.",
		});
	}

	return automation;
};
