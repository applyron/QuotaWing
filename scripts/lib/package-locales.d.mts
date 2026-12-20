export type PackageLocaleFile = { name: string; sizeBytes: number };
export type PackageLocaleVerification = {
  passed: true;
  files: string[];
  fileCount: number;
  sizeBytes: number;
};
export const ALLOWED_LOCALES: readonly string[];
export const REQUIRED_LOCALES: readonly string[];
export function verifyPackageLocales(files: PackageLocaleFile[]): PackageLocaleVerification;
