// The core holds the model, routing, check and policy. It does no I/O (ADR-0001).
export type {
  Actor,
  Anchor,
  Capability,
  ChangeRecord,
  Claim,
  DeltaOp,
  Settings,
  SourceRef,
  TestRef,
} from './model/schemas.js';
export { validateModel, type ModelKind, type ModelOf, type Validation } from './model/validate.js';
export { parseDocument, serializeDocument, type DocumentKind } from './model/serialize.js';
