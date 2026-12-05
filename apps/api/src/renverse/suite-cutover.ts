/**
 * Phase B cutover was withdrawn. Only the column guard remains: the schema still reads the column.
 */
let ensurePromise: Promise<void> | null = null;

/** Runtime ALTER for DBs that have not applied the Prisma migration yet. */
export async function ensureCutoverColumn(prisma: {
  $executeRawUnsafe?: (q: string) => Promise<unknown>;
}): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      try {
        await prisma.$executeRawUnsafe?.(
          `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "renverse_suite_cutover_at" TIMESTAMP(3)`,
        );
      } catch (e) {
        console.warn(
          '[renverse] ensureCutoverColumn skipped:',
          (e as Error).message,
        );
        ensurePromise = null;
      }
    })();
  }
  await ensurePromise;
}
