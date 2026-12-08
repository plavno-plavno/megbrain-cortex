import {
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/**
 * Хранилище текстов агентов по ссылкам `blob://…` (design agent-builder, решение 3).
 * Ключ объекта = префикс + путь ссылки — так же читает core (`packages/activities/src/blob/store.ts`).
 */
export interface BlobStore {
  putText(ref: string, text: string): Promise<void>;
  /** Текст объекта или `null`, если объекта нет. */
  getText(ref: string): Promise<string | null>;
}

export const BLOB_STORE = Symbol('BLOB_STORE');

/** Хранилище не настроено (`CORTEX_S3_*` пусты): публикация из конструктора выключена. */
export class BlobStoreDisabledError extends Error {
  constructor() {
    super('object storage is not configured (CORTEX_S3_*)');
  }
}

const BLOB = /^blob:\/\/(\S+)$/;
export function blobKey(ref: string): string {
  const m = BLOB.exec(ref);
  if (!m) throw new Error(`not a blob reference: ${ref}`);
  return m[1];
}

/** Ссылки текстов версии агента; номер версии в пути — тексты прежних версий не перезаписываются. */
export const agentBlobRefs = (
  tenant: string,
  agentId: string,
  version: number,
) => ({
  instructions: `blob://agents/${tenant}/${agentId}/${version}/instructions.md`,
  skill: (name: string) =>
    `blob://agents/${tenant}/${agentId}/${version}/skills/${name}.md`,
});

export class MemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, string>();
  /** Для теста «Сбой хранилища»: следующая запись падает. */
  failNextPut = false;
  putText(ref: string, text: string): Promise<void> {
    if (this.failNextPut) {
      this.failNextPut = false;
      return Promise.reject(new Error('storage unavailable'));
    }
    this.objects.set(blobKey(ref), text);
    return Promise.resolve();
  }
  getText(ref: string): Promise<string | null> {
    return Promise.resolve(this.objects.get(blobKey(ref)) ?? null);
  }
}

export class DisabledBlobStore implements BlobStore {
  putText(): Promise<void> {
    return Promise.reject(new BlobStoreDisabledError());
  }
  getText(): Promise<string | null> {
    return Promise.reject(new BlobStoreDisabledError());
  }
}

export class S3BlobStore implements BlobStore {
  private readonly s3: S3Client;
  constructor(
    private readonly opts: {
      endpoint: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      prefix: string;
      region: string;
    },
  ) {
    this.s3 = new S3Client({
      endpoint: opts.endpoint,
      region: opts.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: opts.accessKeyId,
        secretAccessKey: opts.secretAccessKey,
      },
    });
  }

  async putText(ref: string, text: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.opts.bucket,
        Key: this.opts.prefix + blobKey(ref),
        Body: text,
        ContentType: 'text/markdown; charset=utf-8',
      }),
    );
  }

  async getText(ref: string): Promise<string | null> {
    try {
      const r = await this.s3.send(
        new GetObjectCommand({
          Bucket: this.opts.bucket,
          Key: this.opts.prefix + blobKey(ref),
        }),
      );
      return (await r.Body?.transformToString('utf-8')) ?? '';
    } catch (e) {
      if (
        e instanceof NoSuchKey ||
        (e as { name?: string }).name === 'NoSuchKey'
      )
        return null;
      throw e;
    }
  }
}
