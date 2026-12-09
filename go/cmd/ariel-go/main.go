package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"runtime/debug"
	"strings"

	"github.com/urfave/cli/v3"
)

var version = "dev"

func init() {
	if version != "dev" {
		return
	}
	version = readVersion()
}

func readVersion() string {
	info, ok := debug.ReadBuildInfo()
	if !ok || info.Main.Version == "" || info.Main.Version == "(devel)" {
		return "dev"
	}
	return strings.TrimPrefix(info.Main.Version, "v")
}

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, stdout io.Writer) error {
	command := &cli.Command{
		Name:                      "ariel-go",
		Usage:                     "Serve a local markdown/mdx documentation folder",
		ArgsUsage:                 "[path]",
		Version:                   version,
		Writer:                    stdout,
		ErrWriter:                 os.Stderr,
		DisableSliceFlagSeparator: true,
		Flags:                     append(serverFlags(), documentationFlags()...),
		Action:                    runServer,
		Commands: []*cli.Command{{
			Name:                      "render",
			Usage:                     "Write the docs site to one self-contained HTML file",
			ArgsUsage:                 "<output> [path]",
			DisableSliceFlagSeparator: true,
			Flags:                     documentationFlags(),
			Action:                    runExport,
		}},
	}
	return command.Run(context.Background(), append([]string{"ariel-go"}, args...))
}

func serverFlags() []cli.Flag {
	return []cli.Flag{
		&cli.IntFlag{Name: "port", Aliases: []string{"p"}, Value: 3232, Usage: "port to listen on"},
		&cli.BoolFlag{Name: "no-open", Usage: "do not open the browser automatically"},
		&cli.BoolFlag{Name: "watcher", Usage: "push file changes to open pages"},
	}
}

func documentationFlags() []cli.Flag {
	return []cli.Flag{
		&cli.StringSliceFlag{
			Name: "exclude", Aliases: []string{"e"},
			Usage: "leave out a file, folder or glob (repeatable)",
		},
		&cli.BoolFlag{
			Name: "git", Aliases: []string{"g"},
			Usage: "respect Git ignore rules and configured excludes",
		},
	}
}

func optionBool(command *cli.Command, name string) bool {
	return command.Bool(name) || command.Root().Bool(name)
}

func optionStrings(command *cli.Command, name string) []string {
	if values := command.StringSlice(name); len(values) > 0 {
		return values
	}
	return command.Root().StringSlice(name)
}
