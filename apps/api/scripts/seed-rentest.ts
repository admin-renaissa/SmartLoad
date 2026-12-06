const ORGS = [
  { id: 'org_rentest_000001', name: 'RenTest Corp', email: 'owner@rentest.local', sub: 'usr_rentest_owner' },
  { id: 'org_rentest_free_02', name: 'RenTest Starter', email: 'owner@rentest.local', sub: 'usr_rentest_owner' },
  { id: 'org_rentest_iso_03', name: 'RenTest Isolation Co', email: 'outsider@rentest-iso.local', sub: 'usr_rentest_outsider' },
];

async function main() {
  if (process.argv.includes('--dry-run')) {
    console.log('SmartLoad RenTest dry-run ok', { orgs: ORGS.map((o) => o.id) });
    return;
  }
  const { prisma } = await import('@smartload/db');
  const { createPrismaTenancyStore, provisionOrgForSuite } = await import('../src/renverse/tenancy.js');
  try {
    const store = createPrismaTenancyStore(prisma);
    for (const o of ORGS) {
      await provisionOrgForSuite(store, {
        orgId: o.id,
        name: o.name,
        userSub: o.sub,
        userEmail: o.email,
        userName: 'RenTest User',
        suiteRole: 'org_owner',
      });
    }
    console.log('SmartLoad RenTest seed ok', { orgs: ORGS.map((o) => o.id) });
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

main().catch((e) => {
  console.error('SmartLoad RenTest seed failed:', e);
  process.exit(1);
});
