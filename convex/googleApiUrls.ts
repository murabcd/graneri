export const GOOGLE_CALENDAR_API_URL = "https://www.googleapis.com/calendar/v3";
export const GOOGLE_CALENDAR_LIST_API_URL = `${GOOGLE_CALENDAR_API_URL}/users/me/calendarList`;
export const GOOGLE_DRIVE_API_URL = "https://www.googleapis.com/drive/v3";

export const getGoogleCalendarApiUrl = (calendarId: string) =>
	`${GOOGLE_CALENDAR_API_URL}/calendars/${encodeURIComponent(calendarId)}`;

export const getGoogleCalendarEventsApiUrl = (calendarId: string) =>
	`${getGoogleCalendarApiUrl(calendarId)}/events`;

export const getGoogleCalendarEventApiUrl = (
	calendarId: string,
	eventId: string,
) =>
	`${getGoogleCalendarEventsApiUrl(calendarId)}/${encodeURIComponent(eventId)}`;

export const withGoogleApiQuery = (
	url: string,
	query: Record<string, string>,
) => `${url}?${new URLSearchParams(query)}`;
