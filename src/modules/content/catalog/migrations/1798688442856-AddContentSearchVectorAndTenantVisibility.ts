import type { PoolClient } from 'pg';
import type { MigrationInterface } from '../../../../database/migrations/migration.interface';

export class AddContentSearchVectorAndTenantVisibility1798688442856 implements MigrationInterface {
  async up(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION stack_atlas.extract_content_document_text(doc jsonb)
      RETURNS text
      LANGUAGE sql
      IMMUTABLE
      STRICT
      AS $function$
        SELECT concat_ws(
          ' ',
          coalesce(doc->>'title', ''),
          coalesce(doc->>'description', ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.text') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.code') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.language') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.title') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.description') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.caption') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.**.alt') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.headers[*]') AS e WHERE jsonb_typeof(e) = 'string'), ''),
          coalesce((SELECT string_agg(e #>> '{}', ' ') FROM jsonb_path_query(doc, '$.blocks[*].props.rows[*][*]') AS e WHERE jsonb_typeof(e) = 'string'), '')
        );
      $function$;

      ALTER TABLE stack_atlas.content_revisions
        ADD COLUMN IF NOT EXISTS search_vector tsvector
        GENERATED ALWAYS AS (
          setweight(to_tsvector('simple', coalesce(document->>'title', '')), 'A') ||
          setweight(to_tsvector('simple', coalesce(document->>'description', '')), 'B') ||
          setweight(to_tsvector('simple', stack_atlas.extract_content_document_text(document)), 'C')
        ) STORED;

      CREATE INDEX IF NOT EXISTS content_revisions_search_vector_gin_idx
        ON stack_atlas.content_revisions USING GIN (search_vector);

      ALTER TABLE stack_atlas.content_items
        ADD COLUMN IF NOT EXISTS org_id uuid,
        ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'GLOBAL';

      ALTER TABLE stack_atlas.content_items
        DROP CONSTRAINT IF EXISTS content_items_visibility_check;
      ALTER TABLE stack_atlas.content_items
        ADD CONSTRAINT content_items_visibility_check
        CHECK (visibility IN ('GLOBAL', 'ORG', 'WORKSPACE'));

      CREATE INDEX IF NOT EXISTS content_items_org_visibility_idx
        ON stack_atlas.content_items (org_id, visibility)
        WHERE org_id IS NOT NULL;

      ALTER TABLE stack_atlas.content_catalog_snapshots
        DROP CONSTRAINT IF EXISTS content_catalog_snapshots_source_repository_check;
      ALTER TABLE stack_atlas.content_catalog_snapshots
        ADD CONSTRAINT content_catalog_snapshots_source_repository_check
        CHECK (char_length(source_repository) BETWEEN 1 AND 255);
    `);
  }

  async down(queryRunner: PoolClient): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE stack_atlas.content_catalog_snapshots
        DROP CONSTRAINT IF EXISTS content_catalog_snapshots_source_repository_check;
      ALTER TABLE stack_atlas.content_catalog_snapshots
        ADD CONSTRAINT content_catalog_snapshots_source_repository_check
        CHECK (source_repository = 'tiecont/stack-atlas');

      DROP INDEX IF EXISTS stack_atlas.content_items_org_visibility_idx;
      ALTER TABLE stack_atlas.content_items
        DROP CONSTRAINT IF EXISTS content_items_visibility_check;
      ALTER TABLE stack_atlas.content_items
        DROP COLUMN IF EXISTS visibility,
        DROP COLUMN IF EXISTS org_id;

      DROP INDEX IF EXISTS stack_atlas.content_revisions_search_vector_gin_idx;
      ALTER TABLE stack_atlas.content_revisions
        DROP COLUMN IF EXISTS search_vector;
      DROP FUNCTION IF EXISTS stack_atlas.extract_content_document_text(jsonb);
    `);
  }
}
