import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../database/migrations/migration.interface';

export class AddVerifiableSkillCertificates1798691933231 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS stack_atlas.issuer_signing_keys (
        key_id text PRIMARY KEY,
        algorithm text NOT NULL CHECK (algorithm = 'Ed25519'),
        public_jwk_json jsonb NOT NULL,
        private_key_encrypted text NOT NULL,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS stack_atlas.skill_certificates (
        id uuid PRIMARY KEY,
        org_id uuid REFERENCES stack_atlas.organizations(id) ON DELETE SET NULL,
        account_id uuid NOT NULL REFERENCES stack_atlas.users(id) ON DELETE RESTRICT,
        credential_type text NOT NULL CHECK (
          credential_type IN ('PATH_MASTERY', 'DOMAIN_COMPETENCY', 'EXERCISE_TRACK')
        ),
        subject_slug text NOT NULL,
        subject_title text NOT NULL,
        recipient_label text NOT NULL,
        evidence_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        credential_jsonld jsonb NOT NULL,
        proof_signature text NOT NULL,
        key_id text NOT NULL REFERENCES stack_atlas.issuer_signing_keys(key_id) ON DELETE RESTRICT,
        issued_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz,
        revoked_at timestamptz,
        revocation_reason text,
        UNIQUE (account_id, credential_type, subject_slug)
      );

      CREATE INDEX IF NOT EXISTS skill_certificates_account_issued_idx
        ON stack_atlas.skill_certificates (account_id, issued_at DESC);
      CREATE INDEX IF NOT EXISTS skill_certificates_org_issued_idx
        ON stack_atlas.skill_certificates (org_id, issued_at DESC)
        WHERE org_id IS NOT NULL;

      ALTER TABLE stack_atlas.skill_certificates ENABLE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.skill_certificates FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS skill_certificates_tenant_isolation ON stack_atlas.skill_certificates;
      CREATE POLICY skill_certificates_tenant_isolation ON stack_atlas.skill_certificates
        USING (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.rls_bypass', true) = 'on'
          OR org_id = nullif(current_setting('app.current_org_id', true), '')::uuid
        );
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      DROP POLICY IF EXISTS skill_certificates_tenant_isolation ON stack_atlas.skill_certificates;
      ALTER TABLE stack_atlas.skill_certificates NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE stack_atlas.skill_certificates DISABLE ROW LEVEL SECURITY;
      DROP TABLE IF EXISTS stack_atlas.skill_certificates;
      DROP TABLE IF EXISTS stack_atlas.issuer_signing_keys;
    `);
  }
}
