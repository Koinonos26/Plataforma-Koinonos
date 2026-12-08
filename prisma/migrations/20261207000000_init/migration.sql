-- Extensiones requeridas (citext para emails sin distinción de mayúsculas).
CREATE EXTENSION IF NOT EXISTS citext;

-- Numeración de la bitácora de auditoría. Debe existir antes de crear
-- audit_core.audit_logs porque es el DEFAULT de su columna seq.
CREATE SCHEMA IF NOT EXISTS "audit_core";
CREATE SEQUENCE IF NOT EXISTS audit_core.audit_chain_seq AS bigint;
CREATE OR REPLACE FUNCTION audit_core.next_chain_seq() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, audit_core AS $$
BEGIN
  -- Serializa a los escritores hasta el COMMIT: el número asignado y el
  -- hash previo se leen bajo el mismo candado.
  PERFORM pg_advisory_xact_lock(hashtext('koinonos.audit_chain'));
  RETURN nextval('audit_core.audit_chain_seq');
END $$;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "audit_core";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "billing";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "clinical_core";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "education";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "org_anonymous";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "platform";

-- CreateEnum
CREATE TYPE "platform"."UserRole" AS ENUM ('PATIENT', 'GUARDIAN', 'PSYCHOLOGIST', 'PSYCHIATRIST', 'PSYCHIATRIST_IJ', 'MEV_PHYSICIAN', 'MEDICAL_DIRECTOR', 'SCHOOL_COORD', 'ORG_CLIENT_ADMIN', 'FINANCE', 'ADMIN', 'SUPER_ADMIN', 'AUDITOR');

-- CreateEnum
CREATE TYPE "platform"."MfaMethod" AS ENUM ('TOTP', 'PASSKEY');

-- CreateEnum
CREATE TYPE "platform"."OrganizationKind" AS ENUM ('CONVENIO_UNION_CHILENA', 'SCHOOL', 'CHURCH_FIELD', 'COMPANY', 'UNIVERSITY', 'CLINIC', 'WEBINAR');

-- CreateEnum
CREATE TYPE "clinical_core"."HealthInsurance" AS ENUM ('FONASA', 'ISAPRE', 'NONE', 'OTHER');

-- CreateEnum
CREATE TYPE "clinical_core"."ConsultantType" AS ENUM ('MINOR_UNDER_18', 'ADULT', 'COUPLE_FAMILY');

-- CreateEnum
CREATE TYPE "clinical_core"."TriageOutcome" AS ENUM ('VITAL_BLOCK', 'VIF_PROTECTED_ROUTE', 'ADDICTION_S6', 'PSYCHOMETRY_S5', 'STANDARD');

-- CreateEnum
CREATE TYPE "clinical_core"."WellbeingLight" AS ENUM ('GREEN', 'YELLOW', 'ORANGE', 'RED');

-- CreateEnum
CREATE TYPE "clinical_core"."SafetyIncidentKind" AS ENUM ('SUICIDE_RISK_ACTIVE_PLAN', 'ACUTE_PSYCHOSIS', 'SEVERE_WITHDRAWAL', 'VIF_ACTIVE', 'CHILD_PROTECTION_ART175', 'ROM_ITEM9_POSITIVE');

-- CreateEnum
CREATE TYPE "clinical_core"."ConsentStatus" AS ENUM ('PENDING_OTP', 'SIGNED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "clinical_core"."ConsentSignerRole" AS ENUM ('PATIENT', 'LEGAL_REPRESENTATIVE', 'MINOR_ASSENT');

-- CreateEnum
CREATE TYPE "clinical_core"."CarePlanStatus" AS ENUM ('PENDING_PAYMENT', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "clinical_core"."FundingSource" AS ENUM ('PRIVATE', 'CONVENIO', 'PAE_BAG', 'INSTITUTIONAL_BAG', 'SCHOOL_FAST_TRACK');

-- CreateEnum
CREATE TYPE "clinical_core"."ServiceKind" AS ENUM ('EXPLORATORY', 'PSYCHOTHERAPY', 'PSYCHIATRY', 'PSYCHIATRY_IJ', 'MEV_INDIVIDUAL', 'MEV_GROUP_SMA', 'PSYCHOMETRY', 'COUPLE_THERAPY', 'TRIPARTITE_RTW');

-- CreateEnum
CREATE TYPE "clinical_core"."Modality" AS ENUM ('ONLINE', 'FLEX_BOX_SANTIAGO', 'SMA_GROUP', 'ON_SITE');

-- CreateEnum
CREATE TYPE "clinical_core"."AppointmentStatus" AS ENUM ('SCHEDULED', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW', 'CANCELLED_BY_PATIENT', 'CANCELLED_LATE', 'CANCELLED_BY_PROVIDER');

-- CreateEnum
CREATE TYPE "clinical_core"."NoteStatus" AS ENUM ('DRAFT', 'SIGNED');

-- CreateEnum
CREATE TYPE "clinical_core"."NoteFormat" AS ENUM ('SOAP', 'STRUCTURED', 'PSYCHOMETRIC_REPORT', 'SMA_INDIVIDUAL');

-- CreateEnum
CREATE TYPE "clinical_core"."DiagnosisSystem" AS ENUM ('ICD10', 'DSM5TR');

-- CreateEnum
CREATE TYPE "clinical_core"."RomInstrument" AS ENUM ('PHQ9', 'GAD7', 'BAT12', 'PHQ4');

-- CreateEnum
CREATE TYPE "clinical_core"."RomStatus" AS ENUM ('SCHEDULED', 'SENT', 'COMPLETED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "clinical_core"."AlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "clinical_core"."PrescriptionKind" AS ENUM ('SIMPLE', 'RETAINED');

-- CreateEnum
CREATE TYPE "clinical_core"."RingFencePartition" AS ENUM ('SCHOOL_T3', 'INTERNAL_REF', 'FOLLOWUP', 'OVERFLOW');

-- CreateEnum
CREATE TYPE "clinical_core"."ArcopKind" AS ENUM ('ACCESS', 'RECTIFICATION', 'CANCELLATION', 'OPPOSITION', 'PORTABILITY');

-- CreateEnum
CREATE TYPE "clinical_core"."ArcopStatus" AS ENUM ('RECEIVED', 'IN_REVIEW', 'FULFILLED', 'PARTIALLY_FULFILLED', 'REJECTED_LEGAL_RETENTION');

-- CreateEnum
CREATE TYPE "education"."SchoolSegment" AS ENUM ('SMALL', 'STANDARD');

-- CreateEnum
CREATE TYPE "education"."SchoolProtocol" AS ENUM ('DEC_TEA', 'SUICIDAL_BEHAVIOR', 'DIGITAL_VIOLENCE', 'ALCOHOL_DRUGS');

-- CreateEnum
CREATE TYPE "education"."ProtocolCaseStatus" AS ENUM ('OPENED', 'IN_PROGRESS', 'CLOSED', 'OVERDUE');

-- CreateEnum
CREATE TYPE "org_anonymous"."IdokBlock" AS ENUM ('BAT12', 'AWS12', 'HOL8', 'RUMOR_KARIN', 'PASTORAL');

-- CreateEnum
CREATE TYPE "org_anonymous"."IdokRespondentType" AS ENUM ('COLLABORATOR', 'LEADER', 'PASTOR', 'PASTOR_SPOUSE');

-- CreateEnum
CREATE TYPE "billing"."PaymentGateway" AS ENUM ('WEBPAY_PLUS', 'ONECLICK', 'KHIPU', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "billing"."PaymentStatus" AS ENUM ('PENDING', 'AUTHORIZED', 'PAID', 'FAILED', 'REFUNDED', 'REVERSED');

-- CreateEnum
CREATE TYPE "billing"."DteIssuer" AS ENUM ('SPA', 'FOUNDATION');

-- CreateEnum
CREATE TYPE "billing"."DteStatus" AS ENUM ('QUEUED', 'CONTINGENCY', 'SENT', 'ACCEPTED', 'ACCEPTED_WITH_REPAIRS', 'REJECTED');

-- CreateEnum
CREATE TYPE "billing"."MeritLevel" AS ENUM ('BASE', 'SENIOR', 'LEADER');

-- CreateEnum
CREATE TYPE "billing"."TaxRegime" AS ENUM ('BHE', 'PROFESSIONAL_SOCIETY');

-- CreateEnum
CREATE TYPE "audit_core"."AuditModule" AS ENUM ('CLINICAL', 'TRIAGE', 'RING_FENCING', 'ROM', 'EDUCATION', 'IDOK_DO', 'BILLING_SII', 'SECURITY_ACCESS');

-- CreateTable
CREATE TABLE "platform"."users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" CITEXT NOT NULL,
    "phone_e164" TEXT,
    "rut_enc" BYTEA,
    "rut_hash" CHAR(64),
    "display_name" TEXT NOT NULL,
    "password_hash" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "clave_unica_sub" TEXT,
    "identity_verified" BOOLEAN NOT NULL DEFAULT false,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."user_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "role" "platform"."UserRole" NOT NULL,
    "organization_id" UUID,
    "granted_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."mfa_factors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "method" "platform"."MfaMethod" NOT NULL,
    "secret_enc" BYTEA NOT NULL,
    "credential_id" TEXT,
    "sign_count" INTEGER NOT NULL DEFAULT 0,
    "label" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(6),

    CONSTRAINT "mfa_factors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "rotated_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."organizations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "platform"."OrganizationKind" NOT NULL,
    "name" TEXT NOT NULL,
    "rut" TEXT,
    "access_slug" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."system_feature_flags" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "description" TEXT,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_feature_flags_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "platform"."system_parameters" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_parameters_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "platform"."otp_challenges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "purpose" TEXT NOT NULL,
    "subject_ref" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "channel" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."patients" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "rut_enc" BYTEA NOT NULL,
    "rut_hash" CHAR(64) NOT NULL,
    "full_name_enc" BYTEA NOT NULL,
    "birth_date" DATE NOT NULL,
    "sex_at_birth" TEXT,
    "insurance" "clinical_core"."HealthInsurance" NOT NULL,
    "isapre_name" TEXT,
    "region" TEXT,
    "commune" TEXT,
    "is_rural" BOOLEAN NOT NULL DEFAULT false,
    "convenio_org_id" UUID,
    "last_clinical_entry_at" TIMESTAMPTZ(6),
    "retention_until" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."legal_representatives" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "user_id" UUID,
    "rut_enc" BYTEA NOT NULL,
    "rut_hash" CHAR(64) NOT NULL,
    "full_name_enc" BYTEA NOT NULL,
    "relationship" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_representatives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."practitioners" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "rnpi_number" TEXT,
    "rnpi_verified_at" TIMESTAMPTZ(6),
    "profession" TEXT NOT NULL,
    "specialties" TEXT[],
    "can_prescribe" BOOLEAN NOT NULL DEFAULT false,
    "accepts_minors" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "practitioners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."care_team_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "practitioner_id" UUID NOT NULL,
    "is_lead" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "care_team_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."triage_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID,
    "anonymous_token" TEXT,
    "consultant_type" "clinical_core"."ConsultantType" NOT NULL,
    "school_referral_code" TEXT,
    "entry_channel" TEXT NOT NULL,
    "answers_enc" BYTEA NOT NULL,
    "phq4_score" SMALLINT,
    "outcome" "clinical_core"."TriageOutcome" NOT NULL,
    "light" "clinical_core"."WellbeingLight" NOT NULL,
    "recommended_plans" TEXT[],
    "blocked_plans" TEXT[],
    "checkout_blocked" BOOLEAN NOT NULL DEFAULT false,
    "engine_version" TEXT NOT NULL,
    "completed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "triage_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."safety_incidents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "clinical_core"."SafetyIncidentKind" NOT NULL,
    "patient_id" UUID,
    "triage_session_id" UUID,
    "involves_minor" BOOLEAN NOT NULL DEFAULT false,
    "emergency_line_shown" BOOLEAN NOT NULL DEFAULT false,
    "emergency_line_clicked" TEXT,
    "status" "clinical_core"."AlertStatus" NOT NULL DEFAULT 'OPEN',
    "handled_by" UUID,
    "notes_enc" BYTEA,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "safety_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."consent_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "version" TEXT NOT NULL,
    "for_minors" BOOLEAN NOT NULL DEFAULT false,
    "body_markdown" TEXT NOT NULL,
    "body_sha256" CHAR(64) NOT NULL,
    "published_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."consents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "signer_role" "clinical_core"."ConsentSignerRole" NOT NULL,
    "signer_rut_hash" CHAR(64) NOT NULL,
    "status" "clinical_core"."ConsentStatus" NOT NULL DEFAULT 'PENDING_OTP',
    "otp_hash" CHAR(64),
    "signer_ip" INET,
    "user_agent" TEXT,
    "signed_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."care_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "plan_code" TEXT NOT NULL,
    "status" "clinical_core"."CarePlanStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "funding_source" "clinical_core"."FundingSource" NOT NULL DEFAULT 'PRIVATE',
    "funding_bag_public_no" INTEGER,
    "list_price_clp" INTEGER NOT NULL,
    "discount_clp" INTEGER NOT NULL DEFAULT 0,
    "d0_credit_clp" INTEGER NOT NULL DEFAULT 0,
    "net_price_clp" INTEGER NOT NULL,
    "installments" SMALLINT NOT NULL,
    "sessions_total" JSONB NOT NULL,
    "sessions_used" JSONB NOT NULL DEFAULT '{}',
    "triage_session_id" UUID,
    "started_at" TIMESTAMPTZ(6),
    "ends_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."availability_blocks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "practitioner_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "modality" "clinical_core"."Modality" NOT NULL,
    "service_kinds" "clinical_core"."ServiceKind"[],
    "is_public" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "availability_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."appointments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "practitioner_id" UUID NOT NULL,
    "care_plan_id" UUID,
    "sma_session_id" UUID,
    "service_kind" "clinical_core"."ServiceKind" NOT NULL,
    "modality" "clinical_core"."Modality" NOT NULL,
    "session_number" SMALLINT NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "clinical_core"."AppointmentStatus" NOT NULL DEFAULT 'SCHEDULED',
    "no_show_marked_at" TIMESTAMPTZ(6),
    "video_room_id" TEXT,
    "fonasa_code" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."clinical_notes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "appointment_id" UUID,
    "author_id" UUID NOT NULL,
    "format" "clinical_core"."NoteFormat" NOT NULL,
    "status" "clinical_core"."NoteStatus" NOT NULL DEFAULT 'DRAFT',
    "content_enc" BYTEA NOT NULL,
    "content_sha256" CHAR(64) NOT NULL,
    "key_version" INTEGER NOT NULL DEFAULT 1,
    "signed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinical_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."clinical_addenda" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "note_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "content_enc" BYTEA NOT NULL,
    "content_sha256" CHAR(64) NOT NULL,
    "key_version" INTEGER NOT NULL DEFAULT 1,
    "signed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clinical_addenda_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."diagnoses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "system" "clinical_core"."DiagnosisSystem" NOT NULL,
    "code" TEXT NOT NULL,
    "label_enc" BYTEA NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "diagnoses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."rom_assessments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "care_plan_id" UUID,
    "instrument" "clinical_core"."RomInstrument" NOT NULL,
    "session_number" SMALLINT NOT NULL,
    "status" "clinical_core"."RomStatus" NOT NULL DEFAULT 'SCHEDULED',
    "item_scores" SMALLINT[],
    "total_score" SMALLINT,
    "item9_score" SMALLINT,
    "sent_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "rom_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."early_warning_alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "instrument" "clinical_core"."RomInstrument" NOT NULL,
    "baseline" SMALLINT,
    "current" SMALLINT NOT NULL,
    "status" "clinical_core"."AlertStatus" NOT NULL DEFAULT 'OPEN',
    "ack_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ack_at" TIMESTAMPTZ(6),

    CONSTRAINT "early_warning_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."prescriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "practitioner_id" UUID NOT NULL,
    "kind" "clinical_core"."PrescriptionKind" NOT NULL,
    "items_enc" BYTEA NOT NULL,
    "verification_code" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" DATE NOT NULL,

    CONSTRAINT "prescriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."certificates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "practitioner_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "body_enc" BYTEA NOT NULL,
    "verification_code" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."psychometric_tests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "instrument" TEXT NOT NULL,
    "administered_by" UUID NOT NULL,
    "scores_enc" BYTEA NOT NULL,
    "file_key" TEXT,
    "file_sha256" CHAR(64),
    "administered_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "psychometric_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."habit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "log_date" DATE NOT NULL,
    "sleep_hours" DECIMAL(3,1),
    "morning_sunlight" BOOLEAN,
    "screens_cutoff" BOOLEAN,
    "vegetable_servings" SMALLINT,
    "legume_servings" SMALLINT,
    "movement_minutes" SMALLINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "habit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."arcop_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "patient_id" UUID NOT NULL,
    "kind" "clinical_core"."ArcopKind" NOT NULL,
    "status" "clinical_core"."ArcopStatus" NOT NULL DEFAULT 'RECEIVED',
    "detail" TEXT,
    "response_note" TEXT,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fulfilled_at" TIMESTAMPTZ(6),

    CONSTRAINT "arcop_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."ring_fence_months" (
    "month" DATE NOT NULL,
    "capacity" SMALLINT NOT NULL,
    "school_t3_cap" SMALLINT NOT NULL,
    "internal_ref_cap" SMALLINT NOT NULL,
    "followup_cap" SMALLINT NOT NULL,
    "overflow_at_slots" SMALLINT NOT NULL,
    "overflow_open" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ring_fence_months_pkey" PRIMARY KEY ("month")
);

-- CreateTable
CREATE TABLE "clinical_core"."ring_fence_bookings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "month" DATE NOT NULL,
    "partition" "clinical_core"."RingFencePartition" NOT NULL,
    "patient_id" UUID NOT NULL,
    "appointment_id" UUID,
    "referral_summary_note_id" UUID,
    "booked_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ring_fence_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."sma_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "practitioner_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "duration_min" SMALLINT NOT NULL DEFAULT 60,
    "min_patients" SMALLINT NOT NULL DEFAULT 6,
    "max_patients" SMALLINT NOT NULL DEFAULT 8,
    "topic" TEXT,
    "closed_at" TIMESTAMPTZ(6),

    CONSTRAINT "sma_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_core"."sma_participants" (
    "sma_session_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "attended" BOOLEAN,
    "turn_started_at" TIMESTAMPTZ(6),
    "turn_ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "sma_participants_pkey" PRIMARY KEY ("sma_session_id","patient_id")
);

-- CreateTable
CREATE TABLE "clinical_core"."call_quality_telemetry" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "appointment_id" UUID NOT NULL,
    "sampled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bitrate_kbps" INTEGER,
    "packet_loss_pct" DECIMAL(5,2),
    "rtt_ms" INTEGER,
    "audio_only" BOOLEAN NOT NULL DEFAULT false,
    "preflight_ok" BOOLEAN,

    CONSTRAINT "call_quality_telemetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."schools" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "rbd" TEXT NOT NULL,
    "student_count" INTEGER NOT NULL,
    "segment" "education"."SchoolSegment" NOT NULL,
    "sep_funded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "schools_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."screening_aggregates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "year" SMALLINT NOT NULL,
    "cut" SMALLINT NOT NULL,
    "course_label" TEXT NOT NULL,
    "respondents" INTEGER NOT NULL,
    "complete_mental_health" INTEGER NOT NULL,
    "vulnerable" INTEGER NOT NULL,
    "symptomatic_but_content" INTEGER NOT NULL,
    "troubled" INTEGER NOT NULL,
    "internalizing_flags" INTEGER NOT NULL,

    CONSTRAINT "screening_aggregates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."protocol_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "protocol" "education"."SchoolProtocol" NOT NULL,
    "status" "education"."ProtocolCaseStatus" NOT NULL DEFAULT 'OPENED',
    "student_ref" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_24h_at" TIMESTAMPTZ(6) NOT NULL,
    "due_48h_at" TIMESTAMPTZ(6) NOT NULL,
    "due_10d_at" TIMESTAMPTZ(6) NOT NULL,
    "step_24h_done_at" TIMESTAMPTZ(6),
    "step_48h_done_at" TIMESTAMPTZ(6),
    "step_10d_done_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),

    CONSTRAINT "protocol_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."school_referrals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "referral_code" TEXT NOT NULL,
    "tier" SMALLINT NOT NULL DEFAULT 3,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "redeemed_at" TIMESTAMPTZ(6),

    CONSTRAINT "school_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."training_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "held_at" TIMESTAMPTZ(6) NOT NULL,
    "attendees" INTEGER NOT NULL,
    "acta_file_key" TEXT,

    CONSTRAINT "training_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "education"."sep_monthly_folders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "file_key" TEXT,
    "sha256" CHAR(64),
    "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sep_monthly_folders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."idok_campaigns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_ref" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "qr_token" TEXT NOT NULL,
    "opens_on" DATE NOT NULL,
    "closes_on" DATE NOT NULL,
    "includes_pastoral" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "idok_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."idok_units" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "campaign_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "merge_into_unit_id" UUID,

    CONSTRAINT "idok_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."idok_responses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "campaign_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "respondent_type" "org_anonymous"."IdokRespondentType" NOT NULL,
    "submitted_on" DATE NOT NULL DEFAULT CURRENT_DATE,

    CONSTRAINT "idok_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."idok_answers" (
    "response_id" UUID NOT NULL,
    "item_code" TEXT NOT NULL,
    "block" "org_anonymous"."IdokBlock" NOT NULL,
    "raw_value" SMALLINT NOT NULL,
    "scored_value" SMALLINT NOT NULL,

    CONSTRAINT "idok_answers_pkey" PRIMARY KEY ("response_id","item_code")
);

-- CreateTable
CREATE TABLE "org_anonymous"."idok_items" (
    "code" TEXT NOT NULL,
    "block" "org_anonymous"."IdokBlock" NOT NULL,
    "position" SMALLINT NOT NULL,
    "text" TEXT NOT NULL,
    "scale_min" SMALLINT NOT NULL,
    "scale_max" SMALLINT NOT NULL,
    "reversed" BOOLEAN NOT NULL DEFAULT false,
    "collaborators_only" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "idok_items_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "org_anonymous"."pae_bags" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_number" INTEGER NOT NULL,
    "client_ref" UUID NOT NULL,
    "credits_total" INTEGER NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_until" DATE NOT NULL,

    CONSTRAINT "pae_bags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."pae_access_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bag_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "audience" "org_anonymous"."IdokRespondentType" NOT NULL,
    "redeemed_on" DATE,

    CONSTRAINT "pae_access_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_anonymous"."pae_consumptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bag_id" UUID NOT NULL,
    "service_kind" TEXT NOT NULL,
    "executed_on" DATE NOT NULL,

    CONSTRAINT "pae_consumptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "idempotency_key" TEXT NOT NULL,
    "gateway" "billing"."PaymentGateway" NOT NULL,
    "status" "billing"."PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amount_clp" INTEGER NOT NULL,
    "payer_user_id" UUID,
    "care_plan_id" UUID,
    "b2b_org_id" UUID,
    "installment_no" SMALLINT,
    "gateway_tx_id" TEXT,
    "gateway_payload" JSONB,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."payment_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "payment_id" UUID NOT NULL,
    "attempt_no" SMALLINT NOT NULL,
    "scheduled_for" TIMESTAMPTZ(6) NOT NULL,
    "executed_at" TIMESTAMPTZ(6),
    "response_code" TEXT,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."webhook_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "source" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "signature_ok" BOOLEAN NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."caf_folio_ranges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "issuer" "billing"."DteIssuer" NOT NULL,
    "dte_type" SMALLINT NOT NULL,
    "folio_from" INTEGER NOT NULL,
    "folio_to" INTEGER NOT NULL,
    "next_folio" INTEGER NOT NULL,
    "caf_xml_enc" BYTEA NOT NULL,
    "authorized_at" TIMESTAMPTZ(6) NOT NULL,
    "exhausted_at" TIMESTAMPTZ(6),

    CONSTRAINT "caf_folio_ranges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."dte_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "idempotency_key" TEXT NOT NULL,
    "issuer" "billing"."DteIssuer" NOT NULL,
    "dte_type" SMALLINT NOT NULL,
    "folio" INTEGER,
    "status" "billing"."DteStatus" NOT NULL DEFAULT 'QUEUED',
    "net_clp" INTEGER NOT NULL,
    "exempt_clp" INTEGER NOT NULL DEFAULT 0,
    "iva_clp" INTEGER NOT NULL DEFAULT 0,
    "total_clp" INTEGER NOT NULL,
    "receiver_rut" TEXT,
    "description" TEXT NOT NULL,
    "is_blind" BOOLEAN NOT NULL DEFAULT false,
    "references_dte_id" UUID,
    "payment_id" UUID,
    "appointment_id" UUID,
    "sii_track_id" TEXT,
    "xml_key" TEXT,
    "issued_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dte_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."specialist_finance_profiles" (
    "practitioner_id" UUID NOT NULL,
    "merit_level" "billing"."MeritLevel" NOT NULL DEFAULT 'BASE',
    "tax_regime" "billing"."TaxRegime" NOT NULL DEFAULT 'BHE',
    "society_rut" TEXT,
    "scholarship_used_clp" INTEGER NOT NULL DEFAULT 0,
    "phantom_equity_units" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "specialist_finance_profiles_pkey" PRIMARY KEY ("practitioner_id")
);

-- CreateTable
CREATE TABLE "billing"."specialist_settlement_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "idempotency_key" TEXT NOT NULL,
    "practitioner_id" UUID NOT NULL,
    "appointment_id" UUID,
    "period" DATE NOT NULL,
    "net_collected_clp" INTEGER NOT NULL,
    "share_pct" DECIMAL(5,2) NOT NULL,
    "gross_fee_clp" INTEGER NOT NULL,
    "retention_pct" DECIMAL(5,2) NOT NULL,
    "retention_clp" INTEGER NOT NULL,
    "net_payable_clp" INTEGER NOT NULL,
    "is_no_show" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "specialist_settlement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."f29_drafts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "issuer" "billing"."DteIssuer" NOT NULL,
    "period" DATE NOT NULL,
    "sales_affect_clp" BIGINT NOT NULL,
    "sales_exempt_clp" BIGINT NOT NULL,
    "debit_iva_clp" BIGINT NOT NULL,
    "credit_iva_total_clp" BIGINT NOT NULL,
    "proportional_factor" DECIMAL(7,6) NOT NULL,
    "credit_iva_usable_clp" BIGINT NOT NULL,
    "retentions_clp" BIGINT NOT NULL,
    "ppm_clp" BIGINT NOT NULL,
    "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "f29_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_core"."audit_logs" (
    "seq" BIGINT NOT NULL DEFAULT audit_core.next_chain_seq(),
    "event_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "module" "audit_core"."AuditModule" NOT NULL,
    "actor_id" UUID,
    "actor_role" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "before_hash" CHAR(64),
    "after_hash" CHAR(64),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "ip_hash" CHAR(64),
    "prev_row_hash" CHAR(64) NOT NULL,
    "current_row_hash" CHAR(64) NOT NULL,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "platform"."users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_rut_hash_key" ON "platform"."users"("rut_hash");

-- CreateIndex
CREATE UNIQUE INDEX "users_clave_unica_sub_key" ON "platform"."users"("clave_unica_sub");

-- CreateIndex
CREATE UNIQUE INDEX "user_roles_user_id_role_organization_id_key" ON "platform"."user_roles"("user_id", "role", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_factors_credential_id_key" ON "platform"."mfa_factors"("credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "platform"."refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "platform"."refresh_tokens"("family_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_rut_key" ON "platform"."organizations"("rut");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_access_slug_key" ON "platform"."organizations"("access_slug");

-- CreateIndex
CREATE INDEX "otp_challenges_subject_ref_purpose_idx" ON "platform"."otp_challenges"("subject_ref", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "patients_user_id_key" ON "clinical_core"."patients"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "patients_rut_hash_key" ON "clinical_core"."patients"("rut_hash");

-- CreateIndex
CREATE UNIQUE INDEX "legal_representatives_patient_id_rut_hash_key" ON "clinical_core"."legal_representatives"("patient_id", "rut_hash");

-- CreateIndex
CREATE UNIQUE INDEX "practitioners_user_id_key" ON "clinical_core"."practitioners"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "practitioners_rnpi_number_key" ON "clinical_core"."practitioners"("rnpi_number");

-- CreateIndex
CREATE UNIQUE INDEX "care_team_members_patient_id_practitioner_id_key" ON "clinical_core"."care_team_members"("patient_id", "practitioner_id");

-- CreateIndex
CREATE UNIQUE INDEX "triage_sessions_anonymous_token_key" ON "clinical_core"."triage_sessions"("anonymous_token");

-- CreateIndex
CREATE INDEX "triage_sessions_outcome_completed_at_idx" ON "clinical_core"."triage_sessions"("outcome", "completed_at");

-- CreateIndex
CREATE INDEX "safety_incidents_status_created_at_idx" ON "clinical_core"."safety_incidents"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "consent_templates_version_key" ON "clinical_core"."consent_templates"("version");

-- CreateIndex
CREATE INDEX "consents_patient_id_status_idx" ON "clinical_core"."consents"("patient_id", "status");

-- CreateIndex
CREATE INDEX "care_plans_patient_id_status_idx" ON "clinical_core"."care_plans"("patient_id", "status");

-- CreateIndex
CREATE INDEX "availability_blocks_practitioner_id_starts_at_idx" ON "clinical_core"."availability_blocks"("practitioner_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_practitioner_id_starts_at_idx" ON "clinical_core"."appointments"("practitioner_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_patient_id_starts_at_idx" ON "clinical_core"."appointments"("patient_id", "starts_at");

-- CreateIndex
CREATE INDEX "clinical_notes_patient_id_created_at_idx" ON "clinical_core"."clinical_notes"("patient_id", "created_at");

-- CreateIndex
CREATE INDEX "clinical_addenda_note_id_signed_at_idx" ON "clinical_core"."clinical_addenda"("note_id", "signed_at");

-- CreateIndex
CREATE INDEX "diagnoses_patient_id_idx" ON "clinical_core"."diagnoses"("patient_id");

-- CreateIndex
CREATE UNIQUE INDEX "rom_assessments_patient_id_care_plan_id_instrument_session__key" ON "clinical_core"."rom_assessments"("patient_id", "care_plan_id", "instrument", "session_number");

-- CreateIndex
CREATE INDEX "early_warning_alerts_status_created_at_idx" ON "clinical_core"."early_warning_alerts"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prescriptions_verification_code_key" ON "clinical_core"."prescriptions"("verification_code");

-- CreateIndex
CREATE UNIQUE INDEX "certificates_verification_code_key" ON "clinical_core"."certificates"("verification_code");

-- CreateIndex
CREATE UNIQUE INDEX "habit_logs_patient_id_log_date_key" ON "clinical_core"."habit_logs"("patient_id", "log_date");

-- CreateIndex
CREATE UNIQUE INDEX "ring_fence_bookings_appointment_id_key" ON "clinical_core"."ring_fence_bookings"("appointment_id");

-- CreateIndex
CREATE INDEX "ring_fence_bookings_month_partition_idx" ON "clinical_core"."ring_fence_bookings"("month", "partition");

-- CreateIndex
CREATE INDEX "call_quality_telemetry_appointment_id_idx" ON "clinical_core"."call_quality_telemetry"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "schools_organization_id_key" ON "education"."schools"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "schools_rbd_key" ON "education"."schools"("rbd");

-- CreateIndex
CREATE UNIQUE INDEX "screening_aggregates_school_id_year_cut_course_label_key" ON "education"."screening_aggregates"("school_id", "year", "cut", "course_label");

-- CreateIndex
CREATE INDEX "protocol_cases_school_id_status_idx" ON "education"."protocol_cases"("school_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "school_referrals_referral_code_key" ON "education"."school_referrals"("referral_code");

-- CreateIndex
CREATE UNIQUE INDEX "sep_monthly_folders_school_id_month_key" ON "education"."sep_monthly_folders"("school_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "idok_campaigns_qr_token_key" ON "org_anonymous"."idok_campaigns"("qr_token");

-- CreateIndex
CREATE UNIQUE INDEX "idok_units_campaign_id_label_key" ON "org_anonymous"."idok_units"("campaign_id", "label");

-- CreateIndex
CREATE INDEX "idok_responses_campaign_id_unit_id_idx" ON "org_anonymous"."idok_responses"("campaign_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "pae_bags_public_number_key" ON "org_anonymous"."pae_bags"("public_number");

-- CreateIndex
CREATE UNIQUE INDEX "pae_access_codes_code_hash_key" ON "org_anonymous"."pae_access_codes"("code_hash");

-- CreateIndex
CREATE INDEX "pae_consumptions_bag_id_executed_on_idx" ON "org_anonymous"."pae_consumptions"("bag_id", "executed_on");

-- CreateIndex
CREATE UNIQUE INDEX "payments_idempotency_key_key" ON "billing"."payments"("idempotency_key");

-- CreateIndex
CREATE INDEX "payments_care_plan_id_idx" ON "billing"."payments"("care_plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_gateway_gateway_tx_id_key" ON "billing"."payments"("gateway", "gateway_tx_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_payment_id_attempt_no_key" ON "billing"."payment_attempts"("payment_id", "attempt_no");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_source_event_id_key" ON "billing"."webhook_events"("source", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "caf_folio_ranges_issuer_dte_type_folio_from_key" ON "billing"."caf_folio_ranges"("issuer", "dte_type", "folio_from");

-- CreateIndex
CREATE UNIQUE INDEX "dte_documents_idempotency_key_key" ON "billing"."dte_documents"("idempotency_key");

-- CreateIndex
CREATE INDEX "dte_documents_status_idx" ON "billing"."dte_documents"("status");

-- CreateIndex
CREATE UNIQUE INDEX "dte_documents_issuer_dte_type_folio_key" ON "billing"."dte_documents"("issuer", "dte_type", "folio");

-- CreateIndex
CREATE UNIQUE INDEX "specialist_settlement_lines_idempotency_key_key" ON "billing"."specialist_settlement_lines"("idempotency_key");

-- CreateIndex
CREATE INDEX "specialist_settlement_lines_practitioner_id_period_idx" ON "billing"."specialist_settlement_lines"("practitioner_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "f29_drafts_issuer_period_key" ON "billing"."f29_drafts"("issuer", "period");

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_event_id_key" ON "audit_core"."audit_logs"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_current_row_hash_key" ON "audit_core"."audit_logs"("current_row_hash");

-- CreateIndex
CREATE INDEX "audit_logs_module_occurred_at_idx" ON "audit_core"."audit_logs"("module", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_core"."audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_occurred_at_idx" ON "audit_core"."audit_logs"("actor_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "platform"."user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform"."user_roles" ADD CONSTRAINT "user_roles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "platform"."organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform"."mfa_factors" ADD CONSTRAINT "mfa_factors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."patients" ADD CONSTRAINT "patients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."legal_representatives" ADD CONSTRAINT "legal_representatives_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."practitioners" ADD CONSTRAINT "practitioners_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "platform"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."care_team_members" ADD CONSTRAINT "care_team_members_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."care_team_members" ADD CONSTRAINT "care_team_members_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."triage_sessions" ADD CONSTRAINT "triage_sessions_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."safety_incidents" ADD CONSTRAINT "safety_incidents_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."safety_incidents" ADD CONSTRAINT "safety_incidents_triage_session_id_fkey" FOREIGN KEY ("triage_session_id") REFERENCES "clinical_core"."triage_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."consents" ADD CONSTRAINT "consents_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."consents" ADD CONSTRAINT "consents_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "clinical_core"."consent_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."care_plans" ADD CONSTRAINT "care_plans_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."availability_blocks" ADD CONSTRAINT "availability_blocks_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."appointments" ADD CONSTRAINT "appointments_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."appointments" ADD CONSTRAINT "appointments_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."appointments" ADD CONSTRAINT "appointments_care_plan_id_fkey" FOREIGN KEY ("care_plan_id") REFERENCES "clinical_core"."care_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."appointments" ADD CONSTRAINT "appointments_sma_session_id_fkey" FOREIGN KEY ("sma_session_id") REFERENCES "clinical_core"."sma_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."clinical_notes" ADD CONSTRAINT "clinical_notes_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."clinical_notes" ADD CONSTRAINT "clinical_notes_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "clinical_core"."appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."clinical_notes" ADD CONSTRAINT "clinical_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."clinical_addenda" ADD CONSTRAINT "clinical_addenda_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "clinical_core"."clinical_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."clinical_addenda" ADD CONSTRAINT "clinical_addenda_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."diagnoses" ADD CONSTRAINT "diagnoses_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."rom_assessments" ADD CONSTRAINT "rom_assessments_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."early_warning_alerts" ADD CONSTRAINT "early_warning_alerts_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."prescriptions" ADD CONSTRAINT "prescriptions_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."prescriptions" ADD CONSTRAINT "prescriptions_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."certificates" ADD CONSTRAINT "certificates_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."certificates" ADD CONSTRAINT "certificates_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."psychometric_tests" ADD CONSTRAINT "psychometric_tests_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."habit_logs" ADD CONSTRAINT "habit_logs_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."arcop_requests" ADD CONSTRAINT "arcop_requests_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."ring_fence_bookings" ADD CONSTRAINT "ring_fence_bookings_month_fkey" FOREIGN KEY ("month") REFERENCES "clinical_core"."ring_fence_months"("month") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."ring_fence_bookings" ADD CONSTRAINT "ring_fence_bookings_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."sma_sessions" ADD CONSTRAINT "sma_sessions_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "clinical_core"."practitioners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."sma_participants" ADD CONSTRAINT "sma_participants_sma_session_id_fkey" FOREIGN KEY ("sma_session_id") REFERENCES "clinical_core"."sma_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."sma_participants" ADD CONSTRAINT "sma_participants_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "clinical_core"."patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_core"."call_quality_telemetry" ADD CONSTRAINT "call_quality_telemetry_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "clinical_core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."schools" ADD CONSTRAINT "schools_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "platform"."organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."screening_aggregates" ADD CONSTRAINT "screening_aggregates_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "education"."schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."protocol_cases" ADD CONSTRAINT "protocol_cases_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "education"."schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."school_referrals" ADD CONSTRAINT "school_referrals_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "education"."schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."training_records" ADD CONSTRAINT "training_records_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "education"."schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education"."sep_monthly_folders" ADD CONSTRAINT "sep_monthly_folders_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "education"."schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."idok_units" ADD CONSTRAINT "idok_units_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "org_anonymous"."idok_campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."idok_responses" ADD CONSTRAINT "idok_responses_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "org_anonymous"."idok_campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."idok_responses" ADD CONSTRAINT "idok_responses_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "org_anonymous"."idok_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."idok_answers" ADD CONSTRAINT "idok_answers_response_id_fkey" FOREIGN KEY ("response_id") REFERENCES "org_anonymous"."idok_responses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."pae_access_codes" ADD CONSTRAINT "pae_access_codes_bag_id_fkey" FOREIGN KEY ("bag_id") REFERENCES "org_anonymous"."pae_bags"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_anonymous"."pae_consumptions" ADD CONSTRAINT "pae_consumptions_bag_id_fkey" FOREIGN KEY ("bag_id") REFERENCES "org_anonymous"."pae_bags"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."payment_attempts" ADD CONSTRAINT "payment_attempts_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "billing"."payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."dte_documents" ADD CONSTRAINT "dte_documents_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "billing"."payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."specialist_settlement_lines" ADD CONSTRAINT "specialist_settlement_lines_practitioner_id_fkey" FOREIGN KEY ("practitioner_id") REFERENCES "billing"."specialist_finance_profiles"("practitioner_id") ON DELETE RESTRICT ON UPDATE CASCADE;

