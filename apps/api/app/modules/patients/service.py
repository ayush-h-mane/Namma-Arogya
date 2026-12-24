"""Application service for Namma Arogya V1 Slice 1 Patient Registration & Portal Profile."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Literal

from fastapi import Response

from app.core.config import Settings
from app.core.errors import ProblemError
from app.core.logging import get_logger
from app.core.security.jwks import JWKSJwtVerifier
from app.core.security.session_binding import SessionBindingManager
from app.core.security.supabase_auth import SupabaseAuthClient
from app.modules.auth.dependencies import AuthenticatedPrincipal
from app.modules.patients.repository import (
    PatientProfileRecord,
    PatientRepository,
    RepositoryDuplicatePatientEmailError,
    RepositoryPatientIdAllocationError,
)
from app.modules.patients.schemas import (
    PatientConsentSummaryResponse,
    PatientProfileResponse,
    PatientRegisterRequest,
    PatientRegisterResponse,
    UpdatePatientProfileRequest,
)

logger = get_logger(__name__)


def _coerce_aal(aal: str) -> Literal["aal1", "aal2"]:
    return "aal2" if aal == "aal2" else "aal1"


def _coerce_locale(locale: str) -> Literal["en", "kn"]:
    return "kn" if locale == "kn" else "en"


def _to_profile_response(rec: PatientProfileRecord) -> PatientProfileResponse:
    return PatientProfileResponse(
        patient_id=rec.patient_id,
        user_id=rec.user_id,
        namma_arogya_id=rec.namma_arogya_id,
        full_name=rec.full_name,
        email=rec.email,
        contact_number=rec.contact_number,
        permanent_address=rec.permanent_address,
        preferred_locale=_coerce_locale(rec.preferred_locale),
        status=rec.status,
        created_at=rec.created_at,
        updated_at=rec.updated_at,
        clinical_records_read_only=True,
        consents=[
            PatientConsentSummaryResponse(
                consent_type=c.consent_type,
                consent_version=c.consent_version,
                accepted=c.accepted,
                accepted_at=c.accepted_at,
            )
            for c in rec.consents
        ],
    )


class PatientService:
    """Orchestrates server-proxied patient signup and self-scoped patient portal profile ops."""

    def __init__(
        self,
        *,
        settings: Settings,
        auth_client: SupabaseAuthClient,
        jwt_verifier: JWKSJwtVerifier,
        session_binding_manager: SessionBindingManager,
        repository: PatientRepository,
    ) -> None:
        self.settings = settings
        self.auth_client = auth_client
        self.jwt_verifier = jwt_verifier
        self.session_binding_manager = session_binding_manager
        self.repository = repository

    def _set_refresh_cookie(self, response: Response, refresh_token: str) -> None:
        response.set_cookie(
            key=self.settings.refresh_cookie_name,
            value=refresh_token,
            max_age=self.settings.refresh_cookie_max_age_seconds,
            path=self.settings.refresh_cookie_path,
            httponly=True,
            secure=self.settings.refresh_cookie_secure,
            samesite=self.settings.refresh_cookie_samesite,
        )

    async def register_patient(
        self,
        *,
        payload: PatientRegisterRequest,
        request_id: str,
        client_ip: str | None,
        response: Response,
    ) -> PatientRegisterResponse:
        email = str(payload.email).strip().lower()
        signup = await self.auth_client.sign_up_with_password(
            email=email,
            password=payload.password,
            full_name=payload.full_name,
        )

        try:
            user_id = uuid.UUID(signup.user_id)
        except ValueError as exc:
            raise ProblemError(
                status_code=502,
                code="AUTH_PROVIDER_MALFORMED_RESPONSE",
                title="Registration error",
                detail="Authentication provider returned an invalid user identifier.",
            ) from exc

        try:
            patient_rec = await self.repository.create_registered_patient(
                user_id=user_id,
                email=signup.email or email,
                full_name=payload.full_name,
                contact_number=payload.contact_number,
                permanent_address=payload.permanent_address,
                preferred_locale=payload.preferred_locale,
                consent_version=payload.consent_version,
                request_id=request_id,
                client_ip=client_ip,
            )
        except RepositoryDuplicatePatientEmailError as exc:
            raise ProblemError(
                status_code=409,
                code="EMAIL_ALREADY_REGISTERED",
                title="Account already exists",
                detail=(
                    "An account with this email address already exists."
                    " Sign in or use password recovery."
                ),
            ) from exc
        except RepositoryPatientIdAllocationError as exc:
            raise ProblemError(
                status_code=503,
                code="PATIENT_ID_ALLOCATION_FAILED",
                title="Registration temporarily unavailable",
                detail="Unable to allocate a unique Namma Arogya Patient ID. Please retry.",
            ) from exc

        profile_resp = _to_profile_response(patient_rec)
        logger.info(
            "patient_registered",
            user_id=str(user_id),
            patient_id=str(patient_rec.patient_id),
            session_active=signup.session is not None,
        )

        if signup.session is not None:
            claims = await self.jwt_verifier.verify_access_token(signup.session.access_token)
            binding_token = self.session_binding_manager.issue(
                user_id=user_id,
                raw_access_token=signup.session.access_token,
                active_clinic_id=None,
                active_clinic_session_version=0,
                expires_at=claims.exp,
                issued_at=datetime.now(UTC),
            )
            self._set_refresh_cookie(response, signup.session.refresh_token)
            return PatientRegisterResponse(
                session_active=True,
                email_verification_required=False,
                access_token=signup.session.access_token,
                session_binding_token=binding_token,
                expires_in=signup.session.expires_in,
                aal=_coerce_aal(claims.aal),
                active_clinic_id=None,
                active_clinic_session_version=0,
                patient=profile_resp,
                message=(
                    "Registration successful. Your Namma Arogya Patient ID has been generated."
                ),
            )

        return PatientRegisterResponse(
            session_active=False,
            email_verification_required=True,
            patient=profile_resp,
            message=(
                "Registration complete. Check your email to verify your account, then sign in"
                " to open your Namma Arogya Patient Portal."
            ),
        )

    async def get_own_profile(
        self,
        *,
        principal: AuthenticatedPrincipal,
        request_id: str,
        client_ip: str | None,
    ) -> PatientProfileResponse:
        rec = await self.repository.get_patient_profile(
            user_id=principal.user_state.user_id,
            request_id=request_id,
            client_ip=client_ip,
        )
        if rec is None:
            raise ProblemError(
                status_code=404,
                code="PATIENT_PROFILE_NOT_FOUND",
                title="Patient profile not found",
                detail="No Namma Arogya patient profile exists for this account.",
            )
        return _to_profile_response(rec)

    async def update_own_profile(
        self,
        *,
        principal: AuthenticatedPrincipal,
        payload: UpdatePatientProfileRequest,
        request_id: str,
        client_ip: str | None,
    ) -> PatientProfileResponse:
        rec = await self.repository.update_patient_profile(
            user_id=principal.user_state.user_id,
            full_name=payload.full_name,
            contact_number=payload.contact_number,
            permanent_address=payload.permanent_address,
            preferred_locale=payload.preferred_locale,
            request_id=request_id,
            client_ip=client_ip,
        )
        if rec is None:
            raise ProblemError(
                status_code=404,
                code="PATIENT_PROFILE_NOT_FOUND",
                title="Patient profile not found",
                detail="No Namma Arogya patient profile exists for this account.",
            )
        return _to_profile_response(rec)
