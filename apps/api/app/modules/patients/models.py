"""SQLAlchemy 2.0 ORM models for Namma Arogya V1 `patients` and `patient_consents`.

Confirmed V1 constraints:
- ZERO Aadhaar fields (full or masked) exist in `patients` or any related table.
- `patients.id` is an internal UUIDv7 PK; `patients.namma_arogya_id` is a separate immutable
  random non-sequential Crockford Base32 ID (`NA-XXXX-XXXX-C`).
- `patients.contact_number` is intentionally NON-UNIQUE so Indian household members sharing a
  mobile number can register independently without colliding with `users.phone`.
- `patient_consents` is append-only (no `UPDATE`/`DELETE` grants + PG immutability trigger).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db.base import Base


class Patient(Base):
    __tablename__ = "patients"
    __table_args__ = (
        CheckConstraint(
            "namma_arogya_id ~ "
            "'^NA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$'",
            name="ck_patients_namma_arogya_id_format",
        ),
        CheckConstraint(
            "status IN ('active','inactive')",
            name="ck_patients_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    namma_arogya_id: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        unique=True,
    )
    full_name: Mapped[str] = mapped_column(String(150), nullable=False)
    contact_number: Mapped[str] = mapped_column(String(20), nullable=False)
    permanent_address: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        server_default=text("'active'"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )


class PatientConsent(Base):
    __tablename__ = "patient_consents"
    __table_args__ = (
        CheckConstraint(
            "consent_type IN ('dpdp_registration','longitudinal_record_sharing')",
            name="ck_patient_consents_type",
        ),
        Index(
            "ix_patient_consents_patient_type",
            "patient_id",
            "consent_type",
            text("accepted_at DESC"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("patients.id", ondelete="RESTRICT"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    consent_type: Mapped[str] = mapped_column(String(48), nullable=False)
    consent_version: Mapped[str] = mapped_column(String(32), nullable=False)
    accepted: Mapped[bool] = mapped_column(Boolean, nullable=False)
    accepted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )
    request_id: Mapped[str] = mapped_column(String(64), nullable=False, server_default=text("''"))
