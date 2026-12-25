import { type DataKeyWrapper, type OpenBaoKmsOptions } from '../encryption.types.js';

function buildOpenBaoTransitUrl(
  addr: string,
  mount: string,
  action: 'encrypt' | 'decrypt',
  keyName: string,
): string {
  const base = addr.replace(/\/+$/, '');
  return `${base}/v1/${mount}/${action}/${encodeURIComponent(keyName)}`;
}

export function createOpenBaoKmsWrapper(options: OpenBaoKmsOptions): DataKeyWrapper {
  const mount = options.transitMount.replace(/^\/+|\/+$/g, '');
  const keyName = options.keyName.trim();
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Vault-Token': options.token,
    ...(options.namespace ? { 'X-Vault-Namespace': options.namespace } : {}),
  };

  return {
    name: `openbao:${mount}/${keyName}`,

    async wrap(key: Buffer, aad: Buffer): Promise<Buffer> {
      const url = buildOpenBaoTransitUrl(options.addr, mount, 'encrypt', keyName);
      const response = await fetch(url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          plaintext: key.toString('base64'),
          context: aad.toString('base64'),
        }),
        signal: AbortSignal.timeout(options.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`OpenBao Transit encrypt failed with HTTP ${response.status}`);
      }

      const payload = (await response.json()) as { data?: { ciphertext?: string } };
      const ciphertext = payload.data?.ciphertext;
      if (!ciphertext) {
        throw new Error('OpenBao Transit encrypt response missing ciphertext');
      }

      return Buffer.from(ciphertext, 'utf8');
    },

    async unwrap(wrappedKey: Buffer, aad: Buffer): Promise<Buffer> {
      const url = buildOpenBaoTransitUrl(options.addr, mount, 'decrypt', keyName);
      const response = await fetch(url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          ciphertext: wrappedKey.toString('utf8'),
          context: aad.toString('base64'),
        }),
        signal: AbortSignal.timeout(options.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`OpenBao Transit decrypt failed with HTTP ${response.status}`);
      }

      const payload = (await response.json()) as { data?: { plaintext?: string } };
      const plaintextB64 = payload.data?.plaintext;
      if (!plaintextB64) {
        throw new Error('OpenBao Transit decrypt response missing plaintext');
      }

      return Buffer.from(plaintextB64, 'base64');
    },
  };
}
