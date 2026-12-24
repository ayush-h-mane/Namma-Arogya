"""PostgreSQL `FORCE RLS` repository for Namma Arogya V1 Slice 1 Patient Registration & Profile.

Security invariants:
- Every query executes as `clinicsphere_app` (`NOBYPASSRLS`) with `SET LOCAL` GUCs bound via
  `bind_tenant_context(...)`.
- Registration runs atomically under `auth_discovery` (inserts `users`, `user_profiles`,
  `user_security_settings`, `patients`, `patient_consents`, and immutable `audit_logs`).
- Portal reads and demographic updates execute under `patient_portal` (strictly self-scoped by
  `user_id = app.current_user_id`), write immutable `audit_logs`, and NEVER touch
  `patients.namma_arogya_id` or `patients.user_id`.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.db.tenant_context import TenantContext, bind_tenant_context
from app.core.uuid7 import generate_uuid7
from app.modules.audit.repository import insert_audit_log_in_session
from app.modules.auth.models import User, UserProfile, UserSecuritySettings
from app.modules.patients.models import Patient, PatientConsent
from app.modules.patients.patient_id import generate_namma_arogya_patient_id

_MAX_PATIENT_ID_RETRIES = 5


class RepositoryDuplicatePatientEmailError(Exception):
    """Raised when an email or user identity is already provisioned in PostgreSQL."""


class RepositoryPatientIdAllocationError(Exception):
    """Raised if CSPRNG Namma Arogya Patient ID allocation collides after bounded retries."""


@dataclass(frozen=True, slots=True)
class PatientConsentRecord:
    id: uuid.UUID
    consent_type: str
    consent_version: str
    accepted: bool
    accepted_at: datetime


@dataclass(frozen=True, slots=True)
class PatientProfileRecord:
    patient_id: uuid.UUID
    user_id: uuid.UUID
    namma_arogya_id: str
    full_name: str
    email: str
    contact_number: str
    permanent_address: str
    preferred_locale: str
    status: str
    created_at: datetime
    updated_at: datetime
    consents: tuple[PatientConsentRecord, ...] = field(default_factory=tuple)


class PatientRepository(Protocol):
    async def create_registered_patient(
        self,
        *,
        user_id: uuid.UUID,
        email: str,
        full_name: str,
        contact_number: str,
        permanent_address: str,
        preferred_locale: str,
        consent_version: str,
        request_id: str,
        client_ip: str | None = None,
        id_generator: Callable[[], str] = generate_namma_arogya_patient_id,
    ) -> PatientProfileRecord: ...

    async def get_patient_profile(
        self,
        *,
        user_id: uuid.UUID,
        request_id: str,
        client_ip: str | None = None,
    ) -> PatientProfileRecord | None: ...

    async def update_patient_profile(
        self,
        *,
        user_id: uuid.UUID,
        full_name: str | None,
        contact_number: str | None,
        permanent_address: str | None,
        preferred_locale: str | None,
        request_id: str,
        client_ip: str | None = None,
    ) -> PatientProfileRecord | None: ...


class SqlAlchemyPatientRepository:
    """Async PostgreSQL 16/17 implementation bound strictly via `SET LOCAL`."""

    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    @staticmethod
    def _is_namma_arogya_id_collision(exc: IntegrityError) -> bool:
        msg = str(exc.orig).lower() if exc.orig else str(exc).lower()
        return "namma_arogya_id" in msg

    async def create_registered_patient(
        self,
        *,
        user_id: uuid.UUID,
        email: str,
        full_name: str,
        contact_number: str,
        permanent_address: str,
        preferred_locale: str,
        consent_version: str,
        request_id: str,
        client_ip: str | None = None,
        id_generator: Callable[[], str] = generate_namma_arogya_patient_id,
    ) -> PatientProfileRecord:
        normalized_email = email.strip().lower()
        now = datetime.now(UTC)

        async with self._session_factory() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="auth_discovery",
                        user_id=user_id,
                        request_id=request_id,
                    ),
                )

                # 1. Domain A Identity (users.phone intentionally NULL so household phones work!)
                user = User(
                    id=user_id,
                    email=normalized_email,
                    phone=None,
                    status="active",
                    is_platform_admin=False,
                    created_at=now,
                    updated_at=now,
                )
                profile = UserProfile(
                    user_id=user_id,
                    full_name=full_name,
                    preferred_locale=preferred_locale,
                    timezone="Asia/Kolkata",
                    created_at=now,
                    updated_at=now,
                )
                security = UserSecuritySettings(
                    user_id=user_id,
                    mfa_enforced_by_role=False,
                    active_clinic_id=None,
                    active_clinic_session_version=0,
                    idle_timeout_minutes=20,
                    updated_at=now,
                )
                session.add_all([user, profile, security])
                try:
                    await session.flush()
                except IntegrityError as exc:
                    raise RepositoryDuplicatePatientEmailError(
                        "User identity or email already exists."
                    ) from exc

                # 2. Global `patients` record with bounded CSPRNG Patient ID collision retry
                patient_row: Patient | None = None
                for _ in range(_MAX_PATIENT_ID_RETRIES):
                    candidate_id = id_generator()
                    try:
                        async with session.begin_nested():
                            row = Patient(
                                id=generate_uuid7(),
                                user_id=user_id,
                                namma_arogya_id=candidate_id,
                                full_name=full_name,
                                contact_number=contact_number,
                                permanent_address=permanent_address,
                                status="active",
                                created_at=now,
                                updated_at=now,
                            )
                            session.add(row)
                            await session.flush()
                            patient_row = row
                            break
                    except IntegrityError as exc:
                        if self._is_namma_arogya_id_collision(exc):
                            continue
                        raise RepositoryDuplicatePatientEmailError(
                            "Patient identity already exists for this account."
                        ) from exc

                if patient_row is None:
                    raise RepositoryPatientIdAllocationError(
                        "Failed to allocate a unique Namma Arogya Patient ID."
                    )

                # 3. Append-only DPDP registration consent
                consent_row = PatientConsent(
                    id=generate_uuid7(),
                    patient_id=patient_row.id,
                    user_id=user_id,
                    consent_type="dpdp_registration",
                    consent_version=consent_version,
                    accepted=True,
                    accepted_at=now,
                    request_id=request_id,
                )
                session.add(consent_row)
                await session.flush()

                # 4. Immutable forensic audit record (zero PHI in metadata!)
                await insert_audit_log_in_session(
                    session,
                    contour="auth_discovery",
                    actor_user_id=user_id,
                    patient_id=patient_row.id,
                    action="patient.register",
                    resource_type="patient",
                    resource_id=patient_row.id,
                    outcome="success",
                    request_id=request_id,
                    client_ip=client_ip,
                    metadata={
                        "consent_type": "dpdp_registration",
                        "consent_version": consent_version,
                        "preferred_locale": preferred_locale,
                    },
                )

                return PatientProfileRecord(
                    patient_id=patient_row.id,
                    user_id=user_id,
                    namma_arogya_id=patient_row.namma_arogya_id,
                    full_name=patient_row.full_name,
                    email=normalized_email,
                    contact_number=patient_row.contact_number,
                    permanent_address=patient_row.permanent_address,
                    preferred_locale=preferred_locale,
                    status=patient_row.status,
                    created_at=patient_row.created_at,
                    updated_at=patient_row.updated_at,
                    consents=(
                        PatientConsentRecord(
                            id=consent_row.id,
                            consent_type=consent_row.consent_type,
                            consent_version=consent_row.consent_version,
                            accepted=consent_row.accepted,
                            accepted_at=consent_row.accepted_at,
                        ),
                    ),
                )

    async def _load_profile_in_session(
        self, session: AsyncSession, *, user_id: uuid.UUID
    ) -> PatientProfileRecord | None:
        stmt = (
            select(Patient, User.email, UserProfile.preferred_locale)
            .join(User, User.id == Patient.user_id)
            .join(UserProfile, UserProfile.user_id == Patient.user_id)
            .where(Patient.user_id == user_id)
        )
        row = (await session.execute(stmt)).first()
        if row is None:
            return None

        patient: Patient = row[0]
        email: str = row[1]
        preferred_locale: str = row[2]

        consent_stmt = (
            select(PatientConsent)
            .where(PatientConsent.patient_id == patient.id)
            .order_by(PatientConsent.accepted_at.desc())
        )
        consent_rows = (await session.execute(consent_stmt)).scalars().all()

        return PatientProfileRecord(
            patient_id=patient.id,
            user_id=patient.user_id,
            namma_arogya_id=patient.namma_arogya_id,
            full_name=patient.full_name,
            email=email,
            contact_number=patient.contact_number,
            permanent_address=patient.permanent_address,
            preferred_locale=preferred_locale,
            status=patient.status,
            created_at=patient.created_at,
            updated_at=patient.updated_at,
            consents=tuple(
                PatientConsentRecord(
                    id=c.id,
                    consent_type=c.consent_type,
                    consent_version=c.consent_version,
                    accepted=c.accepted,
                    accepted_at=c.accepted_at,
                )
                for c in consent_rows
            ),
        )

    async def get_patient_profile(
        self,
        *,
        user_id: uuid.UUID,
        request_id: str,
        client_ip: str | None = None,
    ) -> PatientProfileRecord | None:
        async with self._session_factory() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="patient_portal",
                        user_id=user_id,
                        request_id=request_id,
                    ),
                )
                profile = await self._load_profile_in_session(session, user_id=user_id)
                if profile is None:
                    return None

                await insert_audit_log_in_session(
                    session,
                    contour="patient_portal",
                    actor_user_id=user_id,
                    patient_id=profile.patient_id,
                    action="patient.profile.read",
                    resource_type="patient",
                    resource_id=profile.patient_id,
                    outcome="success",
                    request_id=request_id,
                    client_ip=client_ip,
                )
                return profile

    async def update_patient_profile(
        self,
        *,
        user_id: uuid.UUID,
        full_name: str | None,
        contact_number: str | None,
        permanent_address: str | None,
        preferred_locale: str | None,
        request_id: str,
        client_ip: str | None = None,
    ) -> PatientProfileRecord | None:
        async with self._session_factory() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="patient_portal",
                        user_id=user_id,
                        request_id=request_id,
                    ),
                )
                existing = (
                    await session.execute(select(Patient).where(Patient.user_id == user_id))
                ).scalar_one_or_none()
                if existing is None:
                    return None

                now = datetime.now(UTC)
                patient_updates: dict[str, object] = {}
                user_profile_updates: dict[str, object] = {}
                updated_fields: list[str] = []

                if full_name is not None:
                    patient_updates["full_name"] = full_name
                    user_profile_updates["full_name"] = full_name
                    updated_fields.append("full_name")
                if contact_number is not None:
                    patient_updates["contact_number"] = contact_number
                    updated_fields.append("contact_number")
                if permanent_address is not None:
                    patient_updates["permanent_address"] = permanent_address
                    updated_fields.append("permanent_address")
                if preferred_locale is not None:
                    user_profile_updates["preferred_locale"] = preferred_locale
                    updated_fields.append("preferred_locale")

                if patient_updates:
                    patient_updates["updated_at"] = now
                    await session.execute(
                        update(Patient)
                        .where(Patient.id == existing.id)
                        .values(**patient_updates)
                    )
                if user_profile_updates:
                    user_profile_updates["updated_at"] = now
                    await session.execute(
                        update(UserProfile)
                        .where(UserProfile.user_id == user_id)
                        .values(**user_profile_updates)
                    )

                await insert_audit_log_in_session(
                    session,
                    contour="patient_portal",
                    actor_user_id=user_id,
                    patient_id=existing.id,
                    action="patient.profile.update",
                    resource_type="patient",
                    resource_id=existing.id,
                    outcome="success",
                    request_id=request_id,
                    client_ip=client_ip,
                    metadata={"updated_fields": sorted(updated_fields)},
                )
                return await self._load_profile_in_session(session, user_id=user_id)
