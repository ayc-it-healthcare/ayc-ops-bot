import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// A private Railway bucket for email attachments too large to upload to Discord. Each file is
// shared through a presigned link that expires, and the mail module deletes files once it has.
// Off (files are only listed) unless the MAIL_BUCKET_* variables are set; see .env.example.

const DAY = 86_400;
export const MAX_DAYS = 7; // the longest an S3 presigned link can last

const settings = () => ({
  bucket: process.env.MAIL_BUCKET,
  endpoint: process.env.MAIL_BUCKET_ENDPOINT,
  region: process.env.MAIL_BUCKET_REGION || 'auto',
  accessKeyId: process.env.MAIL_BUCKET_ACCESS_KEY_ID,
  secretAccessKey: process.env.MAIL_BUCKET_SECRET_ACCESS_KEY,
});

let s3 = null;
function client() {
  if (!s3) {
    const { endpoint, region, accessKeyId, secretAccessKey } = settings();
    s3 = new S3Client({
      endpoint, region, credentials: { accessKeyId, secretAccessKey },
      // Checksums only where S3 requires them; S3-compatible stores may reject the newer defaults.
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return s3;
}

export function enabled() {
  const s = settings();
  return Boolean(s.bucket && s.endpoint && s.accessKeyId && s.secretAccessKey);
}

// Downloads keep the original name, including non-ASCII ones (RFC 6266).
const disposition = (name) => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

// Stores `body` under `key` and returns a link that downloads it for `days` days.
export async function share(key, body, { name, contentType, days }) {
  const Bucket = settings().bucket;
  await client().send(new PutObjectCommand({
    Bucket, Key: key, Body: body, ContentType: contentType || 'application/octet-stream', ContentDisposition: disposition(name),
  }));
  return getSignedUrl(client(), new GetObjectCommand({ Bucket, Key: key }), { expiresIn: Math.min(days, MAX_DAYS) * DAY });
}

// Deletes files stored more than `days` days ago, whose links have expired. Returns how many.
export async function deleteOlderThan(days, prefix = 'mail/') {
  const Bucket = settings().bucket;
  const cutoff = Date.now() - days * DAY * 1000;
  let deleted = 0;
  let ContinuationToken;
  do {
    const page = await client().send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }));
    const old = (page.Contents ?? []).filter((o) => o.LastModified.getTime() < cutoff).map((o) => ({ Key: o.Key }));
    if (old.length) {
      await client().send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: old, Quiet: true } }));
      deleted += old.length;
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return deleted;
}
