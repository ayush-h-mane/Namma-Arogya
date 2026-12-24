"""Real PostgreSQL 16 & 17 Integration Suite for Namma Arogya V1 Slice 1.

Verifies live PostgreSQL guarantees (runs in CI on BOTH PostgreSQL 16 and PostgreSQL 17):
- `ENABLE + FORCE ROW LEVEL SECURITY` on `audit_logs`, `security_events`, `patients`,
  `patient_consents`.
- Zero Aadhaar columns exist anywhere in the public schema.
- Least-privilege grants (`clinicsphere_app` has NO `UPDATE`/`DELETE` on `audit_logs` or
  `patient_consents`, NO `DELETE` on `patients`/`security_events`; `NEG-19` `anon`/`authenticated`
  have ZERO access).
- Database-enforced immutability triggers (even `postgres` superuser cannot `UPDATE`/`DELETE`
  `audit_logs` or `patient_consents` or alter `patients.namma_arogya_id`/`patients.user_id`), and
  explicit `SET search_path = ''` hardening on trigger functions.
- Fail-closed `FORCE RLS` (`0` rows without `SET LOCAL`) + strict self-only `patient_portal`
  isolation + shared household `contact_number` support + live `SqlAlchemyPatientRepository`
  registration, profile update, and immutable audit trail writes.
"""

from __future__ import annotations

import os

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.db.tenant_context import TenantContext, bind_tenant_context
from app.core.uuid7 import generate_uuid7
from app.modules.patients.patient_id import is_valid_namma_arogya_patient_id
from app.modules.patients.repository import SqlAlchemyPatientRepository

PG16_APP_URL = os.getenv("PG16_TEST_DATABASE_URL", "")
PG16_ADMIN_URL = os.getenv("PG16_ADMIN_DATABASE_URL", "")
PG16_ANON_URL = os.getenv("PG16_ANON_DATABASE_URL", "")
PG16_AUTHENTICATED_URL = os.getenv("PG16_AUTHENTICATED_DATABASE_URL", "")

SLICE1_TABLES = (
    "audit_logs",
    "patient_consents",
    "patients",
    "security_events",
)

pytestmark = [
    pytest.mark.pg16,
    pytest.mark.skipif(
        not PG16_APP_URL,
        reason="PG16_TEST_DATABASE_URL not set; runs in CI or Docker with real PostgreSQL 16/17.",
    ),
]


@pytest.mark.asyncio
async def test_pg16_slice1_force_rls_zero_aadhaar_grants_and_search_path() -> None:
    if not PG16_ADMIN_URL:
        pytest.skip("PG16_ADMIN_DATABASE_URL required for catalog privilege verification.")

    app_engine = create_async_engine(PG16_APP_URL, connect_args={"statement_cache_size": 0})
    admin_engine = create_async_engine(PG16_ADMIN_URL, connect_args={"statement_cache_size": 0})

    try:
        # 1) All 4 Slice 1 tables have ENABLE + FORCE ROW LEVEL SECURITY
        async with app_engine.connect() as conn:
            rls_rows = (
                await conn.execute(
                    text(
                        """
                        SELECT relname, relrowsecurity, relforcerowsecurity
                        FROM pg_class
                        WHERE relname IN (
                            'audit_logs', 'security_events', 'patients', 'patient_consents'
                        )
                        ORDER BY relname
                        """
                    )
                )
            ).fetchall()
            assert set(rls_rows) == {(tbl, True, True) for tbl in SLICE1_TABLES}

        async with admin_engine.connect() as conn:
            # 2) Zero Aadhaar columns exist anywhere in public schema
            aadhaar_cols = (
                await conn.execute(
                    text(
                        """
                        SELECT table_name, column_name
                        FROM information_schema.columns
                        WHERE table_schema = 'public'
                          AND lower(column_name) LIKE '%aadhaar%'
                        """
                    )
                )
            ).fetchall()
            assert aadhaar_cols == []

            # 3) Append-only grants on audit_logs & patient_consents (NO UPDATE, NO DELETE!)
            for tbl in ("public.audit_logs", "public.patient_consents"):
                assert (
                    await conn.execute(
                        text("SELECT has_table_privilege('clinicsphere_app', :t, 'SELECT')"),
                        {"t": tbl},
                    )
                ).scalar_one() is True
                assert (
                    await conn.execute(
                        text("SELECT has_table_privilege('clinicsphere_app', :t, 'INSERT')"),
                        {"t": tbl},
                    )
                ).scalar_one() is True
                for forbidden_priv in ("UPDATE", "DELETE"):
                    assert (
                        await conn.execute(
                            text("SELECT has_table_privilege('clinicsphere_app', :t, :priv)"),
                            {"t": tbl, "priv": forbidden_priv},
                        )
                    ).scalar_one() is False

            # 4) NO DELETE on patients or security_events for clinicsphere_app
            for tbl in ("public.patients", "public.security_events"):
                assert (
                    await conn.execute(
                        text("SELECT has_table_privilege('clinicsphere_app', :t, 'DELETE')"),
                        {"t": tbl},
                    )
                ).scalar_one() is False

            # 5) NEG-19: anon & authenticated have ZERO privileges on Slice 1 tables
            for role in ("anon", "authenticated"):
                for tbl in SLICE1_TABLES:
                    has_sel = (
                        await conn.execute(
                            text("SELECT has_table_privilege(:r, :t, 'SELECT')"),
                            {"r": role, "t": f"public.{tbl}"},
                        )
                    ).scalar_one()
                    assert has_sel is False

            # 6) Trigger functions declare explicit hardened search_path (PG 16 & PG 17 clean)
            fn_rows = (
                await conn.execute(
                    text(
                        """
                        SELECT proname, proconfig
                        FROM pg_proc
                        WHERE proname IN (
                            'fn_namma_arogya_block_immutable_mutation',
                            'fn_namma_arogya_lock_patient_identity'
                        )
                        ORDER BY proname
                        """
                    )
                )
            ).fetchall()
            assert len(fn_rows) == 2
            for _name, proconfig in fn_rows:
                assert proconfig is not None
                assert any(cfg.startswith("search_path=") for cfg in proconfig)
    finally:
        await app_engine.dispose()
        await admin_engine.dispose()


@pytest.mark.asyncio
async def test_pg16_slice1_live_registration_rls_isolation_and_immutability_triggers() -> None:
    if not PG16_ADMIN_URL:
        pytest.skip("PG16_ADMIN_DATABASE_URL required for immutability trigger verification.")

    app_engine = create_async_engine(PG16_APP_URL, connect_args={"statement_cache_size": 0})
    admin_engine = create_async_engine(PG16_ADMIN_URL, connect_args={"statement_cache_size": 0})
    app_sessions = async_sessionmaker(app_engine, class_=AsyncSession, expire_on_commit=False)
    repo = SqlAlchemyPatientRepository(app_sessions)

    user_a = generate_uuid7()
    user_b = generate_uuid7()
    shared_phone = "+919845099887"

    try:
        # 1) Register two synthetic patients sharing the same household phone number
        rec_a = await repo.create_registered_patient(
            user_id=user_a,
            email=f"patient.a.{user_a.hex[:8]}@nammaarogya.example.com",
            full_name="Synthetic Patient A",
            contact_number=shared_phone,
            permanent_address="10 Synthetic Layout, Bengaluru 560001",
            preferred_locale="en",
            consent_version="v1.0-synthetic",
            request_id="pg16-slice1-reg-a",
            client_ip="198.51.100.10",
        )
        rec_b = await repo.create_registered_patient(
            user_id=user_b,
            email=f"patient.b.{user_b.hex[:8]}@nammaarogya.example.com",
            full_name="Synthetic Patient B",
            contact_number=shared_phone,
            permanent_address="10 Synthetic Layout, Bengaluru 560001",
            preferred_locale="kn",
            consent_version="v1.0-synthetic",
            request_id="pg16-slice1-reg-b",
            client_ip="198.51.100.11",
        )

        assert is_valid_namma_arogya_patient_id(rec_a.namma_arogya_id)
        assert is_valid_namma_arogya_patient_id(rec_b.namma_arogya_id)
        assert rec_a.namma_arogya_id != rec_b.namma_arogya_id
        assert rec_a.contact_number == rec_b.contact_number == shared_phone

        # 2) Fail-closed FORCE RLS: without SET LOCAL GUCs, clinicsphere_app sees 0 rows!
        async with app_sessions() as session:
            for count_sql in (
                "SELECT COUNT(*) FROM audit_logs",
                "SELECT COUNT(*) FROM security_events",
                "SELECT COUNT(*) FROM patients",
                "SELECT COUNT(*) FROM patient_consents",
            ):
                cnt = (await session.execute(text(count_sql))).scalar_one()
                assert cnt == 0

        # 3) patient_portal RLS: Patient A sees ONLY Patient A's rows and 0 global audit_logs
        async with app_sessions() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="patient_portal",
                        user_id=user_a,
                        request_id="pg16-slice1-portal-a",
                    ),
                )
                visible_patients = (
                    await session.execute(text("SELECT user_id FROM patients"))
                ).scalars().all()
                assert visible_patients == [user_a]

                visible_consents = (
                    await session.execute(text("SELECT user_id FROM patient_consents"))
                ).scalars().all()
                assert visible_consents == [user_a]

                visible_audits = (
                    await session.execute(text("SELECT COUNT(*) FROM audit_logs"))
                ).scalar_one()
                assert visible_audits == 0

        # 4) tenant_staff contour sees 0 rows in patients in Slice 1 (before Slice 3 doctor lookup)
        async with app_sessions() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="tenant_staff",
                        user_id=user_b,
                        clinic_id=generate_uuid7(),
                        roles=("doctor",),
                        request_id="pg16-slice1-staff-blocked",
                    ),
                )
                staff_patients = (
                    await session.execute(text("SELECT COUNT(*) FROM patients"))
                ).scalar_one()
                assert staff_patients == 0

        # 5) Self-service profile update works under FORCE RLS & preserves namma_arogya_id
        updated = await repo.update_patient_profile(
            user_id=user_a,
            full_name="Synthetic Patient A Updated",
            contact_number="+919845000111",
            permanent_address="22 Synthetic Road, Mysuru 570001",
            preferred_locale="kn",
            request_id="pg16-slice1-update-a",
            client_ip="198.51.100.10",
        )
        assert updated is not None
        assert updated.namma_arogya_id == rec_a.namma_arogya_id
        assert updated.full_name == "Synthetic Patient A Updated"
        assert updated.preferred_locale == "kn"

        # 6) Verify audit_logs recorded register + update (via platform_admin) with zero PHI
        async with app_sessions() as session:
            async with session.begin():
                await bind_tenant_context(
                    session,
                    TenantContext(
                        contour="platform_admin",
                        user_id=generate_uuid7(),
                        request_id="pg16-slice1-audit-verify",
                    ),
                )
                audit_rows = (
                    await session.execute(
                        text(
                            """
                            SELECT action, outcome, metadata_json::text
                            FROM audit_logs
                            WHERE patient_id = :pid
                            ORDER BY occurred_at ASC
                            """
                        ),
                        {"pid": rec_a.patient_id},
                    )
                ).fetchall()
                actions = [r[0] for r in audit_rows]
                assert "patient.register" in actions
                assert "patient.profile.update" in actions
                for _act, _out, meta_text in audit_rows:
                    assert "Synthetic Patient A" not in meta_text
                    assert "Mysuru" not in meta_text
                    assert rec_a.namma_arogya_id not in meta_text

        # 7) PostgreSQL Immutability Trigger proof (even superuser cannot UPDATE/DELETE!)
        async with admin_engine.connect() as conn:
            with pytest.raises(DBAPIError, match="immutable"):
                async with conn.begin():
                    await conn.execute(
                        text("UPDATE audit_logs SET outcome = 'failure' WHERE patient_id = :pid"),
                        {"pid": rec_a.patient_id},
                    )

            with pytest.raises(DBAPIError, match="immutable"):
                async with conn.begin():
                    await conn.execute(
                        text("DELETE FROM audit_logs WHERE patient_id = :pid"),
                        {"pid": rec_a.patient_id},
                    )

            with pytest.raises(DBAPIError, match="immutable"):
                async with conn.begin():
                    await conn.execute(
                        text(
                            "UPDATE patient_consents SET accepted = false"
                            " WHERE patient_id = :pid"
                        ),
                        {"pid": rec_a.patient_id},
                    )

            with pytest.raises(DBAPIError, match="immutable"):
                async with conn.begin():
                    await conn.execute(
                        text("DELETE FROM patient_consents WHERE patient_id = :pid"),
                        {"pid": rec_a.patient_id},
                    )

            with pytest.raises(DBAPIError, match="namma_arogya_id is immutable"):
                async with conn.begin():
                    await conn.execute(
                        text(
                            "UPDATE patients SET namma_arogya_id = 'NA-0000-0000-0'"
                            " WHERE id = :pid"
                        ),
                        {"pid": rec_a.patient_id},
                    )

            with pytest.raises(DBAPIError, match="user_id is immutable"):
                async with conn.begin():
                    await conn.execute(
                        text("UPDATE patients SET user_id = :other WHERE id = :pid"),
                        {"other": user_b, "pid": rec_a.patient_id},
                    )
    finally:
        await app_engine.dispose()
        await admin_engine.dispose()


@pytest.mark.asyncio
async def test_pg16_slice1_neg19_anon_and_authenticated_denied_direct_access() -> None:
    for role_name, url in (
        ("anon", PG16_ANON_URL),
        ("authenticated", PG16_AUTHENTICATED_URL),
    ):
        if not url:
            pytest.skip(f"Direct role URL for {role_name} not configured.")
        asyncpg_url = url.replace("postgresql+asyncpg://", "postgresql://")
        conn = await asyncpg.connect(asyncpg_url)
        try:
            for direct_sql in (
                "SELECT COUNT(*) FROM public.audit_logs",
                "SELECT COUNT(*) FROM public.security_events",
                "SELECT COUNT(*) FROM public.patients",
                "SELECT COUNT(*) FROM public.patient_consents",
            ):
                with pytest.raises(asyncpg.InsufficientPrivilegeError):
                    await conn.fetchval(direct_sql)
        finally:
            await conn.close()
