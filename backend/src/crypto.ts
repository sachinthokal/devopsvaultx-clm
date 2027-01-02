/**
 * Cryptographic utilities using Web Crypto API (Cloudflare Workers & Node 20+).
 */

export function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.trim();
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  return base64ToBytes(b64);
}

/**
 * Constant-time string comparison to prevent timing side-channels on bearer token checks.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export interface DownloadTokenPayload {
  assetId: number;
  version: string;
  lid: string;
  exp: number;
}

async function importDownloadHmacKey(secret: string): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`dvx-clm-download-token-v1:${secret}`);
  const keyBytes = await crypto.subtle.digest('SHA-256', material);
  return crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Mints a short-lived HMAC-SHA256 signed download token (`<payloadB64Url>.<sigB64Url>`).
 */
export async function signDownloadToken(
  payload: DownloadTokenPayload,
  secret: string,
): Promise<string> {
  const key = await importDownloadHmacKey(secret);
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const payloadPart = bytesToBase64Url(payloadBytes);
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(payloadPart),
  );
  const sigPart = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadPart}.${sigPart}`;
}

/**
 * Verifies an HMAC-SHA256 download token and checks expiry (`exp > nowMs`).
 */
export async function verifyDownloadToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<DownloadTokenPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return null;
    }
    const [payloadPart, sigPart] = parts;
    const key = await importDownloadHmacKey(secret);
    const sigBytes = base64UrlToBytes(sigPart);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      new TextEncoder().encode(payloadPart),
    );
    if (!valid) {
      return null;
    }
    const decodedJson = new TextDecoder().decode(base64UrlToBytes(payloadPart));
    const parsed = JSON.parse(decodedJson) as Partial<DownloadTokenPayload>;
    if (
      typeof parsed.assetId !== 'number' ||
      !Number.isInteger(parsed.assetId) ||
      parsed.assetId <= 0 ||
      typeof parsed.version !== 'string' ||
      parsed.version.length === 0 ||
      typeof parsed.lid !== 'string' ||
      parsed.lid.length === 0 ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= nowMs
    ) {
      return null;
    }
    return {
      assetId: parsed.assetId,
      version: parsed.version,
      lid: parsed.lid,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
