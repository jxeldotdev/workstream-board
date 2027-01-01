// Checks the addresses that a person gives for the messages and for the bucket. No error shows one, because it can hold a password.

// Every program on this computer can read the arguments of a process, and install writes them to a file.
export function openAddress(flag: string, address: string): string {
  // user:password@, also with a / # ? or @ in the password, and also in the address of an endpoint.
  const secret = /^(?!sqlite:|files:)[a-z0-9]+:\/*[^]*?:(?!\/\/)[^]*@|[?&][^=&]*(?:passw|passphrase|pwd|secret|token|key)[^=&]*=/i;
  // Each way to write it counts, because a value can be encoded once or twice.
  const forms = [address];
  for (let last = ""; last !== forms.at(-1) && forms.length < 10; ) forms.push((last = forms.at(-1)!).replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
  if (forms.some((form) => secret.test(form))) throw new Error(`${flag} must not hold a password or key. Keep it in a file that only you can read, such as ~/.pgpass, or ~/.config/workstream-board/r2.env for S3`);
  return address;
}

// The environment of a service and of each agent can name another server, so the address must say it itself.
export function bucketAddress(address: string): string {
  const url = URL.canParse(openAddress("--bucket", address)) ? new URL(address) : null;
  if (url?.protocol !== "s3:" || !["endpoint", "region"].some((k) => url.searchParams.get(k))) {
    throw new Error("--bucket must be like s3://my-bucket/board?endpoint=https://<account id>.r2.cloudflarestorage.com, or have ?region= for a bucket of Amazon");
  }
  return address;
}
