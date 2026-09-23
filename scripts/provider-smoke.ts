import { PROVIDERS, chatCompletion, loadEnvFile, resolveApiKey, imageDataUrl, type ProviderId } from '../src/agent/providers.js';

const env = loadEnvFile('model.env');
const provider = (process.argv[2] as ProviderId) ?? 'qwen';
const mode = process.argv[3] ?? 'text';
const apiKey = resolveApiKey(provider, env);
console.log(`provider=${provider} key=${apiKey ? 'present' : 'MISSING'} keyLen=${apiKey?.length ?? 0}`);
if (!apiKey) process.exit(1);

const started = Date.now();
try {
  if (mode === 'text') {
    const out = await chatCompletion({
      provider, model: PROVIDERS[provider].textModel, apiKey, jsonMode: false, maxTokens: 16, timeoutMs: 60000,
      messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
    });
    console.log(`text ok ${Date.now() - started}ms: ${out.trim().slice(0, 80)}`);
  } else if (mode === 'vision') {
    const image = imageDataUrl('runs/bench/numa/screenshots/step_0.0.png');
    console.log(`image data url bytes=${image.length}`);
    const out = await chatCompletion({
      provider, model: PROVIDERS[provider].visionModel, apiKey, jsonMode: false, maxTokens: 128, timeoutMs: 180000,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Describe this website screenshot in one sentence.' },
          { type: 'image_url', image_url: { url: image } },
        ],
      }],
    });
    console.log(`vision ok ${Date.now() - started}ms: ${out.trim().slice(0, 200)}`);
  }
} catch (error) {
  console.log(`ERROR after ${Date.now() - started}ms: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}