const NVIDIA_KEY_PATTERN = /nvapi-[A-Za-z0-9_-]{6,}/g;
const GENERIC_SK_PATTERN = /\bsk-(?:[A-Za-z0-9_-]{10,})/g;
const BEARER_PATTERN = /(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const AUTH_HEADER_PATTERN = /("?authorization"?\s*[:=]\s*)"?[^",}\n]+"?/gi;

export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('***');
  }
  return out
    .replace(NVIDIA_KEY_PATTERN, 'nvapi-***')
    .replace(GENERIC_SK_PATTERN, 'sk-***')
    .replace(AUTH_HEADER_PATTERN, '$1***')
    .replace(BEARER_PATTERN, '$1***');
}

export function truncate(text: string, limit = 600): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}