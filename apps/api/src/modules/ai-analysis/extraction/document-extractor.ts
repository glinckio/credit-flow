import type { DocumentType, ExtractedFieldKey } from '@creditflow/shared';
import type { StructuredCallResult as ExtractorResult } from '../../../common/ai/structured-call.js';

/**
 * Port for the model-backed document extraction (ADR-0011). Implementations:
 * `RecordedExtractor` (tests, CI and offline evaluation) and, from stage B3,
 * the Anthropic adapter. The port never throws for provider problems: every
 * failure is a typed result, so the pipeline can always fall back safely.
 */

export interface ExtractionRequest {
  documentId: string;
  declaredType: DocumentType;
  /** Content-detected MIME type (application/pdf, image/png, image/jpeg). */
  mimeType: string;
  bytes: Buffer;
  /** Integrity: must match the stored document's hash. */
  sha256: string;
  requestedFields: readonly ExtractedFieldKey[];
}

// Provider types live with the shared structured call (src/common/ai).
export type {
  CallUsage as ExtractionUsage,
  ProviderErrorCode,
  StructuredCallResult as ExtractorResult,
} from '../../../common/ai/structured-call.js';

export interface DocumentExtractor {
  /** Model identifier recorded with every run. */
  readonly model: string;
  /** Version of the prompt/adapter, recorded with every run ("none" when no prompt is used). */
  readonly promptVersion: string;
  extract(request: ExtractionRequest): Promise<ExtractorResult>;
}
