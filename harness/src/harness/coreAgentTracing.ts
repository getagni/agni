/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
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
let captureExceptionDetails = false;
const conversationIdleTimeoutMs = 30 * 60 * 1000;
const conversationSpans = new Map<string, { span: Span; lastActivityAt: number }>();

export function initializeCoreAgentTracing(
	endpoint: string | undefined,
	headers: Record<string, string>,
	logWarning: (message: string, error?: unknown) => void,
	captureContent = false,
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
		captureExceptionDetails = captureContent;
	} catch (error) {
		logWarning('[CoreAgent][otel] Failed to initialize OpenTelemetry SDK', error);
	}
}

export async function withCoreAgentSpan<T>(
	name: string,
	attributes: Record<string, string | number | boolean>,
	operation: (span?: Span) => Promise<T>,
	parent?: Span,
): Promise<T> {
	if (!tracer) {
		return operation();
	}
	const startedAt = performance.now();
	const parentContext = parent ? trace.setSpan(context.active(), parent) : context.active();
	const span = tracer.startSpan(name, { attributes }, parentContext);
	try {
		return await operation(span);
	} catch (error) {
		if (captureExceptionDetails) { span.recordException(error instanceof Error ? error : String(error)); }
		span.setStatus({ code: SpanStatusCode.ERROR, message: captureExceptionDetails ? (error instanceof Error ? error.message : String(error)) : undefined });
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
	const now = performance.now();
	let conversation = conversationSpans.get(conversationId);
	if (conversation && now - conversation.lastActivityAt >= conversationIdleTimeoutMs) {
		conversationSpans.delete(conversationId);
		conversation = undefined;
	}
	if (conversation) {
		conversation.lastActivityAt = now;
	} else {
		const span = startCoreAgentSpan('core_agent.conversation', { 'core_agent.surface': 'agents' });
		conversation = { span, lastActivityAt: now };
		conversationSpans.set(conversationId, conversation);
		// Export the trace root now. Keep its span context as the parent for later
		// runs in this conversation, which lets Tempo show one growing trace while
		// the desktop app remains open. A later turn after 30 minutes starts a new
		// trace because the conversation context is evicted above.
		span.end();
	}
	return conversation.span;
}

export function endCoreAgentSpan(span: Span): void {
	span.end();
}

export async function shutdownCoreAgentTracing(): Promise<void> {
	conversationSpans.clear();
	const currentTracerProvider = tracerProvider;
	const currentMeterProvider = meterProvider;
	tracerProvider = undefined;
	meterProvider = undefined;
	tracer = undefined;
	phaseDuration = undefined;
	captureExceptionDetails = false;
	await Promise.all([currentTracerProvider?.shutdown(), currentMeterProvider?.shutdown()]);
}

function signalUrl(endpoint: string, signal: 'traces' | 'metrics'): string {
	const trimmed = endpoint.replace(/\/+$/, '');
	return trimmed.endsWith(`/v1/${signal}`) ? trimmed : `${trimmed}/v1/${signal}`;
}
