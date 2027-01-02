// The core holds the model, routing, check and policy. It does no I/O (ADR-0001).
export type {
  Actor,
  Anchor,
  AnchorMode,
  Capability,
  ChangeRecord,
  Claim,
  DeltaOp,
  Settings,
  SourceRef,
  TestRef,
  TestStrength,
} from './model/schemas.js';
export { testStrengths } from './model/schemas.js';
export { holdsEmail, intentOfPeople } from './model/person-names.js';
export { validateModel, type ModelKind, type ModelOf, type Validation } from './model/validate.js';
export { parseDocument, serializeDocument, type DocumentKind } from './model/serialize.js';
export { asCommand, commandLayout, commandWithStore, inlineCommand, jsonOf, partsAroundCommands, problemsOfNewTexts, shellQuote, visible, visibleCode, whyNotOneLine, withoutNotSeen } from './model/texts.js';
export type {
  AnchorPiece,
  AnchorResolution,
  AnchorTarget,
  Anchoring,
  CodeText,
  FileResolution,
  Passage,
  CodePart,
  SignatureResolution,
  TestResolution,
  TestTarget,
  TextResolution,
  Unresolved,
  UnresolvedReason,
} from './ports/anchoring.js';
export { timestampOf, type Clock } from './ports/clock.js';
export { encodeId, type IdPrefix, type IdSource } from './ports/id-source.js';
export { createMemoryStore } from './ports/memory-store.js';
export type { FileHistory, History, VersionInGit } from './ports/history.js';
export type { Gap, PastFiles, PastVersion, SearchLimit } from './ports/past-files.js';
export type { FoundFile, RepositoryFiles } from './ports/repository-files.js';
export {
  InvalidStoreIdError,
  SETTINGS_ID,
  assertStoreId,
  documentPath,
  storeLayout,
  sortIds,
  storeKinds,
  type Store,
  type StoreFile,
  type StoreKind,
} from './ports/store.js';
export { codeNotLookedAt, renderCapabilityViews, type RenderOptions, type RenderedView } from './views/render.js';
export { CommandError, StoreToMendError } from './use-cases/command-error.js';
export { addCapability, assertCapabilityId, initStore, readCapability, type NewCapability } from './use-cases/capabilities.js';
export { checkClaims, type CheckContext, type CheckResult, type ClaimToReview } from './use-cases/check.js';
export { askToConfirm, confirmClaim, type CodeInQuestion, type ConfirmContext, type ConfirmQuestion, type TestInQuestion } from './use-cases/confirm.js';
export { changeSince, codeOfBefore, searchLimit, textBefore, tiesBefore, type ChangeSince, type CodeOfBefore, type Confirmed, type LetGo, type TextBefore, type TieBefore, type TieWithCode, type WhyNoCode, type WhyNoValue } from './use-cases/before.js';
export { oneInEachLine, type LostOfTheList } from './use-cases/people.js';
export { askToChangePeople, changePeople, type ChangePeopleQuestion, type PeopleToChange } from './use-cases/change-people.js';
export { askToStartPeople, startPeople, type StartPeopleQuestion } from './use-cases/start-people.js';
export { showPeople, type ShownPeople } from './use-cases/show-people.js';
export type { AnswerContext } from './use-cases/two-steps.js';
export { changeInName, waysOut, type WayOut } from './use-cases/way-out.js';
export { claimsOfFile } from './use-cases/claims-of-file.js';
export { addClaim, type AddClaimInput, type ClaimContext } from './use-cases/claims.js';
export { assertClaimId, linkClaim, type CodeLink, type Link, type LinkClaimInput, type LinkContext, type TestToLink } from './use-cases/link.js';
export { askToReaffirm, reaffirmClaim, type CodeToReaffirm, type LetGoSince, type NotInClaim, type ReaffirmInput, type ReaffirmQuestion, type TestToReaffirm } from './use-cases/reaffirm.js';
export { askToRetire, retireClaim, type RetireContext, type RetireInput, type RetireQuestion } from './use-cases/retire.js';
export { unlinkIt } from './use-cases/answer-commands.js';
export type { PutBack, TiedTwice } from './use-cases/reaffirmable.js';
export { askToUnlink, unlinkClaim, type CodeTie, type TestTie, type TiesInQuestion, type UnlinkContext, type UnlinkInput, type UnlinkQuestion } from './use-cases/unlink.js';
export { lintStore, readRecorded, type LintProblem, type LostRecord, type Recorded } from './use-cases/lint.js';
export { NoteCapabilityError, noEffectsOf, notesOf, writeNoEffect, writeNote, writeReason, type ShownNoEffect, type ShownNote } from './use-cases/notes.js';
export { everythingOfThem, nameForText } from './use-cases/names.js';
export { listCapabilities, showCapability, showRetired, type CapabilitySummary, type ShowContext, type ShownCapability } from './use-cases/show.js';
export { isAccepted, isNotTied, linesOfWhy, statusInWords, type CodeReason, type Reason, type ShownClaim, type ShownStatus, type TieNow, type Why } from './use-cases/shown.js';
export { renderStoreViews, type WrittenViews } from './use-cases/render-views.js';
