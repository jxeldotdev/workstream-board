# Change and test the board

You need Node 22.18 or newer, npm and Python 3.13. Get the packages first:

```sh
npm ci
npm ci --prefix web
npm ci --prefix tests/r2
```

The last one is Cloudflare's local R2, which needs Node 22.19 or newer. Only the tests of the sync and of messages in S3 use it. Without it they are skipped.

Run these before you open a pull request. The first checks the types, runs the tests of the page and builds it. The second tests the server and the command.

```sh
npm run check --prefix web
npm test
```

To change the page, start a board with `bin/workstream-board --no-open`, then run `npm run dev --prefix web`. It shows your source with the data of the board on port 4317. For another port, set `BOARD`, such as `BOARD=http://127.0.0.1:4318`.

Use invented names in tests, in the demo and in screenshots. Never commit a real plan or transcript.
