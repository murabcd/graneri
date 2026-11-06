import * as React from "react";
import type { AttachableAssistantRun } from "@/lib/attachable-assistant-run";

export type ChatTurnAdmission =
	| { status: "canceled" }
	| AdmittedTurn<"direct">
	| AdmittedTurn<"current_run">;

type AdmittedTurn<Status extends "current_run" | "direct"> = {
	beginDirectSubmission: () => void;
	completeQueuedAdmission: () => void;
	status: Status;
};

type LocalSubmissionBoundary = {
	promise: Promise<SubmissionBoundaryOutcome>;
	release: (outcome: SubmissionBoundaryOutcome) => void;
};

type SubmissionBoundaryOutcome = "active_run" | "no_active" | "queued";

const NO_ACTIVE_SUBMISSION_BOUNDARY =
	Promise.resolve<SubmissionBoundaryOutcome>("no_active");

const createLocalSubmissionBoundary = (): LocalSubmissionBoundary => {
	let isReleased = false;
	let resolveBoundary!: (outcome: SubmissionBoundaryOutcome) => void;
	const promise = new Promise<SubmissionBoundaryOutcome>((resolve) => {
		resolveBoundary = resolve;
	});
	const release = (outcome: SubmissionBoundaryOutcome) => {
		if (isReleased) {
			return;
		}
		isReleased = true;
		resolveBoundary(outcome);
	};

	return { promise, release };
};

export const useChatTurnAdmission = ({
	isAiRequestPending,
	activeRun,
	scopeKey,
}: {
	isAiRequestPending: boolean;
	activeRun: AttachableAssistantRun | null;
	scopeKey: string;
}) => {
	const scopeKeyRef = React.useRef(scopeKey);
	const scopeVersionRef = React.useRef(0);
	const unobservedDirectSubmissionRef =
		React.useRef<LocalSubmissionBoundary | null>(null);
	const pendingAdmissionBoundaryRef =
		React.useRef<LocalSubmissionBoundary | null>(null);
	const admissionBoundariesRef = React.useRef(
		new Set<LocalSubmissionBoundary>(),
	);
	const admissionTailRef = React.useRef(NO_ACTIVE_SUBMISSION_BOUNDARY);
	const cancelPendingAdmissions = React.useCallback(() => {
		scopeVersionRef.current += 1;
		for (const boundary of admissionBoundariesRef.current) {
			boundary.release("no_active");
		}
		admissionBoundariesRef.current.clear();
		unobservedDirectSubmissionRef.current = null;
		pendingAdmissionBoundaryRef.current = null;
		admissionTailRef.current = NO_ACTIVE_SUBMISSION_BOUNDARY;
	}, []);
	React.useLayoutEffect(() => {
		if (scopeKeyRef.current === scopeKey) return;
		cancelPendingAdmissions();
		scopeKeyRef.current = scopeKey;
	}, [cancelPendingAdmissions, scopeKey]);

	const settleAdmissionBoundary = React.useCallback(
		(boundary: LocalSubmissionBoundary, outcome: SubmissionBoundaryOutcome) => {
			boundary.release(outcome);
			admissionBoundariesRef.current.delete(boundary);
			if (pendingAdmissionBoundaryRef.current === boundary) {
				pendingAdmissionBoundaryRef.current = null;
			}
		},
		[],
	);
	const discardAdmissionBoundary = React.useCallback(
		(boundary: LocalSubmissionBoundary, outcome: SubmissionBoundaryOutcome) => {
			settleAdmissionBoundary(boundary, outcome);
			if (unobservedDirectSubmissionRef.current === boundary) {
				unobservedDirectSubmissionRef.current = null;
			}
		},
		[settleAdmissionBoundary],
	);
	const completeAdmissionBoundary = React.useCallback(
		(boundary: LocalSubmissionBoundary) => {
			settleAdmissionBoundary(
				boundary,
				unobservedDirectSubmissionRef.current === boundary
					? "active_run"
					: "no_active",
			);
		},
		[settleAdmissionBoundary],
	);

	// A turn is marked as sent only when it dispatches: one that ends without
	// sending (canceled, held back, queued, or kept unsent) leaves no pending
	// request behind for later turns to wait on.
	const admit = React.useCallback(
		<Status extends "current_run" | "direct">(
			boundary: LocalSubmissionBoundary,
			scopeVersion: number,
			status: Status,
		): AdmittedTurn<Status> => ({
			beginDirectSubmission: () => {
				if (scopeVersionRef.current === scopeVersion) {
					unobservedDirectSubmissionRef.current = boundary;
				}
			},
			completeQueuedAdmission: () =>
				discardAdmissionBoundary(boundary, "queued"),
			status,
		}),
		[discardAdmissionBoundary],
	);

	React.useEffect(() => {
		const boundary = unobservedDirectSubmissionRef.current;
		if (activeRun && boundary) {
			discardAdmissionBoundary(boundary, "active_run");
		}
	}, [discardAdmissionBoundary, activeRun]);

	React.useEffect(() => cancelPendingAdmissions, [cancelPendingAdmissions]);

	const runTurnAdmission = React.useCallback(
		<Result>(operation: (admission: ChatTurnAdmission) => Promise<Result>) => {
			const operationScopeVersion = scopeVersionRef.current;
			const unobservedDirectSubmission = unobservedDirectSubmissionRef.current;
			const pendingAdmissionBoundary = pendingAdmissionBoundaryRef.current;
			if (
				activeRun ||
				isAiRequestPending ||
				unobservedDirectSubmission ||
				pendingAdmissionBoundary
			) {
				const predecessorBoundary = admissionTailRef.current;
				const boundary = createLocalSubmissionBoundary();
				admissionBoundariesRef.current.add(boundary);
				admissionTailRef.current = boundary.promise;
				pendingAdmissionBoundaryRef.current = boundary;
				const predecessorOwnsPendingRequest = Boolean(
					unobservedDirectSubmission || pendingAdmissionBoundary,
				);
				const result = predecessorBoundary.then((predecessorOutcome) => {
					if (scopeVersionRef.current !== operationScopeVersion) {
						return operation({ status: "canceled" });
					}
					if (
						!activeRun &&
						predecessorOutcome === "no_active" &&
						(predecessorOwnsPendingRequest || !isAiRequestPending)
					) {
						return operation(admit(boundary, operationScopeVersion, "direct"));
					}
					return operation(
						admit(boundary, operationScopeVersion, "current_run"),
					);
				});
				void result.then(
					() => completeAdmissionBoundary(boundary),
					() => discardAdmissionBoundary(boundary, "no_active"),
				);
				return result;
			}

			const boundary = createLocalSubmissionBoundary();
			admissionBoundariesRef.current.add(boundary);
			pendingAdmissionBoundaryRef.current = boundary;
			admissionTailRef.current = boundary.promise;
			const result = Promise.resolve().then(() =>
				operation(
					scopeVersionRef.current === operationScopeVersion
						? admit(boundary, operationScopeVersion, "direct")
						: { status: "canceled" },
				),
			);
			void result.then(
				() => completeAdmissionBoundary(boundary),
				() => discardAdmissionBoundary(boundary, "no_active"),
			);
			return result;
		},
		[
			admit,
			completeAdmissionBoundary,
			discardAdmissionBoundary,
			isAiRequestPending,
			activeRun,
		],
	);

	return { cancelPendingAdmissions, runTurnAdmission };
};
