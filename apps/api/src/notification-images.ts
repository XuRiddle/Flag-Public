import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const MAX_NOTIFICATION_IMAGES = 4;
const BYTES_PER_MIB = 1024 * 1024;
// Leave room for the draft and multipart framing under the proxy's 12 MB request limit.
export const MAX_NOTIFICATION_IMAGE_MIB = 11;
export const MAX_NOTIFICATION_IMAGE_SIZE = MAX_NOTIFICATION_IMAGE_MIB * BYTES_PER_MIB;

export interface NotificationImageLimits {
  maxImageMiB: number;
  maxTotalMiB: number;
}

const imageFormats = [
  { contentType: 'image/jpeg', extension: 'jpg', signatures: [Buffer.from('ffd8ff', 'hex')] },
  { contentType: 'image/png', extension: 'png', signatures: [Buffer.from('89504e470d0a1a0a', 'hex')] },
  { contentType: 'image/gif', extension: 'gif', signatures: [Buffer.from('GIF87a'), Buffer.from('GIF89a')] },
] as const;

export interface UploadedNotificationImage {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}

export interface NotificationImage {
  position: number;
  filename: string;
  contentType: typeof imageFormats[number]['contentType'];
  content: Buffer;
}

export interface DraftNotificationImage extends NotificationImage {
  sha256: string;
}

export type NotificationImageSummary = Omit<NotificationImage, 'content'> & { size: number };

function imageFilename(original: string, fallback: string) {
  let decoded = original;
  // Multipart filename parameters from browsers use UTF-8. Multer reads unmarked parameters as Latin-1.
  if (/^[\x00-\xff]+$/.test(original)) {
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(original, 'latin1')); }
    catch { /* Keep filenames already expressed in Latin-1. */ }
  }
  const basename = decoded.split(/[\\/]/).at(-1)!.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
  return Array.from(basename).slice(0, 180).join('') || fallback;
}

export function notificationImages(files: UploadedNotificationImage[] = []): DraftNotificationImage[] {
  if (files.length > MAX_NOTIFICATION_IMAGES) throw new BadRequestException('一封邮件最多添加 4 张图片');
  return files.map(({ originalname, mimetype, buffer }, index) => {
    const format = imageFormats.find(({ signatures }) => signatures.some((signature) => buffer.subarray(0, signature.length).equals(signature)));
    if (!format || (mimetype && mimetype !== 'application/octet-stream' && mimetype !== format.contentType)) {
      throw new BadRequestException('只支持有效的 JPG、PNG 和 GIF 图片');
    }
    const position = index + 1;
    return {
      position, filename: imageFilename(originalname, `图片-${position}.${format.extension}`),
      contentType: format.contentType, content: buffer, sha256: createHash('sha256').update(buffer).digest('hex'),
    };
  });
}

export function checkNotificationImageSizes(images: NotificationImage[], { maxImageMiB, maxTotalMiB }: NotificationImageLimits) {
  if (images.some(({ content }) => content.length > maxImageMiB * BYTES_PER_MIB)) {
    throw new UnprocessableEntityException(`单张图片不能超过 ${maxImageMiB} MiB，请缩小或移除超限图片。`);
  }
  if (images.reduce((size, { content }) => size + content.length, 0) > maxTotalMiB * BYTES_PER_MIB) {
    throw new UnprocessableEntityException(`每封邮件的图片合计不能超过 ${maxTotalMiB} MiB，请缩小或移除超限图片。`);
  }
}
