import type { PoolClient } from 'pg';

export interface MigrationInterface {
  readonly transactional?: boolean;
  up(queryRunner: PoolClient): Promise<void>;
  down(queryRunner: PoolClient): Promise<void>;
}
