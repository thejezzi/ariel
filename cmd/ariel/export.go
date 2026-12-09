package main

import (
	"context"
	"fmt"

	"github.com/thejezzi/ariel/internal/docs"
	"github.com/urfave/cli/v3"
)

func runExport(_ context.Context, command *cli.Command) error {
	if command.NArg() < 1 || command.NArg() > 2 {
		return fmt.Errorf("usage: ariel render [options] <output> [path]")
	}
	outputPath := invocationPath(command.Args().First())
	targetPath := "."
	if command.NArg() == 2 {
		targetPath = command.Args().Get(1)
	}
	target, err := docs.ResolveDocsTarget(invocationPath(targetPath))
	if err != nil {
		return err
	}
	result, err := docs.ExportStatic(docs.ExportOptions{
		DocsDir: target.DocsDir, OutputFile: outputPath, SingleFile: target.SingleFile,
		Exclude:          optionStrings(command, "exclude"),
		RespectGitIgnore: optionBool(command, "git"),
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(
		command.Root().Writer, "Wrote %s (%d pages, %d inlined assets)\n",
		result.OutputFile, result.Pages, result.Assets,
	)
	return nil
}
