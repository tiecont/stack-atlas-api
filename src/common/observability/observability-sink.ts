export interface HttpRequestTelemetry {
  requestId: string;
  correlationId: string;
  traceparent?: string;
  method: string;
  path: string;
  route: string;
  statusCode: number;
  durationMs: number;
  accountId?: string;
  authFailureAlreadyRecorded?: boolean;
}

export interface ObservabilitySink {
  recordHttpCompletion(telemetry: HttpRequestTelemetry): void;
}

let activeSink: ObservabilitySink | null = null;

export function registerObservabilitySink(sink: ObservabilitySink): void {
  activeSink = sink;
}

export function unregisterObservabilitySink(sink: ObservabilitySink): void {
  if (activeSink === sink) {
    activeSink = null;
  }
}

export function getObservabilitySink(): ObservabilitySink | null {
  return activeSink;
}
