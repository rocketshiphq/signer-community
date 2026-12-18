# Signer Community

Self-host a document signing workspace. Upload a PDF, place fields, invite recipients and file the completed agreement. Organize agreements into folders and delegate membership management to folder admins.

This is a standalone edition of RocketShip HQ's modifications to [SignuDoc](https://github.com/NYLLON-SOFTWARE/SignuDoc), based on [the upstream source](https://github.com/NYLLON-SOFTWARE/SignuDoc/commit/4d16b882ae87a227fccb062a03244a4399473606). It includes custom reminders, folder permissions and optional Google Drive filing. It has its own release history.

## Try it locally

Use Node.js 24, npm and Docker with Compose. Start in a fresh checkout.

```sh
npm ci
cp .env.example .env
npm run db:start
npm run dev
```

Open [localhost:3000](http://localhost:3000). Complete setup with a test account. Local development stores files under `.data/` and writes messages to `.data/outbox/`. Use fictional documents. To stop the database, run `npm run db:stop`.

## Optional deployment

The following link starts a Vercel setup for this edition. Check the services and their pricing before provisioning.

<a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Frocketshiphq%2Fsigner-community&project-name=signudoc&repository-name=signudoc&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%2C%22protocol%22%3A%22messaging%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D&demo-title=SignuDoc&demo-description=Your%20own%20e-signature%20site.%20Upload%20a%20PDF%2C%20place%20fields%2C%20send%20signing%20links%2C%20and%20keep%20the%20signed%20copy%20with%20its%20audit%20certificate.&demo-url=https%3A%2F%2Fgithub.com%2Frocketshiphq%2Fsigner-community&demo-image=https%3A%2F%2Fraw.githubusercontent.com%2Frocketshiphq%2Fsigner-community%2Fmain%2Fdocs%2Fimages%2Fbanner.png"><img src="docs/images/deploy-to-vercel.svg" alt="Deploy to Vercel" height="32"></a><br>

## Use and contribute

- [Local development](docs/development.md) covers the database, tests and file layout.
- [Agreement folders](docs/agreement-folders.md) explains who can read, send and organize agreements. Use verified accounts for folder members.
- [Google Drive filing](docs/google-drive-filing.md) is optional and needs your own Google project.
- [Self-hosting](docs/self-hosting.md) describes the underlying SignuDoc services. Use this repository for updates. Its upstream updater is included as an inert test fixture.

Keep the optional staff portal disabled for standalone use. Its integration examples use the reserved domain `staff.example.org`. No external identity service, signing keys, mail account or organization data are bundled.

Run `npm run typecheck`, `npm test` and `npm run lint` before proposing changes. See [development](docs/development.md) for isolated database tests. This is a source release for evaluation. Review your deployment, document retention and consent requirements before using it with real agreements.

## License

[MIT](LICENSE). Original SignuDoc copyright belongs to Nyllon Software. Bundled assets retain [their respective licenses](THIRD_PARTY_NOTICES.md).
