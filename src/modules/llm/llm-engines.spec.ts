import { UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { LlmService } from './llm.service';
import { InternalLlmController } from './llm.controller';

function fixture() {
  let stored: unknown = null;
  const repository = {
    findOneBy: jest.fn(() => Promise.resolve(stored)),
    save: jest.fn((row: unknown) => {
      stored = row;
      return Promise.resolve(row);
    }),
  };
  const manager = { getRepository: () => repository };
  const ds = {
    ...manager,
    transaction: (run: (m: typeof manager) => Promise<void>) => run(manager),
  };
  const record = jest.fn();
  const service = new LlmService(
    ds as unknown as DataSource,
    {} as VaultKv,
    { record } as unknown as AuditService,
  );
  return {
    service,
    record,
    repository,
    runtime: new InternalLlmController(service),
  };
}

describe('Harness engines', () => {
  it('defaults to Megabrain and persists the chosen overrides independently of model settings', async () => {
    const { service, runtime, record, repository } = fixture();
    expect(await runtime.engines()).toEqual({
      defaultEngine: 'megabrain',
      overrides: {},
    });
    const value = {
      defaultEngine: 'deepseek',
      overrides: { harness: 'megabrain', 'page-builder': 'deepseek' },
    };
    await service.setEngines(value, 'user:1');
    expect(repository.save).toHaveBeenCalledWith({
      key: 'llm.harness_engines',
      value,
      updatedBy: 'user:1',
    });
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actor: 'user:1',
        action: 'llm.harness_engines_set',
        details: value,
      }),
    );
    expect(await runtime.engines()).toEqual(value);
    await service.setEngines({ ...value, overrides: {} }, 'user:1');
    expect((await runtime.engines()).overrides).toEqual({});
  });

  it.each([
    { defaultEngine: 'external', overrides: {} },
    { defaultEngine: 'deepseek', overrides: { harness: 'invalid' } },
    { defaultEngine: 'megabrain', overrides: { typo: 'deepseek' } },
    { defaultEngine: 'deepseek', overrides: {}, command: 'bash' },
  ])('rejects invalid settings before writing', async (body) => {
    const { service, repository, record } = fixture();
    await expect(service.setEngines(body, 'user:1')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});
