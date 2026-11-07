import type { ConvexReactClient } from "convex/react";
import { ConvexProviderWithAuth } from "convex/react";
import type * as React from "react";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from "react";
import { authClient } from "@/lib/auth-client";

type ConvexAuthTokenState = {
	/** The session whose token fetch failed, or null when the last fetch succeeded. */
	failedSessionId: string | null;
	/** Bumped by `retry` so Convex re-runs `fetchAccessToken`. */
	attempt: number;
};

let convexAuthTokenState: ConvexAuthTokenState = {
	failedSessionId: null,
	attempt: 0,
};
const convexAuthTokenListeners = new Set<() => void>();

const setConvexAuthTokenState = (next: ConvexAuthTokenState) => {
	if (
		next.failedSessionId === convexAuthTokenState.failedSessionId &&
		next.attempt === convexAuthTokenState.attempt
	) {
		return;
	}
	convexAuthTokenState = next;
	for (const listener of convexAuthTokenListeners) {
		listener();
	}
};

const subscribeConvexAuthTokenState = (listener: () => void) => {
	convexAuthTokenListeners.add(listener);
	return () => {
		convexAuthTokenListeners.delete(listener);
	};
};

const getConvexAuthTokenState = () => convexAuthTokenState;

/**
 * Whether exchanging the signed-in session for a Convex token failed, plus a
 * retry that re-runs the exchange. Lets the bootstrap screen surface an error
 * instead of waiting forever.
 */
export const useConvexAuthTokenFailure = () => {
	const state = useSyncExternalStore(
		subscribeConvexAuthTokenState,
		getConvexAuthTokenState,
		getConvexAuthTokenState,
	);
	const retry = useCallback(() => {
		setConvexAuthTokenState({
			failedSessionId: null,
			attempt: convexAuthTokenState.attempt + 1,
		});
	}, []);
	return { failedSessionId: state.failedSessionId, retry };
};

const useGraneriConvexAuth = () => {
	const { data: session, isPending } = authClient.useSession();
	const { attempt } = useSyncExternalStore(
		subscribeConvexAuthTokenState,
		getConvexAuthTokenState,
		getConvexAuthTokenState,
	);
	const cachedTokenRef = useRef<string | null>(null);
	const pendingTokenRef = useRef<Promise<string | null> | null>(null);
	const cachedSessionIdRef = useRef<string | undefined>(undefined);
	const sessionId = session?.session.id ?? undefined;

	const fetchAccessToken = useCallback(
		async ({
			forceRefreshToken = false,
		}: {
			forceRefreshToken?: boolean;
		} = {}) => {
			// `attempt` is part of this callback's identity so a retry makes Convex
			// fetch again; reading it here keeps the dependency explicit.
			void attempt;
			if (!sessionId) {
				cachedSessionIdRef.current = undefined;
				cachedTokenRef.current = null;
				pendingTokenRef.current = null;
				return null;
			}

			if (cachedSessionIdRef.current !== sessionId) {
				cachedSessionIdRef.current = sessionId;
				cachedTokenRef.current = null;
				pendingTokenRef.current = null;
			}

			if (cachedTokenRef.current && !forceRefreshToken) {
				return cachedTokenRef.current;
			}

			if (!forceRefreshToken && pendingTokenRef.current) {
				return pendingTokenRef.current;
			}

			// A fetch started for one session must never populate the cache of the
			// next one (sign-out/sign-in while the request is in flight).
			const isCurrentSession = () => cachedSessionIdRef.current === sessionId;
			const request: Promise<string | null> = authClient.convex
				.token({ fetchOptions: { throw: false } })
				.then(({ data }) => data?.token || null)
				.catch(() => null)
				.then((token) => {
					if (!isCurrentSession()) {
						return null;
					}
					cachedTokenRef.current = token;
					setConvexAuthTokenState({
						failedSessionId: token ? null : sessionId,
						attempt: convexAuthTokenState.attempt,
					});
					return token;
				})
				.finally(() => {
					if (pendingTokenRef.current === request) {
						pendingTokenRef.current = null;
					}
				});
			pendingTokenRef.current = request;

			return request;
		},
		[attempt, sessionId],
	);

	return useMemo(
		() => ({
			isLoading: isPending,
			isAuthenticated: Boolean(sessionId),
			fetchAccessToken,
		}),
		[fetchAccessToken, isPending, sessionId],
	);
};

const useCrossDomainOneTimeToken = () => {
	useEffect(() => {
		const verifyOneTimeToken = async () => {
			if (typeof window === "undefined" || !window.location?.href) {
				return;
			}

			const url = new URL(window.location.href);
			const token = url.searchParams.get("ott");
			if (!token) {
				return;
			}

			url.searchParams.delete("ott");
			window.history.replaceState({}, "", url);

			const result = await authClient.crossDomain.oneTimeToken.verify({
				token,
			});
			const sessionToken = result.data?.session.token;
			if (!sessionToken) {
				return;
			}

			await authClient.getSession({
				fetchOptions: {
					headers: {
						Authorization: `Bearer ${sessionToken}`,
					},
				},
			});
			authClient.updateSession();
		};

		void verifyOneTimeToken();
	}, []);
};

export function GraneriConvexAuthProvider({
	children,
	client,
}: {
	children: React.ReactNode;
	client: ConvexReactClient;
}) {
	useCrossDomainOneTimeToken();

	return (
		<ConvexProviderWithAuth client={client} useAuth={useGraneriConvexAuth}>
			{children}
		</ConvexProviderWithAuth>
	);
}
