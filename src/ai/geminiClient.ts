import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env';

let aiForceOffline = false;
let clientInstance: GoogleGenAI | null = null;

export function setAiForceOffline(offline: boolean): void {
  aiForceOffline = offline;
}

export function isAiAvailable(): boolean {
  if (aiForceOffline || env.demoMode) return false;
  return Boolean(env.geminiApiKey && env.geminiApiKey.trim().length > 10);
}

export function getGeminiClient(): GoogleGenAI | null {
  if (!isAiAvailable()) return null;
  if (!clientInstance) {
    clientInstance = new GoogleGenAI({ apiKey: env.geminiApiKey });
  }
  return clientInstance;
}

/**
 * Runs a promise with the spec-mandated 8-second timeout (Page 26: "AI lambat: setelah 8 detik, tampilkan jawaban tersimpan").
 */
export async function withAiTimeout<T>(promise: Promise<T>, timeoutMs = env.aiTimeoutMs): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI_TIMEOUT')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function generateJsonWithGemini<T>(params: {
  systemInstruction: string;
  userPrompt: string;
  imageBase64?: string;
  imageMimeType?: string;
}): Promise<{ data: T; sumber: 'gemini' } | null> {
  const ai = getGeminiClient();
  if (!ai) return null;

  try {
    const parts: Array<Record<string, unknown>> = [{ text: params.userPrompt }];
    if (params.imageBase64 && params.imageMimeType) {
      parts.unshift({
        inlineData: {
          data: params.imageBase64.replace(/^data:[^;]+;base64,/, ''),
          mimeType: params.imageMimeType,
        },
      });
    }

    const response = await withAiTimeout(
      ai.models.generateContent({
        model: env.geminiModel,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      })
    );

    const text = response.text?.trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as T;
    return { data: parsed, sumber: 'gemini' };
  } catch {
    return null;
  }
}
