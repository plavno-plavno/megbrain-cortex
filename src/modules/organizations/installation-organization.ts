import { EntityManager } from 'typeorm';
import { Organization } from './entities/organization.entity';

/** Организация установки — единственная запись, сам клиент (design, решение 1а). */
export async function installationOrganization(
  m: EntityManager,
): Promise<Organization> {
  const org = await m.findOne(Organization, {
    where: {},
    order: { id: 'ASC' },
  });
  if (!org) throw new Error('installation organization is not seeded');
  return org;
}
