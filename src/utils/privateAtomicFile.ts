import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

export function writePrivateFileAtomically(filePath: string, payload: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
  let fileDescriptor: number | null = null;

  try {
    fileDescriptor = fs.openSync(tempPath, 'w', 0o600);
    fs.writeFileSync(fileDescriptor, payload, 'utf8');
    fs.fsyncSync(fileDescriptor);
    fs.closeSync(fileDescriptor);
    fileDescriptor = null;
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (fileDescriptor !== null) {
      try {
        fs.closeSync(fileDescriptor);
      } catch {
        // Temp temizliği sırasındaki close hatası asıl hatayı gizlememeli.
      }
    }

    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Temp temizliği hatası asıl atomik yazım hatasını gizlememeli.
    }

    throw error;
  }
}
