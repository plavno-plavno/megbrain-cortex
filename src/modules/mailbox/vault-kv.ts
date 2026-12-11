import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';

/** Secrets in a Vault-compatible store (OpenBao in dev/staging), KV v2 engine. Values are never logged. */
@Injectable()
export class VaultKv {
  constructor(private readonly config: ConfigService<AllConfigType>) {}

  private get opts() {
    const v = this.config.get('mailbox', { infer: true })?.vault;
    if (!v)
      throw new Error(
        'secret store is not configured (CORTEX_VAULT_ADDR, CORTEX_VAULT_TOKEN)',
      );
    return v;
  }

  get configured(): boolean {
    return !!this.config.get('mailbox', { infer: true })?.vault;
  }

  private url(path: string, kind: 'data' | 'metadata' = 'data') {
    const o = this.opts;
    return `${o.address}/v1/${o.mount}/${kind}/${path}`;
  }

  async put(path: string, data: Record<string, string>): Promise<void> {
    const res = await fetch(this.url(path), {
      method: 'POST',
      headers: {
        'x-vault-token': this.opts.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ data }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`secret store returned HTTP ${res.status}`);
  }

  async get(path: string): Promise<Record<string, string> | null> {
    const res = await fetch(this.url(path), {
      headers: { 'x-vault-token': this.opts.token },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`secret store returned HTTP ${res.status}`);
    const body = (await res.json()) as {
      data?: { data?: Record<string, string> };
    };
    return body.data?.data ?? null;
  }

  /** Checks whether a secret exists at the path via metadata, without reading its value. */
  async exists(path: string): Promise<boolean> {
    const res = await fetch(this.url(path, 'metadata'), {
      headers: { 'x-vault-token': this.opts.token },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`secret store returned HTTP ${res.status}`);
    return true;
  }

  /** Deletes a secret along with all its versions. */
  async remove(path: string): Promise<void> {
    const res = await fetch(this.url(path, 'metadata'), {
      method: 'DELETE',
      headers: { 'x-vault-token': this.opts.token },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok && res.status !== 404)
      throw new Error(`secret store returned HTTP ${res.status}`);
  }
}
