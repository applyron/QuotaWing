export const ALLOWED_LOCALES = Object.freeze(['en.pak', 'en-US.pak', 'tr.pak']);
export const REQUIRED_LOCALES = Object.freeze(['en-US.pak', 'tr.pak']);

export function verifyPackageLocales(files) {
  const allowed = new Set(ALLOWED_LOCALES);
  const names = new Set();
  for (const file of files) {
    if (!allowed.has(file.name)) throw new Error(`PACKAGE_LOCALE_NOT_ALLOWED:${file.name}`);
    if (names.has(file.name)) throw new Error(`PACKAGE_LOCALE_DUPLICATE:${file.name}`);
    names.add(file.name);
  }
  for (const required of REQUIRED_LOCALES) {
    if (!names.has(required)) throw new Error(`PACKAGE_LOCALE_REQUIRED_MISSING:${required}`);
  }
  return {
    passed: true,
    files: files.map((file) => file.name).sort(),
    fileCount: files.length,
    sizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
  };
}
