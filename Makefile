.PHONY: docs client go go-test parity

docs: go
	bin/ariel-go docs

client:
	npm run build

go:
	go build -o bin/ariel-go ./go/cmd/ariel-go

go-test: go
	go test ./go/...

parity:
	npm run parity
