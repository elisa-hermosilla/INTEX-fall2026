// The only module that touches file storage. Everything else calls
// save(), get() and remove() with a storage key such as
// "photos/2026/12/<uuid>.jpg", and STORAGE_MODE decides where bytes live:
// a local folder in development, Amazon S3 in production.

const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../config');

// Keys come from our own code, but guard anyway so a bad key can never
// escape the storage folder or bucket prefix.
function cleanKey(key) {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/.test(key) || key.includes('..')) {
    throw new Error(`Invalid storage key: ${key}`);
  }
  return key;
}

// ---------------------------------------------------------------- disk
const disk = {
  file: (key) => path.join(config.storage.diskDir, cleanKey(key)),
  async save(key, buffer) {
    const file = disk.file(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buffer);
  },
  async get(key) {
    try {
      return await fs.readFile(disk.file(key));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  },
  async remove(key) {
    await fs.rm(disk.file(key), { force: true });
  },
};

// ---------------------------------------------------------------- s3
// The AWS SDK is loaded only in s3 mode, so local development never needs
// AWS credentials. On Elastic Beanstalk they come from the instance role.
let s3Client;
function s3() {
  if (!s3Client) {
    const { S3Client } = require('@aws-sdk/client-s3');
    s3Client = new S3Client({ region: config.aws.region });
  }
  return s3Client;
}

const s3Backend = {
  async save(key, buffer, contentType) {
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await s3().send(new PutObjectCommand({ Bucket: config.storage.s3Bucket, Key: cleanKey(key), Body: buffer, ContentType: contentType }));
  },
  async get(key) {
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    try {
      const out = await s3().send(new GetObjectCommand({ Bucket: config.storage.s3Bucket, Key: cleanKey(key) }));
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (err) {
      if (err.name === 'NoSuchKey') return null;
      throw err;
    }
  },
  async remove(key) {
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    await s3().send(new DeleteObjectCommand({ Bucket: config.storage.s3Bucket, Key: cleanKey(key) }));
  },
};

const backend = config.storage.mode === 's3' ? s3Backend : disk;

module.exports = {
  /** Stores a file. contentType is recorded by S3; disk mode ignores it. */
  save: (key, buffer, contentType) => backend.save(key, buffer, contentType),
  /** Returns the file as a Buffer, or null if it does not exist. */
  get: (key) => backend.get(key),
  /** Deletes a file. Missing files are not an error. */
  delete: (key) => backend.remove(key),
};
