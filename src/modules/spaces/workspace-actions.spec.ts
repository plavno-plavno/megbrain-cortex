import { checkMembership } from './workspace-actions.service';
import { WorkspaceCommand } from './workspace-contract';

describe('Workspace actions', () => {
  it('requires explicit roles and excludes actor overrides', () => {
    const command = {
      op: 'create_space',
      title: 'Demo',
      members: [{ userId: 'user:11' }],
    };
    expect(WorkspaceCommand.safeParse(command).success).toBe(false);
    expect(
      WorkspaceCommand.safeParse({ ...command, members: [], actor: 'user:10' })
        .success,
    ).toBe(false);
  });
  it('checks the resulting roster, including owner handover in one operation', () => {
    const roster = new Map([
      ['user:1', 'owner' as const],
      ['user:2', 'viewer' as const],
    ]);
    const remove = { kind: 'remove' as const, userId: 'user:1' };
    expect(() => checkMembership(roster, [remove])).toThrow();
    expect(() =>
      checkMembership(roster, [
        remove,
        { kind: 'role', userId: 'user:2', role: 'owner' },
      ]),
    ).not.toThrow();
    expect(() =>
      checkMembership(roster, [
        { kind: 'add', userId: 'user:2', role: 'editor' },
      ]),
    ).toThrow();
    expect(() =>
      checkMembership(roster, [
        { kind: 'role', userId: 'user:2', role: 'owner' },
        { kind: 'remove', userId: 'user:2' },
      ]),
    ).toThrow();
  });
});
