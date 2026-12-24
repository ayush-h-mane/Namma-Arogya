"""FastAPI routes for Namma Arogya V1 Slice 1 Patient Registration & Portal Profile."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status

from app.modules.auth.dependencies import AuthenticatedPrincipal, get_current_principal
from app.modules.patients.schemas import (
    PatientProfileResponse,
    PatientRegisterRequest,
    PatientRegisterResponse,
    UpdatePatientProfileRequest,
)
from app.modules.patients.service import PatientService

router = APIRouter(tags=["patients"])


def get_patient_service(request: Request) -> PatientService:
    return request.app.state.patient_service


@router.post(
    "/api/v1/auth/patient/register",
    response_model=PatientRegisterResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register_patient(
    payload: PatientRegisterRequest,
    request: Request,
    response: Response,
    service: PatientService = Depends(get_patient_service),
) -> PatientRegisterResponse:
    """Self-register a patient and auto-generate a non-sequential Namma Arogya Patient ID."""
    return await service.register_patient(
        payload=payload,
        request_id=getattr(request.state, "request_id", ""),
        client_ip=getattr(request.state, "client_ip", None),
        response=response,
    )


@router.get("/api/v1/portal/profile", response_model=PatientProfileResponse)
async def get_portal_profile(
    request: Request,
    principal: AuthenticatedPrincipal = Depends(get_current_principal),
    service: PatientService = Depends(get_patient_service),
) -> PatientProfileResponse:
    """Return the authenticated patient's own Namma Arogya profile and immutable Patient ID."""
    return await service.get_own_profile(
        principal=principal,
        request_id=getattr(request.state, "request_id", ""),
        client_ip=getattr(request.state, "client_ip", None),
    )


@router.patch("/api/v1/portal/profile", response_model=PatientProfileResponse)
async def update_portal_profile(
    payload: UpdatePatientProfileRequest,
    request: Request,
    principal: AuthenticatedPrincipal = Depends(get_current_principal),
    service: PatientService = Depends(get_patient_service),
) -> PatientProfileResponse:
    """Update allowed self-service demographic fields (never `namma_arogya_id` or clinical data)."""
    return await service.update_own_profile(
        principal=principal,
        payload=payload,
        request_id=getattr(request.state, "request_id", ""),
        client_ip=getattr(request.state, "client_ip", None),
    )
