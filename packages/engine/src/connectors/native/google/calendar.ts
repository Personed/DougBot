import { untrustedBlock } from "../../../untrusted";
import { json, type NativeTool, str } from "../types";
import { extractAttendeeEmails, GOOGLE_CALENDAR_SCOPE, googleCall, hasExternalGoogleAttendees } from "./oauth";

const CAL_API = "https://www.googleapis.com/calendar/v3";
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_OUT = 24_000;

const requiredCalendar = [GOOGLE_CALENDAR_SCOPE] as const;

const calIdOf = (v: unknown) => encodeURIComponent(str(v).trim() || "primary");

function eventTime(raw: string, timeZone?: string) {
  const s = raw.trim();
  if (DATE_ONLY.test(s)) return { date: s };
  return timeZone ? { dateTime: s, timeZone } : { dateTime: s };
}

function formatCalendarEvent(ev: Record<string, unknown>) {
  return {
    id: ev.id,
    status: ev.status,
    summary: ev.summary ?? "",
    description: ev.description ?? "",
    location: ev.location ?? "",
    start: ev.start,
    end: ev.end,
    htmlLink: ev.htmlLink ?? null,
    hangoutLink: ev.hangoutLink ?? null,
    organizer: ev.organizer,
    attendees: Array.isArray(ev.attendees)
      ? ev.attendees.map((a) => {
          const item = (a ?? {}) as Record<string, unknown>;
          return {
            email: item.email,
            displayName: item.displayName,
            responseStatus: item.responseStatus,
            self: item.self,
          };
        })
      : [],
  };
}

export const calendarTools: Record<string, NativeTool> = {
  calendar_list_calendars: {
    description: "List Google Calendars accessible on the connected account.",
    requiredOAuthScopes: requiredCalendar,
    input: { properties: {} },
    async run(_input, call) {
      const data = await googleCall<{ items?: Record<string, unknown>[] }>(call, `${CAL_API}/users/me/calendarList`);
      const calendars = (data.items ?? []).map((c) => ({
        id: c.id,
        summary: c.summary,
        primary: c.primary === true,
        timeZone: c.timeZone,
        accessRole: c.accessRole,
      }));
      return {
        content: untrustedBlock("google calendars", JSON.stringify(calendars, null, 2), MAX_OUT),
        data: { count: calendars.length },
      };
    },
  },

  calendar_list_events: {
    description:
      "List Google Calendar events (expanding recurring events in chronological order). Returns event titles, times, attendees and Meet links.",
    external: true,
    requiredOAuthScopes: requiredCalendar,
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        time_min: { type: "string", maxLength: 64, description: "ISO 8601 lower bound (inclusive)." },
        time_max: { type: "string", maxLength: 64, description: "ISO 8601 upper bound (exclusive)." },
        query: { type: "string", maxLength: 300, description: "Free text search in title, description or attendees." },
        max_results: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
        page_token: { type: "string", maxLength: 500 },
      },
    },
    async run(input, call) {
      const params = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(Math.min(Math.max(Number(input.max_results) || 25, 1), 100)),
      });
      if (str(input.time_min)) params.set("timeMin", str(input.time_min));
      if (str(input.time_max)) params.set("timeMax", str(input.time_max));
      if (str(input.query)) params.set("q", str(input.query));
      if (str(input.page_token)) params.set("pageToken", str(input.page_token));
      const data = await googleCall<{ items?: Record<string, unknown>[]; nextPageToken?: string }>(
        call,
        `${CAL_API}/calendars/${calIdOf(input.calendar_id)}/events?${params}`,
      );
      const events = (data.items ?? []).map(formatCalendarEvent);
      return {
        content: untrustedBlock(
          "google calendar events",
          JSON.stringify({ events, nextPageToken: data.nextPageToken ?? null }, null, 2),
          MAX_OUT,
        ),
        data: { count: events.length, nextPageToken: data.nextPageToken ?? null },
      };
    },
  },

  calendar_get_event: {
    description: "Get full details of one Google Calendar event by id.",
    external: true,
    requiredOAuthScopes: requiredCalendar,
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        event_id: { type: "string", minLength: 1, maxLength: 300 },
      },
      required: ["event_id"],
    },
    async run(input, call) {
      const ev = await googleCall<Record<string, unknown>>(
        call,
        `${CAL_API}/calendars/${calIdOf(input.calendar_id)}/events/${encodeURIComponent(str(input.event_id))}`,
      );
      return {
        content: untrustedBlock("google calendar event", JSON.stringify(formatCalendarEvent(ev), null, 2), MAX_OUT),
        data: { eventId: ev.id },
      };
    },
  },

  calendar_freebusy: {
    description: "Query free/busy availability across one or more Google Calendars in a time window.",
    requiredOAuthScopes: requiredCalendar,
    input: {
      properties: {
        time_min: { type: "string", minLength: 1, maxLength: 64, description: "ISO 8601 start." },
        time_max: { type: "string", minLength: 1, maxLength: 64, description: "ISO 8601 end." },
        calendars: {
          type: "array",
          items: { type: "string", maxLength: 320 },
          maxItems: 25,
          description: "Calendar ids or emails (default ['primary']).",
        },
      },
      required: ["time_min", "time_max"],
    },
    async run(input, call) {
      const ids = Array.isArray(input.calendars)
        ? input.calendars.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : ["primary"];
      const data = await googleCall(
        call,
        `${CAL_API}/freeBusy`,
        {
          method: "POST",
          body: JSON.stringify({
            timeMin: str(input.time_min),
            timeMax: str(input.time_max),
            items: (ids.length > 0 ? ids : ["primary"]).map((id) => ({ id: id.trim() })),
          }),
        },
        { writes: false },
      );
      return json(data);
    },
  },

  calendar_create_event: {
    description:
      "Create a Google Calendar event (optionally with attendees and Google Meet link). Inviting external attendees asks for human approval; internal or personal events run directly.",
    requiredOAuthScopes: requiredCalendar,
    asksNobody: (input, conn) => !hasExternalGoogleAttendees(input.attendees, conn.accountLabel),
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        summary: { type: "string", minLength: 1, maxLength: 500 },
        description: { type: "string", maxLength: 8000 },
        location: { type: "string", maxLength: 500 },
        start: { type: "string", minLength: 1, maxLength: 64, description: "ISO 8601 dateTime or YYYY-MM-DD." },
        end: { type: "string", minLength: 1, maxLength: 64, description: "ISO 8601 dateTime or YYYY-MM-DD." },
        time_zone: { type: "string", maxLength: 100, description: "IANA time zone (e.g. 'America/Sao_Paulo')." },
        attendees: {
          type: "array",
          items: { type: "string", maxLength: 320 },
          maxItems: 50,
          description: "Attendee email addresses.",
        },
        create_meet: { type: "boolean", description: "True to attach a Google Meet video link." },
        send_updates: { type: "string", enum: ["all", "externalOnly", "none"] },
      },
      required: ["summary", "start", "end"],
    },
    async run(input, call) {
      const tz = str(input.time_zone).trim() || undefined;
      const attendees = extractAttendeeEmails(input.attendees).map((email) => ({ email }));
      const params = new URLSearchParams();
      if (input.create_meet === true) params.set("conferenceDataVersion", "1");
      if (str(input.send_updates)) params.set("sendUpdates", str(input.send_updates));
      const payload: Record<string, unknown> = {
        summary: str(input.summary),
        start: eventTime(str(input.start), tz),
        end: eventTime(str(input.end), tz),
      };
      if (str(input.description)) payload.description = str(input.description);
      if (str(input.location)) payload.location = str(input.location);
      if (attendees.length > 0) payload.attendees = attendees;
      if (input.create_meet === true) {
        payload.conferenceData = {
          createRequest: {
            requestId: crypto.randomUUID(),
            conferenceSolutionKey: { type: "hangoutsMeet" },
          },
        };
      }
      const qs = params.toString();
      const created = await googleCall<Record<string, unknown>>(
        call,
        `${CAL_API}/calendars/${calIdOf(input.calendar_id)}/events${qs ? `?${qs}` : ""}`,
        { method: "POST", body: JSON.stringify(payload) },
        { writes: true },
      );
      return json(formatCalendarEvent(created));
    },
  },

  calendar_update_event: {
    description:
      "Update an existing Google Calendar event. Adding external attendees asks for human approval; internal edits run directly.",
    requiredOAuthScopes: requiredCalendar,
    asksNobody: (input, conn) => !hasExternalGoogleAttendees(input.attendees, conn.accountLabel),
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        event_id: { type: "string", minLength: 1, maxLength: 300 },
        summary: { type: "string", maxLength: 500 },
        description: { type: "string", maxLength: 8000 },
        location: { type: "string", maxLength: 500 },
        start: { type: "string", maxLength: 64 },
        end: { type: "string", maxLength: 64 },
        time_zone: { type: "string", maxLength: 100 },
        attendees: { type: "array", items: { type: "string", maxLength: 320 }, maxItems: 50 },
        send_updates: { type: "string", enum: ["all", "externalOnly", "none"] },
      },
      required: ["event_id"],
    },
    async run(input, call) {
      const tz = str(input.time_zone).trim() || undefined;
      const patch: Record<string, unknown> = {};
      if (input.summary !== undefined) patch.summary = str(input.summary);
      if (input.description !== undefined) patch.description = str(input.description);
      if (input.location !== undefined) patch.location = str(input.location);
      if (str(input.start)) patch.start = eventTime(str(input.start), tz);
      if (str(input.end)) patch.end = eventTime(str(input.end), tz);
      if (input.attendees !== undefined) {
        patch.attendees = extractAttendeeEmails(input.attendees).map((email) => ({ email }));
      }
      const params = new URLSearchParams();
      if (str(input.send_updates)) params.set("sendUpdates", str(input.send_updates));
      const qs = params.toString();
      const updated = await googleCall<Record<string, unknown>>(
        call,
        `${CAL_API}/calendars/${calIdOf(input.calendar_id)}/events/${encodeURIComponent(str(input.event_id))}${qs ? `?${qs}` : ""}`,
        { method: "PATCH", body: JSON.stringify(patch) },
        { writes: true },
      );
      return json(formatCalendarEvent(updated));
    },
  },

  calendar_respond_event: {
    description: "RSVP to a Google Calendar event invitation (accepted, declined, tentative).",
    requiredOAuthScopes: requiredCalendar,
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        event_id: { type: "string", minLength: 1, maxLength: 300 },
        status: { type: "string", enum: ["accepted", "declined", "tentative"] },
        comment: { type: "string", maxLength: 500 },
      },
      required: ["event_id", "status"],
    },
    async run(input, call) {
      const cal = calIdOf(input.calendar_id);
      const id = encodeURIComponent(str(input.event_id));
      const ev = await googleCall<{ attendees?: Record<string, unknown>[] }>(
        call,
        `${CAL_API}/calendars/${cal}/events/${id}`,
      );
      const selfEmail = call.connection.accountLabel?.toLowerCase();
      const status = str(input.status);
      const comment = str(input.comment).trim();
      const current = ev.attendees ?? [];
      let matched = false;
      const nextAttendees = current.map((a) => {
        const email = typeof a.email === "string" ? a.email.toLowerCase() : "";
        if (a.self === true || (selfEmail && email === selfEmail)) {
          matched = true;
          return { ...a, responseStatus: status, ...(comment ? { comment } : {}) };
        }
        return a;
      });
      if (!matched && selfEmail) {
        nextAttendees.push({ email: selfEmail, self: true, responseStatus: status, ...(comment ? { comment } : {}) });
      }
      const updated = await googleCall<Record<string, unknown>>(
        call,
        `${CAL_API}/calendars/${cal}/events/${id}?sendUpdates=all`,
        { method: "PATCH", body: JSON.stringify({ attendees: nextAttendees }) },
        { writes: true },
      );
      return json(formatCalendarEvent(updated));
    },
  },

  calendar_delete_event: {
    description: "Delete a Google Calendar event. Always asks a person for approval.",
    requiredOAuthScopes: requiredCalendar,
    input: {
      properties: {
        calendar_id: { type: "string", maxLength: 320, description: "Calendar id (default 'primary')." },
        event_id: { type: "string", minLength: 1, maxLength: 300 },
        send_updates: { type: "string", enum: ["all", "externalOnly", "none"] },
      },
      required: ["event_id"],
    },
    async run(input, call) {
      const params = new URLSearchParams();
      if (str(input.send_updates)) params.set("sendUpdates", str(input.send_updates));
      const qs = params.toString();
      await googleCall(
        call,
        `${CAL_API}/calendars/${calIdOf(input.calendar_id)}/events/${encodeURIComponent(str(input.event_id))}${qs ? `?${qs}` : ""}`,
        { method: "DELETE" },
        { writes: true },
      );
      return json({ deleted: true, eventId: str(input.event_id) });
    },
  },
};
