-- An allocator office's investment policy and authority (AG-15, AG-16): the
-- typed content of a RISK_POLICY mandate version (`policy_versions` and its
-- `policy_allocation_ranges`), the rules of an APPROVAL_MATRIX mandate
-- version (`approval_matrix_rules`), and absences with their delegation
-- (`absences`).
--
-- Additive only: one enum and four new tables. `Mandate.klass` already
-- carries RISK_POLICY and APPROVAL_MATRIX, so no enum value is added, and no
-- existing table is altered. The policy is typed columns rather than the
-- untyped `mandate_versions.charterBody` JSON: every field has a type, a
-- range check, and a currency beside its amount.
--
-- Versions, never updates: a policy version, a range, a rule and an absence
-- are refused any UPDATE (`office_policy_version_immutable`). Content is
-- written, or removed, only while its mandate version is DRAFTED (the
-- mandate's authored content is frozen once PROPOSED); a change after that is
-- a new mandate version. The cascade from a removed mandate version or office
-- is allowed (the parent row is gone by then). An absence is fixed once
-- written: a change is a new absence.
--
-- A policy version names a RISK_POLICY mandate, a rule an APPROVAL_MATRIX
-- one, each ORGANIZATION-scoped to an ALLOCATOR_OFFICE that is the row's
-- `officeId`; an absence names an allocator office
-- (`office_policy_mandate_mismatch`).

-- CreateEnum
CREATE TYPE "ApprovalDeadlineAction" AS ENUM ('LAPSE', 'ESCALATE');

-- CreateTable
CREATE TABLE "policy_versions" (
    "id" UUID NOT NULL,
    "mandateVersionId" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "objectives" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "maxDrawdownPct" DECIMAL(30,10),
    "volTargetPct" DECIMAL(30,10),
    "liquidityFloorPct" DECIMAL(30,10),
    "liquidityHorizons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "exclusions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "principalThreshold" DECIMAL(30,10),
    "currency" VARCHAR(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "policy_allocation_ranges" (
    "id" UUID NOT NULL,
    "policyVersionId" UUID NOT NULL,
    "assetClass" VARCHAR(64) NOT NULL,
    "minPct" DECIMAL(30,10) NOT NULL,
    "targetPct" DECIMAL(30,10) NOT NULL,
    "maxPct" DECIMAL(30,10) NOT NULL,

    CONSTRAINT "policy_allocation_ranges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_matrix_rules" (
    "id" UUID NOT NULL,
    "mandateVersionId" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "minAmount" DECIMAL(30,10),
    "maxAmount" DECIMAL(30,10),
    "currency" VARCHAR(3),
    "approverRole" VARCHAR(64),
    "approverUserId" UUID,
    "backupUserId" UUID,
    "onDeadline" "ApprovalDeadlineAction" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_matrix_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "absences" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "delegateUserId" UUID NOT NULL,
    "from" TIMESTAMP(3) NOT NULL,
    "to" TIMESTAMP(3) NOT NULL,
    "limit" DECIMAL(30,10),
    "currency" VARCHAR(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "absences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "policy_versions_mandateVersionId_key" ON "policy_versions"("mandateVersionId");

-- CreateIndex
CREATE INDEX "policy_versions_officeId_idx" ON "policy_versions"("officeId");

-- CreateIndex
CREATE UNIQUE INDEX "policy_allocation_ranges_policyVersionId_assetClass_key" ON "policy_allocation_ranges"("policyVersionId", "assetClass");

-- CreateIndex
CREATE INDEX "approval_matrix_rules_mandateVersionId_idx" ON "approval_matrix_rules"("mandateVersionId");

-- CreateIndex
CREATE INDEX "approval_matrix_rules_officeId_idx" ON "approval_matrix_rules"("officeId");

-- CreateIndex
CREATE INDEX "absences_officeId_from_idx" ON "absences"("officeId", "from");

-- CreateIndex
CREATE INDEX "absences_userId_idx" ON "absences"("userId");

-- AddForeignKey
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_mandateVersionId_fkey" FOREIGN KEY ("mandateVersionId") REFERENCES "mandate_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_officeId_fkey" FOREIGN KEY ("officeId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_allocation_ranges" ADD CONSTRAINT "policy_allocation_ranges_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "policy_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_matrix_rules" ADD CONSTRAINT "approval_matrix_rules_mandateVersionId_fkey" FOREIGN KEY ("mandateVersionId") REFERENCES "mandate_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_matrix_rules" ADD CONSTRAINT "approval_matrix_rules_officeId_fkey" FOREIGN KEY ("officeId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "absences" ADD CONSTRAINT "absences_officeId_fkey" FOREIGN KEY ("officeId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Percentages are 0..100, money is positive and names its currency.
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_values_check" CHECK (
  ("maxDrawdownPct" IS NULL OR "maxDrawdownPct" BETWEEN 0 AND 100)
  AND ("volTargetPct" IS NULL OR "volTargetPct" BETWEEN 0 AND 100)
  AND ("liquidityFloorPct" IS NULL OR "liquidityFloorPct" BETWEEN 0 AND 100)
  AND ("principalThreshold" IS NULL OR "principalThreshold" > 0)
  AND ("principalThreshold" IS NULL) = ("currency" IS NULL)
  AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'));

ALTER TABLE "policy_allocation_ranges" ADD CONSTRAINT "policy_allocation_ranges_order_check" CHECK (
  0 <= "minPct" AND "minPct" <= "targetPct" AND "targetPct" <= "maxPct" AND "maxPct" <= 100);

-- A band is ordered and names its currency; someone approves; the backup is
-- someone else.
ALTER TABLE "approval_matrix_rules" ADD CONSTRAINT "approval_matrix_rules_values_check" CHECK (
  ("minAmount" IS NULL OR "minAmount" >= 0)
  AND ("minAmount" IS NULL OR "maxAmount" IS NULL OR "minAmount" <= "maxAmount")
  AND (("minAmount" IS NULL AND "maxAmount" IS NULL) = ("currency" IS NULL))
  AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$')
  AND ("approverRole" IS NOT NULL OR "approverUserId" IS NOT NULL)
  AND ("backupUserId" IS NULL OR "backupUserId" IS DISTINCT FROM "approverUserId"));

-- An absence ends after it starts, is delegated to someone else, and a limit
-- names its currency.
ALTER TABLE "absences" ADD CONSTRAINT "absences_values_check" CHECK (
  "to" > "from"
  AND "delegateUserId" <> "userId"
  AND ("limit" IS NULL OR "limit" > 0)
  AND ("limit" IS NULL) = ("currency" IS NULL)
  AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'));

-- Nothing updates in place.
CREATE FUNCTION "office_policy_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'office_policy_version_immutable' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "policy_versions_immutable" BEFORE UPDATE ON "policy_versions"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_immutable"();
CREATE TRIGGER "policy_allocation_ranges_immutable" BEFORE UPDATE ON "policy_allocation_ranges"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_immutable"();
CREATE TRIGGER "approval_matrix_rules_immutable" BEFORE UPDATE ON "approval_matrix_rules"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_immutable"();
CREATE TRIGGER "absences_immutable" BEFORE UPDATE ON "absences"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_immutable"();

-- Whether a mandate version is still being drafted, and the mandate it
-- versions is of `klass`, ORGANIZATION-scoped, in the allocator office
-- `office`. NULL when the version is gone (a cascade in progress).
CREATE FUNCTION "office_policy_version_open"(version_id UUID, klass "MandateClass", office UUID) RETURNS BOOLEAN
  LANGUAGE plpgsql AS $$
DECLARE
  version_status "MandateStatus";
  mandate_klass "MandateClass";
  mandate_scope "MandateScopeKind";
  mandate_org UUID;
  office_kind "OrganizationKind";
BEGIN
  SELECT v."status", m."klass", m."scopeKind", m."organizationId", o."kind"
    INTO version_status, mandate_klass, mandate_scope, mandate_org, office_kind
    FROM "mandate_versions" v
    JOIN "mandates" m ON m."id" = v."mandateId"
    JOIN "organizations" o ON o."id" = m."organizationId"
   WHERE v."id" = version_id
     FOR SHARE OF v;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF mandate_klass <> klass OR mandate_scope <> 'ORGANIZATION' OR mandate_org <> office
     OR office_kind <> 'ALLOCATOR_OFFICE' THEN
    RAISE EXCEPTION 'office_policy_mandate_mismatch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN version_status = 'DRAFTED';
END;
$$;

-- A policy version, or a rule, is written or removed only while its mandate
-- version is drafted.
CREATE FUNCTION "office_policy_content_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_version UUID;
  row_office UUID;
  open BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_version := OLD."mandateVersionId"; row_office := OLD."officeId";
  ELSE
    row_version := NEW."mandateVersionId"; row_office := NEW."officeId";
  END IF;
  open := "office_policy_version_open"(row_version, TG_ARGV[0]::"MandateClass", row_office);
  IF open IS NULL AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF open IS NOT TRUE THEN
    RAISE EXCEPTION 'office_policy_version_immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "policy_versions_content_guard" BEFORE INSERT OR DELETE ON "policy_versions"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_content_guard"('RISK_POLICY');
CREATE TRIGGER "approval_matrix_rules_content_guard" BEFORE INSERT OR DELETE ON "approval_matrix_rules"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_content_guard"('APPROVAL_MATRIX');

-- A range is written or removed only while its policy version's mandate
-- version is drafted; the cascade from a removed policy version is allowed.
CREATE FUNCTION "policy_allocation_ranges_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_policy UUID;
  policy_version UUID;
  policy_office UUID;
  open BOOLEAN;
BEGIN
  row_policy := CASE WHEN TG_OP = 'DELETE' THEN OLD."policyVersionId" ELSE NEW."policyVersionId" END;
  SELECT "mandateVersionId", "officeId" INTO policy_version, policy_office
    FROM "policy_versions" WHERE "id" = row_policy;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'office_policy_mandate_mismatch' USING ERRCODE = 'check_violation';
  END IF;
  open := "office_policy_version_open"(policy_version, 'RISK_POLICY', policy_office);
  IF open IS NULL AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF open IS NOT TRUE THEN
    RAISE EXCEPTION 'office_policy_version_immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "policy_allocation_ranges_content_guard" BEFORE INSERT OR DELETE ON "policy_allocation_ranges"
  FOR EACH ROW EXECUTE FUNCTION "policy_allocation_ranges_guard"();

-- An absence is recorded in an allocator office.
CREATE FUNCTION "absences_office_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "organizations" WHERE "id" = NEW."officeId" AND "kind" = 'ALLOCATOR_OFFICE') THEN
    RAISE EXCEPTION 'office_policy_mandate_mismatch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "absences_office_guard" BEFORE INSERT ON "absences"
  FOR EACH ROW EXECUTE FUNCTION "absences_office_guard"();

-- A mandate version that carries an office policy or rules never returns to
-- DRAFTED once it has left it, so its content cannot be reopened.
CREATE FUNCTION "office_policy_version_not_redrafted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" <> 'DRAFTED' AND NEW."status" = 'DRAFTED' AND (
       EXISTS (SELECT 1 FROM "policy_versions" WHERE "mandateVersionId" = OLD."id")
       OR EXISTS (SELECT 1 FROM "approval_matrix_rules" WHERE "mandateVersionId" = OLD."id")) THEN
    RAISE EXCEPTION 'office_policy_version_immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "mandate_versions_office_policy_not_redrafted" BEFORE UPDATE OF "status" ON "mandate_versions"
  FOR EACH ROW EXECUTE FUNCTION "office_policy_version_not_redrafted"();
