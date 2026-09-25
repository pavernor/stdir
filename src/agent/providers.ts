import fs from 'node:fs';
import path from 'node:path';

export type ProviderId = 'qwen' | 'zai' | 'openai';

export interface ProviderPreset {
  id: ProviderId;
  baseUrl: string;
  envKey: string;
  visionModel: string;
  textModel: string;
}

export const PROVIDERS: Record<ProviderId, ProviderPreset> = {
  qwen: {
    id: 'qwen',
    // Alibaba Qwen Token Plan uses a separate compatible endpoint from the
    // standard DashScope API. Token-plan keys are rejected by the DashScope
    // host even when the key is active in the Qwen Cloud console.
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
    envKey: 'ALIBABA_TOKEN_PLAN_API_KEY',
    visionModel: 'qwen3.8-max',
    textModel: 'qwen3.8-max',
  },
  zai: {
    id: 'zai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    envKey: 'Z.Ai_TOKEN_API_KEY',
    visionModel: 'glm-4.5v',
    textModel: 'glm-4.6',
  },
  openai: {
    id: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    visionModel: 'gpt-4o',
    textModel: 'gpt-4o',
  },
};

export const PROVIDER_ORDER: ProviderId[] = ['zai', 'qwen', 'openai'];

export function loadEnvFile(file = 'model.env'): Record<string, string> {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(resolved, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

export function resolveApiKey(provider: ProviderId, env: Record<string, string>): string | undefined {
  const preset = PROVIDERS[provider];
  return env[preset.envKey] ?? process.env[preset.envKey.replace(/\./g, '_')];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
}

export interface ChatOptions {
  provider: ProviderId;
  model: string;
  apiKey: string;
  messages: ChatMessage[];
  jsonMode: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Qwen3-compatible endpoints can disable extended reasoning for bounded extraction calls. */
  enableThinking?: boolean;
  /** Request timeout in ms (default 180000). Vision payloads are large; keep this generous but bounded. */
  timeoutMs?: number;
}

export async function chatCompletion(options: ChatOptions): Promise<string> {
  const preset = PROVIDERS[options.provider];
  const attempt = async (jsonMode: boolean): Promise<Response> =>
    fetch(`${preset.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 180000),
      body: JSON.stringify({
        model: options.model,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 16000,
        ...(options.enableThinking === undefined ? {} : { enable_thinking: options.enableThinking }),
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: options.messages,
      }),
    });

  let response = await attempt(options.jsonMode);
  if (!response.ok && response.status === 400 && options.jsonMode) {
    response = await attempt(false);
  }
  if (!response.ok) {
    throw new Error(`${options.provider} API error ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'object' && part && 'text' in part ? String((part as { text: string }).text) : ''))
      .join('');
  }
  throw new Error(`${options.provider} response missing content`);
}

export async function healthProbe(
  provider: ProviderId,
  env: Record<string, string>,
): Promise<{ ok: boolean; model?: string; latencyMs?: number }> {
  const apiKey = resolveApiKey(provider, env);
  if (!apiKey) return { ok: false };
  const preset = PROVIDERS[provider];
  const started = Date.now();
  try {
    await chatCompletion({
      provider,
      model: preset.textModel,
      apiKey,
      jsonMode: false,
      maxTokens: 8,
      messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
    });
    return { ok: true, model: preset.textModel, latencyMs: Date.now() - started };
  } catch {
    return { ok: false };
  }
}

export function imageDataUrl(file: string): string {
  const buffer = fs.readFileSync(file);
  const ext = path.extname(file).replace('.', '').toLowerCase();
  const mime = ext === 'jpg' ? 'jpeg' : ext || 'png';
  return `data:image/${mime};base64,${buffer.toString('base64')}`;
}
