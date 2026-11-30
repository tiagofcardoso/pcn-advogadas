"""Google Calendar API service via Service Account for bi-directional real-time sync."""

import asyncio
import json
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from google.oauth2 import service_account
from googleapiclient.discovery import build

from pcn.core.config import get_settings

logger = logging.getLogger("pcn.google_calendar")


def _resolve_lisbon_tz() -> tzinfo:
    try:
        return ZoneInfo("Europe/Lisbon")
    except ZoneInfoNotFoundError:
        return UTC


_LISBON_TZ = _resolve_lisbon_tz()
_SCOPES = ["https://www.googleapis.com/auth/calendar"]


@dataclass(frozen=True)
class GoogleApiEvent:
    uid: str
    title: str
    subtitle: str | None
    date: str  # YYYY-MM-DD
    time: str  # HH:MM
    event_type: str  # Compromisso | Diligência | Prazo | Férias / Ausência


def _classify_google_event(title: str, description: str | None) -> str:
    combined = f"{title} {description or ''}".lower()
    if "prazo" in combined:
        return "Prazo"
    if (
        "férias" in combined
        or "ferias" in combined
        or "ausência" in combined
        or "ausencia" in combined
    ):
        return "Férias / Ausência"
    if (
        "diligência" in combined
        or "diligencia" in combined
        or "audiência" in combined
        or "audiencia" in combined
        or "julgamento" in combined
    ):
        return "Diligência"
    return "Compromisso"


class GoogleCalendarService:
    def __init__(self) -> None:
        self.settings = get_settings()

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.GOOGLE_SERVICE_ACCOUNT_JSON)

    @property
    def calendar_id(self) -> str:
        return self.settings.GOOGLE_CALENDAR_ID

    def _get_service(self) -> Any:
        raw_json = self.settings.GOOGLE_SERVICE_ACCOUNT_JSON
        if not raw_json:
            return None
        secret_str = raw_json.get_secret_value().strip()
        if not secret_str:
            return None

        try:
            info = json.loads(secret_str)
            creds = service_account.Credentials.from_service_account_info(
                info, scopes=_SCOPES
            )
            return build("calendar", "v3", credentials=creds, cache_discovery=False)
        except Exception:
            logger.exception("Falha ao inicializar o cliente Google Calendar API via Service Account.")
            return None

    def _sync_list_events(self, max_results: int = 150) -> list[GoogleApiEvent]:
        service = self._get_service()
        if not service:
            return []

        now = datetime.now(_LISBON_TZ)
        time_min = (now - timedelta(days=30)).isoformat()
        time_max = (now + timedelta(days=365)).isoformat()

        try:
            res = (
                service.events()
                .list(
                    calendarId=self.calendar_id,
                    timeMin=time_min,
                    timeMax=time_max,
                    maxResults=max_results,
                    singleEvents=True,
                    orderBy="startTime",
                )
                .execute()
            )
        except Exception:
            logger.exception("Erro ao obter eventos da Google Calendar API.")
            return []

        items = res.get("items", [])
        parsed_events: list[GoogleApiEvent] = []

        for item in items:
            summary = item.get("summary") or "Sem Título"
            desc = item.get("description")
            loc = item.get("location")
            subtitle_parts = [p for p in (loc, desc) if p]
            subtitle = " · ".join(subtitle_parts)[:180] if subtitle_parts else None

            start = item.get("start", {})
            # Date-only or dateTime
            dt_str = start.get("dateTime") or start.get("date")
            if not dt_str:
                continue

            if "T" in dt_str:
                try:
                    # e.g. 2026-11-30T10:00:00+01:00 or Z
                    clean_dt = dt_str.replace("Z", "+00:00")
                    dt_val = datetime.fromisoformat(clean_dt).astimezone(_LISBON_TZ)
                    ev_date = dt_val.strftime("%Y-%m-%d")
                    ev_time = dt_val.strftime("%H:%M")
                except Exception:
                    ev_date = dt_str[:10]
                    ev_time = "09:00"
            else:
                ev_date = dt_str[:10]
                ev_time = "09:00"

            parsed_events.append(
                GoogleApiEvent(
                    uid=item.get("id", f"{ev_date}_{ev_time}"),
                    title=summary,
                    subtitle=subtitle,
                    date=ev_date,
                    time=ev_time,
                    event_type=_classify_google_event(summary, subtitle),
                )
            )

        return parsed_events

    async def list_events(self) -> list[GoogleApiEvent]:
        return await asyncio.to_thread(self._sync_list_events)

    def _sync_create_event(
        self,
        title: str,
        description: str | None,
        starts_at: datetime,
        ends_at: datetime | None,
        location: str | None,
    ) -> str | None:
        service = self._get_service()
        if not service:
            return None

        # Convert to ISO format
        if not starts_at.tzinfo:
            starts_at = starts_at.replace(tzinfo=_LISBON_TZ)
        if ends_at and not ends_at.tzinfo:
            ends_at = ends_at.replace(tzinfo=_LISBON_TZ)
        elif not ends_at:
            ends_at = starts_at + timedelta(hours=1)

        body = {
            "summary": title,
            "description": description or "",
            "location": location or "",
            "start": {"dateTime": starts_at.isoformat()},
            "end": {"dateTime": ends_at.isoformat()},
        }

        try:
            created = (
                service.events()
                .insert(calendarId=self.calendar_id, body=body)
                .execute()
            )
            return created.get("id")
        except Exception:
            logger.exception("Falha ao criar evento no Google Calendar.")
            return None

    async def create_event(
        self,
        title: str,
        description: str | None,
        starts_at: datetime,
        ends_at: datetime | None,
        location: str | None,
    ) -> str | None:
        return await asyncio.to_thread(
            self._sync_create_event, title, description, starts_at, ends_at, location
        )

    def _sync_update_event(
        self,
        google_event_id: str,
        title: str,
        description: str | None,
        starts_at: datetime,
        ends_at: datetime | None,
        location: str | None,
    ) -> bool:
        service = self._get_service()
        if not service:
            return False

        if not starts_at.tzinfo:
            starts_at = starts_at.replace(tzinfo=_LISBON_TZ)
        if ends_at and not ends_at.tzinfo:
            ends_at = ends_at.replace(tzinfo=_LISBON_TZ)
        elif not ends_at:
            ends_at = starts_at + timedelta(hours=1)

        body = {
            "summary": title,
            "description": description or "",
            "location": location or "",
            "start": {"dateTime": starts_at.isoformat()},
            "end": {"dateTime": ends_at.isoformat()},
        }

        try:
            service.events().patch(
                calendarId=self.calendar_id, eventId=google_event_id, body=body
            ).execute()
            return True
        except Exception:
            logger.exception("Falha ao atualizar evento no Google Calendar.")
            return False

    async def update_event(
        self,
        google_event_id: str,
        title: str,
        description: str | None,
        starts_at: datetime,
        ends_at: datetime | None,
        location: str | None,
    ) -> bool:
        return await asyncio.to_thread(
            self._sync_update_event,
            google_event_id,
            title,
            description,
            starts_at,
            ends_at,
            location,
        )

    def _sync_delete_event(self, google_event_id: str) -> bool:
        service = self._get_service()
        if not service:
            return False

        try:
            service.events().delete(
                calendarId=self.calendar_id, eventId=google_event_id
            ).execute()
            return True
        except Exception:
            logger.exception("Falha ao eliminar evento no Google Calendar.")
            return False

    async def delete_event(self, google_event_id: str) -> bool:
        return await asyncio.to_thread(self._sync_delete_event, google_event_id)
