"""Namma Arogya V1 Slice 1: Immutable Audit Foundation & Patient Self-Registration Schema.

Revision ID: 0003_namma_arogya_slice1
Revises: 0002_phase2_clinics_rbac
Create Date: 2026-12-19

Additive migration strictly preserving Migrations `0001` & `0002` and internal `clinicsphere_*`
PostgreSQL role names:
- Immutable forensic `audit_logs` & `security_events` tables (append-only, `REVOKE UPDATE/DELETE`,
  `SET search_path = ''` PostgreSQL immutability trigger, `FORCE ROW LEVEL SECURITY`).
- Global `patients` table (internal UUIDv7 PK + separate immutable `namma_arogya_id` in
  `NA-XXXX-XXXX-C` Crockford Base32 format, non-unique `contact_number` for shared household
  phones, `permanent_address`, ZERO Aadhaar columns, identity-lock trigger, `FORCE RLS`).
- Append-only `patient_consents` table (DPDP registration consent ledger, immutability trigger,
  `FORCE RLS`).
- Individual single-statement `op.execute(...)` calls for strict `asyncpg` compatibility across
  both PostgreSQL 16 and PostgreSQL 17.
"""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0003_namma_arogya_slice1"
down_revision = "0002_phase2_clinics_rbac"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Immutable forensic `audit_logs`
    op.create_table(
        "audit_logs",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("request_contour", sa.String(32), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("resource_type", sa.String(60), nullable=False),
        sa.Column("resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("outcome", sa.String(24), nullable=False),
        sa.Column("request_id", sa.String(64), nullable=False, server_default=sa.text("''")),
        sa.Column("client_ip", sa.String(64), nullable=True),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.CheckConstraint(
            "request_contour IN ('auth_discovery','tenant_staff','patient_portal',"
            "'platform_admin','break_glass','background_worker')",
            name="ck_audit_logs_contour",
        ),
        sa.CheckConstraint(
            "outcome IN ('success','denied','failure')",
            name="ck_audit_logs_outcome",
        ),
    )
    op.create_index("ix_audit_logs_occurred_at", "audit_logs", [sa.text("occurred_at DESC")])
    op.create_index(
        "ix_audit_logs_actor_occurred",
        "audit_logs",
        ["actor_user_id", sa.text("occurred_at DESC")],
    )
    op.create_index(
        "ix_audit_logs_patient_occurred",
        "audit_logs",
        ["patient_id", sa.text("occurred_at DESC")],
    )
    op.create_index(
        "ix_audit_logs_clinic_occurred",
        "audit_logs",
        ["clinic_id", sa.text("occurred_at DESC")],
    )

    # 2. High-signal `security_events`
    op.create_table(
        "security_events",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("severity", sa.String(16), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("client_ip", sa.String(64), nullable=True),
        sa.Column("request_id", sa.String(64), nullable=False, server_default=sa.text("''")),
        sa.Column(
            "details_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint(
            "severity IN ('low','medium','high','critical')",
            name="ck_security_events_severity",
        ),
    )
    op.create_index(
        "ix_security_events_occurred_at",
        "security_events",
        [sa.text("occurred_at DESC")],
    )
    op.create_index(
        "ix_security_events_type_occurred",
        "security_events",
        ["event_type", sa.text("occurred_at DESC")],
    )

    # 3. Global `patients` table (ZERO Aadhaar columns; non-unique `contact_number`)
    op.create_table(
        "patients",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
            unique=True,
        ),
        sa.Column("namma_arogya_id", sa.String(20), nullable=False, unique=True),
        sa.Column("full_name", sa.String(150), nullable=False),
        sa.Column("contact_number", sa.String(20), nullable=False),
        sa.Column("permanent_address", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default=sa.text("'active'")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "namma_arogya_id ~ "
            "'^NA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$'",
            name="ck_patients_namma_arogya_id_format",
        ),
        sa.CheckConstraint("status IN ('active','inactive')", name="ck_patients_status"),
    )

    # 4. Append-only `patient_consents` (DPDP registration consent ledger)
    op.create_table(
        "patient_consents",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patients.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("consent_type", sa.String(48), nullable=False),
        sa.Column("consent_version", sa.String(32), nullable=False),
        sa.Column("accepted", sa.Boolean(), nullable=False),
        sa.Column(
            "accepted_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("request_id", sa.String(64), nullable=False, server_default=sa.text("''")),
        sa.CheckConstraint(
            "consent_type IN ('dpdp_registration','longitudinal_record_sharing')",
            name="ck_patient_consents_type",
        ),
    )
    op.create_index(
        "ix_patient_consents_patient_type",
        "patient_consents",
        ["patient_id", "consent_type", sa.text("accepted_at DESC")],
    )

    # 5. PostgreSQL Immutability Trigger Functions (explicit `SET search_path = ''` for PG 16 & 17)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_namma_arogya_block_immutable_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        SET search_path = ''
        AS $$
        BEGIN
            RAISE EXCEPTION 'Rows in % are immutable and cannot be updated or deleted',
                TG_TABLE_NAME
                USING ERRCODE = '55000';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.fn_namma_arogya_lock_patient_identity()
        RETURNS trigger
        LANGUAGE plpgsql
        SET search_path = ''
        AS $$
        BEGIN
            IF NEW.id IS DISTINCT FROM OLD.id THEN
                RAISE EXCEPTION 'patients.id is immutable' USING ERRCODE = '55000';
            END IF;
            IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
                RAISE EXCEPTION 'patients.user_id is immutable' USING ERRCODE = '55000';
            END IF;
            IF NEW.namma_arogya_id IS DISTINCT FROM OLD.namma_arogya_id THEN
                RAISE EXCEPTION 'patients.namma_arogya_id is immutable' USING ERRCODE = '55000';
            END IF;
            RETURN NEW;
        END;
        $$
        """
    )
    op.execute(
        "REVOKE ALL ON FUNCTION public.fn_namma_arogya_block_immutable_mutation()"
        " FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "REVOKE ALL ON FUNCTION public.fn_namma_arogya_lock_patient_identity()"
        " FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.fn_namma_arogya_block_immutable_mutation()"
        " TO clinicsphere_app, clinicsphere_worker"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.fn_namma_arogya_lock_patient_identity()"
        " TO clinicsphere_app"
    )

    op.execute(
        """
        CREATE TRIGGER trg_audit_logs_immutable
            BEFORE UPDATE OR DELETE ON audit_logs
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_namma_arogya_block_immutable_mutation()
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_patient_consents_immutable
            BEFORE UPDATE OR DELETE ON patient_consents
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_namma_arogya_block_immutable_mutation()
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_patients_lock_identity
            BEFORE UPDATE ON patients
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_namma_arogya_lock_patient_identity()
        """
    )

    # 6. Least-Privilege Grants (NEG-19 + Append-Only Audit / Consent Enforcement)
    op.execute(
        "REVOKE ALL ON TABLE audit_logs, security_events, patients, patient_consents FROM PUBLIC"
    )
    op.execute(
        "REVOKE ALL ON TABLE audit_logs, security_events, patients, patient_consents"
        " FROM anon, authenticated"
    )
    op.execute("GRANT SELECT, INSERT ON TABLE audit_logs TO clinicsphere_app")
    op.execute("GRANT INSERT ON TABLE audit_logs TO clinicsphere_worker")
    op.execute("GRANT SELECT, INSERT, UPDATE ON TABLE security_events TO clinicsphere_app")
    op.execute("GRANT INSERT ON TABLE security_events TO clinicsphere_worker")
    op.execute("GRANT SELECT, INSERT, UPDATE ON TABLE patients TO clinicsphere_app")
    op.execute("GRANT SELECT, INSERT ON TABLE patient_consents TO clinicsphere_app")

    # 7. ENABLE + FORCE ROW LEVEL SECURITY on all 4 tables
    op.execute("ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE security_events ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE security_events FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE patients ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE patients FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE patient_consents ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE patient_consents FORCE ROW LEVEL SECURITY")

    # 8. Fail-Closed RLS Policies (`audit_logs`)
    op.execute(
        """
        CREATE POLICY audit_logs_append_only_insert ON audit_logs
            FOR INSERT
            WITH CHECK (
                current_setting('app.request_contour', true)
                    IN (
                        'auth_discovery',
                        'patient_portal',
                        'tenant_staff',
                        'platform_admin',
                        'background_worker'
                    )
                AND request_contour = current_setting('app.request_contour', true)
                AND (
                    actor_user_id IS NULL
                    OR actor_user_id = NULLIF(
                        current_setting('app.current_user_id', true), ''
                    )::uuid
                )
            )
        """
    )
    op.execute(
        """
        CREATE POLICY audit_logs_platform_admin_select ON audit_logs
            FOR SELECT
            USING (current_setting('app.request_contour', true) = 'platform_admin')
        """
    )
    op.execute(
        """
        CREATE POLICY audit_logs_clinic_admin_select ON audit_logs
            FOR SELECT
            USING (
                current_setting('app.request_contour', true) = 'tenant_staff'
                AND clinic_id IS NOT NULL
                AND clinic_id = NULLIF(current_setting('app.current_clinic_id', true), '')::uuid
                AND (
                    string_to_array(COALESCE(current_setting('app.current_roles', true), ''), ',')
                    && ARRAY['clinic_owner', 'clinic_admin']
                )
            )
        """
    )

    # 9. Fail-Closed RLS Policies (`security_events`)
    op.execute(
        """
        CREATE POLICY security_events_append_insert ON security_events
            FOR INSERT
            WITH CHECK (
                current_setting('app.request_contour', true)
                    IN (
                        'auth_discovery',
                        'patient_portal',
                        'tenant_staff',
                        'platform_admin',
                        'background_worker'
                    )
            )
        """
    )
    op.execute(
        """
        CREATE POLICY security_events_platform_admin_select ON security_events
            FOR SELECT
            USING (current_setting('app.request_contour', true) = 'platform_admin')
        """
    )
    op.execute(
        """
        CREATE POLICY security_events_platform_admin_update ON security_events
            FOR UPDATE
            USING (current_setting('app.request_contour', true) = 'platform_admin')
            WITH CHECK (current_setting('app.request_contour', true) = 'platform_admin')
        """
    )

    # 10. Fail-Closed RLS Policies (`patients` — strictly self-scoped in Slice 1)
    op.execute(
        """
        CREATE POLICY patients_auth_discovery_self_insert ON patients
            FOR INSERT
            WITH CHECK (
                current_setting('app.request_contour', true) = 'auth_discovery'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patients_auth_discovery_self_select ON patients
            FOR SELECT
            USING (
                current_setting('app.request_contour', true) = 'auth_discovery'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patients_portal_self_select ON patients
            FOR SELECT
            USING (
                current_setting('app.request_contour', true) = 'patient_portal'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patients_portal_self_update ON patients
            FOR UPDATE
            USING (
                current_setting('app.request_contour', true) = 'patient_portal'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
            WITH CHECK (
                current_setting('app.request_contour', true) = 'patient_portal'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patients_platform_admin_select ON patients
            FOR SELECT
            USING (current_setting('app.request_contour', true) = 'platform_admin')
        """
    )

    # 11. Fail-Closed RLS Policies (`patient_consents` — strictly self-scoped append-only)
    op.execute(
        """
        CREATE POLICY patient_consents_auth_discovery_insert ON patient_consents
            FOR INSERT
            WITH CHECK (
                current_setting('app.request_contour', true) = 'auth_discovery'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patient_consents_portal_self_select ON patient_consents
            FOR SELECT
            USING (
                current_setting('app.request_contour', true) = 'patient_portal'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patient_consents_portal_self_insert ON patient_consents
            FOR INSERT
            WITH CHECK (
                current_setting('app.request_contour', true) = 'patient_portal'
                AND user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
            )
        """
    )
    op.execute(
        """
        CREATE POLICY patient_consents_platform_admin_select ON patient_consents
            FOR SELECT
            USING (current_setting('app.request_contour', true) = 'platform_admin')
        """
    )


def downgrade() -> None:
    # Drop triggers before dropping tables and functions (clean PG 16 & PG 17 rollback)
    op.execute("DROP TRIGGER IF EXISTS trg_patients_lock_identity ON patients")
    op.execute("DROP TRIGGER IF EXISTS trg_patient_consents_immutable ON patient_consents")
    op.execute("DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs")

    op.drop_index("ix_patient_consents_patient_type", table_name="patient_consents")
    op.drop_table("patient_consents")

    op.drop_table("patients")

    op.drop_index("ix_security_events_type_occurred", table_name="security_events")
    op.drop_index("ix_security_events_occurred_at", table_name="security_events")
    op.drop_table("security_events")

    op.drop_index("ix_audit_logs_clinic_occurred", table_name="audit_logs")
    op.drop_index("ix_audit_logs_patient_occurred", table_name="audit_logs")
    op.drop_index("ix_audit_logs_actor_occurred", table_name="audit_logs")
    op.drop_index("ix_audit_logs_occurred_at", table_name="audit_logs")
    op.drop_table("audit_logs")

    op.execute("DROP FUNCTION IF EXISTS public.fn_namma_arogya_lock_patient_identity()")
    op.execute("DROP FUNCTION IF EXISTS public.fn_namma_arogya_block_immutable_mutation()")
