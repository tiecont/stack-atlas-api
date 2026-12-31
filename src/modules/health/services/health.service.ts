import {
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import {
  ExecutionKafkaService,
  type KafkaConnectionStatus,
} from '../../execution/submissions/services/execution-kafka.service';

/** Implements liveness and PostgreSQL-backed readiness probes with optional Kafka visibility. */
@Injectable()
export class HealthService {
  constructor(
    private readonly database: DatabaseService,
    @Optional()
    @Inject(ExecutionKafkaService)
    private readonly kafka?: ExecutionKafkaService,
  ) {}

  getLiveness(): { status: 'ok'; kafka?: KafkaConnectionStatus } {
    const kafkaStatus = this.kafka?.getHealthStatus();
    if (kafkaStatus && kafkaStatus !== 'disabled') {
      return { status: 'ok', kafka: kafkaStatus };
    }
    return { status: 'ok' };
  }

  /** Checks the live database connection without returning connection details. */
  async getReadiness(): Promise<{
    status: 'ok';
    dependencies: { postgres: 'ok'; kafka?: KafkaConnectionStatus };
  }> {
    try {
      await this.database.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException('Database is not ready.');
    }

    const kafkaStatus = this.kafka?.getHealthStatus();
    if (kafkaStatus && kafkaStatus !== 'disabled') {
      return {
        status: 'ok',
        dependencies: { postgres: 'ok', kafka: kafkaStatus },
      };
    }

    return { status: 'ok', dependencies: { postgres: 'ok' } };
  }
}
