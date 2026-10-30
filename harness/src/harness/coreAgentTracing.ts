/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import { context, Span, SpanStatusCode, trace, type Histogram, type Tracer } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { CORE_AGENT_AGENTO11Y_AGENT_NAME, CORE_AGENT_AGENTO11Y_AGENT_VERSION } from './coreAgentAgento11y.js';

let tracerProvider: TracerProvider | undefined;
let meterProvider: MeterProvider | undefined;
let tracer: Tracer | undefined;
let phaseDuration: Histogram | undefined;
const conversationSpans = new Map<string, Span>();

export function initializeCoreAgentTracing(
	endpoint: string | undefined,
	headers: Record<string, string>,
	logWarning: (message: string, error?: unknown) => void,
): void {
	if (!endpoint || tracerProvider) {
		return;
	}
	try {
		const traceExporter = new OTLPTraceExporter({ url: signalUrl(endpoint, 'traces'), headers });
		const metricExporter = new OTLPMetricExporter({ url: signalUrl(endpoint, 'metrics'), headers });
		const meterReader = new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 10_000 });
		const resource = resourceFromAttributes({
				'service.name': CORE_AGENT_AGENTO11Y_AGENT_NAME,
				'service.version': CORE_AGENT_AGENTO11Y_AGENT_VERSION,
			});
		const nextTracerProvider = new TracerProvider({ resource, spanProcessors: [new BatchSpanProcessor({ exporter: traceExporter })] });
		const nextMeterProvider = new MeterProvider({ resource, readers: [meterReader] });
		tracerProvider = nextTracerProvider;
		meterProvider = nextMeterProvider;
		tracer = nextTracerProvider.getTracer(CORE_AGENT_AGENTO11Y_AGENT_NAME, CORE_AGENT_AGENTO11Y_AGENT_VERSION);
		phaseDuration = nextMeterProvider.getMeter(CORE_AGENT_AGENTO11Y_AGENT_NAME, CORE_AGENT_AGENTO11Y_AGENT_VERSION)
			.createHistogram('core_agent.phase.duration', { description: 'Duration of Core Agent harness phases', unit: 'ms' });
	} catch (error) {
		logWarning('[CoreAgent][otel] Failed to initialize OpenTelemetry SDK', error);
	}
}

export async function withCoreAgentSpan<T>(
	name: string,
	attributes: Record<string, string | number | boolean>,
	operation: () => Promise<T>,
	parent?: Span,
): Promise<T> {
	if (!tracer) {
		return operation();
	}
	const startedAt = performance.now();
	const parentContext = parent ? trace.setSpan(context.active(), parent) : context.active();
	const span = tracer.startSpan(name, { attributes }, parentContext);
	try {
		return await operation();
	} catch (error) {
		span.recordException(error instanceof Error ? error : String(error));
		span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
		throw error;
	} finally {
		phaseDuration?.record(performance.now() - startedAt, attributes);
		span.end();
	}
}

export function startCoreAgentSpan(name: string, attributes: Record<string, string | number | boolean>, parent?: Span): Span {
	const parentContext = parent ? trace.setSpan(context.active(), parent) : context.active();
	return tracer?.startSpan(name, { attributes }, parentContext) ?? trace.getTracer(CORE_AGENT_AGENTO11Y_AGENT_NAME, CORE_AGENT_AGENTO11Y_AGENT_VERSION).startSpan(name, { attributes }, parentContext);
}

export function getCoreAgentConversationSpan(conversationId: string): Span {
	let span = conversationSpans.get(conversationId);
	if (!span) {
		span = startCoreAgentSpan('core_agent.conversation', { 'core_agent.surface': 'agents' });
		conversationSpans.set(conversationId, span);
	}
	return span;
}

export function endCoreAgentSpan(span: Span): void {
	span.end();
}

export async function shutdownCoreAgentTracing(): Promise<void> {
	for (const span of conversationSpans.values()) { span.end(); }
	conversationSpans.clear();
	const currentTracerProvider = tracerProvider;
	const currentMeterProvider = meterProvider;
	tracerProvider = undefined;
	meterProvider = undefined;
	tracer = undefined;
	phaseDuration = undefined;
	await Promise.all([currentTracerProvider?.shutdown(), currentMeterProvider?.shutdown()]);
}

function signalUrl(endpoint: string, signal: 'traces' | 'metrics'): string {
	const trimmed = endpoint.replace(/\/+$/, '');
	return trimmed.endsWith(`/v1/${signal}`) ? trimmed : `${trimmed}/v1/${signal}`;
}
