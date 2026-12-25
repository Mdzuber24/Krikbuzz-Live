import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';
import { env } from '../config/env.js';

export const MODERATION_TIMEOUT_MS = 2000;
export const MODERATION_MODEL = 'gemini-2.5-flash-lite';

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
}

const llmModerationSchema = z.object({
  abusive: z.boolean(),
  reason: z.string(),
});

const TIER1_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(f+u+c+k+|s+h+i+t+|b+i+t+c+h+|a+s+s+h+o+l+e+|c+u+n+t+|m+o+t+h+e+r+f+u+c+k+e+r+)\b/i,
    reason: 'Message contains explicit profanity',
  },
  {
    pattern:
      /\b(n+i+g+g+(?:a|e+r)|f+a+g+(?:g+o+t)?|r+e+t+a+r+d+|k+i+k+e+|c+h+i+n+k+|p+a+k+i+)\b/i,
    reason: 'Message contains hate speech or slurs',
  },
  {
    pattern:
      /\b(kill\s+(?:you|yourself|urself|him|her|them)|go\s+die|kys|murder\s+you|i\s+will\s+(?:stab|shoot|bomb|hurt)\s+you)\b/i,
    reason: 'Message contains violent threats or self-harm encouragement',
  },
];

const FALLBACK_HEURISTIC_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern: /\byou\s+(?:are\s+)?(?:an?\s+)?(idiot|moron|loser|scumbag|trash|piece\s+of\s+garbage)\b/i,
    reason: 'Message contains targeted harassment',
  },
  {
    pattern: /\bshut\s+the\s+(?:f|hell)\s+up\b/i,
    reason: 'Message contains abusive language',
  },
];

function normalizeForFilter(text: string): string {
  return text
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');
}

function runTier1(text: string): ModerationResult {
  const normalized = normalizeForFilter(text);
  for (const rule of TIER1_PATTERNS) {
    if (rule.pattern.test(text) || rule.pattern.test(normalized)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}

function runFallbackHeuristic(text: string): ModerationResult {
  const normalized = normalizeForFilter(text);
  for (const rule of FALLBACK_HEURISTIC_PATTERNS) {
    if (rule.pattern.test(text) || rule.pattern.test(normalized)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Moderation LLM timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export type LlmModerationClassifier = (
  text: string,
) => Promise<{ abusive: boolean; reason: string } | null>;

export interface ModerationService {
  moderate(text: string): Promise<ModerationResult>;
}

export interface CreateModerationServiceOptions {
  apiKey?: string;
  timeoutMs?: number;
  llmClassifier?: LlmModerationClassifier;
}

export function createModerationService(
  options: CreateModerationServiceOptions = {},
): ModerationService {
  const apiKey = options.apiKey ?? env.GEMINI_API_KEY;
  const timeoutMs = options.timeoutMs ?? MODERATION_TIMEOUT_MS;
  let aiClient: GoogleGenAI | null = null;

  const defaultClassifier: LlmModerationClassifier = async (text: string) => {
    if (!apiKey) return null;
    if (!aiClient) {
      aiClient = new GoogleGenAI({ apiKey });
    }

    const response = await aiClient.models.generateContent({
      model: MODERATION_MODEL,
      contents: [
        'Classify whether this live cricket fan chat message is abusive, hateful, threatening, harassing, or explicitly profane.',
        'Allow normal cricket banter and excitement (e.g., "what a shot", "destroy the stumps", "bumrah is on fire").',
        `Message: ${JSON.stringify(text)}`,
      ].join('\n'),
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            abusive: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
          },
          required: ['abusive', 'reason'],
        },
      },
    });

    const rawText = response.text;
    if (!rawText) return null;

    const parsed = llmModerationSchema.safeParse(JSON.parse(rawText));
    return parsed.success ? parsed.data : null;
  };

  const classifier = options.llmClassifier ?? defaultClassifier;

  return {
    async moderate(text: string): Promise<ModerationResult> {
      // Tier 1: instant deterministic regex/blocklist.
      const tier1 = runTier1(text);
      if (!tier1.allowed) {
        return tier1;
      }

      // If Gemini key is absent and no custom classifier injected, use heuristic fallback.
      if (!options.llmClassifier && !apiKey) {
        return runFallbackHeuristic(text);
      }

      // Tier 2: Gemini check with strict 2-second timeout.
      try {
        const result = await withTimeout(classifier(text), timeoutMs);
        if (!result) {
          return runFallbackHeuristic(text);
        }
        if (result.abusive) {
          return {
            allowed: false,
            reason: result.reason || 'Message flagged as abusive',
          };
        }
        return { allowed: true };
      } catch {
        // Timeout or upstream failure gracefully falls back to Tier 1 + heuristic.
        return runFallbackHeuristic(text);
      }
    },
  };
}

export const moderationService: ModerationService = createModerationService();
