"""Append-only AuditLog & SecurityEvent repository with zero-PHI metadata sanitizer."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.db.tenant_context import RequestContour, TenantContext, bind_tenant_context
from app.core.uuid7 import generate_uuid7
from app.modules.audit.models import AuditLog, SecurityEvent

AuditOutcome = Literal["success", "denied", "failure"]
SecuritySeverity = Literal["low", "medium", "high", "critical"]

# Explicitly strip any PII / PHI / secret key before writing metadata_json or details_json.
_FORBIDDEN_METADATA_KEYS = frozenset(
    {
        "full_name",
        "email",
        "phone",
        "primary_phone",
        "contact_number",
        "permanent_address",
        "address",
        "namma_arogya_id",
        "aadhaar",
        "aadhaar_number",
        "password",
        "access_token",
        "refresh_token",
        "token",
        "secret",
        "clinical_notes",
        "examination_findings",
        "examination_analysis",
        "diagnosis",
        "prescription",
    }
)


def sanitize_audit_metadata(metadata: dict[str, Any] | None) -> dict[str, Any]:
    """Return a shallow zero-PHI copy suitable for `audit_logs.metadata_json`."""
    if not metadata:
        return {}
    clean: dict[str, Any] = {}
    for key, value in metadata.items():
        if key.lower() in _FORBIDDEN_METADATA_KEYS:
            continue
        if isinstance(value, (str, int, float, bool)) or value is None:
            clean[key] = value
        elif isinstance(value, list) and all(isinstance(v, (str, int, bool)) for v in value):
            clean[key] = list(value)
    return clean


@dataclass(frozen=True, slots=True)
class AuditLogEntry:
    id: uuid.UUID
    occurred_at: datetime
    request_contour: RequestContour
    actor_user_id: uuid.UUID | None
    clinic_id: uuid.UUID | None
    patient_id: uuid.UUID | None
    action: str
    resource_type: str
    resource_id: uuid.UUID | None
    outcome: AuditOutcome
    request_id: str
    client_ip: str | None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class SecurityEventEntry:
    id: uuid.UUID
    occurred_at: datetime
    event_type: str
    severity: SecuritySeverity
    actor_user_id: uuid.UUID | None
    clinic_id: uuid.UUID | None
    client_ip: str | None
    request_id: str
    details: dict[str, Any] = field(default_factory=dict)


class AuditRepository(Protocol):
    async def record_audit(
        self,
        *,
        contour: RequestContour,
        actor_user_id: uuid.UUID | None,
        clinic_id: uuid.UUID | None = None,
        patient_id: uuid.UUID | None = None,
        action: str,
        resource_type: str,
        resource_id: uuid.UUID | None = None,
        outcome: AuditOutcome = "success",
        request_id: str = "",
        client_ip: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AuditLogEntry: ...

    async def record_security_event(
        self,
        *,
        contour: RequestContour,
        event_type: str,
        severity: SecuritySeverity,
        actor_user_id: uuid.UUID | None = None,
        clinic_id: uuid.UUID | None = None,
        client_ip: str | None = None,
        request_id: str = "",
        details: dict[str, Any] | None = None,
    ) -> SecurityEventEntry: ...


async def insert_audit_log_in_session(
    session: AsyncSession,
    *,
    contour: RequestContour,
    actor_user_id: uuid.UUID | None,
    clinic_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
    action: str,
    resource_type: str,
    resource_id: uuid.UUID | None = None,
    outcome: AuditOutcome = "success",
    request_id: str = "",
    client_ip: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> AuditLogEntry:
    """Append an audit row inside an ALREADY-BOUND active SQLAlchemy transaction."""
    clean_meta = sanitize_audit_metadata(metadata)
    row = AuditLog(
        id=generate_uuid7(),
        occurred_at=datetime.now(UTC),
        request_contour=contour,
        actor_user_id=actor_user_id,
        clinic_id=clinic_id,
        patient_id=patient_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        outcome=outcome,
        request_id=request_id,
        client_ip=client_ip,
        metadata_json=clean_meta,
    )
    session.add(row)
    await session.flush()
    return AuditLogEntry(
        id=row.id,
        occurred_at=row.occurred_at,
        request_contour=contour,
        actor_user_id=row.actor_user_id,
        clinic_id=row.clinic_id,
        patient_id=row.patient_id,
        action=row.action,
        resource_type=row.resource_type,
        resource_id=row.resource_id,
        outcome=outcome,
        request_id=row.request_id,
        client_ip=row.client_ip,
        metadata=clean_meta,
    )


class SqlAlchemyAuditRepository:
    """PostgreSQL `clinicsphere_app` append-only audit writer bound via `SET LOCAL`."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def record_audit(
        self,
        *,
        contour: RequestContour,
        actor_user_id: uuid.UUID | None,
        clinic_id: uuid.UUID | None = None,
        patient_id: uuid.UUID | None = None,
        action: str,
        resource_type: str,
        resource_id: uuid.UUID | None = None,
        outcome: AuditOutcome = "success",
        request_id: str = "",
        client_ip: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AuditLogEntry:
        async with self._session_factory() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour=contour,
                        user_id=actor_user_id,
                        clinic_id=clinic_id,
                        request_id=request_id,
                    ),
                )
                return await insert_audit_log_in_session(
                    session,
                    contour=contour,
                    actor_user_id=actor_user_id,
                    clinic_id=clinic_id,
                    patient_id=patient_id,
                    action=action,
                    resource_type=resource_type,
                    resource_id=resource_id,
                    outcome=outcome,
                    request_id=request_id,
                    client_ip=client_ip,
                    metadata=metadata,
                )

    async def record_security_event(
        self,
        *,
        contour: RequestContour,
        event_type: str,
        severity: SecuritySeverity,
        actor_user_id: uuid.UUID | None = None,
        clinic_id: uuid.UUID | None = None,
        client_ip: str | None = None,
        request_id: str = "",
        details: dict[str, Any] | None = None,
    ) -> SecurityEventEntry:
        clean_details = sanitize_audit_metadata(details)
        async with self._session_factory() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour=contour,
                        user_id=actor_user_id,
                        clinic_id=clinic_id,
                        request_id=request_id,
                    ),
                )
                row = SecurityEvent(
                    id=generate_uuid7(),
                    occurred_at=datetime.now(UTC),
                    event_type=event_type,
                    severity=severity,
                    actor_user_id=actor_user_id,
                    clinic_id=clinic_id,
                    client_ip=client_ip,
                    request_id=request_id,
                    details_json=clean_details,
                )
                session.add(row)
                await session.flush()
                return SecurityEventEntry(
                    id=row.id,
                    occurred_at=row.occurred_at,
                    event_type=row.event_type,
                    severity=severity,
                    actor_user_id=row.actor_user_id,
                    clinic_id=row.clinic_id,
                    client_ip=row.client_ip,
                    request_id=row.request_id,
                    details=clean_details,
                )
