"""Namma Arogya V1 Slice 1 Unit & Contract Tests (Audit Foundation + Patient Registration/Profile).

Honesty note:
- These tests verify FastAPI schemas, Patient ID entropy/checksums, GoTrue signup adapter shapes,
  WAL rate-limit fail-closed enforcement, multi-device patient session hygiene, and zero-PHI audit
  metadata sanitization using synthetic in-memory fixtures.
- Real PostgreSQL 16 & 17 `FORCE RLS`, least-privilege grants, and database immutability triggers
  are verified separately in `tests/pg16/test_pg16_slice1_audit_and_patients.py` in GitHub Actions.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.errors import ProblemError
from app.core.ratelimit.backend import RateLimitDecision, RateLimiterBackend, RouteCategory
from app.core.ratelimit.sqlite_wal import SQLiteWALRateLimiter
from app.core.security.jwks import JWKSJwtVerifier
from app.core.security.session_binding import SessionBindingManager
from app.core.security.supabase_auth import HttpxSupabaseAuthClient
from app.core.uuid7 import generate_uuid7
from app.main import create_app
from app.modules.audit.repository import sanitize_audit_metadata
from app.modules.patients.patient_id import (
    CROCKFORD_ALPHABET,
    NAMMA_AROGYA_ID_REGEX,
    generate_namma_arogya_patient_id,
    is_valid_namma_arogya_patient_id,
    normalize_namma_arogya_patient_id,
)
from tests.conftest import (
    FakeSupabaseAuthClient,
    InMemoryAuditRepository,
    InMemoryAuthRepository,
    InMemoryPatientRepository,
    RSATestKeyPair,
    make_synthetic_user_state,
)


def _valid_register_payload(
    *,
    email: str = "ananya.synthetic@nammaarogya.example.com",
    full_name: str = "Ananya Synthetic",
    contact_number: str = "+91 98765 43210",
    permanent_address: str = "14 Synthetic Cross, Indiranagar, Bengaluru 560038",
    password: str = "SyntheticStrongPass!2026",  # noqa: S107
    preferred_locale: str = "en",
) -> dict[str, Any]:
    return {
        "full_name": full_name,
        "email": email,
        "contact_number": contact_number,
        "permanent_address": permanent_address,
        "password": password,
        "preferred_locale": preferred_locale,
        "dpdp_consent_accepted": True,
    }


def _build_slice1_app(
    *,
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: RateLimiterBackend,
    require_email_confirmation: bool = False,
) -> tuple[
    TestClient,
    FakeSupabaseAuthClient,
    InMemoryAuthRepository,
    InMemoryPatientRepository,
    InMemoryAuditRepository,
]:
    auth_client = FakeSupabaseAuthClient(keypair=rsa_keypair)
    auth_client.require_email_confirmation = require_email_confirmation
    auth_repo = InMemoryAuthRepository()
    audit_repo = InMemoryAuditRepository()
    patient_repo = InMemoryPatientRepository(auth_repo=auth_repo, audit_repo=audit_repo)
    app = create_app(
        settings=test_settings,
        rate_limiter=rate_limiter,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        auth_client=auth_client,
        auth_repository=auth_repo,
        patient_repository=patient_repo,
        audit_repository=audit_repo,
        enable_maintenance_loop=False,
    )
    return TestClient(app), auth_client, auth_repo, patient_repo, audit_repo


def test_patient_id_format_entropy_normalization_and_gf32_checksum() -> None:
    generated = [generate_namma_arogya_patient_id() for _ in range(250)]
    assert len(set(generated)) == 250

    for pid in generated:
        assert NAMMA_AROGYA_ID_REGEX.match(pid)
        assert is_valid_namma_arogya_patient_id(pid)
        # No visually ambiguous Crockford excluded chars (I, L, O, U) after prefix
        suffix = pid[3:]
        for forbidden in ("I", "L", "O", "U"):
            assert forbidden not in suffix

    # Exhaustive single-character substitution check across all 9 characters
    sample = generated[0]
    raw_chars = list(f"{sample[3:7]}{sample[8:12]}{sample[13]}")
    for idx in range(9):
        orig = raw_chars[idx]
        for alt in CROCKFORD_ALPHABET:
            if alt == orig:
                continue
            mutated = list(raw_chars)
            mutated[idx] = alt
            mutated_id = f"NA-{''.join(mutated[:4])}-{''.join(mutated[4:8])}-{mutated[8]}"
            assert not is_valid_namma_arogya_patient_id(mutated_id)

    # Exhaustive adjacent transposition check across payload positions
    for idx in range(7):
        if raw_chars[idx] == raw_chars[idx + 1]:
            continue
        swapped = list(raw_chars)
        swapped[idx], swapped[idx + 1] = swapped[idx + 1], swapped[idx]
        swapped_id = f"NA-{''.join(swapped[:4])}-{''.join(swapped[4:8])}-{swapped[8]}"
        assert not is_valid_namma_arogya_patient_id(swapped_id)

    # Normalization supports lowercase, missing hyphens, and I/L->1, O->0 transcription
    compact = f"  na {sample[3:7].lower()} {sample[8:12].lower()} {sample[13].lower()}  "
    assert normalize_namma_arogya_patient_id(compact) == sample
    assert normalize_namma_arogya_patient_id("NA-0001-0000-0") == "NA-0001-0000-0"
    assert normalize_namma_arogya_patient_id("na-oooi-l000-o") == "NA-0001-1000-0"
    assert normalize_namma_arogya_patient_id("NA-TOO-SHORT") is None
    assert normalize_namma_arogya_patient_id("NA-UUUU-1234-0") is None


def test_patient_registration_auto_id_profile_update_and_zero_phi_audit(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, _, _, _, audit_repo = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
    )

    resp = client.post("/api/v1/auth/patient/register", json=_valid_register_payload())
    assert resp.status_code == 201
    body = resp.json()

    assert body["session_active"] is True
    assert body["email_verification_required"] is False
    assert "refresh_token" not in body  # ADR-08: refresh token strictly in HttpOnly cookie
    assert test_settings.refresh_cookie_name in resp.cookies
    assert "httponly" in resp.headers["set-cookie"].lower()

    patient = body["patient"]
    assert uuid.UUID(patient["patient_id"]) != uuid.UUID(patient["user_id"])
    assert is_valid_namma_arogya_patient_id(patient["namma_arogya_id"])
    assert patient["full_name"] == "Ananya Synthetic"
    assert patient["contact_number"] == "+919876543210"
    assert patient["clinical_records_read_only"] is True
    assert len(patient["consents"]) == 1
    assert patient["consents"][0]["consent_type"] == "dpdp_registration"
    assert patient["consents"][0]["accepted"] is True

    # Audit log recorded for registration with ZERO PII/PHI values in metadata
    assert len(audit_repo.audit_logs) == 1
    reg_audit = audit_repo.audit_logs[0]
    assert reg_audit.action == "patient.register"
    assert reg_audit.outcome == "success"
    assert str(reg_audit.patient_id) == patient["patient_id"]
    for forbidden_val in ("Ananya", "ananya.synthetic", "98765", "Indiranagar", "NA-"):
        assert forbidden_val not in str(reg_audit.metadata)

    headers = {
        "Authorization": f"Bearer {body['access_token']}",
        test_settings.session_binding_header: body["session_binding_token"],
    }

    # Read own profile via /api/v1/portal/profile
    get_resp = client.get("/api/v1/portal/profile", headers=headers)
    assert get_resp.status_code == 200
    assert get_resp.json()["namma_arogya_id"] == patient["namma_arogya_id"]
    assert audit_repo.audit_logs[-1].action == "patient.profile.read"

    # Update allowed self-service demographics only
    patch_resp = client.patch(
        "/api/v1/portal/profile",
        headers=headers,
        json={
            "full_name": "Ananya R. Synthetic",
            "contact_number": "9876501234",
            "permanent_address": "42 Synthetic Residency, Jayanagar, Bengaluru 560041",
            "preferred_locale": "kn",
        },
    )
    assert patch_resp.status_code == 200
    updated = patch_resp.json()
    assert updated["namma_arogya_id"] == patient["namma_arogya_id"]  # Immutable!
    assert updated["full_name"] == "Ananya R. Synthetic"
    assert updated["contact_number"] == "9876501234"
    assert updated["preferred_locale"] == "kn"

    upd_audit = audit_repo.audit_logs[-1]
    assert upd_audit.action == "patient.profile.update"
    assert upd_audit.metadata == {
        "updated_fields": [
            "contact_number",
            "full_name",
            "permanent_address",
            "preferred_locale",
        ]
    }


def test_patient_registration_email_confirmation_pending_mode(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
        require_email_confirmation=True,
    )

    resp = client.post("/api/v1/auth/patient/register", json=_valid_register_payload())
    assert resp.status_code == 201
    body = resp.json()
    assert body["session_active"] is False
    assert body["email_verification_required"] is True
    assert body["access_token"] is None
    assert body["session_binding_token"] is None
    assert test_settings.refresh_cookie_name not in resp.cookies
    assert is_valid_namma_arogya_patient_id(body["patient"]["namma_arogya_id"])


def test_patient_registration_and_profile_strictly_reject_aadhaar_and_immutable_edits(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
    )

    # Zero-Aadhaar enforcement (extra="forbid")
    with_aadhaar = _valid_register_payload()
    with_aadhaar["aadhaar_number"] = "1234-5678-9012"
    r_aadhaar = client.post("/api/v1/auth/patient/register", json=with_aadhaar)
    assert r_aadhaar.status_code == 422
    assert r_aadhaar.json()["code"] == "VALIDATION_ERROR"

    # Cannot inject custom namma_arogya_id at registration
    with_custom_id = _valid_register_payload()
    with_custom_id["namma_arogya_id"] = "NA-0000-0001-0"
    r_custom = client.post("/api/v1/auth/patient/register", json=with_custom_id)
    assert r_custom.status_code == 422

    # Missing explicit DPDP consent rejected
    no_consent = _valid_register_payload()
    no_consent["dpdp_consent_accepted"] = False
    r_consent = client.post("/api/v1/auth/patient/register", json=no_consent)
    assert r_consent.status_code == 422

    # Use a fresh rate-limit bucket (different synthetic client IP via trusted Caddy proxy)
    # for the valid signup so we also verify forbidden PATCH fields on /api/v1/portal/profile.
    fresh_limiter = SQLiteWALRateLimiter(
        db_path=str(test_settings.rate_limit_db_path) + ".patchcheck"
    )
    client2, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=fresh_limiter,
    )
    r_ok = client2.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(email="immutable.check@nammaarogya.example.com"),
    )
    assert r_ok.status_code == 201
    headers = {
        "Authorization": f"Bearer {r_ok.json()['access_token']}",
        test_settings.session_binding_header: r_ok.json()["session_binding_token"],
    }

    for forbidden_patch in (
        {"namma_arogya_id": "NA-9999-9999-9"},
        {"aadhaar": "999988887777"},
        {"clinical_notes": "Patient attempted clinical edit"},
        {},
    ):
        r_bad = client2.patch("/api/v1/portal/profile", headers=headers, json=forbidden_patch)
        assert r_bad.status_code == 422
        assert r_bad.json()["code"] == "VALIDATION_ERROR"


def test_shared_household_contact_number_allowed_and_duplicate_email_rejected(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
    )

    shared_phone = "+91 98450 11223"
    r1 = client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(
            email="parent.family@nammaarogya.example.com",
            full_name="Ramesh Synthetic",
            contact_number=shared_phone,
        ),
    )
    r2 = client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(
            email="child.family@nammaarogya.example.com",
            full_name="Kavya Synthetic",
            contact_number=shared_phone,
        ),
    )
    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["patient"]["namma_arogya_id"] != r2.json()["patient"]["namma_arogya_id"]
    assert r1.json()["patient"]["contact_number"] == r2.json()["patient"]["contact_number"]

    # Duplicate email returns clean 409
    r_dup = client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(email="parent.family@nammaarogya.example.com"),
    )
    assert r_dup.status_code == 409
    assert r_dup.json()["code"] == "EMAIL_ALREADY_REGISTERED"


def test_patient_registration_rate_limited_and_fail_closed_503(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
    )

    # AUTH_REGISTER_IP_RULES allows 3/60s; 4th request must receive active HTTP 429 + Retry-After
    for idx in range(3):
        r = client.post(
            "/api/v1/auth/patient/register",
            json=_valid_register_payload(email=f"rl.patient.{idx}@nammaarogya.example.com"),
        )
        assert r.status_code == 201

    r_429 = client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(email="rl.patient.blocked@nammaarogya.example.com"),
    )
    assert r_429.status_code == 429
    assert r_429.json()["code"] == "RATE_LIMITED"
    assert int(r_429.headers["Retry-After"]) >= 1

    # Fail-closed 503 when rate limiter reports unavailable for RouteCategory.AUTH
    class _UnavailableLimiter(RateLimiterBackend):
        def check_and_increment(
            self, *, bucket_key: str, rules: Any, category: RouteCategory, clinic_overflow_key=None
        ) -> RateLimitDecision:
            assert category == RouteCategory.AUTH
            return RateLimitDecision(
                allowed=False,
                status_code=503,
                limit=3,
                remaining=0,
                reset_epoch=0,
                retry_after=30,
                mode="fail-closed",
                reason="sqlite_full",
            )

        def run_maintenance(self) -> dict[str, int | bool]:
            return {}

        def probe_health(self) -> bool:
            return False

    fc_client, _, _, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=_UnavailableLimiter(),
    )
    r_503 = fc_client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(email="failclosed@nammaarogya.example.com"),
    )
    assert r_503.status_code == 503
    assert r_503.json()["code"] == "RATE_LIMITER_UNAVAILABLE"


def test_patient_multi_device_sessions_unaffected_and_staff_without_patient_profile_gets_404(
    test_settings: Settings,
    rsa_keypair: RSATestKeyPair,
    jwt_verifier: JWKSJwtVerifier,
    session_binding_manager: SessionBindingManager,
    rate_limiter: SQLiteWALRateLimiter,
) -> None:
    client, auth_client, auth_repo, _, _ = _build_slice1_app(
        test_settings=test_settings,
        rsa_keypair=rsa_keypair,
        jwt_verifier=jwt_verifier,
        session_binding_manager=session_binding_manager,
        rate_limiter=rate_limiter,
    )

    email = "multidevice.patient@nammaarogya.example.com"
    password = "SyntheticStrongPass!2026"  # noqa: S105
    r_reg = client.post(
        "/api/v1/auth/patient/register",
        json=_valid_register_payload(email=email, password=password),
    )
    assert r_reg.status_code == 201
    device1_headers = {
        "Authorization": f"Bearer {r_reg.json()['access_token']}",
        test_settings.session_binding_header: r_reg.json()["session_binding_token"],
    }

    # Sign in from a second device -> BOTH Device 1 and Device 2 must keep working cleanly!
    r_dev2 = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r_dev2.status_code == 200
    device2_headers = {
        "Authorization": f"Bearer {r_dev2.json()['access_token']}",
        test_settings.session_binding_header: r_dev2.json()["session_binding_token"],
    }

    assert client.get("/api/v1/portal/profile", headers=device1_headers).status_code == 200
    assert client.get("/api/v1/portal/profile", headers=device2_headers).status_code == 200

    # Clinic-only user without a patient profile gets clean 404 PATIENT_PROFILE_NOT_FOUND
    staff_id = generate_uuid7()
    staff_email = "staff.only@nammaarogya.example.com"
    auth_client.register_user(user_id=staff_id, email=staff_email, password=password)
    auth_repo.seed_user(
        make_synthetic_user_state(
            user_id=staff_id,
            email=staff_email,
            mfa_enforced_by_role=False,
        )
    )
    r_staff = client.post("/api/v1/auth/login", json={"email": staff_email, "password": password})
    assert r_staff.status_code == 200
    staff_headers = {
        "Authorization": f"Bearer {r_staff.json()['access_token']}",
        test_settings.session_binding_header: r_staff.json()["session_binding_token"],
    }
    r_no_profile = client.get("/api/v1/portal/profile", headers=staff_headers)
    assert r_no_profile.status_code == 404
    assert r_no_profile.json()["code"] == "PATIENT_PROFILE_NOT_FOUND"


@pytest.mark.asyncio
async def test_httpx_supabase_signup_handles_both_gotrue_shapes_and_obfuscated_duplicate(
    test_settings: Settings,
) -> None:
    user_id = str(generate_uuid7())
    responses = [
        # 1) Immediate session response
        httpx.Response(
            200,
            json={
                "access_token": "tok_a",
                "refresh_token": "rt_a",
                "expires_in": 900,
                "token_type": "bearer",
                "user": {"id": user_id, "email": "one@nammaarogya.example.com"},
            },
        ),
        # 2) Email confirmation pending response (session absent, identities populated)
        httpx.Response(
            200,
            json={
                "id": user_id,
                "email": "two@nammaarogya.example.com",
                "identities": [{"id": "ident-1"}],
            },
        ),
        # 3) Supabase obfuscated duplicate signup (200 with empty identities and no tokens)
        httpx.Response(
            200,
            json={
                "id": user_id,
                "email": "dup@nammaarogya.example.com",
                "identities": [],
            },
        ),
        # 4) Explicit GoTrue 422 user_already_exists
        httpx.Response(
            422,
            json={"error_code": "user_already_exists", "msg": "User already registered"},
        ),
    ]
    call_index = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal call_index
        resp = responses[call_index]
        call_index += 1
        return resp

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        adapter = HttpxSupabaseAuthClient(settings=test_settings, http_client=http_client)

        res1 = await adapter.sign_up_with_password(
            email="one@nammaarogya.example.com",
            password="SyntheticStrongPass!2026",  # noqa: S106
            full_name="Synthetic One",
        )
        assert res1.user_id == user_id
        assert res1.session is not None
        assert res1.session.access_token == "tok_a"  # noqa: S105

        res2 = await adapter.sign_up_with_password(
            email="two@nammaarogya.example.com",
            password="SyntheticStrongPass!2026",  # noqa: S106
            full_name="Synthetic Two",
        )
        assert res2.user_id == user_id
        assert res2.session is None

        with pytest.raises(ProblemError) as exc_dup_obf:
            await adapter.sign_up_with_password(
                email="dup@nammaarogya.example.com",
                password="SyntheticStrongPass!2026",  # noqa: S106
                full_name="Synthetic Dup",
            )
        assert exc_dup_obf.value.status_code == 409
        assert exc_dup_obf.value.code == "EMAIL_ALREADY_REGISTERED"

        with pytest.raises(ProblemError) as exc_dup_422:
            await adapter.sign_up_with_password(
                email="dup2@nammaarogya.example.com",
                password="SyntheticStrongPass!2026",  # noqa: S106
                full_name="Synthetic Dup 2",
            )
        assert exc_dup_422.value.status_code == 409
        assert exc_dup_422.value.code == "EMAIL_ALREADY_REGISTERED"


def test_audit_metadata_sanitizer_strips_phi_and_pii_keys() -> None:
    sanitized = sanitize_audit_metadata(
        {
            "consent_version": "v1.0-synthetic",
            "updated_fields": ["full_name", "permanent_address"],
            "full_name": "MUST BE STRIPPED",
            "email": "secret@nammaarogya.example.com",
            "contact_number": "+919876543210",
            "permanent_address": "Secret Street",
            "namma_arogya_id": "NA-ABCD-EFGH-0",
            "aadhaar_number": "000011112222",
            "clinical_notes": "Confidential",
            "diagnosis": "Confidential",
            "access_token": "jwt",
        }
    )
    assert sanitized == {
        "consent_version": "v1.0-synthetic",
        "updated_fields": ["full_name", "permanent_address"],
    }
