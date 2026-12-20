export const AUTO_START_ARGUMENT = '--autostart';

export async function smokeCredentialStore(probe: () => Promise<void>): Promise<void> {
  await probe();
}
