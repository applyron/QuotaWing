import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function writeVerificationReport(name, report, passed = true) {
  if (path.basename(name) !== name) throw new Error('Invalid verification report name');
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (passed) {
    process.stdout.write(serialized);
    return undefined;
  }

  const directory =
    process.env.QUOTAWING_TEST_ARTIFACT_DIR ??
    fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-verification-'));
  fs.mkdirSync(directory, { recursive: true });
  const reportPath = path.join(directory, name);
  fs.writeFileSync(reportPath, serialized);
  return reportPath;
}
