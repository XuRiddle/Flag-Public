import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNotificationImageSizes, notificationImages } from './notification-images';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const uploaded = (buffer: Buffer, mimetype = 'image/png') => ({ originalname: '集合.png', mimetype, buffer });

test('图片按签名识别，支持浏览器未报告 MIME 的情况，拒绝相互矛盾的类型', () => {
  const [image] = notificationImages([uploaded(png, 'application/octet-stream')]);
  assert.equal(image.contentType, 'image/png');
  assert.equal(image.filename, '集合.png');
  assert.deepEqual(image.content, png);
  assert.throws(() => notificationImages([uploaded(png, 'image/gif')]), /只支持有效的 JPG、PNG 和 GIF 图片/);
});

test('图片数量固定，大小可按配置校验且允许正好等于上限', () => {
  const [image] = notificationImages([uploaded(png)]);
  const atLimit = { ...image, content: Buffer.alloc(4 * 1024 * 1024) };
  const limits = { maxImageMiB: 4, maxTotalMiB: 8 };
  assert.doesNotThrow(() => checkNotificationImageSizes([atLimit, atLimit], limits));
  assert.throws(() => checkNotificationImageSizes([atLimit], { ...limits, maxImageMiB: 3 }), /单张图片不能超过 3 MiB/);
  assert.throws(() => checkNotificationImageSizes([atLimit, atLimit], { ...limits, maxTotalMiB: 7 }), /图片合计不能超过 7 MiB/);
  assert.throws(() => notificationImages(Array(5).fill(uploaded(png))), /一封邮件最多添加 4 张图片/);
});
