.PHONY: docs client go go-test parity

docs: go
	bin/ariel docs

client:
	npm run build

go:
	go build -o bin/ariel ./cmd/ariel

go-test: go
	go test ./...

parity:
	npm run parity
