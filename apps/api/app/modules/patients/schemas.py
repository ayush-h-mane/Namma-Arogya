"""Pydantic v2 schemas for Namma Arogya V1 Slice 1 Patient Registration & Portal Profile.

Security invariants:
- `extra="forbid"` rejects unexpected fields (including any `aadhaar` / `aadhaar_number` field
  or attempts to patch `namma_arogya_id` / clinical records) with RFC 7807 `422`.
- `refresh_token` is NEVER serialized into JSON responses (ADR-08).
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.modules.auth.schemas import _validate_strong_password

_CONTACT_ALLOWED_RE = re.compile(r"^\+?[0-9][0-9\s\-]{8,19}$")


def _validate_non_blank_text(value: str, *, field_label: str, min_len: int) -> str:
    cleaned = " ".join(value.strip().split())
    if len(cleaned) < min_len:
        raise ValueError(f"{field_label} must be at least {min_len} characters long.")
    return cleaned


def _validate_contact_number(value: str) -> str:
    raw = value.strip()
    if not _CONTACT_ALLOWED_RE.match(raw):
        raise ValueError(
            "Contact number must contain 10 to 15 digits"
            " (optional leading '+', spaces, or hyphens)."
        )
    digits = "".join(ch for ch in raw if ch.isdigit())
    if len(digits) < 10 or len(digits) > 15:
        raise ValueError("Contact number must contain between 10 and 15 digits.")
    normalized = f"+{digits}" if raw.startswith("+") else digits
    if len(normalized) > 20:
        raise ValueError("Contact number exceeds maximum length.")
    return normalized


class StrictPatientRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)


class PatientRegisterRequest(StrictPatientRequestModel):
    """Patient self-registration payload (strictly ZERO Aadhaar fields in V1)."""

    full_name: str = Field(min_length=2, max_length=150)
    email: EmailStr
    contact_number: str = Field(min_length=10, max_length=20)
    permanent_address: str = Field(min_length=5, max_length=500)
    password: str = Field(min_length=12, max_length=256)
    preferred_locale: Literal["en", "kn"] = "en"
    dpdp_consent_accepted: Literal[True]
    consent_version: str = Field(default="v1.0-synthetic", min_length=2, max_length=32)

    @field_validator("full_name")
    @classmethod
    def check_full_name(cls, v: str) -> str:
        return _validate_non_blank_text(v, field_label="Full name", min_len=2)

    @field_validator("contact_number")
    @classmethod
    def check_contact_number(cls, v: str) -> str:
        return _validate_contact_number(v)

    @field_validator("permanent_address")
    @classmethod
    def check_permanent_address(cls, v: str) -> str:
        return _validate_non_blank_text(v, field_label="Permanent address", min_len=5)

    @field_validator("password")
    @classmethod
    def check_password_strength(cls, v: str) -> str:
        return _validate_strong_password(v)


class UpdatePatientProfileRequest(StrictPatientRequestModel):
    """Self-service patient demographic updates only (`namma_arogya_id` is immutable)."""

    full_name: str | None = Field(default=None, min_length=2, max_length=150)
    contact_number: str | None = Field(default=None, min_length=10, max_length=20)
    permanent_address: str | None = Field(default=None, min_length=5, max_length=500)
    preferred_locale: Literal["en", "kn"] | None = None

    @field_validator("full_name")
    @classmethod
    def check_full_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_non_blank_text(v, field_label="Full name", min_len=2)

    @field_validator("contact_number")
    @classmethod
    def check_contact_number(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_contact_number(v)

    @field_validator("permanent_address")
    @classmethod
    def check_permanent_address(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_non_blank_text(v, field_label="Permanent address", min_len=5)

    @model_validator(mode="after")
    def check_at_least_one_field(self) -> UpdatePatientProfileRequest:
        if (
            self.full_name is None
            and self.contact_number is None
            and self.permanent_address is None
            and self.preferred_locale is None
        ):
            raise ValueError("Provide at least one profile field to update.")
        return self


class PatientConsentSummaryResponse(BaseModel):
    consent_type: str
    consent_version: str
    accepted: bool
    accepted_at: datetime


class PatientProfileResponse(BaseModel):
    patient_id: uuid.UUID
    user_id: uuid.UUID
    namma_arogya_id: str
    full_name: str
    email: str
    contact_number: str
    permanent_address: str
    preferred_locale: Literal["en", "kn"]
    status: str
    created_at: datetime
    updated_at: datetime
    clinical_records_read_only: bool = True
    consents: list[PatientConsentSummaryResponse] = Field(default_factory=list)


class PatientRegisterResponse(BaseModel):
    """Returned after patient registration (never includes `refresh_token`)."""

    session_active: bool
    email_verification_required: bool
    access_token: str | None = None
    session_binding_token: str | None = None
    token_type: str = "bearer"  # noqa: S105
    expires_in: int | None = None
    aal: Literal["aal1", "aal2"] | None = None
    active_clinic_id: uuid.UUID | None = None
    active_clinic_session_version: int = 0
    patient: PatientProfileResponse
    message: str
