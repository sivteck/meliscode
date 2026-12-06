import * as Effect from "effect/Effect";
import {
  type CloudSpeechKeys,
  type CloudSpeechModelId,
  type CloudSpeechModels,
  type CloudSpeechProvider,
  type EnvironmentSpeechModelDownload,
  type EnvironmentSpeechModels,
  type EnvironmentSpeechStatus,
  EnvironmentSpeechTranscriptionResult,
  type SettingsSecretValue,
  type SpeechAcceleration,
  type SpeechModelUnloadTimeout,
  type SpeechPostProcessingOptions,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";

import type { PreparedConnection } from "../connection/model.ts";
import { VoiceTranscriptionError } from "./transcription.ts";

type SpeechTranscriptionResult = typeof EnvironmentSpeechTranscriptionResult.Type;

const removed = <A>(): Effect.Effect<A, VoiceTranscriptionError> =>
  Effect.fail(
    new VoiceTranscriptionError({
      code: "unavailable",
      message: "Voice transcription is not supported in MelisCode.",
    }),
  );

export const getEnvironmentSpeechStatus = (
  _prepared: PreparedConnection,
): Effect.Effect<EnvironmentSpeechStatus, VoiceTranscriptionError> => removed();

export const getCloudSpeechKeys = (
  _prepared: PreparedConnection,
): Effect.Effect<CloudSpeechKeys, VoiceTranscriptionError> => removed();

export const getCloudSpeechModels = (
  _prepared: PreparedConnection,
): Effect.Effect<CloudSpeechModels, VoiceTranscriptionError> => removed();

export const requireCloudSpeechKey = (
  _prepared: PreparedConnection,
  _provider: CloudSpeechProvider,
): Effect.Effect<void, VoiceTranscriptionError> => removed();

export const setCloudSpeechKey = (
  _prepared: PreparedConnection,
  _provider: CloudSpeechProvider,
  _key: SettingsSecretValue | null,
): Effect.Effect<void, VoiceTranscriptionError> => removed();

export const transcribeCloudPcm = (
  _prepared: PreparedConnection,
  _provider: CloudSpeechProvider,
  _pcm: Uint8Array,
  _options: SpeechTranscriptionOptions,
  _canSend: () => boolean,
  _model?: CloudSpeechModelId,
): Effect.Effect<SpeechTranscriptionResult, VoiceTranscriptionError> => removed();

export const getEnvironmentSpeechStreamUrl = (
  _prepared: PreparedConnection,
): Effect.Effect<string, VoiceTranscriptionError> => removed();

export const getEnvironmentSpeechModels = (
  _prepared: PreparedConnection,
  _includeBenchmarks = false,
): Effect.Effect<EnvironmentSpeechModels, VoiceTranscriptionError> => removed();

export const downloadEnvironmentSpeechModel = (
  _prepared: PreparedConnection,
  _modelId: string,
): Effect.Effect<EnvironmentSpeechModelDownload, VoiceTranscriptionError> => removed();

export const selectEnvironmentSpeechModel = (
  _prepared: PreparedConnection,
  _modelId: string,
): Effect.Effect<EnvironmentSpeechModels, VoiceTranscriptionError> => removed();

export function getSpeechModelDownloadOutcome(
  download: EnvironmentSpeechModelDownload,
  modelId: string,
) {
  if (download.cancelled) return "incomplete";
  const model = download.models.find(({ id }) => id === modelId);
  if (model?.state !== "installed") return "incomplete";
  return model.active ? "already-selected" : "needs-selection";
}

export const installEnvironmentSpeechModel = (
  _prepared: PreparedConnection,
  _modelId: string,
): Effect.Effect<EnvironmentSpeechModelDownload | EnvironmentSpeechModels, VoiceTranscriptionError> =>
  removed();

export const cancelEnvironmentSpeechModelDownload = (
  _prepared: PreparedConnection,
  _modelId: string,
): Effect.Effect<EnvironmentSpeechModels, VoiceTranscriptionError> => removed();

export const transcribeEnvironmentPcm = (
  _prepared: PreparedConnection,
  _pcm: Uint8Array,
  _options: SpeechTranscriptionOptions,
  _canSend: () => boolean,
): Effect.Effect<SpeechTranscriptionResult, VoiceTranscriptionError> => removed();

export const postProcessEnvironmentTranscript = (
  _prepared: PreparedConnection,
  _transcript: string,
  _draft: {
    readonly text: string;
    readonly selection: { readonly start: number; readonly end: number };
  },
  _options: SpeechPostProcessingOptions,
  _canSend: () => boolean,
): Effect.Effect<SpeechTranscriptionResult, VoiceTranscriptionError> => removed();

export const updateEnvironmentSpeechAcceleration = (
  _prepared: PreparedConnection,
  _acceleration: SpeechAcceleration,
): Effect.Effect<EnvironmentSpeechStatus, VoiceTranscriptionError> => removed();

export const updateEnvironmentSpeechModelUnloadTimeout = (
  _prepared: PreparedConnection,
  _timeout: SpeechModelUnloadTimeout,
): Effect.Effect<EnvironmentSpeechStatus, VoiceTranscriptionError> => removed();

export const linkEnvironmentSpeechModels = (
  _prepared: PreparedConnection,
  _path: string,
): Effect.Effect<EnvironmentSpeechModels, VoiceTranscriptionError> => removed();

export const removeEnvironmentSpeechModel = (
  _prepared: PreparedConnection,
  _modelId: string,
): Effect.Effect<EnvironmentSpeechModels, VoiceTranscriptionError> => removed();

export const unloadEnvironmentSpeechModel = (
  _prepared: PreparedConnection,
): Effect.Effect<void, VoiceTranscriptionError> => removed();
