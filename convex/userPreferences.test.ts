import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const createClient = () => {
	const t = convexTest(schema, modules);

	return t.withIdentity(ownerIdentity);
};

test("unrelated preference updates preserve an explicit steer preference", async () => {
	const asOwner = createClient();
	await asOwner.mutation(api.userPreferences.update, {
		followUpBehavior: "steer",
	});

	const updated = await asOwner.mutation(api.userPreferences.update, {
		jobTitle: "CPO",
	});

	expect(updated.followUpBehavior).toBe("steer");
	expect(
		(await asOwner.query(api.userPreferences.get, {})).followUpBehavior,
	).toBe("steer");
});
