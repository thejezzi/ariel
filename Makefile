.PHONY: docs

docs:
	npm run build
	node dist/cli.js docs --review
