"""SQLAlchemy 2.0 ORM models for immutable `audit_logs` and `security_events`."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, Index, String, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db.base import Base


class AuditLog(Base):
    """Append-only forensic audit trail (`FORCE RLS`, `REVOKE UPDATE/DELETE`, PG trigger)."""

    __tablename__ = "audit_logs"
    __table_args__ = (
        CheckConstraint(
            "request_contour IN ('auth_discovery','tenant_staff','patient_portal',"
            "'platform_admin','break_glass','background_worker')",
            name="ck_audit_logs_contour",
        ),
        CheckConstraint(
            "outcome IN ('success','denied','failure')",
            name="ck_audit_logs_outcome",
        ),
        Index("ix_audit_logs_occurred_at", text("occurred_at DESC")),
        Index("ix_audit_logs_actor_occurred", "actor_user_id", text("occurred_at DESC")),
        Index("ix_audit_logs_patient_occurred", "patient_id", text("occurred_at DESC")),
        Index("ix_audit_logs_clinic_occurred", "clinic_id", text("occurred_at DESC")),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    request_contour: Mapped[str] = mapped_column(String(32), nullable=False)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    patient_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(60), nullable=False)
    resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    outcome: Mapped[str] = mapped_column(String(24), nullable=False)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False, server_default=text("''"))
    client_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )


class SecurityEvent(Base):
    """High-signal security anomaly & abuse telemetry (`FORCE RLS`, zero PHI)."""

    __tablename__ = "security_events"
    __table_args__ = (
        CheckConstraint(
            "severity IN ('low','medium','high','critical')",
            name="ck_security_events_severity",
        ),
        Index("ix_security_events_occurred_at", text("occurred_at DESC")),
        Index("ix_security_events_type_occurred", "event_type", text("occurred_at DESC")),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    client_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    request_id: Mapped[str] = mapped_column(String(64), nullable=False, server_default=text("''"))
    details_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
