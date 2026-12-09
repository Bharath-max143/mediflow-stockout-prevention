import { Type, type Content, type FunctionDeclaration } from '@google/genai';
import { z } from 'zod';
import { getErrorMessage } from '../../src/shared/errors.ts';
import type { GeminiConnectionStatus } from '../../src/shared/types.ts';
import { store } from '../store.ts';
import {
  REQUEST_TIMEOUT_MS,
  callGeminiWithRetry,
  clearModelCooldowns,
  connectionState,
  getCandidateGeminiModels,
  getFallbackModelCandidate,
  getGeminiClient,
  getPrimaryConfiguredGeminiModel,
  getThinkingConfig,
  isModelFailoverError,
  markModelCooldown,
  setActiveVerifiedModel,
  summarizeModelFailureReason,
  withTimeout,
  type MinimalGenAIClient,
} from './geminiClient.ts';

const SmokeProbeResponseSchema = z.object({
  status: z.string(),
  engine: z.string().min(1),
});

const SMOKE_TOOL_DECLARATION: FunctionDeclaration = {
  name: 'mediflow_smoke_probe',
  description: 'Return simulated facility medicine count to verify Gemini function-calling support.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      facilityId: { type: Type.STRING, description: 'Facility ID to probe (use FAC-08).' },
    },
    required: ['facilityId'],
  },
};

const EXCLUDED_MODEL_PATTERNS: readonly RegExp[] = [
  /^gemini-1\./i,
  /^gemini-2\.0/i,
  /^gemini-pro$/i,
  /embedding/i,
  /imagen/i,
  /veo/i,
  /tts/i,
  /image/i,
  /audio/i,
  /live/i,
  /robotics/i,
  /computer-use/i,
  /deep-research/i,
  /aqa/i,
  /learnlm/i,
  /gemma/i,
];

export interface DiscoveredGeminiModel {
  id: string;
  displayName: string;
  supportedActions: string[];
}

export interface DiscoveredModelsResponse {
  apiKeyConfigured: boolean;
  configuredPrimary: string;
  configuredFallback: string | null;
  candidateChain: string[];
  envOverrides: { geminiModelSet: boolean; geminiFallbackModelSet: boolean };
  models: DiscoveredGeminiModel[];
  errorMessage?: string;
}

async function probeStructuredJsonSupport(ai: MinimalGenAIClient, modelName: string): Promise<void> {
  const structuredRes = await callGeminiWithRetry(
    () =>
      ai.models.generateContent({
        model: modelName,
        contents: 'Return JSON {"status":"ok","engine":"mediflow"} to confirm structured JSON support.',
        config: {
          responseMimeType: 'application/json',
          thinkingConfig: getThinkingConfig(modelName),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              status: { type: Type.STRING },
              engine: { type: Type.STRING },
            },
            required: ['status', 'engine'],
          },
        },
      }),
    `Gemini Structured Output Smoke Test (${modelName})`
  );

  const parsed = SmokeProbeResponseSchema.safeParse(JSON.parse((structuredRes.text ?? '{}').trim()));
  if (!parsed.success || parsed.data.status !== 'ok') {
    throw new Error('Structured output check returned unexpected schema payload.');
  }
  connectionState.structuredOutputVerified = true;
}

async function probeFunctionCallingSupport(ai: MinimalGenAIClient, modelName: string): Promise<void> {
  const fcContents: Content[] = [
    {
      role: 'user',
      parts: [
        {
          text: 'Call the tool mediflow_smoke_probe with facilityId="FAC-08" and confirm the returned count.',
        },
      ],
    },
  ];
  const fcRound1 = await callGeminiWithRetry(
    () =>
      ai.models.generateContent({
        model: modelName,
        contents: fcContents,
        config: {
          tools: [{ functionDeclarations: [SMOKE_TOOL_DECLARATION] }],
          thinkingConfig: getThinkingConfig(modelName),
        },
      }),
    `Gemini Function-Calling Smoke Test Round 1 (${modelName})`
  );

  const probeCall = fcRound1.functionCalls?.find((c) => c.name === 'mediflow_smoke_probe');
  if (!probeCall) {
    throw new Error(`Model "${modelName}" did not invoke declared function mediflow_smoke_probe.`);
  }

  const facilityId = String(probeCall.args?.facilityId ?? 'FAC-08');
  const ds = store.getDataset();
  const batchCount = ds.batches.filter((b) => b.facilityId === facilityId).length;

  const round1Content = fcRound1.candidates?.[0]?.content ?? {
    role: 'model',
    parts: [{ functionCall: { id: probeCall.id, name: probeCall.name, args: probeCall.args ?? {} } }],
  };
  fcContents.push(round1Content);
  fcContents.push({
    role: 'user',
    parts: [
      {
        functionResponse: {
          id: probeCall.id,
          name: 'mediflow_smoke_probe',
          response: { result: { facilityId, batchCount, verified: true } },
        },
      },
    ],
  });

  const fcRound2 = await callGeminiWithRetry(
    () =>
      ai.models.generateContent({
        model: modelName,
        contents: fcContents,
        config: {
          tools: [{ functionDeclarations: [SMOKE_TOOL_DECLARATION] }],
          thinkingConfig: getThinkingConfig(modelName),
        },
      }),
    `Gemini Function-Calling Smoke Test Round 2 (${modelName})`
  );

  if (!(fcRound2.text ?? '').trim()) {
    throw new Error(`Model "${modelName}" returned empty confirmation after functionResponse.`);
  }
}

export async function probeModelCapabilities(ai: MinimalGenAIClient, modelName: string): Promise<void> {
  await probeStructuredJsonSupport(ai, modelName);
  await probeFunctionCallingSupport(ai, modelName);
}

export async function runGeminiConnectionProbe(
  buildStatus: () => GeminiConnectionStatus
): Promise<GeminiConnectionStatus> {
  const start = Date.now();
  const primaryModel = getPrimaryConfiguredGeminiModel();
  const ai = getGeminiClient();

  setActiveVerifiedModel(null, null);
  clearModelCooldowns();
  connectionState.modelName = primaryModel;
  connectionState.apiKeyConfigured = Boolean(ai);
  connectionState.lastTestedAt = new Date().toISOString();
  connectionState.structuredOutputVerified = false;
  connectionState.functionCallingVerified = false;

  if (!ai) {
    connectionState.connected = false;
    connectionState.mode = 'algorithm_fallback';
    connectionState.lastLatencyMs = Date.now() - start;
    connectionState.errorMessage =
      'GEMINI_API_KEY is not configured in server secrets. Running in Algorithm-Only Fallback Mode. Configure GEMINI_API_KEY in server secrets.';
    return buildStatus();
  }

  const candidates = getCandidateGeminiModels({ ignoreCooldown: true });
  const failures: Array<{ model: string; reason: string }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    connectionState.structuredOutputVerified = false;
    connectionState.functionCallingVerified = false;
    try {
      await probeModelCapabilities(ai, candidate);
      setActiveVerifiedModel(candidate, primaryModel);
      connectionState.modelName = candidate;
      connectionState.structuredOutputVerified = true;
      connectionState.functionCallingVerified = true;
      connectionState.connected = true;
      connectionState.mode = 'gemini';
      connectionState.lastSuccessfulRequestAt = new Date().toISOString();
      connectionState.lastLatencyMs = Date.now() - start;
      connectionState.errorMessage =
        failures.length > 0
          ? `Fallback model "${candidate}" verified (structured JSON + function calling). Earlier candidates unavailable: ${failures
              .map((f) => `${f.model} (${f.reason})`)
              .join('; ')}.`
          : null;
      return buildStatus();
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      markModelCooldown(candidate, msg);
      failures.push({ model: candidate, reason: summarizeModelFailureReason(msg) });

      if (i + 1 < candidates.length && isModelFailoverError(msg)) {
        continue;
      }
      break;
    }
  }

  connectionState.connected = false;
  connectionState.mode = 'algorithm_fallback';
  connectionState.functionCallingVerified = false;
  connectionState.modelName = primaryModel;
  connectionState.lastLatencyMs = Date.now() - start;
  connectionState.errorMessage = `All attempted Gemini models failed (${failures
    .map((f) => `${f.model}: ${f.reason}`)
    .join('; ')}). Algorithm-Only Fallback Mode active.`;

  return buildStatus();
}

export async function listAvailableGeminiModels(): Promise<DiscoveredModelsResponse> {
  const configuredPrimary = getPrimaryConfiguredGeminiModel();
  const configuredFallback = getFallbackModelCandidate(configuredPrimary);
  const candidateChain = getCandidateGeminiModels();
  const envOverrides = {
    geminiModelSet: Boolean(process.env.GEMINI_MODEL?.trim()),
    geminiFallbackModelSet: Boolean(process.env.GEMINI_FALLBACK_MODEL?.trim()),
  };
  const ai = getGeminiClient();
  if (!ai) {
    return {
      apiKeyConfigured: false,
      configuredPrimary,
      configuredFallback,
      candidateChain,
      envOverrides,
      models: [],
      errorMessage: 'GEMINI_API_KEY is not configured in server secrets.',
    };
  }
  if (!ai.models.list) {
    return {
      apiKeyConfigured: true,
      configuredPrimary,
      configuredFallback,
      candidateChain,
      envOverrides,
      models: [],
      errorMessage: 'Model listing is not supported by the active client.',
    };
  }

  try {
    const pager = await withTimeout(
      ai.models.list({ config: { pageSize: 100 } }),
      REQUEST_TIMEOUT_MS,
      'Gemini List Models'
    );
    const discovered: DiscoveredGeminiModel[] = [];
    for await (const m of pager) {
      const id = (m.name ?? '').trim().replace(/^models\//, '');
      const actions = m.supportedActions ?? m.supportedGenerationMethods ?? [];
      if (!id.startsWith('gemini-')) continue;
      if (actions.length > 0 && !actions.includes('generateContent')) continue;
      if (EXCLUDED_MODEL_PATTERNS.some((re) => re.test(id))) continue;
      discovered.push({
        id,
        displayName: m.displayName ?? id,
        supportedActions: actions,
      });
    }
    return {
      apiKeyConfigured: true,
      configuredPrimary,
      configuredFallback,
      candidateChain,
      envOverrides,
      models: discovered,
    };
  } catch (err: unknown) {
    return {
      apiKeyConfigured: true,
      configuredPrimary,
      configuredFallback,
      candidateChain,
      envOverrides,
      models: [],
      errorMessage: getErrorMessage(err),
    };
  }
}
