import { EntityManager } from 'typeorm';
import { Organization } from './entities/organization.entity';

/** Installation organization — a single record representing the tenant itself (design, decision 1a). */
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
