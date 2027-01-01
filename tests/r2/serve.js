// Serves one local R2 bucket over S3, until its input ends. Prints the address when it is ready.
// Usage: node serve.js <folder for the data> <bucket> <port, or 0 for a free one>
import { Miniflare } from "miniflare";

const [folder, bucket, port] = process.argv.slice(2);
const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = process.env;
const r2 = new Miniflare({
  host: "127.0.0.1",
  port: Number(port),
  cf: false, // else it asks Cloudflare for an example of a visitor
  telemetry: { enabled: false },
  resourcePersistencePath: folder,
  workers: [{
    config: {
      name: "local-r2",
      compatibilityDate: "2026-12-17",
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: "export default { fetch: () => new Response(null, { status: 404 }) };" } } },
      env: { BUCKET: { type: "r2", name: bucket, dev: { experimentalS3Credentials: { accessKeyId, secretAccessKey } } } },
    },
  }],
});
console.log(new URL("/cdn-cgi/local/r2/s3", await r2.ready).href);
for await (const _ of process.stdin);
await r2.dispose();
