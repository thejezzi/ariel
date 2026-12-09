# Contributing

## Local build

The default executable is Go:

```bash
make go
bin/ariel docs
```

The `internal/client/` directory contains generated browser assets used by `go:embed`.
Do not edit those files directly. Update them with `npm run build` whenever the
browser client changes and commit the result. The same files are copied to
`dist/` for the npm package.

## Tests

```bash
go test ./...
npm test
npm run parity
```

`npm test` includes the npx launcher tests. `npm run parity` compares the Node
and Go exports, including MDX and the real documentation.

## Releases

Version numbers are calculated by GitVersion 6 with `GitVersion.yml`. The first
release without a version tag uses `1.0.0`. Later releases derive their semantic
version from the Git history. Do not keep a permanent `next-version` override.

The `release` workflow runs on `main` and performs these steps:

1. Run the Node tests, Go tests and parity suite.
2. Build binaries for macOS, Linux and Windows on amd64 and arm64.
3. Create a `.sha256` file for every binary.
4. Publish version `v<major.minor.patch>` with all binaries and checksums.

The npx launcher downloads these assets and verifies the checksum before it
runs a binary. `ARIEL_RELEASE_BASE_URL` can point at a test release.
`ARIEL_BINARY` bypasses the download during local development.

## Go module installs

`go install github.com/thejezzi/ariel/cmd/ariel@v1.1.0` installs `ariel`. The generated
The `internal/client/` assets must be committed for this to work. Markdown does not require
Node. MDX, elements bundling, queries and browser login use `dist/go-bridge.mjs`
from the npm package, either through npx or a global npm installation.
